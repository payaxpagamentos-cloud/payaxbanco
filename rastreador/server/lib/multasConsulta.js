'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

/**
 * Consulta de multas e apontamentos (DETRAN/SENATRAN) por um serviço contratado. Funciona de dois jeitos:
 *  - automático: a manutenção consulta cada veículo ativo uma vez por dia e cadastra as multas novas na central;
 *  - na hora ("Consultar multas"): uma placa (com ou sem RENAVAM) devolve as multas e os apontamentos (débitos de IPVA e
 *    licenciamento, restrições, roubo/furto, recall…), e as multas de veículos da empresa já entram na central.
 * Ligar: RASTREADOR_MULTAS_URL e RASTREADOR_MULTAS_CHAVE no .env do servidor. Formato do adaptador (a tradução da resposta do
 * serviço contratado fica em `traduzir` / `traduzirApontamento`):
 *   Pedido:   POST {URL}  { placa, renavam, uf }   (uf = RASTREADOR_MULTAS_UF, padrão SP; cabeçalho Authorization: Bearer {CHAVE})
 *   Resposta: { multas: [{ auto_infracao, orgao, codigo, descricao, gravidade, pontos, valor, data_hora, local, municipio, prazo_indicacao, vencimento }],
 *               apontamentos: [{ tipo, descricao, valor, situacao }] }
 */
const { agora, transacao } = require('../db');
const creditos = require('./creditos');
const { ErroNegocio } = require('./erros');
const multas = require('./multas');
const { avisar } = require('./notificacoes');

// Fornecedor: "apibrasil" (API Brasil · Débitos V4) ou "generico" (o formato do adaptador abaixo, com RASTREADOR_MULTAS_URL).
const FORNECEDOR = () => (process.env.RASTREADOR_MULTAS_FORNECEDOR || (process.env.RASTREADOR_MULTAS_URL ? 'generico' : 'apibrasil')).toLowerCase();
const URL_SERVICO = () => process.env.RASTREADOR_MULTAS_URL || (FORNECEDOR() === 'apibrasil' ? 'https://gateway.apibrasil.io/api/v2/consulta/veiculos/credits' : '');
const CHAVE = () => process.env.RASTREADOR_MULTAS_CHAVE || '';
// Homologação da API Brasil: responde com dados de exemplo e não cobra (para testar a ligação).
const HOMOLOG = () => process.env.RASTREADOR_MULTAS_HOMOLOG === '1';
// API Brasil: versão assíncrona (recomendada por eles; evita o 504 quando o DETRAN demora). RASTREADOR_MULTAS_MODO=sync volta à síncrona.
const ASSINCRONA = () => FORNECEDOR() === 'apibrasil' && (process.env.RASTREADOR_MULTAS_MODO || 'async') !== 'sync';
const URL_ASYNC = () => process.env.RASTREADOR_MULTAS_URL_ASYNC || 'https://gateway.apibrasil.io/api/v2/consulta/vehicles/credits';
const espera = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const configurado = () => Boolean(URL_SERVICO() && CHAVE());
const POR_RODADA = 10; // veículos por minuto (o serviço cobra por consulta e tem limite de pedidos)
// Estado do DETRAN consultado (os veículos da operação são de SP).
const UF = () => (process.env.RASTREADOR_MULTAS_UF || 'SP').toUpperCase();
const reaisParaCentavos = (x) => (x === undefined || x === null || x === '' ? null : Math.round(Number(String(x).replace(/\./g, '').replace(',', '.')) * 100));

function traduzir(x) {
  const valor = x.valor_centavos ?? reaisParaCentavos(typeof x.valor === 'number' ? String(x.valor).replace('.', ',') : x.valor);
  const grav = x.gravidade ? String(x.gravidade).normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase() : null;
  return {
    auto_infracao: x.auto_infracao ?? x.auto ?? x.ait ?? null, orgao: x.orgao ?? x.orgao_autuador ?? null, infracao_codigo: x.codigo ?? x.infracao_codigo ?? null,
    descricao: x.descricao ?? x.infracao ?? 'Infração de trânsito', gravidade: ['leve', 'media', 'grave', 'gravissima'].includes(grav) ? grav : null,
    pontos: x.pontos ?? null, valor_centavos: Number.isFinite(valor) ? valor : null, ocorrida_em: x.data_hora ?? x.ocorrida_em, local_texto: x.local ?? null,
    municipio: x.municipio ?? null, prazo_indicacao: x.prazo_indicacao ?? null, vencimento: x.vencimento ?? null,
  };
}
const traduzirApontamento = (x) => {
  const valor = x.valor_centavos ?? reaisParaCentavos(typeof x.valor === 'number' ? String(x.valor).replace('.', ',') : x.valor);
  return { tipo: String(x.tipo ?? 'apontamento'), descricao: String(x.descricao ?? x.tipo ?? ''), valor_centavos: Number.isFinite(valor) ? valor : null, situacao: x.situacao ?? null };
};

/**
 * API Brasil (Débitos V4, tipo "debitos-v4"): data.debitosMultas.ocorrencia[] com dataHoraMulta, dataVencimento, descricao, fonte,
 * identificador, local, uf, valor; e totais de IPVA, licenciamento, DPVAT, outros e as restrições. O erro vem com HTTP 200 e error=true.
 */
