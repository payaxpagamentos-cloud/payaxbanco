'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { listaPaginada, csv } = require('../lib/http');
const { enfileirar, comTextos } = require('./scans');
const { aprofundar } = require('./analises');
const v = require('../lib/validacao');

module.exports = (db, extras = {}) => {
  const r = Router();
  const buscar = (req) => db.prepare(`SELECT x.*, a.url, a.hostname, c.nome AS cliente_nome FROM achados x JOIN alvos a ON a.id = x.alvo_id
    JOIN clientes c ON c.id = a.cliente_id WHERE x.id = ? AND x.organizacao_id = ?`).get(Number(req.params.id), req.org);

  function filtros(req) {
    const f = ['x.organizacao_id = ?'];
    const p = [req.org];
    const status = String(req.query.status ?? 'aberto');
    if (status !== 'todos') { f.push('x.status = ?'); p.push(status); }
    if (req.query.severidade) { f.push('x.severidade = ?'); p.push(String(req.query.severidade)); }
    if (req.query.alvo_id) { f.push('x.alvo_id = ?'); p.push(Number(req.query.alvo_id)); }
    if (req.query.cliente_id) { f.push('a.cliente_id = ?'); p.push(Number(req.query.cliente_id)); }
    return { where: f.join(' AND '), p };
  }
  const ORDEM = "CASE x.severidade WHEN 'critica' THEN 0 WHEN 'alta' THEN 1 WHEN 'media' THEN 2 WHEN 'baixa' THEN 3 ELSE 4 END, x.comprovado DESC, x.id DESC";

  r.get('/', exigir('achados.ver'), (req, res) => {
    const { where, p } = filtros(req);
    const lista = listaPaginada(db, `SELECT x.*, a.url, c.nome AS cliente_nome FROM achados x JOIN alvos a ON a.id = x.alvo_id JOIN clientes c ON c.id = a.cliente_id
      WHERE ${where} ORDER BY ${ORDEM}`, p, req.query);
    lista.itens = lista.itens.map(comTextos);
    res.json(lista);
  });

  r.get('/exportar.csv', exigir('achados.ver'), (req, res) => {
    const { where, p } = filtros(req);
    const linhas = db.prepare(`SELECT x.*, a.url, c.nome AS cliente_nome FROM achados x JOIN alvos a ON a.id = x.alvo_id JOIN clientes c ON c.id = a.cliente_id
      WHERE ${where} ORDER BY ${ORDEM}`).all(...p).map(comTextos);
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="achados-manager-security.csv"')
      .send(csv([['ID', 'Cliente', 'Alvo', 'Severidade', 'Título', 'Local', 'Comprovado', 'Status', 'Resumo da evidência', 'Correção'],
        ...linhas.map((a) => [a.id, a.cliente_nome, a.url, a.severidade, a.titulo, a.local, a.comprovado ? 'sim' : 'não', a.status, a.evidencia?.resumo ?? '', a.correcao ?? ''])]));
  });

  r.get('/:id', exigir('achados.ver'), (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Achado');
    const historico = db.prepare(`SELECT s.id, s.concluido_em, s.nivel, x.situacao FROM scan_achados x JOIN scans s ON s.id = x.scan_id WHERE x.achado_id = ? ORDER BY s.id DESC`).all(a.id);
    res.json({ ...comTextos(a), historico });
  });

  /** Triagem humana: falso positivo, risco aceito (com motivo) ou reabrir. */
  r.post('/:id/status', exigir('achados.triar'), (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Achado');
    const status = v.opcao(req.body?.status, 'o status', ['aberto', 'falso_positivo', 'risco_aceito']);
    const motivo = status === 'aberto' ? v.opcional(req.body?.motivo, 'o motivo', 500) : v.texto(req.body?.motivo, 'o motivo', 500);
    if (a.status === 'corrigido' && status !== 'aberto') throw new ErroNegocio('Este achado já foi dado como corrigido pelo último scan.', 409);
    db.prepare('UPDATE achados SET status = ?, status_motivo = ?, status_por = ?, status_em = ? WHERE id = ?').run(status, motivo, req.usuario.id, agora(), a.id);
    registrar(db, req, 'achado_triado', { recurso: 'achado', recursoId: a.id, antes: { status: a.status }, depois: { status, motivo } });
    res.json(comTextos(buscar(req)));
  });

  /** Depois do conserto: roda o scan de novo; se o problema não aparecer, o achado fica como corrigido. */
  r.post('/:id/retestar', exigir('scans.executar'), (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Achado');
    const alvo = db.prepare('SELECT * FROM alvos WHERE id = ?').get(a.alvo_id);
    const id = enfileirar(db, req, { alvo, nivel: 'passivo', motivo: 'reteste' }, extras.fila, extras.relogio);
    res.status(201).json({ scan_id: id });
  });

  /** Análise profunda deste achado: examina o banco/código e gera o laudo para o cliente. */
  r.post('/:id/aprofundar', exigir('scans.executar'), async (req, res) => {
    const id = aprofundar(db, extras, req);
    const analiseId = extras.aguardarAnalise ? await id : id;
    res.status(201).json({ analise_id: analiseId });
  });

  return r;
};
