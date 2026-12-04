'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { conferirVersao } = require('../lib/http');
const v = require('../lib/validacao');

const SEGMENTOS = ['provedor', 'sistema_ia', 'empresa', 'outro'];

function dados(b, atual = {}) {
  const pega = (k) => (b[k] !== undefined ? b[k] : atual[k]);
  const documento = v.opcional(pega('documento'), 'o documento', 20);
  if (documento && !v.cpfValido(documento) && !v.cnpjValido(documento)) v.falhar('CPF ou CNPJ inválido.');
  return {
    nome: v.texto(pega('nome'), 'o nome', 160),
    documento: documento ? v.digitos(documento) : null,
    segmento: v.opcao(pega('segmento') ?? 'outro', 'o segmento', SEGMENTOS),
    contato: v.opcional(pega('contato'), 'o contato', 120),
    email: pega('email') ? v.email(pega('email')) : null,
    telefone: v.opcional(pega('telefone'), 'o telefone', 30),
    observacoes: v.opcional(pega('observacoes'), 'as observações', 2000),
  };
}

module.exports = (db) => {
  const r = Router();
  const buscar = (req) => db.prepare('SELECT * FROM clientes WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);

  r.get('/', exigir('clientes.ver'), (req, res) => {
    res.json(db.prepare(`SELECT c.*,
        (SELECT COUNT(*) FROM alvos a WHERE a.cliente_id = c.id AND a.ativo = 1) AS alvos,
        (SELECT COUNT(*) FROM achados x JOIN alvos a ON a.id = x.alvo_id WHERE a.cliente_id = c.id AND x.status = 'aberto' AND x.severidade IN ('critica','alta')) AS graves,
        (SELECT COUNT(*) FROM autorizacoes z WHERE z.cliente_id = c.id AND z.revogada_em IS NULL AND z.fim > ?) AS autorizacoes_vigentes,
        (SELECT COUNT(*) FROM escudo_sites e WHERE e.cliente_id = c.id AND e.status = 'ativo') AS sites_protegidos
      FROM clientes c WHERE c.organizacao_id = ? ORDER BY c.ativo DESC, c.nome`).all(agora(), req.org));
  });

  r.get('/:id', exigir('clientes.ver'), (req, res) => {
    const c = buscar(req);
    if (!c) throw naoEncontrado('Cliente');
    res.json(c);
  });

  r.post('/', exigir('clientes.editar'), (req, res) => {
    const d = dados(req.body ?? {});
    const id = Number(db.prepare(`INSERT INTO clientes (organizacao_id, nome, documento, segmento, contato, email, telefone, observacoes, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.org, d.nome, d.documento, d.segmento, d.contato, d.email, d.telefone, d.observacoes, agora()).lastInsertRowid);
    registrar(db, req, 'cliente_criado', { recurso: 'cliente', recursoId: id, depois: d });
    res.status(201).json(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id));
  });

  r.patch('/:id', exigir('clientes.editar'), (req, res) => {
    const c = buscar(req);
    if (!c) throw naoEncontrado('Cliente');
    conferirVersao(c.versao, req.body?.versao);
    const d = dados(req.body ?? {}, c);
    const ativo = req.body?.ativo !== undefined ? (v.booleano(req.body.ativo) ? 1 : 0) : c.ativo;
    db.prepare(`UPDATE clientes SET nome = ?, documento = ?, segmento = ?, contato = ?, email = ?, telefone = ?, observacoes = ?, ativo = ?, versao = versao + 1
      WHERE id = ?`).run(d.nome, d.documento, d.segmento, d.contato, d.email, d.telefone, d.observacoes, ativo, c.id);
    registrar(db, req, 'cliente_alterado', { recurso: 'cliente', recursoId: c.id, antes: c, depois: { ...d, ativo } });
    res.json(db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id));
  });

  return r;
};