function traduzirApiBrasil(j) {
  if (j?.error) throw new ErroNegocio(`API Brasil: ${j.message || 'a consulta falhou'}.`, 502);
  const d = j?.data ?? {};
  // A lista das multas costuma vir em debitosMultas.ocorrencia; se vier com outro nome, procura qualquer lista de multas na resposta.
  const blocoMultas = d.debitosMultas && typeof d.debitosMultas === 'object' ? d.debitosMultas : {};
  const listaMultas = [blocoMultas.ocorrencia, blocoMultas.ocorrencias, ...Object.values(blocoMultas)].find((x) => Array.isArray(x) && x.length) ?? [];
  // "2026-09-23 10:45" → com hora; "2026-09-23" (sem hora) → meio-dia de Brasília, marcado como sem_hora (a tela mostra só a data).
  // Com fuso (ex.: "2026-09-23T03:00:00.000Z") vale o instante informado; sem fuso, é hora de Brasília.
  const comFuso = (t) => /(Z|[+-]\d{2}:?\d{2})$/i.test(t);
  const hora = (x) => {
    const t = String(x ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return `${t}T12:00:00-03:00`;
    if (comFuso(t) && Number.isFinite(Date.parse(t))) {
      const d = new Date(t);
      // Meia-noite de Brasília = o DETRAN só informou o dia: grava ao meio-dia (a tela mostra só a data).
      return d.getUTCHours() === 3 && d.getUTCMinutes() === 0 ? `${new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10)}T12:00:00-03:00` : d.toISOString();
    }
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?/.exec(t);
    return m ? `${m[1]}T${m[2]}${m[3] ?? ':00'}-03:00` : null;
  };
  const semHora = (x) => {
    const t = String(x ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return true;
    if (comFuso(t) && Number.isFinite(Date.parse(t))) { const d = new Date(t); return d.getUTCHours() === 3 && d.getUTCMinutes() === 0; }
    return /^\d{4}-\d{2}-\d{2}[ T]00:00(:00)?$/.test(t);
  };
  // "Multa - 7RA1502937 - TRANSITAR ..." → "TRANSITAR ..." (o número já vai no auto de infração).
  const limparDescricao = (d, id) => String(d ?? '').replace(new RegExp(`^\\s*multa\\s*-\\s*${String(id ?? '').replace(/[^\w]/g, '')}\\s*-\\s*`, 'i'), '').replace(/^\s*multa\s*-\s*/i, '').trim();
  const multas = listaMultas.map((m) => ({
    auto_infracao: m.identificador ?? null, orgao: m.fonte ?? null, infracao_codigo: null, descricao: limparDescricao(m.descricao, m.identificador) || 'Infração de trânsito', gravidade: null, pontos: null, sem_hora: semHora(m.dataHoraMulta),
    linha_digitavel: m.linhaDigitavel && m.linhaDigitavel !== 'null' ? String(m.linhaDigitavel) : null,
    valor_centavos: centavosDe(m.valor), ocorrida_em: hora(m.dataHoraMulta), local_texto: m.local ?? null,
    municipio: m.uf ? `(${m.uf})` : null, prazo_indicacao: null, vencimento: m.dataVencimento ?? null,
  }));
  // Sem a lista no formato esperado: lê qualquer lista de infrações nos blocos de multas (Renainf, prefeitura, DETRAN)
  if (!multas.length) {
    const blocos = Object.fromEntries(Object.entries(d).filter(([k]) => /multa|infra|renainf|autua/i.test(k)));
    if (Object.keys(blocos).length) multas.push(...lerRenainf({ data: blocos }).multas);
  }
  const apontamentos = [];
  const num = (x) => centavosDe(x);
  const total = (blk, tipo, rot) => {
    if (!blk || typeof blk !== 'object') return;
    const v = num(blk.totalDebito ?? blk.valorTotal ?? blk.total ?? blk.valor) ?? 0;
    const itens = [blk.ocorrencia, blk.ocorrencias, ...Object.values(blk)].find((x) => Array.isArray(x) && x.length) ?? [];
    if (itens.length) {
      for (const it of itens) {
        const desc = it.descricao ?? (it.exercicio ? `${rot.replace(/ em aberto$/, '')} ${it.exercicio}` : rot);
        apontamentos.push({ tipo, descricao: String(desc), valor_centavos: num(it.valor ?? it.valorTotal ?? it.total), situacao: it.situacao ?? 'em aberto' });
      }
    } else if (v > 0) apontamentos.push({ tipo, descricao: rot, valor_centavos: v, situacao: 'em aberto' });
  };
  // Multas só com o total (sem a lista): entra o total, para o relatório não sair zerado
  if (!multas.length) {
    const v = num(blocoMultas.totalDebito ?? blocoMultas.valorTotal ?? blocoMultas.total);
    const qtd = Number(blocoMultas.quantidade ?? blocoMultas.qtdOcorrencias ?? blocoMultas.quantidadeOcorrencias ?? NaN);
    if ((v ?? 0) > 0) apontamentos.push({ tipo: 'multas', descricao: 'Multas', valor_centavos: v, situacao: 'em aberto', quantidade: Number.isFinite(qtd) && qtd > 0 ? qtd : null });
  }
  total(d.debitosIPVA, 'ipva', 'IPVA em aberto');
  total(d.debitosLicenciamento, 'licenciamento', 'Licenciamento em aberto');
  total(d.debitosDPVAT, 'dpvat', 'DPVAT em aberto');
  total(d.outrosDebitos, 'outros', 'Outros débitos');
  const restr = d.restricoes;
  if (Array.isArray(restr)) for (const r of restr) apontamentos.push({ tipo: 'restricao', descricao: typeof r === 'string' ? r : (r.descricao ?? r.tipo ?? JSON.stringify(r)), valor_centavos: null, situacao: r.situacao ?? 'ativa' });
  else if (restr && typeof restr === 'object') for (const [k, val] of Object.entries(restr)) if (val && val !== 'NADA CONSTA') apontamentos.push({ tipo: 'restricao', descricao: `${k}: ${typeof val === 'string' ? val : JSON.stringify(val)}`, valor_centavos: null, situacao: 'ativa' });
  // PDF da consulta (quando a API Brasil gera): link https direto, aberto numa aba nova.
  const pdf = typeof d.pdf === 'string' && /^https:\/\//i.test(d.pdf) ? d.pdf : null;
  return { multas, apontamentos, pdf, custo: j.valor_consulta ?? null, homolog: Boolean(j.homolog),
    estrutura: { chaves: Object.keys(j ?? {}), chaves_data: Object.keys(d) }, bruto: brutoGuardavel(d) };
}
/** A resposta original fica guardada com a consulta (para conferir quando algo não aparecer), se não for grande demais. */
const brutoGuardavel = (d) => (JSON.stringify(d ?? {}).length < 60_000 ? d : undefined);

/** Pergunta ao serviço contratado, tentando de novo (até 2 vezes) quando a fonte (DETRAN) está fora do ar ou demora (502/503/504). */
async function perguntar(placa, renavam, { tentativas = 3, espera: pausa = Number(process.env.RASTREADOR_MULTAS_ESPERA_MS) || 15_000, urlRetorno, tipo } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await perguntarUmaVez(placa, renavam, { urlRetorno, tipo });
    } catch (err) {
      if (!err.instavel || i >= tentativas) throw err;
      await espera(pausa);
    }
  }
}

