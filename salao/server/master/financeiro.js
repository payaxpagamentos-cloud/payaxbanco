'use strict';

const express = require('express');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { local } = require('../lib/datas');
const { auditarMaster } = require('./db');

/** Financeiro da plataforma: mensalidades recebidas (das faturas) + receitas e despesas lançadas. */
const CATEGORIAS = {
  receita: ['Implantação', 'Identidade visual', 'Site', 'Gestão de redes sociais', 'Hospedagem', 'Outros'],
  despesa: ['Servidor e hospedagem', 'WhatsApp / Evolution', 'Marketing', 'Impostos', 'Pessoal', 'Ferramentas', 'Outros'],
};
const FORMAS = ['pix', 'dinheiro', 'boleto', 'cartao', 'transferencia', 'outro'];

module.exports = (master) => {
  const r = express.Router();

  function dados(b, atual = {}) {
    const tipo = b.tipo ?? atual.tipo;
    if (!['receita', 'despesa'].includes(tipo)) throw new ErroNegocio('Tipo inválido.');
    const status = (b.status ?? atual.status ?? 'pendente') === 'pago' ? 'pago' : 'pendente';
    return {
      tipo,
      descricao: v.texto(b.descricao ?? atual.descricao, 'a descrição', { max: 120 }),
      categoria: v.texto(b.categoria ?? atual.categoria ?? 'Outros', 'a categoria', { max: 60 }),
      valor_centavos: v.centavos(b.valor_centavos ?? atual.valor_centavos, 'o valor'),
      data: v.data(b.data ?? atual.data),
      status,
      forma: status === 'pago' ? (FORMAS.includes(b.forma) ? b.forma : atual.forma ?? 'pix') : null,
      pago_em: status === 'pago' ? (atual.pago_em ?? new Date().toISOString()) : null,
      salao_id: b.salao_id ? v.inteiro(b.salao_id, 'o salão', { min: 1 }) : (b.salao_id === null ? null : atual.salao_id ?? null),
      observacao: v.texto(b.observacao ?? atual.observacao, 'a observação', { max: 300, obrigatorio: false }),
    };
  }
  const buscar = (id) => master.prepare('SELECT * FROM lancamentos WHERE id = ?').get(Number(id)) ?? (() => { throw naoEncontrado('Lançamento'); })();

  r.get('/master/financeiro', (req, res) => {
    const mes = /^\d{4}-\d{2}$/.test(String(req.query.mes)) ? String(req.query.mes) : local().data.slice(0, 7);
    const lancamentos = master.prepare(`SELECT l.*, s.nome AS salao_nome FROM lancamentos l LEFT JOIN saloes s ON s.id = l.salao_id
      WHERE substr(l.data, 1, 7) = ? ORDER BY l.data, l.id`).all(mes);
    const mensalidades = master.prepare(`SELECT f.id, f.descricao, f.valor_centavos, f.vencimento, f.status, f.forma, f.pago_em, s.nome AS salao_nome
      FROM faturas f JOIN saloes s ON s.id = f.salao_id
      WHERE (f.status = 'paga' AND substr(f.pago_em, 1, 7) = ?) OR (f.status = 'pendente' AND substr(f.vencimento, 1, 7) = ?) ORDER BY f.vencimento`).all(mes, mes);
    const soma = (l, f) => l.filter(f).reduce((t, x) => t + x.valor_centavos, 0);
    const recebidoMens = soma(mensalidades, (f) => f.status === 'paga');
    const recebidoOutras = soma(lancamentos, (l) => l.tipo === 'receita' && l.status === 'pago');
    const pago = soma(lancamentos, (l) => l.tipo === 'despesa' && l.status === 'pago');
    const porCategoria = {};
    for (const l of lancamentos.filter((x) => x.tipo === 'despesa')) porCategoria[l.categoria] = (porCategoria[l.categoria] ?? 0) + l.valor_centavos;
    res.json({
      mes, categorias: CATEGORIAS,
      resumo: {
        recebido_centavos: recebidoMens + recebidoOutras, recebido_mensalidades_centavos: recebidoMens, recebido_outras_centavos: recebidoOutras,
        pago_centavos: pago, saldo_centavos: recebidoMens + recebidoOutras - pago,
        a_receber_centavos: soma(mensalidades, (f) => f.status === 'pendente') + soma(lancamentos, (l) => l.tipo === 'receita' && l.status === 'pendente'),
        a_pagar_centavos: soma(lancamentos, (l) => l.tipo === 'despesa' && l.status === 'pendente'),
        despesas_por_categoria: Object.entries(porCategoria).sort((a, b) => b[1] - a[1]).map(([categoria, valor_centavos]) => ({ categoria, valor_centavos })),
      },
      lancamentos, mensalidades,
    });
  });

  r.post('/master/financeiro', (req, res) => {
    const d = dados(req.body ?? {});
    const id = Number(master.prepare(`INSERT INTO lancamentos (tipo, descricao, categoria, valor_centavos, data, status, forma, pago_em, salao_id, observacao, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.tipo, d.descricao, d.categoria, d.valor_centavos, d.data, d.status, d.forma, d.pago_em, d.salao_id, d.observacao,
      req.master.id, new Date().toISOString()).lastInsertRowid);
    auditarMaster(master, req.master.id, `financeiro.${d.tipo}`, { id, valor: d.valor_centavos });
    res.status(201).json(buscar(id));
  });

  r.put('/master/financeiro/:id', (req, res) => {
    const atual = buscar(req.params.id);
    const d = dados(req.body ?? {}, atual);
    master.prepare(`UPDATE lancamentos SET tipo = ?, descricao = ?, categoria = ?, valor_centavos = ?, data = ?, status = ?, forma = ?, pago_em = ?, salao_id = ?, observacao = ?
      WHERE id = ?`).run(d.tipo, d.descricao, d.categoria, d.valor_centavos, d.data, d.status, d.forma, d.pago_em, d.salao_id, d.observacao, atual.id);
    res.json(buscar(atual.id));
  });

  r.post('/master/financeiro/:id/pagar', (req, res) => {
    const l = buscar(req.params.id);
    master.prepare("UPDATE lancamentos SET status = 'pago', forma = ?, pago_em = ? WHERE id = ?")
      .run(FORMAS.includes(req.body?.forma) ? req.body.forma : 'pix', new Date().toISOString(), l.id);
    res.json(buscar(l.id));
  });

  r.post('/master/financeiro/:id/reabrir', (req, res) => {
    const l = buscar(req.params.id);
    master.prepare("UPDATE lancamentos SET status = 'pendente', forma = NULL, pago_em = NULL WHERE id = ?").run(l.id);
    res.json(buscar(l.id));
  });

  r.delete('/master/financeiro/:id', (req, res) => {
    const l = buscar(req.params.id);
    master.prepare('DELETE FROM lancamentos WHERE id = ?').run(l.id);
    auditarMaster(master, req.master.id, 'financeiro.excluir', { id: l.id, descricao: l.descricao, valor: l.valor_centavos });
    res.json({ ok: true });
  });

  return r;
};
