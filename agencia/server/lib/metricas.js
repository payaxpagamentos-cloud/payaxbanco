'use strict';

const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const v = require('./validacao');

const CAMPOS = ['impressoes', 'alcance', 'cliques', 'conversoes'];

/** Normaliza uma linha de métricas vinda da tela, do CSV ou da API. */
function linha(l, n = null) {
  const onde = n === null ? '' : ` (linha ${n})`;
  try {
    let data = String(l.data ?? '').trim();
    const br = data.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (br) data = `${br[3]}-${br[2]}-${br[1]}`;
    const out = { data: v.data(data, 'a data') };
    for (const c of CAMPOS) out[c] = l[c] === undefined || l[c] === '' ? 0 : v.inteiro(l[c], c, { max: 10_000_000_000 });
    out.gasto_centavos = l.gasto_centavos !== undefined ? v.inteiro(l.gasto_centavos, 'o gasto') : l.gasto === undefined || l.gasto === '' ? 0 : v.centavos(l.gasto, 'o gasto');
    out.receita_centavos = l.receita_centavos !== undefined ? v.inteiro(l.receita_centavos, 'a receita') : l.receita === undefined || l.receita === '' ? 0 : v.centavos(l.receita, 'a receita');
    if (out.cliques > out.impressoes && out.impressoes > 0) throw new ErroNegocio('Cliques maiores que impressões.', 422);
    return out;
  } catch (err) {
    if (err instanceof ErroNegocio) throw new ErroNegocio(`${err.message}${onde}`, err.status);
    throw err;
  }
}

/** Grava (ou substitui) as métricas do dia de cada campanha. Retorna quantas linhas foram gravadas. */
function gravar(db, itens, origem) {
  const up = db.prepare(`INSERT INTO metricas (campanha_id, data, impressoes, alcance, cliques, conversoes, gasto_centavos, receita_centavos, origem, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (campanha_id, data) DO UPDATE SET impressoes = excluded.impressoes, alcance = excluded.alcance, cliques = excluded.cliques,
      conversoes = excluded.conversoes, gasto_centavos = excluded.gasto_centavos, receita_centavos = excluded.receita_centavos,
      origem = excluded.origem, atualizado_em = excluded.atualizado_em`);
  return transacao(db, () => {
    const t = agora();
    for (const i of itens) up.run(i.campanha_id, i.data, i.impressoes, i.alcance, i.cliques, i.conversoes, i.gasto_centavos, i.receita_centavos, origem, t);
    return itens.length;
  });
}

const CABECALHOS = {
  campanha: ['campanha', 'campaign', 'id_externo', 'campaign_id', 'campanha_id'],
  data: ['data', 'date', 'dia', 'day'],
  impressoes: ['impressoes', 'impressões', 'impressions'],
  alcance: ['alcance', 'reach'],
  cliques: ['cliques', 'clicks', 'link_clicks'],
  conversoes: ['conversoes', 'conversões', 'conversions', 'compras', 'purchases', 'vendas'],
  gasto: ['gasto', 'spend', 'cost', 'custo', 'valor_gasto'],
  receita: ['receita', 'revenue', 'valor_conversao', 'conversion_value', 'comissao', 'comissão'],
};

/**
 * CSV "campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita" (com ou sem cabeçalho).
 * campanha = id na plataforma (id_externo), nome da campanha ou "#<id>". Datas AAAA-MM-DD ou DD/MM/AAAA.
 */
function lerCsv(db, clienteId, csv) {
  const linhas = String(csv ?? '').replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) throw new ErroNegocio('O arquivo está vazio.', 422);
  if (linhas.length > 20_001) throw new ErroNegocio('Arquivo grande demais (máximo de 20.000 linhas).', 413);
  const sep = linhas[0].includes(';') ? ';' : linhas[0].includes('\t') ? '\t' : ',';
  const quebrar = (l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
  let ordem = ['campanha', 'data', 'impressoes', 'alcance', 'cliques', 'conversoes', 'gasto', 'receita'];
  const primeira = quebrar(linhas[0]).map((c) => c.toLowerCase());
  let inicio = 0;
  if (primeira.some((c) => CABECALHOS.data.includes(c))) {
    ordem = primeira.map((c) => Object.keys(CABECALHOS).find((k) => CABECALHOS[k].includes(c)) ?? null);
    if (!ordem.includes('campanha') || !ordem.includes('data')) throw new ErroNegocio('O cabeçalho precisa das colunas "campanha" e "data".', 422);
    inicio = 1;
  }
  const campanhas = db.prepare('SELECT id, nome, id_externo FROM campanhas WHERE cliente_id = ?').all(clienteId);
  const achar = (ref) => {
    const r = String(ref ?? '').trim();
    if (/^#\d+$/.test(r)) return campanhas.find((c) => c.id === Number(r.slice(1)));
    return campanhas.find((c) => c.id_externo && c.id_externo === r) ?? campanhas.find((c) => c.nome.toLowerCase() === r.toLowerCase());
  };
  const itens = [];
  const erros = [];
  for (let i = inicio; i < linhas.length; i++) {
    const cols = quebrar(linhas[i]);
    const obj = {};
    ordem.forEach((k, j) => { if (k) obj[k] = cols[j]; });
    const camp = achar(obj.campanha);
    if (!camp) { erros.push(`Linha ${i + 1}: campanha "${obj.campanha ?? ''}" não encontrada.`); continue; }
    try {
      itens.push({ campanha_id: camp.id, ...linha(obj, i + 1) });
    } catch (err) {
      if (!(err instanceof ErroNegocio)) throw err;
      erros.push(err.message);
    }
  }
  return { itens, erros };
}

module.exports = { linha, gravar, lerCsv };