/**
 * Consulta rápida: API Brasil "Multas (Renainf)" (tipo "renainf", R$ 3,45): só as multas do Renainf (sem IPVA/licenciamento).
 * O formato da resposta não está na documentação: a leitura procura a lista de infrações em qualquer lugar da resposta.
 */
function lerRenainf(j) {
  if (j?.error) throw new ErroNegocio(`API Brasil: ${j.message || 'a consulta falhou'}.`, 502);
  const achar = (o, prof = 0) => {
    if (!o || typeof o !== 'object' || prof > 6) return null;
    if (Array.isArray(o)) return o.length && o.every((x) => x && typeof x === 'object' && !Array.isArray(x)) && o.some((x) => Object.keys(x).some((k) => /infra|descri|auto|ait|valor/i.test(k))) ? o : null;
    for (const v of Object.values(o)) { const a = achar(v, prof + 1); if (a) return a; }
    return null;
  };
  const lista = achar(j?.data ?? j) ?? [];
  const campo = (x, re) => { const k = Object.keys(x).find((c) => re.test(c)); return k ? x[k] : null; };
  const reais = (v) => { if (v === null || v === undefined || v === '') return null; const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) : null; };
  const quando = (v) => { const t = String(v ?? '').trim(); const br = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}:\d{2}))?/.exec(t); if (br) return { em: `${br[3]}-${br[2]}-${br[1]}T${br[4] ?? '12:00'}:00-03:00`, sem: !br[4] }; const iso = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(t); return iso ? { em: `${iso[1]}T${iso[2] ?? '12:00'}:00-03:00`, sem: !iso[2] } : { em: null, sem: false }; };
  const multas = lista.map((x) => {
    const q = quando(campo(x, /^data.?hora|datahora|data.?infra|^data$|data_?ocorr/i));
    return { auto_infracao: campo(x, /auto|ait|identificador|^numero/i), orgao: campo(x, /orgao|autuador|fonte/i), infracao_codigo: campo(x, /^cod/i),
      descricao: String(campo(x, /descri|infra(cao|ção)?$/i) ?? 'Infração de trânsito'), gravidade: null, pontos: null, valor_centavos: reais(campo(x, /valor/i)),
      ocorrida_em: q.em, sem_hora: q.sem, local_texto: campo(x, /local|endere/i), municipio: campo(x, /munic/i), prazo_indicacao: null, vencimento: null };
  });
  return { multas, apontamentos: [], pdf: null, custo: j?.valor_consulta ?? null, homolog: Boolean(j?.homolog),
    estrutura: { chaves: Object.keys(j ?? {}), chaves_data: j?.data && typeof j.data === 'object' ? Object.keys(j.data) : null, campos_item: lista[0] ? Object.keys(lista[0]) : null } };
}

/** Consulta simples: API Brasil "Débitos Resumidos" (tipo "consulta-debitos", R$ 3,78): por tipo de débito, se tem, quantos e o valor (sem a lista). */
const NOMES_DEBITO = { ipva: 'IPVA', licenciamento: 'Licenciamento', dpvat: 'DPVAT (seguro obrigatório)', multas: 'Multas', multa: 'Multas', infracoes: 'Multas',
  renainf: 'Multas (Renainf)', restricoes: 'Restrições', restricao: 'Restrições', taxas: 'Taxas', taxa: 'Taxas', divida_ativa: 'Dívida ativa', debitos: 'Débitos (total)' };
