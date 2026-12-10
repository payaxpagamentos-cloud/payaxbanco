'use strict';

/**
 * Mensalidades dos salões (painel master): geração mensal, situação, suspensão automática por atraso
 * e reativação quando o salão quita. O pagamento é registrado pelo master (sem integração).
 */
const { local, somarDias, dataBr } = require('../lib/datas');
const { lerConfigMaster, auditarMaster } = require('./db');

const proxima = (comp) => {
  const [a, m] = comp.split('-').map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
};
const vencimentoDe = (comp, dia) => `${comp}-${String(dia).padStart(2, '0')}`;
const nomeComp = (comp) => `${comp.slice(5)}/${comp.slice(0, 4)}`;

/** Cria as mensalidades que faltam (do início da cobrança até o mês atual). Idempotente. */
function gerarFaturas(master, hoje = local().data) {
  const atual = hoje.slice(0, 7);
  const ins = master.prepare(`INSERT OR IGNORE INTO faturas (salao_id, competencia, descricao, vencimento, valor_centavos, criado_em)
    VALUES (?, ?, ?, ?, ?, ?)`);
  let n = 0;
  const agora = new Date().toISOString();
  for (const s of master.prepare("SELECT * FROM saloes WHERE status <> 'cancelado' AND mensalidade_centavos > 0").all()) {
    const inicio = s.inicio_cobranca || s.criado_em.slice(0, 10);
    if (inicio > hoje) continue; // período grátis ainda não terminou
    let comp = inicio.slice(0, 7);
    if (vencimentoDe(comp, s.vencimento_dia) < inicio) comp = proxima(comp);
    for (; comp <= atual; comp = proxima(comp)) {
      n += ins.run(s.id, comp, `Mensalidade ${nomeComp(comp)} — plano ${s.plano}`, vencimentoDe(comp, s.vencimento_dia), s.mensalidade_centavos, agora).changes;
    }
  }
  return n;
}

/** Situação financeira de um salão: em aberto vencido, dias de atraso e a próxima a vencer. */
function situacao(master, salaoId, hoje = local().data) {
  const vencidas = master.prepare("SELECT * FROM faturas WHERE salao_id = ? AND status = 'pendente' AND vencimento < ? ORDER BY vencimento").all(salaoId, hoje);
  const proximaFat = master.prepare("SELECT * FROM faturas WHERE salao_id = ? AND status = 'pendente' AND vencimento >= ? ORDER BY vencimento LIMIT 1").get(salaoId, hoje) ?? null;
  const diasAtraso = vencidas.length ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${vencidas[0].vencimento}T12:00:00Z`)) / 86_400_000) : 0;
  return {
    em_dia: !vencidas.length,
    em_atraso_centavos: vencidas.reduce((t, f) => t + f.valor_centavos, 0),
    faturas_atrasadas: vencidas.length,
    dias_atraso: diasAtraso,
    vencida_desde: vencidas[0]?.vencimento ?? null,
    proxima: proximaFat,
  };
}

/** Suspende os salões com mensalidade vencida além da tolerância (se a suspensão automática estiver ligada). */
function aplicarSuspensoes(master, hoje = local().data) {
  const cfg = lerConfigMaster(master);
  if (cfg.cobranca_suspender !== '1') return 0;
  const limite = somarDias(hoje, -(Number(cfg.cobranca_tolerancia_dias) || 0));
  const atrasados = master.prepare(`SELECT s.id, MIN(f.vencimento) AS venc FROM saloes s JOIN faturas f ON f.salao_id = s.id
    WHERE s.status = 'ativo' AND f.status = 'pendente' AND f.vencimento < ? GROUP BY s.id`).all(limite);
  for (const a of atrasados) {
    master.prepare("UPDATE saloes SET status = 'suspenso', motivo_status = ?, suspenso_auto = 1 WHERE id = ?")
      .run(`Mensalidade em atraso (vencida em ${dataBr(a.venc)})`, a.id);
    auditarMaster(master, null, 'salao.suspenso', { automatico: true, vencimento: a.venc }, a.id);
  }
  return atrasados.length;
}

/** Depois de um pagamento: o salão suspenso automaticamente volta a funcionar se não houver mais atraso além da tolerância. */
function reativarSeQuitado(master, salaoId, hoje = local().data) {
  const s = master.prepare('SELECT * FROM saloes WHERE id = ?').get(salaoId);
  if (!s || s.status !== 'suspenso' || !s.suspenso_auto) return false;
  const limite = somarDias(hoje, -(Number(lerConfigMaster(master).cobranca_tolerancia_dias) || 0));
  if (master.prepare("SELECT 1 FROM faturas WHERE salao_id = ? AND status = 'pendente' AND vencimento < ?").get(salaoId, limite)) return false;
  master.prepare("UPDATE saloes SET status = 'ativo', motivo_status = NULL, suspenso_auto = 0 WHERE id = ?").run(salaoId);
  auditarMaster(master, null, 'salao.ativo', { automatico: true, motivo: 'mensalidade paga' }, salaoId);
  return true;
}

/** Aviso mostrado ao administrador do salão: mensalidade vencida ou vencendo nos próximos dias. */
function avisoParaSalao(master, salaoId, hoje = local().data) {
  const cfg = lerConfigMaster(master);
  const sit = situacao(master, salaoId, hoje);
  const instrucoes = cfg.cobranca_instrucoes || null;
  if (!sit.em_dia) {
    const suspensao = cfg.cobranca_suspender === '1' ? somarDias(sit.vencida_desde, (Number(cfg.cobranca_tolerancia_dias) || 0) + 1) : null;
    return { tipo: 'atraso', valor_centavos: sit.em_atraso_centavos, vencimento: sit.vencida_desde, dias: sit.dias_atraso, suspensao_em: suspensao, instrucoes, plataforma: cfg.plataforma_nome };
  }
  const aviso = Number(cfg.cobranca_aviso_dias) || 0;
  if (sit.proxima && sit.proxima.vencimento <= somarDias(hoje, aviso)) {
    return { tipo: 'vencendo', valor_centavos: sit.proxima.valor_centavos, vencimento: sit.proxima.vencimento, instrucoes, plataforma: cfg.plataforma_nome };
  }
  return null;
}

module.exports = { gerarFaturas, situacao, aplicarSuspensoes, reativarSeQuitado, avisoParaSalao, nomeComp };
