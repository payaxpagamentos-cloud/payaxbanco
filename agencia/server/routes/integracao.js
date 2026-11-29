'use strict';

const crypto = require('node:crypto');
const { Router } = require('express');
const config = require('../config');
const { ErroNegocio } = require('../lib/erros');
const { resumo } = require('../lib/painel');
const metricas = require('../lib/metricas');

/**
 * API de integração (cabeçalho X-Api-Key = AGENCIA_API_KEY): para os agentes da agência enviarem as métricas
 * puxadas do Supermetrics / AdWhispr e lerem os saldos. Não mexe em dinheiro.
 */
module.exports = (db) => {
  const r = Router();

  r.use((req, _res, next) => {
    if (!config.apiKey) return next(new ErroNegocio('Integração desligada (defina AGENCIA_API_KEY).', 404));
    const a = Buffer.from(String(req.get('x-api-key') ?? ''));
    const b = Buffer.from(config.apiKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next(new ErroNegocio('Chave de API inválida.', 401));
    next();
  });

  const cliente = (slug) => {
    const c = db.prepare('SELECT * FROM clientes WHERE slug = ?').get(String(slug ?? ''));
    if (!c) throw new ErroNegocio('Cliente não encontrado.', 404);
    return c;
  };

  r.get('/clientes/:slug/resumo', (req, res) => res.json(resumo(db, cliente(req.params.slug), req.query.de || null, req.query.ate || null)));

  /** { linhas: [{ campanha: "<id_externo | nome | #id>", data, impressoes, alcance, cliques, conversoes, gasto, receita }] } */
  r.post('/clientes/:slug/metricas', (req, res) => {
    const c = cliente(req.params.slug);
    const linhas = Array.isArray(req.body?.linhas) ? req.body.linhas : null;
    if (!linhas?.length) throw new ErroNegocio('Envie "linhas".', 422);
    if (linhas.length > 20_000) throw new ErroNegocio('Envie até 20.000 linhas por vez.', 413);
    const cab = 'campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita';
    const csv = [cab, ...linhas.map((l) => [l.campanha, l.data, l.impressoes, l.alcance, l.cliques, l.conversoes, l.gasto, l.receita].map((x) => String(x ?? '').replace(/;/g, ' ')).join(';'))].join('\n');
    const { itens, erros } = metricas.lerCsv(db, c.id, csv);
    if (erros.length) throw new ErroNegocio(`Nada foi gravado: ${erros.length} linha(s) com problema.`, 422, { erros: erros.slice(0, 50) });
    res.json({ gravadas: metricas.gravar(db, itens, 'integracao') });
  });

  return r;
};