/** "1.234,56", "1234.56", 1234.56 → centavos; o que não for número → null. */
function centavosDe(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const t = String(v ?? '').replace(/R\$|\s/g, '');
  if (!/^-?[\d.,]+$/.test(t)) return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
const simNao = (v) => (typeof v === 'boolean' ? v : typeof v === 'number' ? v > 0 : /^(s|sim|true|1|y|yes)$/i.test(String(v ?? '').trim()) ? true : /^(n|nao|não|false|0|no)$/i.test(String(v ?? '').trim()) ? false : null);
function lerResumida(j) {
  if (j?.error) throw new ErroNegocio(`API Brasil: ${j.message || 'a consulta falhou'}.`, 502);
  const d = j?.data && typeof j.data === 'object' ? j.data : {};
  const apontamentos = [];
  const visitar = (o, caminho, prof) => {
    if (!o || typeof o !== 'object' || Array.isArray(o) || prof > 4) return;
    const chave = caminho.at(-1) ?? 'debitos';
    const cat = String(chave).toLowerCase();
    const escalares = Object.entries(o).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object');
    const listas = Object.entries(o).filter(([, v]) => Array.isArray(v) && v.some((x) => x && typeof x === 'object'));
    const temValorChave = escalares.some(([k]) => /valor/i.test(k));
    let possui = null; let valor = null; let qtd = null; const anos = []; let texto = null;
    for (const [k, v] of escalares) {
      if (/possui|tem_?deb|existe|pendent/i.test(k)) possui = simNao(v);
      else if (/quant|qtd|qtde|numero_de|^n_|_n$|count/i.test(k)) qtd = Number(String(v).replace(/\D/g, '')) || 0;
      else if (/exerc|^ano/i.test(k)) anos.push(String(v));
      else if (/valor|total|saldo|montante/i.test(k)) {
        // "total: 2" numa categoria de multas (ou ao lado de um campo de valor) é a quantidade, não dinheiro
        if (/^total$/i.test(k) && Number.isInteger(Number(v)) && !/[.,]/.test(String(v)) && (temValorChave || /multa|infra|renainf/.test(cat))) qtd = Number(v);
        else { const c = centavosDe(v); if (c !== null) valor = Math.max(valor ?? 0, c); }
      } else if (/descri|mensagem|observ|status|situa/i.test(k) && typeof v === 'string') texto = v;
    }
    // Lista de itens dentro do tipo (ex.: IPVA por exercício): conta, soma e pega os anos
    for (const [, lista] of listas) {
      const itens = lista.filter((x) => x && typeof x === 'object');
      if (qtd === null) qtd = itens.length;
      const soma = itens.reduce((s, x) => s + (centavosDe(x.valor ?? x.valor_total ?? x.total) ?? 0), 0);
      if (valor === null && soma) valor = soma;
      for (const x of itens) { const a = x.exercicio ?? x.ano; if (a && !anos.includes(String(a))) anos.push(String(a)); }
    }
    if (possui !== null || valor !== null || qtd !== null) {
      const aberto = possui === true || (valor ?? 0) > 0 || (qtd ?? 0) > 0;
      const nome = NOMES_DEBITO[cat] ?? (prof === 0 ? 'Débitos (total)' : cat.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase()));
      apontamentos.push({ tipo: prof === 0 ? 'total' : cat, descricao: `${nome}${anos.length ? ` ${anos.join(', ')}` : ''}`, valor_centavos: valor,
        situacao: aberto ? 'em aberto' : 'nada consta', quantidade: qtd ?? (aberto ? (valor ? 1 : null) : 0), detalhe: texto });
    }
    for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && !Array.isArray(v)) visitar(v, [...caminho, k], prof + 1);
  };
  visitar(d, [], 0);
  // A raiz e o grupo "debitos" só servem de total quando não há os tipos separados
  const tipos = apontamentos.filter((x) => !/^(total|totais|debitos|resumo|geral)$/.test(x.tipo));
  const lista = tipos.length ? tipos : apontamentos;
  return { multas: [], apontamentos: lista, pdf: null, custo: j?.valor_consulta ?? null, homolog: Boolean(j?.homolog), resumida: true,
    estrutura: { chaves: Object.keys(j ?? {}), chaves_data: Object.keys(d) },
    // a resposta original (só os dados do débito) fica guardada para conferência
    bruto: brutoGuardavel(d) };
}

