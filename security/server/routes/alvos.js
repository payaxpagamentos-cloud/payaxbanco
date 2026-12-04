'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { normalizarUrl } = require('../lib/rede');
const verif = require('../lib/verificacao');
const v = require('../lib/validacao');

const TIPOS = ['site', 'api', 'painel_isp', 'outro'];

module.exports = (db, extras = {}) => {
  const r = Router();
  const buscar = (req) => db.prepare('SELECT * FROM alvos WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
  const publico = (a) => ({ ...a, verificacao_vigente: verif.verificacaoVigente(a), instrucoes: verif.instrucoes(a) });

  r.get('/', exigir('alvos.ver'), (req, res) => {
    const f = ['a.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.cliente_id) { f.push('a.cliente_id = ?'); p.push(Number(req.query.cliente_id)); }
    const lista = db.prepare(`SELECT a.*, c.nome AS cliente_nome,
        (SELECT COUNT(*) FROM achados x WHERE x.alvo_id = a.id AND x.status = 'aberto' AND x.severidade = 'critica') AS criticos,
        (SELECT COUNT(*) FROM achados x WHERE x.alvo_id = a.id AND x.status = 'aberto' AND x.severidade = 'alta') AS altos,
        (SELECT COUNT(*) FROM achados x WHERE x.alvo_id = a.id AND x.status = 'aberto') AS abertos,
        (SELECT MAX(s.concluido_em) FROM scans s WHERE s.alvo_id = a.id AND s.status = 'concluido') AS ultimo_scan_em,
        (SELECT COUNT(*) FROM autorizacao_alvos x JOIN autorizacoes z ON z.id = x.autorizacao_id WHERE x.alvo_id = a.id AND z.revogada_em IS NULL AND z.inicio <= ? AND z.fim > ?) AS autorizacoes_vigentes
      FROM alvos a JOIN clientes c ON c.id = a.cliente_id WHERE ${f.join(' AND ')} ORDER BY c.nome, a.url`).all(agora(), agora(), ...p);
    res.json(lista.map((a) => { const { token_verificacao: _t, ...resto } = a; return { ...resto, verificacao_vigente: verif.verificacaoVigente(a) }; }));
  });

  r.get('/:id', exigir('alvos.ver'), (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Alvo');
    res.json(publico(a));
  });

  r.post('/', exigir('alvos.editar'), (req, res) => {
    const b = req.body ?? {};
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ? AND organizacao_id = ? AND ativo = 1').get(Number(b.cliente_id), req.org);
    if (!cliente) throw new ErroNegocio('Escolha um cliente ativo.', 422);
    const { url, hostname } = normalizarUrl(b.url);
    const d = { cliente_id: cliente.id, nome: v.opcional(b.nome, 'o nome', 120), url, hostname, tipo: v.opcao(b.tipo ?? 'site', 'o tipo', TIPOS) };
    // Mesmo domínio já verificado para este cliente: a verificação vale também para o novo endereço.
    const irmao = db.prepare(`SELECT * FROM alvos WHERE organizacao_id = ? AND cliente_id = ? AND hostname = ? AND verificado_em IS NOT NULL
      ORDER BY verificado_em DESC LIMIT 1`).get(req.org, cliente.id, hostname);
    const id = Number(db.prepare(`INSERT INTO alvos (organizacao_id, cliente_id, nome, url, hostname, tipo, token_verificacao, verificado_em, verificado_metodo, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.org, d.cliente_id, d.nome, url, hostname, d.tipo, irmao?.token_verificacao ?? verif.novoToken(),
      irmao?.verificado_em ?? null, irmao?.verificado_metodo ?? null, req.usuario.id, agora()).lastInsertRowid);
    registrar(db, req, 'alvo_criado', { recurso: 'alvo', recursoId: id, depois: d });
    res.status(201).json(publico(db.prepare('SELECT * FROM alvos WHERE id = ?').get(id)));
  });

  r.patch('/:id', exigir('alvos.editar'), (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Alvo');
    const b = req.body ?? {};
    const d = {
      nome: b.nome !== undefined ? v.opcional(b.nome, 'o nome', 120) : a.nome,
      tipo: b.tipo !== undefined ? v.opcao(b.tipo, 'o tipo', TIPOS) : a.tipo,
      ativo: b.ativo !== undefined ? (v.booleano(b.ativo) ? 1 : 0) : a.ativo,
    };
    db.prepare('UPDATE alvos SET nome = ?, tipo = ?, ativo = ? WHERE id = ?').run(d.nome, d.tipo, d.ativo, a.id);
    registrar(db, req, 'alvo_alterado', { recurso: 'alvo', recursoId: a.id, antes: { nome: a.nome, tipo: a.tipo, ativo: a.ativo }, depois: d });
    res.json(publico(db.prepare('SELECT * FROM alvos WHERE id = ?').get(a.id)));
  });

  /** Confere o registro TXT ou o arquivo. Sem isso, nenhum scan roda. */
  r.post('/:id/verificar', exigir('alvos.editar'), async (req, res) => {
    const a = buscar(req);
    if (!a) throw naoEncontrado('Alvo');
    const resultado = await verif.verificar(a, { dns: extras.dns, fetchImpl: extras.fetchImpl });
    const quando = agora();
    if (resultado.ok) {
      // A verificação por DNS vale para todos os alvos do mesmo cliente no domínio; a por arquivo, para o mesmo host.
      db.prepare(`UPDATE alvos SET verificado_em = ?, verificado_metodo = ?, ultima_tentativa_em = ?, ultima_tentativa_erro = NULL
        WHERE organizacao_id = ? AND cliente_id = ? AND (id = ? OR (hostname = ? AND token_verificacao = ?))`)
        .run(quando, resultado.metodo, quando, req.org, a.cliente_id, a.id, a.hostname, a.token_verificacao);
    } else {
      db.prepare('UPDATE alvos SET ultima_tentativa_em = ?, ultima_tentativa_erro = ? WHERE id = ?').run(quando, resultado.detalhe.slice(0, 1000), a.id);
    }
    registrar(db, req, resultado.ok ? 'dominio_verificado' : 'verificacao_falhou', { recurso: 'alvo', recursoId: a.id, depois: resultado });
    res.json({ ...resultado, alvo: publico(db.prepare('SELECT * FROM alvos WHERE id = ?').get(a.id)) });
  });

  return r;
};
