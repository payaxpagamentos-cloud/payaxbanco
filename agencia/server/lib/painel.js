'use strict';

const { hoje } = require('../db');
const { saldoCarteira, saldosCampanhas } = require('./carteira');

const DIA = 86_400_000;
const somarDias = (data, n) => new Date(Date.parse(`${data}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const diasEntre = (de, ate) => Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / DIA) + 1;
const dividir = (a, b) => (b ? a / b : null);

/** Indicadores derivados de uma soma de métricas. Valores em centavos; taxas em fração (0,034 = 3,4%). */
function indicadores(s) {
  return {
    impressoes: s.impressoes, alcance: s.alcance, cliques: s.cliques, conversoes: s.conversoes,
    gasto_centavos: s.gasto_centavos, receita_centavos: s.receita_centavos,
    ctr: dividir(s.cliques, s.impressoes),
    cpc_centavos: dividir(s.gasto_centavos, s.cliques),
    cpm_centavos: dividir(s.gasto_centavos * 1000, s.impressoes),
    taxa_conversao: dividir(s.conversoes, s.cliques),
    cpa_centavos: dividir(s.gasto_centavos, s.conversoes),
    roas: dividir(s.receita_centavos, s.gasto_centavos),
  };
}

const SOMAS = `COALESCE(SUM(m.impressoes),0) AS impressoes, COALESCE(SUM(m.alcance),0) AS alcance, COALESCE(SUM(m.cliques),0) AS cliques,
  COALESCE(SUM(m.conversoes),0) AS conversoes, COALESCE(SUM(m.gasto_centavos),0) AS gasto_centavos, COALESCE(SUM(m.receita_centavos),0) AS receita_centavos`;

/** Período padrão: últimos 30 dias até hoje. */
function periodo(de, ate) {
  const fim = ate || hoje();
  const ini = de || somarDias(fim, -29);
  return ini <= fim ? { de: ini, ate: fim } : { de: fim, ate: ini };
}

/**
 * Situação do saldo de uma campanha: quantos dias o saldo ainda cobre, pelo gasto médio dos últimos 7 dias
 * (ou pelo orçamento diário, se ainda não há gasto).
 */
function situacaoSaldo(campanha, saldo, gastoMedio7, alertaDias) {
  const ritmo = gastoMedio7 > 0 ? gastoMedio7 : campanha.orcamento_diario_centavos;
  const dias = ritmo > 0 ? Math.max(0, saldo) / ritmo : null;
  let alerta = null;
  if (campanha.status === 'ativa' || campanha.status === 'pausada') {
    if (saldo < 0) alerta = 'excedido';
    else if (saldo === 0 && campanha.status === 'ativa') alerta = 'sem_saldo';
    else if (dias !== null && dias < alertaDias && campanha.status === 'ativa') alerta = 'acabando';
  }
  return { ritmo_diario_centavos: Math.round(ritmo), dias_restantes: dias === null ? null : Math.floor(dias * 10) / 10, alerta };
}

function campanhasComSaldo(db, cliente, de, ate) {
  const saldos = saldosCampanhas(db, cliente.id);
  const fim7 = hoje();
  const ini7 = somarDias(fim7, -6);
  const lista = db.prepare(`SELECT c.*, ${SOMAS},
      (SELECT COALESCE(SUM(gasto_centavos),0) FROM metricas WHERE campanha_id = c.id AND data BETWEEN ? AND ?) AS gasto7
    FROM campanhas c LEFT JOIN metricas m ON m.campanha_id = c.id AND m.data BETWEEN ? AND ?
    WHERE c.cliente_id = ? GROUP BY c.id ORDER BY CASE c.status WHEN 'ativa' THEN 0 WHEN 'pausada' THEN 1 WHEN 'rascunho' THEN 2 ELSE 3 END, c.nome`)
    .all(ini7, fim7, de, ate, cliente.id);
  return lista.map((c) => {
    const s = saldos[c.id] ?? { alocado: 0, gasto: 0, saldo: 0 };
    return {
      id: c.id, nome: c.nome, plataforma: c.plataforma, objetivo: c.objetivo, status: c.status,
      orcamento_diario_centavos: c.orcamento_diario_centavos, inicio: c.inicio, fim: c.fim, id_externo: c.id_externo,
      periodo: indicadores(c),
      saldo: { alocado_centavos: s.alocado, gasto_total_centavos: s.gasto, saldo_centavos: s.saldo, ...situacaoSaldo(c, s.saldo, c.gasto7 / 7, cliente.alerta_dias) },
    };
  });
}

/** Tudo o que o painel do cliente mostra num período. */
function resumo(db, cliente, deQ, ateQ) {
  const { de, ate } = periodo(deQ, ateQ);
  const n = diasEntre(de, ate);
  const somaPeriodo = db.prepare(`SELECT ${SOMAS} FROM metricas m JOIN campanhas c ON c.id = m.campanha_id WHERE c.cliente_id = ? AND m.data BETWEEN ? AND ?`);
  const atual = indicadores(somaPeriodo.get(cliente.id, de, ate));
  const anterior = indicadores(somaPeriodo.get(cliente.id, somarDias(de, -n), somarDias(de, -1)));

  const porDia = new Map(db.prepare(`SELECT m.data, ${SOMAS} FROM metricas m JOIN campanhas c ON c.id = m.campanha_id
    WHERE c.cliente_id = ? AND m.data BETWEEN ? AND ? GROUP BY m.data`).all(cliente.id, de, ate).map((l) => [l.data, l]));
  const serie = [];
  for (let i = 0; i < Math.min(n, 366); i++) {
    const d = somarDias(de, i);
    const l = porDia.get(d);
    serie.push({ data: d, impressoes: l?.impressoes ?? 0, cliques: l?.cliques ?? 0, conversoes: l?.conversoes ?? 0, gasto_centavos: l?.gasto_centavos ?? 0, receita_centavos: l?.receita_centavos ?? 0 });
  }

  const porPlataforma = db.prepare(`SELECT c.plataforma, ${SOMAS} FROM metricas m JOIN campanhas c ON c.id = m.campanha_id
    WHERE c.cliente_id = ? AND m.data BETWEEN ? AND ? GROUP BY c.plataforma ORDER BY gasto_centavos DESC`).all(cliente.id, de, ate)
    .map((l) => ({ plataforma: l.plataforma, ...indicadores(l) }));

  const campanhas = campanhasComSaldo(db, cliente, de, ate);
  const pend = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(valor_centavos),0) AS v FROM recargas WHERE cliente_id = ? AND status = 'pendente'").get(cliente.id);
  const alocPend = db.prepare("SELECT COUNT(*) AS n FROM alocacoes WHERE cliente_id = ? AND status = 'pendente'").get(cliente.id).n;
  const ultima = db.prepare('SELECT MAX(m.data) AS d FROM metricas m JOIN campanhas c ON c.id = m.campanha_id WHERE c.cliente_id = ?').get(cliente.id).d;

  return {
    cliente: { id: cliente.id, nome: cliente.nome, slug: cliente.slug, alerta_dias: cliente.alerta_dias },
    periodo: { de, ate, dias: n },
    indicadores: atual,
    anterior,
    serie,
    por_plataforma: porPlataforma,
    campanhas,
    saldos: {
      carteira_centavos: saldoCarteira(db, cliente.id),
      campanhas_centavos: campanhas.filter((c) => c.status !== 'encerrada').reduce((s, c) => s + Math.max(0, c.saldo.saldo_centavos), 0),
      recargas_pendentes: pend.n,
      recargas_pendentes_centavos: pend.v,
      alocacoes_pendentes: alocPend,
    },
    alertas: campanhas.filter((c) => c.saldo.alerta).map((c) => ({ campanha_id: c.id, campanha: c.nome, tipo: c.saldo.alerta, dias_restantes: c.saldo.dias_restantes, saldo_centavos: c.saldo.saldo_centavos })),
    dados_ate: ultima,
  };
}

module.exports = { resumo, indicadores, periodo, campanhasComSaldo, somarDias, SOMAS };