async function perguntarUmaVez(placa, renavam, opcoes = {}) {
  if (opcoes.tipo === 'resumida' && FORNECEDOR() === 'apibrasil') {
    if (!configurado()) throw new ErroNegocio('A consulta de multas ainda não foi ligada: falta contratar o serviço de consulta (DETRAN/SENATRAN).', 422);
    return lerResumida(await postarApiBrasil('https://gateway.apibrasil.io/api/v2/consulta/veiculos/credits', { tipo: 'consulta-debitos', placa, homolog: HOMOLOG() }, 120_000));
  }
  if (opcoes.tipo === 'renainf' && FORNECEDOR() === 'apibrasil') {
    if (!configurado()) throw new ErroNegocio('A consulta de multas ainda não foi ligada: falta contratar o serviço de consulta (DETRAN/SENATRAN).', 422);
    return lerRenainf(await postarApiBrasil('https://gateway.apibrasil.io/api/v2/consulta/veiculos/credits', { tipo: 'renainf', placa, homolog: HOMOLOG() }, 120_000));
  }
  if (ASSINCRONA()) return perguntarAssincrona(placa, opcoes);
  if (!configurado()) throw new ErroNegocio('A consulta de multas ainda não foi ligada: falta contratar o serviço de consulta (DETRAN/SENATRAN).', 422);
  let r;
  try {
    r = await fetch(URL_SERVICO(), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CHAVE()}` },
      body: JSON.stringify(FORNECEDOR() === 'apibrasil' ? { tipo: 'debitos-v4', placa, homolog: HOMOLOG() } : { placa, renavam: renavam || undefined, uf: UF() }),
      // A API Brasil busca no DETRAN, na prefeitura e no Renainf na hora: pode passar de 1 minuto (a tela espera em segundo plano).
      signal: AbortSignal.timeout(180_000),
    });
  } catch (err) {
    throw new ErroNegocio(`O serviço de consulta de multas não respondeu (${err.name === 'TimeoutError' ? 'demorou demais' : 'sem conexão'}). Tente de novo.`, 502);
  }
  if (r.status === 402) throw new ErroNegocio('Sem saldo no serviço de consulta de multas: recarregue a conta (API Brasil → Recarregar).', 402);
  if (r.status === 401 || r.status === 403) throw new ErroNegocio('A chave do serviço de consulta de multas foi recusada: confira o token no .env do servidor.', 502);
  if ([502, 503, 504].includes(r.status)) {
    const e = new ErroNegocio('O DETRAN não respondeu agora (instabilidade na fonte). O sistema tentou 3 vezes; tente de novo em alguns minutos.', 502);
    e.instavel = true;
    throw e;
  }
  if (!r.ok) throw new ErroNegocio(`O serviço de consulta de multas recusou o pedido (${r.status}).`, 502);
  const j = await r.json().catch(() => ({}));
  if (FORNECEDOR() === 'apibrasil') return traduzirApiBrasil(j);
  return { multas: (j.multas ?? []).map(traduzir), apontamentos: (j.apontamentos ?? []).map(traduzirApontamento) };
}

/** Chamada à API Brasil com o tratamento dos erros comuns (saldo, chave, fonte fora do ar). */
async function postarApiBrasil(url, corpo, tempo = 60_000) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CHAVE()}` }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(tempo) });
  } catch (err) {
    const e = new ErroNegocio(`O serviço de consulta de multas não respondeu (${err.name === 'TimeoutError' ? 'demorou demais' : 'sem conexão'}).`, 502);
    e.instavel = true;
    throw e;
  }
  if (r.status === 402) throw new ErroNegocio('Sem saldo no serviço de consulta de multas: recarregue a conta (API Brasil → Recarregar).', 402);
  if (r.status === 401 || r.status === 403) throw new ErroNegocio('A chave do serviço de consulta de multas foi recusada: confira o token no .env do servidor.', 502);
  if ([502, 503, 504].includes(r.status)) {
    const e = new ErroNegocio('O DETRAN não respondeu agora (instabilidade na fonte). O sistema tentou 3 vezes; tente de novo em alguns minutos.', 502);
    e.instavel = true;
    throw e;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.error === true) throw new ErroNegocio(`API Brasil: ${j?.message || `pedido recusado (${r.status})`}.`, 502);
  return j;
}

/**
 * API Brasil assíncrona (tipo "debitos-v4-async"): o pedido devolve um job-id; o resultado é buscado de graça com "consulta-chave"
 * até ficar pronto (a cobrança de R$ 8 só acontece quando a consulta conclui). O aviso por webhook não é necessário: a URL de
 * retorno aponta para este servidor, que só confirma o recebimento (o resultado vem sempre da busca autenticada pelo job-id).
 */
