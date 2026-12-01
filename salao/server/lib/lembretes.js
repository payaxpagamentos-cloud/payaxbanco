'use strict';

const { lerConfig } = require('../db');
const { local } = require('./datas');
const agenda = require('./agenda');
const whatsapp = require('./whatsapp');

/**
 * Envia o lembrete dos agendamentos que começam nas próximas N horas (configurável), uma vez por agendamento.
 * Não lembra quem marcou há menos de 2 horas (acabou de receber a confirmação).
 */
async function enviarLembretes(db, { agora = local(), instante = new Date() } = {}) {
  const cfg = lerConfig(db);
  if (cfg.lembrete_ativo !== '1') return 0;
  const horas = Math.max(1, Number(cfg.lembrete_horas) || 24);
  const limite = new Date(instante - 2 * 3600_000).toISOString();
  const candidatos = db.prepare(`SELECT a.id, a.data, a.inicio_min FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id
    WHERE a.status IN ('agendado','confirmado') AND a.lembrete_em IS NULL AND c.telefone IS NOT NULL
      AND a.data BETWEEN ? AND date(?, '+' || ? || ' days') AND a.criado_em <= ?`).all(agora.data, agora.data, Math.ceil(horas / 24) + 1, limite);
  let enviados = 0;
  for (const a of candidatos) {
    const faltam = agenda.minutosAte(a.data, a.inicio_min, agora);
    if (faltam <= 0 || faltam > horas * 60) continue;
    db.prepare('UPDATE agendamentos SET lembrete_em = ? WHERE id = ?').run(instante.toISOString(), a.id);
    await whatsapp.notificar(db, 'lembrete', a.id);
    enviados++;
  }
  return enviados;
}

module.exports = { enviarLembretes };
