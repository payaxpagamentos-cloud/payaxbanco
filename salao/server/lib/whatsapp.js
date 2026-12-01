'use strict';

const { lerConfig } = require('../db');
const { criarCliente } = require('./evolution');
const robo = require('./robo');
const agenda = require('./agenda');
const { normalizar: normalizarTelefone } = require('./telefone');

/** Estado da conexão e último QR Code recebidos pelo webhook (em memória, por banco). */
const memoria = new WeakMap();
const mem = (db) => {
  if (!memoria.has(db)) memoria.set(db, { estado: null, qr: null, qrEm: 0 });
  return memoria.get(db);
};

/** Cliente da Evolution: no multi-clientes, endereço e chave vêm do painel master e a instância é a do salão. */
const cliente = (db) => {
  if (db.contexto) return criarCliente(db.contexto.evolution());
  const cfg = lerConfig(db);
  return criarCliente({ url: cfg.evolution_url, apikey: cfg.evolution_apikey, instancia: cfg.evolution_instancia });
};

/** Envios para o mesmo número saem em ordem (as respostas do robô não chegam embaralhadas). */
const filas = new Map();
function enfileirar(chave, fn) {
  const anterior = filas.get(chave) ?? Promise.resolve();
  const atual = anterior.then(fn, fn);
  const fim = atual.catch(() => {}).finally(() => { if (filas.get(chave) === fim) filas.delete(chave); });
  filas.set(chave, fim);
  return atual;
}

/**
 * Registra e envia uma mensagem. Sem a Evolution configurada (ou no simulador), fica gravada como "simulado".
 * Nunca lança: o resultado fica no status da mensagem.
 */
function enviar(db, telefone, texto, { autor = 'robo', simular = false } = {}) {
  const agora = new Date().toISOString();
  const evo = cliente(db);
  const status = simular || !evo.configurado ? 'simulado' : 'pendente';
  const id = Number(db.prepare('INSERT INTO whatsapp_mensagens (telefone, direcao, texto, autor, status, criado_em) VALUES (?, \'saida\', ?, ?, ?, ?)')
    .run(telefone, texto, autor, status, agora).lastInsertRowid);
  db.prepare(`INSERT INTO whatsapp_conversas (telefone, ultima_mensagem, atualizado_em) VALUES (?, ?, ?)
    ON CONFLICT(telefone) DO UPDATE SET ultima_mensagem = excluded.ultima_mensagem${autor === 'equipe' ? ', atualizado_em = excluded.atualizado_em, nao_lidas = 0' : ''}`)
    .run(telefone, texto.slice(0, 200), agora);
  if (status === 'simulado') return Promise.resolve({ id, status });
  return enfileirar(telefone, async () => {
    try {
      const externo = await evo.enviarTexto(telefone, texto);
      db.prepare("UPDATE whatsapp_mensagens SET status = 'ok', id_externo = ? WHERE id = ?").run(externo, id);
      return { id, status: 'ok' };
    } catch (err) {
      db.prepare("UPDATE whatsapp_mensagens SET status = 'erro', erro = ? WHERE id = ?").run(String(err.message).slice(0, 300), id);
      return { id, status: 'erro', erro: err.message };
    }
  });
}

/** Mensagem recebida do cliente: grava, e o robô responde (se ativo e a conversa não estiver com um atendente). */
async function receber(db, { telefone, nome = null, texto, idExterno = null, simular = false }) {
  const agora = new Date().toISOString();
  const r = db.prepare(`INSERT OR IGNORE INTO whatsapp_mensagens (telefone, direcao, texto, autor, status, id_externo, criado_em)
    VALUES (?, 'entrada', ?, 'cliente', ?, ?, ?)`).run(telefone, texto, simular ? 'simulado' : 'ok', idExterno, agora);
  if (!r.changes) return []; // a Evolution reenviou a mesma mensagem
  db.prepare(`INSERT INTO whatsapp_conversas (telefone, nome, nao_lidas, ultima_mensagem, atualizado_em) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT(telefone) DO UPDATE SET nao_lidas = nao_lidas + 1, ultima_mensagem = excluded.ultima_mensagem, nome = COALESCE(whatsapp_conversas.nome, excluded.nome)`)
    .run(telefone, nome, texto.slice(0, 200), agora);
  if (lerConfig(db).robo_ativo !== '1') return [];
  const respostas = robo.responder(db, { telefone, nome, texto });
  for (const resp of respostas) enviar(db, telefone, resp, { simular });
  if (respostas.length) db.prepare('UPDATE whatsapp_conversas SET nao_lidas = 0 WHERE telefone = ?').run(telefone);
  return respostas;
}

/** Texto de uma mensagem do WhatsApp (conversa, texto estendido, legenda de mídia ou botão). */
function textoDaMensagem(m = {}) {
  return m.conversation ?? m.extendedTextMessage?.text ?? m.imageMessage?.caption ?? m.videoMessage?.caption
    ?? m.buttonsResponseMessage?.selectedDisplayText ?? m.listResponseMessage?.title ?? m.templateButtonReplyMessage?.selectedDisplayText
    ?? (m.audioMessage ? '[áudio]' : m.imageMessage ? '[imagem]' : m.stickerMessage ? '[figurinha]' : m.documentMessage ? '[documento]' : null);
}