async function perguntarAssincrona(placa, { urlRetorno } = {}) {
  if (!configurado()) throw new ErroNegocio('A consulta de multas ainda não foi ligada: falta contratar o serviço de consulta (DETRAN/SENATRAN).', 422);
  const homolog = HOMOLOG();
  const ini = await postarApiBrasil(URL_ASYNC(), { tipo: 'debitos-v4-async', placa, webhook_url: urlRetorno || 'https://127.0.0.1/sem-retorno', homolog });
  const job = ini?.data?.['job-id'] ?? ini?.['job-id'];
  if (!job) throw new ErroNegocio(`API Brasil: ${ini?.data?.msg || ini?.message || 'a consulta não foi aceita'}.`, 502);
  const intervalo = Number(process.env.RASTREADOR_MULTAS_INTERVALO_MS) || 2000; // a busca do resultado é gratuita: confere de 2 em 2 s
  const limite = Date.now() + (Number(process.env.RASTREADOR_MULTAS_LIMITE_MS) || 5 * 60_000);
  let ultima = null;
  while (Date.now() < limite) {
    await espera(intervalo);
    let j;
    try { j = await postarApiBrasil(URL_ASYNC(), { tipo: 'consulta-chave', 'job-id': job, homolog }, 30_000); } catch (err) { if (err.instavel) continue; throw err; }
    // Formatos aceitos: data.{job_status|status, payload} (documentado), ou o mesmo no topo, ou data.data / resultado.
    const d = j?.data?.payload || j?.data?.job_status || j?.data?.status ? j.data : (j?.payload || j?.job_status || j?.status ? j : (j?.data?.data ?? j?.data ?? {}));
    const st = String(d.job_status ?? d.status ?? '').toLowerCase();
    ultima = { status: st || null, chaves: Object.keys(j ?? {}), chaves_data: j?.data && typeof j.data === 'object' ? Object.keys(j.data) : null, msg: d.msg ?? j?.message ?? null };
    if (['completed', 'concluido', 'concluída', 'concluida', 'done', 'success', 'finished'].includes(st) || d.payload || d.resultado || d.dadosDoVeiculo) {
      if (d.dadosDoVeiculo) return traduzirApiBrasil({ error: false, homolog, data: d });
      const p = d.payload ?? d.resultado ?? {};
      if (p.success === false) throw new ErroNegocio(`API Brasil: ${p.msg || 'a consulta não foi concluída'}.`, 502);
      const dados = Array.isArray(p.dados) ? p.dados[0] : p.dados;
      return traduzirApiBrasil({ error: false, homolog, valor_consulta: j.valor_consulta ?? null, data: dados ?? {} });
    }
    if (['failed', 'error', 'erro', 'falhou', 'cancelled', 'canceled'].includes(st)) throw new ErroNegocio(`API Brasil: ${d.msg || d.payload?.msg || 'a consulta falhou'}.`, 502);
  }
  console.error('[Rastreador] Consulta de multas (API Brasil) sem conclusão em 5 min. Última resposta:', JSON.stringify(ultima));
  throw new ErroNegocio(`O DETRAN passou de 5 minutos sem responder (última situação na API Brasil: ${ultima?.status || ultima?.msg || 'sem resposta'}). Tente de novo mais tarde.`, 504);
}

/** Cadastra na central as multas que ainda não estão lá (pelo número do auto). Devolve cada multa com { na_central, nova }. */
function importar(db, empresaId, placa, lista, { avisarNovas = true } = {}) {
  let novas = 0;
  const resultado = lista.map((d) => {
    const auto = d.auto_infracao ? String(d.auto_infracao).trim() : null;
    if (auto && db.prepare('SELECT 1 FROM multas WHERE empresa_id = ? AND auto_infracao = ?').get(empresaId, auto)) return { ...d, na_central: true, nova: false };
    try {
      multas.criar(db, empresaId, { ...d, placa }, { fonte: 'consulta' });
      novas++;
      if (avisarNovas) avisar(db, empresaId, 'multas', { titulo: `Nova multa · ${placa}`, texto: `${d.descricao}${d.valor_centavos ? ` · R$ ${(d.valor_centavos / 100).toFixed(2).replace('.', ',')}` : ''}. Veja na Central de Multas.` });
      return { ...d, na_central: true, nova: true };
    } catch (err) {
      return { ...d, na_central: false, nova: false, erro: err.message };
    }
  });
  return { novas, resultado };
}

/**
 * "Consultar multas" na hora: uma placa (da frota ou não). As multas de veículos da empresa entram na central; tudo fica
 * registrado no histórico de consultas.
 */
// Consultas rodando agora (id → promessa), para o clique duplo não pagar duas vezes.
const emAndamento = new Map();

