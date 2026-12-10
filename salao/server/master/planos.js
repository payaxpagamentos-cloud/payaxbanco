'use strict';

const express = require('express');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { auditarMaster } = require('./db');

/** Planos e serviços adicionais vendidos aos salões. Leitura para todos do painel; edição só do master. */
module.exports = (master, soMaster) => {
  const r = express.Router();
  const buscar = (id) => master.prepare('SELECT * FROM planos_plataforma WHERE id = ?').get(Number(id)) ?? (() => { throw naoEncontrado('Plano'); })();
  const dados = (b, a = {}) => ({
    nome: v.texto(b.nome ?? a.nome, 'o nome', { max: 60 }),
    tipo: (b.tipo ?? a.tipo) === 'adicional' ? 'adicional' : 'plano',
    valor_centavos: v.centavos(b.valor_centavos ?? a.valor_centavos, 'o valor'),
    descricao: v.texto(b.descricao ?? a.descricao, 'a descrição', { max: 300, obrigatorio: false }),
    ativo: b.ativo === undefined ? (a.ativo ?? 1) : v.booleano(b.ativo),
    ordem: v.inteiro(b.ordem ?? a.ordem ?? 0, 'a ordem', { min: 0, max: 999 }),
  });

  r.get('/master/planos', (_req, res) => {
    const l = master.prepare(`SELECT p.*, (SELECT COUNT(*) FROM saloes s WHERE s.status != 'cancelado' AND (s.plano_id = p.id
      OR EXISTS (SELECT 1 FROM json_each(s.adicionais) j WHERE j.value = p.id))) AS saloes FROM planos_plataforma p ORDER BY p.tipo DESC, p.ativo DESC, p.ordem, p.nome`).all();
    res.json(l);
  });
  r.post('/master/planos', soMaster, (req, res) => {
    const d = dados(req.body ?? {});
    const id = Number(master.prepare('INSERT INTO planos_plataforma (nome, tipo, valor_centavos, descricao, ativo, ordem, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(d.nome, d.tipo, d.valor_centavos, d.descricao, d.ativo, d.ordem, new Date().toISOString()).lastInsertRowid);
    auditarMaster(master, req.master.id, 'plano.criar', { id, nome: d.nome, valor: d.valor_centavos });
    res.status(201).json(buscar(id));
  });
  r.put('/master/planos/:id', soMaster, (req, res) => {
    const a = buscar(req.params.id);
    const d = dados(req.body ?? {}, a);
    master.prepare('UPDATE planos_plataforma SET nome = ?, tipo = ?, valor_centavos = ?, descricao = ?, ativo = ?, ordem = ? WHERE id = ?')
      .run(d.nome, d.tipo, d.valor_centavos, d.descricao, d.ativo, d.ordem, a.id);
    auditarMaster(master, req.master.id, 'plano.editar', { id: a.id, valor: d.valor_centavos });
    res.json(buscar(a.id));
  });
  return r;
};

/** Plano e adicionais escolhidos no cadastro do salão; a mensalidade é a soma (ou o valor combinado informado). */
module.exports.resolver = (master, b) => {
  const planoId = b.plano_id ? Number(b.plano_id) : null;
  const plano = planoId ? master.prepare("SELECT * FROM planos_plataforma WHERE id = ? AND tipo = 'plano'").get(planoId) : null;
  if (planoId && !plano) throw new ErroNegocio('Plano inválido.');
  const ids = [...new Set((Array.isArray(b.adicionais) ? b.adicionais : []).map(Number).filter(Boolean))];
  const adicionais = ids.map((id) => master.prepare("SELECT * FROM planos_plataforma WHERE id = ? AND tipo = 'adicional'").get(id));
  if (adicionais.some((a) => !a)) throw new ErroNegocio('Serviço adicional inválido.');
  const soma = (plano?.valor_centavos ?? 0) + adicionais.reduce((t, a) => t + a.valor_centavos, 0);
  return { plano_id: plano?.id ?? null, plano_nome: plano?.nome ?? null, adicionais: JSON.stringify(ids), soma };
};