/** Eventos enviados pela Evolution ao webhook. */
async function processarWebhook(db, corpo) {
  const evento = String(corpo?.event ?? '').toLowerCase().replace(/_/g, '.');
  const dados = corpo?.data ?? {};
  const m = mem(db);
  if (evento === 'connection.update') {
    m.estado = dados.state ?? dados.connection ?? m.estado;
    if (m.estado === 'open') m.qr = null;
    return { ok: true };
  }
  if (evento === 'qrcode.updated') {
    const b64 = dados.qrcode?.base64 ?? dados.base64 ?? null;
    if (b64) { m.qr = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`; m.qrEm = Date.now(); m.estado = 'connecting'; }
    return { ok: true };
  }
  if (evento !== 'messages.upsert') return { ok: true, ignorado: true };
  const lista = Array.isArray(dados) ? dados : Array.isArray(dados.messages) ? dados.messages : [dados];
  for (const msg of lista) {
    const key = msg.key ?? {};
    let jid = String(key.remoteJid ?? '');
    if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;
    // Endereçamento novo do WhatsApp (LID): o número vem num campo alternativo.
    if (jid.endsWith('@lid')) jid = String(key.senderPn ?? key.remoteJidAlt ?? key.participantAlt ?? '');
    const telefone = normalizarTelefone(jid);
    const texto = textoDaMensagem(msg.message);
    if (!telefone || !texto) continue;
    if (key.fromMe) {
      // Enviada pelo próprio celular do salão (ou eco do que o sistema enviou): registra uma vez só.
      const agora = new Date().toISOString();
      db.prepare(`INSERT OR IGNORE INTO whatsapp_mensagens (telefone, direcao, texto, autor, status, id_externo, criado_em)
        VALUES (?, 'saida', ?, 'equipe', 'ok', ?, ?)`).run(telefone, texto, key.id ?? null, agora);
      continue;
    }
    await receber(db, { telefone, nome: msg.pushName || null, texto, idExterno: key.id ?? null });
  }
  return { ok: true };
}

/** Avisos automáticos ao cliente sobre um agendamento: confirmacao, cancelamento, lembrete ou pos. */
function notificar(db, tipo, agendamentoId) {
  const cfg = lerConfig(db);
  const ativo = { confirmacao: cfg.avisar_agendamento, cancelamento: cfg.avisar_agendamento, lembrete: cfg.lembrete_ativo, pos: cfg.pos_atendimento_ativo,
    pontos: cfg.modulo_fidelidade === '1' ? cfg.fidelidade_avisar : '0' }[tipo];
  if (ativo !== '1') return Promise.resolve(null);
  const ag = agenda.detalhe(db, agendamentoId);
  if (!ag.cliente_telefone) return Promise.resolve(null);
  const modelo = { confirmacao: cfg.msg_confirmacao, cancelamento: cfg.msg_cancelamento, lembrete: cfg.msg_lembrete, pos: cfg.msg_pos_atendimento, pontos: cfg.msg_pontos }[tipo];
  const valores = robo.valoresMensagem(cfg, ag);
  if (tipo === 'pontos') {
    valores.pontos = db.prepare("SELECT COALESCE(SUM(pontos), 0) AS p FROM fidelidade_movimentos WHERE agendamento_id = ? AND tipo = 'ganho'").get(ag.id).p;
    if (!valores.pontos) return Promise.resolve(null);
    valores.saldo = db.prepare('SELECT COALESCE(SUM(pontos), 0) AS p FROM fidelidade_movimentos WHERE cliente_id = ?').get(ag.cliente_id).p;
  }
  const texto = robo.preencher(modelo, valores);
  if (tipo === 'lembrete') {
    // A resposta "1" ou "2" ao lembrete confirma ou cancela este agendamento.
    db.prepare(`INSERT INTO whatsapp_conversas (telefone, cliente_id, estado, contexto, atualizado_em) VALUES (?, ?, 'lembrete', ?, ?)
      ON CONFLICT(telefone) DO UPDATE SET estado = 'lembrete', contexto = excluded.contexto, atualizado_em = excluded.atualizado_em, humano = 0`)
      .run(ag.cliente_telefone, ag.cliente_id, JSON.stringify({ id: ag.id }), new Date().toISOString());
  }
  return enviar(db, ag.cliente_telefone, texto, { autor: 'sistema' });
}

/** Dispara avisos sem travar a resposta da rota. */
const avisar = (db, tipo, id) => { notificar(db, tipo, id).catch((err) => console.error('[Salão] Aviso pelo WhatsApp:', err.message)); };

module.exports = { cliente, enviar, receber, processarWebhook, notificar, avisar, memoria: mem, textoDaMensagem };