function iniciarConsulta(db, { empresaId = null, placa, renavam, usuarioId = null, urlRetorno = null, forcar = false, tipo = 'completa' }) {
  tipo = ['renainf', 'resumida'].includes(tipo) ? tipo : 'completa';
  const p = multas.placaLimpa(placa);
  if (!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p)) throw new ErroNegocio('Informe uma placa válida (ex.: ABC1D23).', 422);
  if (!configurado()) throw new ErroNegocio('A consulta de multas ainda não foi ligada: falta contratar o serviço de consulta (DETRAN/SENATRAN).', 422);
  const ren = String(renavam ?? '').replace(/\D/g, '') || null;
  const veic = empresaId ? db.prepare('SELECT id, empresa_id, renavam FROM veiculos WHERE empresa_id = ? AND placa = ?').get(empresaId, p)
    : db.prepare('SELECT id, empresa_id, renavam FROM veiculos WHERE placa = ? ORDER BY ativo DESC LIMIT 1').get(p);
  // A mesma placa já está sendo consultada (clique duplo, outra aba): acompanha aquela, sem pagar de novo.
  const andamento = db.prepare("SELECT id FROM multas_consultas WHERE placa = ? AND status = 'consultando' AND criado_em > ?").get(p, new Date(Date.now() - 4 * 60_000).toISOString());
  if (andamento) return { id: andamento.id, status: 'consultando', placa: p, pronto: emAndamento.get(andamento.id) ?? Promise.resolve() };
  // Consultada com sucesso nas últimas 24 h: devolve na hora o resultado guardado (sem esperar o DETRAN e sem pagar de novo).
  if (!forcar) {
    const recente = db.prepare(`SELECT id, criado_em FROM multas_consultas WHERE placa = ? AND status = 'ok' AND erro IS NULL AND resultado NOT LIKE '%"homolog":true%'
      AND (resultado LIKE '%"tipo":"${tipo}"%' ${tipo === 'completa' ? "OR resultado NOT LIKE '%\"tipo\":%'" : ''})
      AND criado_em > ? ${empresaId ? 'AND empresa_id = ?' : ''} ORDER BY id DESC LIMIT 1`).get(...[p, new Date(Date.now() - 24 * 3600_000).toISOString(), ...(empresaId ? [empresaId] : [])]);
    if (recente) return { id: recente.id, status: 'ok', placa: p, guardada: true, consultado_em: recente.criado_em, pronto: Promise.resolve() };
  }
  // Consulta da empresa (não do master, nem em teste): desconta o preço de venda do crédito antes; sem saldo, não consulta.
  const cobrar = Boolean(empresaId) && !HOMOLOG();
  const id = transacao(db, () => {
    const novo = Number(db.prepare(`INSERT INTO multas_consultas (empresa_id, placa, renavam, usuario_id, status, criado_em) VALUES (?, ?, ?, ?, 'consultando', ?)`)
      .run(empresaId ?? veic?.empresa_id ?? null, p, ren ?? veic?.renavam ?? null, usuarioId, agora()).lastInsertRowid);
    if (cobrar) {
      const valor = creditos.debitarConsulta(db, empresaId, { tipo, placa: p, consultaId: novo, usuarioId });
      db.prepare('UPDATE multas_consultas SET cobrado_centavos = ? WHERE id = ?').run(valor, novo);
    }
    return novo;
  });
  const fim = (campos) => {
    db.prepare(`UPDATE multas_consultas SET status = ?, multas = ?, apontamentos = ?, novas = ?, resultado = ?, erro = ? WHERE id = ?`)
      .run(campos.erro ? 'erro' : 'ok', campos.multas ?? 0, campos.apontamentos ?? 0, campos.novas ?? 0, campos.resultado ? JSON.stringify(campos.resultado) : null, campos.erro ?? null, id);
    // Não concluiu: o valor volta para o crédito.
    if (campos.erro && cobrar) creditos.estornarConsulta(db, empresaId, id);
  };
  // Roda em segundo plano: a resposta do serviço pode demorar; a tela acompanha pelo id. O resultado é guardado mesmo se chegar tarde.
  const inicio = Date.now();
  const pronto = perguntar(p, ren ?? veic?.renavam, { urlRetorno, tipo }).then((r) => {
    // Em teste (homologação) os dados são de exemplo: nunca entram na central.
    const imp = veic && !r.homolog ? importar(db, veic.empresa_id, p, r.multas) : { novas: 0, resultado: r.multas.map((m) => ({ ...m, na_central: false, nova: false })) };
    if (veic) db.prepare('UPDATE veiculos SET multas_consulta_em = ? WHERE id = ?').run(agora(), veic.id);
    const resultado = { placa: p, veiculo_da_frota: Boolean(veic), multas: imp.resultado, apontamentos: r.apontamentos, novas: imp.novas, consultado_em: agora(), custo: r.custo ?? null, homolog: r.homolog ?? false, pdf: r.pdf ?? null,
      tipo, resumida: r.resumida ?? false, duracao_s: Math.round((Date.now() - inicio) / 1000), estrutura: r.estrutura ?? undefined, bruto: r.bruto };
    fim({ multas: r.multas.length, apontamentos: r.apontamentos.length, novas: imp.novas, resultado });
  }).catch((err) => { fim({ erro: err.message }); }).finally(() => emAndamento.delete(id));
  emAndamento.set(id, pronto);
  return { id, status: 'consultando', placa: p, pronto };
}

/** Consulta e espera o resultado (usado nos testes e pela rotina interna). */
async function consultarPlaca(db, args) {
  const { id, pronto } = iniciarConsulta(db, args);
  await pronto;
  const c = consulta(db, id);
  if (c.status === 'erro') throw new ErroNegocio(c.erro, 502);
  return { id, ...c.resultado };
}

/** Apaga do histórico as consultas com erro e as de teste (homologação); ficam só as que deram certo. */
function limparHistorico(db, { empresaId = null } = {}) {
  return db.prepare(`DELETE FROM multas_consultas WHERE status <> 'consultando' AND (erro IS NOT NULL OR status = 'erro' OR resultado LIKE '%"homolog":true%')
    ${empresaId ? 'AND empresa_id = ?' : ''}`).run(...(empresaId ? [empresaId] : [])).changes;
}

function historico(db, { empresaId = null, limite = 30 } = {}) {
  return db.prepare(`SELECT c.id, c.placa, c.multas, c.apontamentos, c.novas, c.erro, c.status, c.criado_em, u.nome AS usuario, e.nome AS empresa
    FROM multas_consultas c LEFT JOIN usuarios u ON u.id = c.usuario_id LEFT JOIN empresas e ON e.id = c.empresa_id
    ${empresaId ? 'WHERE c.empresa_id = ?' : ''} ORDER BY c.id DESC LIMIT ${Number(limite)}`).all(...(empresaId ? [empresaId] : []));
}
function consulta(db, id, { empresaId = null } = {}) {
  const c = db.prepare(`SELECT * FROM multas_consultas WHERE id = ? ${empresaId ? 'AND empresa_id = ?' : ''}`).get(...[Number(id), ...(empresaId ? [empresaId] : [])]);
  if (!c) throw new ErroNegocio('Consulta não encontrada.', 404);
  return { ...c, resultado: c.resultado ? JSON.parse(c.resultado) : null };
}

