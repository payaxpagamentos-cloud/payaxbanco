'use strict';

/**
 * Módulos opcionais: planos de assinatura e fidelidade.
 * Ficam desligados por padrão (configuracoes.modulo_assinatura / modulo_fidelidade).
 */
const { lerConfig } = require('../db');
const { ErroNegocio, naoEncontrado } = require('./erros');
const { local, somarDias } = require('./datas');

const modulos = (db) => {
  const c = lerConfig(db);
  return { fidelidade: c.modulo_fidelidade === '1', assinatura: c.modulo_assinatura === '1', cfg: c };
};

// ---------------------------------------------------------------- Assinaturas

const competencia = (data) => data.slice(0, 7);
/** Vencimento da competência 'AAAA-MM' no dia escolhido (1 a 28). */
const vencimentoDe = (comp, dia) => `${comp}-${String(dia).padStart(2, '0')}`;
const proximaCompetencia = (comp) => {
  const [a, m] = comp.split('-').map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * Cria as mensalidades que faltam das assinaturas ativas, da competência do início até a atual.
 * Idempotente (uma por assinatura e mês).
 */
function gerarMensalidades(db, hoje = local().data) {
  const atual = competencia(hoje);
  const ins = db.prepare(`INSERT OR IGNORE INTO mensalidades (assinatura_id, competencia, vencimento, valor_centavos) VALUES (?, ?, ?, ?)`);
  let n = 0;
  for (const a of db.prepare("SELECT * FROM assinaturas WHERE status = 'ativa'").all()) {
    for (let c = competencia(a.inicio); c <= atual; c = proximaCompetencia(c)) {
      // O primeiro mês vence no dia da adesão; os demais, no dia escolhido.
      const venc = c === competencia(a.inicio) ? a.inicio : vencimentoDe(c, a.dia_vencimento);
      n += ins.run(a.id, c, venc, a.preco_centavos).changes;
    }
  }
  return n;
}

/** Em dia = nenhuma mensalidade pendente vencida há mais dias que a tolerância. */
function situacao(db, assinatura, hoje = local().data) {
  if (assinatura.status !== 'ativa') return assinatura.status;
  const tolerancia = Number(lerConfig(db).assinatura_tolerancia_dias) || 0;
  const limite = somarDias(hoje, -tolerancia);
  const atrasada = db.prepare("SELECT 1 FROM mensalidades WHERE assinatura_id = ? AND status = 'pendente' AND vencimento < ?").get(assinatura.id, limite);
  return atrasada ? 'atrasada' : 'em_dia';
}

function planoCompleto(db, planoId) {
  const p = db.prepare('SELECT * FROM planos WHERE id = ?').get(planoId);
  if (!p) return null;
  p.servicos = db.prepare(`SELECT ps.servico_id, ps.quantidade, s.nome FROM plano_servicos ps JOIN servicos s ON s.id = ps.servico_id
    WHERE ps.plano_id = ? ORDER BY s.nome`).all(planoId);
  return p;
}

/** Assinatura ativa do cliente (a mais recente), com plano e situação. */
function assinaturaDoCliente(db, clienteId, hoje = local().data) {
  const a = db.prepare("SELECT * FROM assinaturas WHERE cliente_id = ? AND status <> 'cancelada' ORDER BY id DESC LIMIT 1").get(clienteId);
  if (!a) return null;
  return { ...a, plano: planoCompleto(db, a.plano_id), situacao: situacao(db, a, hoje) };
}

/** Quanto de cada serviço incluso já foi usado na competência (sem contar o agendamento informado). */
function usosNoMes(db, assinaturaId, comp, ignorarAgendamento = 0) {
  const r = db.prepare(`SELECT servico_id, COUNT(*) AS n FROM assinatura_usos WHERE assinatura_id = ? AND competencia = ? AND agendamento_id <> ?
    GROUP BY servico_id`).all(assinaturaId, comp, ignorarAgendamento);
  return new Map(r.map((x) => [x.servico_id, x.n]));
}

/**
 * Desconto da assinatura em cada item da comanda: serviço incluso (dentro do limite do mês) sai de graça;
 * os demais itens têm o desconto percentual do plano. Só vale com a assinatura ativa e em dia.
 */
function calcularAssinatura(db, ag, itens) {
  if (!modulos(db).assinatura) return null;
  const a = assinaturaDoCliente(db, ag.cliente_id, ag.data);
  if (!a) return null;
  const base = { assinatura_id: a.id, plano: a.plano.nome, situacao: a.situacao, total: 0, itens: [] };
  if (a.situacao !== 'em_dia') return { ...base, aviso: a.situacao === 'atrasada' ? 'Mensalidade em atraso: benefícios suspensos até o pagamento.' : 'Assinatura suspensa.' };
  const comp = competencia(ag.data);
  const usados = usosNoMes(db, a.id, comp, ag.id);
  const inclusos = new Map(a.plano.servicos.map((s) => [s.servico_id, s.quantidade]));
  for (const i of itens) {
    const valor = i.preco_centavos * i.quantidade;
    let desconto = 0;
    let coberto = false;
    if (i.tipo === 'servico' && inclusos.has(i.servico_id)) {
      const limite = inclusos.get(i.servico_id);
      const ja = usados.get(i.servico_id) ?? 0;
      if (limite === 0 || ja < limite) { desconto = valor; coberto = true; usados.set(i.servico_id, ja + 1); }
    }
    if (!coberto) {
      const pct = i.tipo === 'servico' ? a.plano.desconto_servicos_pct : a.plano.desconto_produtos_pct;
      desconto = Math.round(valor * pct / 100);
    }
    if (desconto) base.itens.push({ item_id: i.id, descricao: i.descricao, desconto, coberto, servico_id: i.servico_id });
    base.total += desconto;
  }
  return { ...base, competencia: comp };
}

// ---------------------------------------------------------------- Fidelidade

const saldoPontos = (db, clienteId) => db.prepare('SELECT COALESCE(SUM(pontos), 0) AS s FROM fidelidade_movimentos WHERE cliente_id = ?').get(clienteId).s;

/** Pontos ganhos por um valor pago (centavos), arredondando para baixo. */
function pontosPorValor(db, centavos) {
  const ppr = Number(lerConfig(db).fidelidade_pontos_por_real) || 0;
  return Math.max(0, Math.floor((centavos / 100) * ppr));
}

/**
 * Valor que a recompensa abate desta comanda (depois da assinatura).
 * Recompensa de serviço exige o serviço na comanda.
 */
function valorRecompensa(recompensa, itens, descontosAssinatura = new Map(), restante = Infinity) {
  let valor;
  if (recompensa.tipo === 'servico') {
    const item = itens.find((i) => i.tipo === 'servico' && i.servico_id === recompensa.servico_id && i.preco_centavos - (descontosAssinatura.get(i.id) ?? 0) > 0);
    if (!item) return { valor: 0, motivo: 'O serviço da recompensa não está na comanda (ou já é coberto pelo plano).' };
    valor = item.preco_centavos - (descontosAssinatura.get(item.id) ?? 0);
  } else {
    valor = recompensa.valor_centavos;
  }
  return { valor: Math.min(valor, Math.max(0, restante)) };
}

/** Benefícios disponíveis para a baixa de um agendamento (mostrados na tela antes de confirmar). */
function beneficios(db, agId) {
  const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(agId);
  if (!ag) throw naoEncontrado('Agendamento');
  const itens = db.prepare('SELECT * FROM agendamento_itens WHERE agendamento_id = ? ORDER BY id').all(agId);
  const m = modulos(db);
  const subtotal = itens.reduce((t, i) => t + i.preco_centavos * i.quantidade, 0);
  const assinatura = m.assinatura ? calcularAssinatura(db, ag, itens) : null;
  const descAss = new Map((assinatura?.itens ?? []).map((x) => [x.item_id, x.desconto]));
  let fidelidade = null;
  if (m.fidelidade) {
    const saldo = saldoPontos(db, ag.cliente_id);
    const restante = subtotal - (assinatura?.total ?? 0);
    fidelidade = {
      saldo,
      pontos_por_real: Number(m.cfg.fidelidade_pontos_por_real) || 0,
      recompensas: db.prepare('SELECT * FROM recompensas WHERE ativo = 1 ORDER BY pontos').all().map((r) => {
        const v = valorRecompensa(r, itens, descAss, restante);
        const motivo = r.pontos > saldo ? `Faltam ${r.pontos - saldo} pontos.` : v.motivo;
        return { id: r.id, nome: r.nome, pontos: r.pontos, tipo: r.tipo, valor_centavos: v.valor, disponivel: !motivo && v.valor > 0, motivo };
      }),
    };
  }
  return { subtotal, assinatura, fidelidade };
}

/** Desfaz os pontos de um atendimento (ganho e resgate) com um lançamento de estorno. */
function estornarPontos(db, agId, usuarioId = null) {
  const por = db.prepare("SELECT cliente_id, SUM(pontos) AS p FROM fidelidade_movimentos WHERE agendamento_id = ? GROUP BY cliente_id").all(agId);
  for (const x of por) {
    if (!x.p) continue;
    db.prepare(`INSERT INTO fidelidade_movimentos (cliente_id, tipo, pontos, descricao, agendamento_id, usuario_id, criado_em)
      VALUES (?, 'estorno', ?, ?, ?, ?, ?)`).run(x.cliente_id, -x.p, `Estorno do atendimento #${agId}`, agId, usuarioId, new Date().toISOString());
  }
}

function validarRecompensa(db, id, clienteId) {
  const r = db.prepare('SELECT * FROM recompensas WHERE id = ? AND ativo = 1').get(id);
  if (!r) throw new ErroNegocio('Recompensa inválida.');
  const saldo = saldoPontos(db, clienteId);
  if (saldo < r.pontos) throw new ErroNegocio(`Pontos insuficientes: o cliente tem ${saldo} e a recompensa pede ${r.pontos}.`);
  return r;
}

module.exports = {
  modulos, competencia, gerarMensalidades, situacao, planoCompleto, assinaturaDoCliente, usosNoMes, calcularAssinatura,
  saldoPontos, pontosPorValor, valorRecompensa, beneficios, estornarPontos, validarRecompensa, proximaCompetencia,
};
