'use strict';

const { lerConfig, transacao } = require('../db');
const agenda = require('./agenda');
const { local, hhmm, dataCurta, dataBr } = require('./datas');
const { ErroNegocio, naoEncontrado } = require('./erros');

/**
 * Pedidos de encaixe (o cliente pede pelo WhatsApp, a recepção aprova ou recusa) e falta automática
 * (passou a tolerância sem o cliente chegar: o horário é cancelado e fica registrado como falta).
 */

const SQL_PEDIDO = `SELECT e.*, COALESCE(c.nome, e.nome) AS cliente_nome, s.nome AS servico, s.duracao_min, p.nome AS profissional_nome
  FROM pedidos_encaixe e JOIN servicos s ON s.id = e.servico_id LEFT JOIN clientes c ON c.id = e.cliente_id LEFT JOIN profissionais p ON p.id = e.profissional_id`;

const whatsapp = () => require('./whatsapp'); // carregado na hora: o whatsapp usa o robô, que usa este módulo
const robo = () => require('./robo');

function valores(cfg, pedido, extra = {}) {
  return {
    cliente: String(pedido.cliente_nome ?? '').split(/\s+/)[0], servico: pedido.servico, profissional: pedido.profissional_nome ?? '',
    data: `${dataCurta(pedido.data)} (${dataBr(pedido.data)})`, hora: hhmm(pedido.inicio_min), salao: cfg.salao_nome,
    endereco: cfg.salao_endereco ? `— ${cfg.salao_endereco}` : '', ...extra,
  };
}

function criarPedido(db, { telefone, clienteId = null, nome = null, servicoId, profissionalId = null, data, inicio }) {
  const id = Number(db.prepare(`INSERT INTO pedidos_encaixe (telefone, cliente_id, nome, servico_id, profissional_id, data, inicio_min, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(telefone, clienteId, nome, servicoId, profissionalId, data, inicio, new Date().toISOString()).lastInsertRowid);
  return pedido(db, id);
}

function pedido(db, id) {
  const p = db.prepare(`${SQL_PEDIDO} WHERE e.id = ?`).get(id);
  if (!p) throw naoEncontrado('Pedido de encaixe');
  return p;
}

/** Pedidos pendentes (de hoje em diante) e os respondidos nas últimas horas. */
function listar(db, { agora = local() } = {}) {
  return db.prepare(`${SQL_PEDIDO} WHERE e.status = 'pendente' AND e.data >= ? ORDER BY e.criado_em`).all(agora.data);
}

/** Aprova: cria o agendamento (pode sobrepor a agenda, é um encaixe) e avisa o cliente. */
function aprovar(db, id, { profissionalId, inicio, usuarioId = null }) {
  const cfg = lerConfig(db);
  const agId = transacao(db, () => {
    const p = pedido(db, id);
    if (p.status !== 'pendente') throw new ErroNegocio('Este pedido já foi respondido.');
    let clienteId = p.cliente_id;
    if (!clienteId) {
      clienteId = robo().buscarCliente(db, p.telefone)?.id ?? Number(db.prepare("INSERT INTO clientes (nome, telefone, origem, criado_em) VALUES (?, ?, 'whatsapp', ?)")
        .run(p.nome || 'Cliente WhatsApp', p.telefone, new Date().toISOString()).lastInsertRowid);
    }
    const novo = agenda.criar(db, { cliente_id: clienteId, profissional_id: profissionalId, data: p.data, inicio_min: inicio ?? p.inicio_min,
      servicos: [p.servico_id], origem: 'encaixe', status: 'confirmado', usuarioId, forcar: true });
    db.prepare("UPDATE pedidos_encaixe SET status = 'aprovado', agendamento_id = ?, cliente_id = ?, respondido_em = ? WHERE id = ?")
      .run(novo, clienteId, new Date().toISOString(), id);
    return novo;
  });
  const ag = agenda.detalhe(db, agId);
  whatsapp().enviar(db, ag.cliente_telefone ?? pedido(db, id).telefone, robo().preencher(cfg.msg_encaixe_aprovado, robo().valoresMensagem(cfg, ag)), { autor: 'sistema' });
  return ag;
}

function recusar(db, id) {
  const cfg = lerConfig(db);
  const p = pedido(db, id);
  if (p.status !== 'pendente') throw new ErroNegocio('Este pedido já foi respondido.');
  db.prepare("UPDATE pedidos_encaixe SET status = 'recusado', respondido_em = ? WHERE id = ?").run(new Date().toISOString(), id);
  whatsapp().enviar(db, p.telefone, robo().preencher(cfg.msg_encaixe_recusado, valores(cfg, p)), { autor: 'sistema' });
  return pedido(db, id);
}

/** Marca como falta quem passou da tolerância sem chegar (hoje), libera o horário e avisa o cliente. */
function marcarFaltas(db, { agora = local() } = {}) {
  const cfg = lerConfig(db);
  if (cfg.falta_automatica !== '1') return 0;
  const tol = Math.max(1, Number(cfg.falta_tolerancia_min) || 10);
  const atrasados = db.prepare(`SELECT id FROM agendamentos WHERE data = ? AND status IN ('agendado','confirmado') AND ? - inicio_min > ?`)
    .all(agora.data, agora.minutos, tol);
  for (const { id } of atrasados) {
    agenda.mudarStatus(db, id, 'faltou', { motivo: `Não compareceu (tolerância de ${tol} min)` });
    const ag = agenda.detalhe(db, id);
    if (ag.cliente_telefone) {
      whatsapp().enviar(db, ag.cliente_telefone, robo().preencher(cfg.msg_falta, { ...robo().valoresMensagem(cfg, ag), tolerancia: tol }), { autor: 'sistema' });
    }
  }
  return atrasados.length;
}

module.exports = { criarPedido, pedido, listar, aprovar, recusar, marcarFaltas, valores };