// Preço de cada tipo (API Brasil), para a estimativa de custo da consulta automática.
const PRECOS = { completa: 800, renainf: 345, resumida: 378 };
const FREQUENCIAS = [0, 7, 15, 30];
// A consulta automática roda de madrugada (horário de Brasília), quando ninguém está esperando a resposta.
const madrugada = (d = new Date()) => { const h = (d.getUTCHours() + 21) % 24; return h >= 1 && h < 5; };

/** Configuração da consulta automática da empresa: frequência, tipo e os carros escolhidos, com a estimativa de custo por mês. */
function automatica(db, empresaId) {
  const e = db.prepare('SELECT multas_auto_dias AS dias, multas_auto_tipo AS tipo FROM empresas WHERE id = ?').get(empresaId) ?? { dias: 0, tipo: 'completa' };
  const veiculos = db.prepare('SELECT id, placa, descricao, multas_auto, multas_consulta_em FROM veiculos WHERE empresa_id = ? AND ativo = 1 ORDER BY placa').all(empresaId);
  const marcados = veiculos.filter((v) => v.multas_auto).length;
  const porMes = e.dias ? Math.round((30 / e.dias) * 10) / 10 : 0;
  return { dias: e.dias, tipo: e.tipo, veiculos, marcados, consultas_mes: Math.round(marcados * porMes), custo_mes_centavos: Math.round(marcados * porMes * (PRECOS[e.tipo] ?? 800)), precos: PRECOS };
}

function definirAutomatica(db, empresaId, { dias, tipo, veiculos }) {
  const d = Number(dias ?? 0);
  if (!FREQUENCIAS.includes(d)) throw new ErroNegocio('Escolha a frequência: desligada, semanal, quinzenal ou mensal.', 422);
  const t = PRECOS[tipo] ? tipo : 'completa';
  const ids = [...new Set((Array.isArray(veiculos) ? veiculos : []).map(Number).filter(Number.isInteger))];
  db.prepare('UPDATE empresas SET multas_auto_dias = ?, multas_auto_tipo = ? WHERE id = ?').run(d, t, empresaId);
  db.prepare('UPDATE veiculos SET multas_auto = 0 WHERE empresa_id = ?').run(empresaId);
  if (ids.length) db.prepare(`UPDATE veiculos SET multas_auto = 1 WHERE empresa_id = ? AND id IN (${ids.map(() => '?').join(',')})`).run(empresaId, ...ids);
  return automatica(db, empresaId);
}

/**
 * Rodada da manutenção: de madrugada, consulta os carros escolhidos de cada empresa cuja última consulta passou da frequência,
 * um por vez (cada consulta fica no histórico como "automática"). `forcar` (botão "Consultar agora") roda na hora os escolhidos.
 */
let rodando = false;
async function rodada(db, { empresaId = null, forcar = false } = {}) {
  if (!configurado() || rodando || (!forcar && !madrugada())) return { configurado: configurado(), consultados: 0, novas: 0 };
  rodando = true;
  try {
    const lista = db.prepare(`SELECT v.id, v.empresa_id, v.placa, v.renavam, e.multas_auto_dias AS dias, e.multas_auto_tipo AS tipo FROM veiculos v JOIN empresas e ON e.id = v.empresa_id
      WHERE v.ativo = 1 AND v.multas_auto = 1 AND e.status = 'ativa' ${empresaId ? 'AND v.empresa_id = ?' : 'AND e.multas_auto_dias > 0'}
      ORDER BY v.multas_consulta_em`).all(...(empresaId ? [empresaId] : []))
      .filter((v) => forcar || !v.multas_consulta_em || Date.parse(v.multas_consulta_em) < Date.now() - v.dias * 86_400_000 + 3600_000)
      .slice(0, forcar ? 200 : POR_RODADA);
    let novas = 0;
    for (const v of lista) {
      try {
        const { id, pronto } = iniciarConsulta(db, { empresaId: v.empresa_id, placa: v.placa, renavam: v.renavam, forcar: true, tipo: v.tipo });
        await pronto;
        novas += consulta(db, id).resultado?.novas ?? 0;
      } catch (err) { console.error(`[Rastreador] Consulta automática de multas (${v.placa}): ${err.message}`); }
    }
    return { configurado: true, consultados: lista.length, novas };
  } finally {
    rodando = false;
  }
}

/** Situação da consulta para a tela: ligada, fornecedor e a configuração automática da empresa. */
function situacao(db, empresaId = null) {
  const a = empresaId ? automatica(db, empresaId) : null;
  const tot = db.prepare(`SELECT COUNT(*) AS n, MAX(multas_consulta_em) AS ultima FROM veiculos WHERE ativo = 1 AND multas_auto = 1 ${empresaId ? 'AND empresa_id = ?' : ''}`).get(...(empresaId ? [empresaId] : []));
  return { ligada: configurado(), fornecedor: FORNECEDOR(), homolog: HOMOLOG(), uf: UF(), intervalo_dias: a?.dias ?? 0, tipo: a?.tipo ?? null, veiculos: tot.n, em_dia: tot.n, ultima: tot.ultima };
}

module.exports = { automatica, definirAutomatica, lerResumida, lerRenainf, limparHistorico, iniciarConsulta, traduzirApiBrasil, configurado, rodada, traduzir, consultarPlaca, historico, consulta, situacao, importar };
