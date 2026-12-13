'use strict';

const crypto = require('node:crypto');
const { lerConfig } = require('../db');
const { agora, relogio, telefoneWhatsapp } = require('./util');
const { ocorrencia } = require('./registro');

class ErroCanal extends Error {}

async function pedir(url, opcoes, timeoutMs = 15_000) {
  let resp;
  try {
    resp = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new ErroCanal(err.name === 'TimeoutError' ? 'O provedor não respondeu a tempo.' : `Sem conexão com o provedor (${err.message}).`);
  }
  const texto = await resp.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { texto }; }
  if (!resp.ok) {
    const msg = dados?.error?.message ?? dados?.message ?? dados?.error ?? texto.slice(0, 200);
    throw new ErroCanal(`Provedor respondeu ${resp.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return dados;
}

/* ------------------------------ WhatsApp ------------------------------ */

/** WhatsApp oficial (Cloud API da Meta). Fora da janela de 24 h desde a última mensagem do cliente, só modelos aprovados. */
const oficial = {
  base: (w) => `https://graph.facebook.com/${w.versao || 'v21.0'}`,
  async enviar(w, msg, { janelaAberta }) {
    if (!w.phone_id || !w.token) throw new ErroCanal('WhatsApp oficial sem Phone Number ID ou token.');
    let corpo;
    if (msg.wa_template) {
      const params = JSON.parse(msg.wa_parametros || '[]');
      corpo = {
        messaging_product: 'whatsapp', to: msg.destino, type: 'template',
        template: {
          name: msg.wa_template,
          language: { code: msg.wa_idioma || 'pt_BR' },
          components: params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text).slice(0, 1000) })) }] : [],
        },
      };
    } else {
      if (!janelaAberta) throw new ErroCanal('Fora da janela de 24 h do WhatsApp oficial: use um modelo aprovado pela Meta.');
      corpo = { messaging_product: 'whatsapp', recipient_type: 'individual', to: msg.destino, type: 'text', text: { preview_url: true, body: msg.conteudo } };
    }
    const r = await pedir(`${this.base(w)}/${w.phone_id}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    });
    return r?.messages?.[0]?.id ?? null;
  },
  /** Modelos aprovados na conta (WABA). */
  async modelos(w) {
    if (!w.waba_id || !w.token) throw new ErroCanal('Informe o WABA ID e o token para buscar os modelos.');
    const r = await pedir(`${this.base(w)}/${w.waba_id}/message_templates?limit=200&fields=name,language,status,category,components`, { headers: { Authorization: `Bearer ${w.token}` } });
    return (r?.data ?? []).map((t) => {
      const body = (t.components ?? []).find((c) => c.type === 'BODY')?.text ?? '';
      return { nome: t.name, idioma: t.language, status: t.status, categoria: t.category, corpo: body, variaveis: (body.match(/\{\{\d+\}\}/g) ?? []).length };
    });
  },
  async testar(w) {
    if (!w.phone_id || !w.token) throw new ErroCanal('Informe o Phone Number ID e o token.');
    const r = await pedir(`${this.base(w)}/${w.phone_id}?fields=display_phone_number,verified_name,quality_rating`, { headers: { Authorization: `Bearer ${w.token}` } });
    return `Conectado: ${r?.verified_name ?? ''} ${r?.display_phone_number ?? ''} (qualidade ${r?.quality_rating ?? '-'})`.trim();
  },
};

const evolution = {
  async enviar(w, msg) {
    if (!w.url || !w.instancia) throw new ErroCanal('Evolution API sem endereço ou instância.');
    const r = await pedir(`${w.url.replace(/\/+$/, '')}/message/sendText/${encodeURIComponent(w.instancia)}`, {
      method: 'POST', headers: { apikey: w.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ number: msg.destino, text: msg.conteudo }),
    });
    return r?.key?.id ?? null;
  },
  async testar(w) {
    const r = await pedir(`${w.url.replace(/\/+$/, '')}/instance/connectionState/${encodeURIComponent(w.instancia)}`, { headers: { apikey: w.token } });
    return `Instância: ${r?.instance?.state ?? JSON.stringify(r)}`;
  },
};

const zapi = {
  base: (w) => `${(w.url || 'https://api.z-api.io').replace(/\/+$/, '')}/instances/${encodeURIComponent(w.instancia)}/token/${encodeURIComponent(w.token)}`,
  async enviar(w, msg) {
    if (!w.instancia || !w.token) throw new ErroCanal('Z-API sem instância ou token.');
    const r = await pedir(`${this.base(w)}/send-text`, {
      method: 'POST', headers: { 'Client-Token': w.client_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: msg.destino, message: msg.conteudo }),
    });
    return r?.messageId ?? r?.id ?? null;
  },
  async testar(w) {
    const r = await pedir(`${this.base(w)}/status`, { headers: { 'Client-Token': w.client_token } });
    return r?.connected ? 'Conectado.' : `Desconectado: ${r?.error ?? 'leia o QR Code na Z-API.'}`;
  },
};

const simulado = {
  async enviar() { return `sim-${crypto.randomUUID()}`; },
  async testar() { return 'Modo simulado: as mensagens são registradas, mas não saem do sistema.'; },
};

const PROVEDORES_WA = { oficial, evolution, zapi, simulado };

/* -------------------------------- SMS --------------------------------- */
async function enviarSms(s, msg) {
  if (s.provedor === 'simulado' || !s.url) return `sim-${crypto.randomUUID()}`;
  const r = await pedir(s.url, { method: 'POST', headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ to: msg.destino, message: msg.conteudo }) });
  return r?.id ?? null;
}

/* ------------------------------- E-mail ------------------------------- */
let transporte = null;
let chaveTransporte = '';
async function enviarEmail(e, empresa, msg) {
  if (!e.host) return `sim-${crypto.randomUUID()}`;
  const chave = JSON.stringify(e);
  if (!transporte || chave !== chaveTransporte) {
    transporte = require('nodemailer').createTransport({ host: e.host, port: Number(e.porta) || 587, secure: Number(e.porta) === 465, auth: e.usuario ? { user: e.usuario, pass: e.senha } : undefined });
    chaveTransporte = chave;
  }
  const info = await transporte.sendMail({ from: e.remetente || `${empresa} <${e.usuario}>`, to: msg.destino, subject: msg.assunto || empresa, text: msg.conteudo });
  return info.messageId ?? null;
}

/* -------------------------------- Fila -------------------------------- */

function dentroDoHorario(cfg, data = new Date()) {
  const { hhmm, diaSemana } = relogio(data);
  if (diaSemana === 0 && !cfg.enviar_domingo) return false;
  if (diaSemana === 6 && !cfg.enviar_sabado) return false;
  return hhmm >= cfg.horario_inicio && hhmm < cfg.horario_fim;
}

/** Coloca uma mensagem na fila. Sem destino válido ou cliente com opt-out, a mensagem já nasce como falha. */
function enfileirar(db, { empresaId, clienteId = null, canal, destino, conteudo, assunto = null, modeloId = null, waTemplate = null, waParametros = null, campanhaId = null, etapaId = null, usuarioId = null, agendadaPara = null }) {
  let dest = destino;
  let erro = null;
  if (canal === 'whatsapp' || canal === 'sms') dest = telefoneWhatsapp(destino);
  if (!dest) erro = canal === 'email' ? 'Cliente sem e-mail.' : 'Cliente sem telefone válido.';
  if (clienteId && !erro && db.prepare('SELECT opt_out FROM clientes WHERE id = ?').get(clienteId)?.opt_out) erro = 'Cliente pediu para não receber mensagens (opt-out).';
  const r = db.prepare(`INSERT INTO mensagens (empresa_id, cliente_id, direcao, canal, destino, assunto, conteudo, modelo_id, wa_template, wa_parametros, status, campanha_id, etapa_id, usuario_id, erro, agendada_para, criado_em)
    VALUES (?, ?, 'saida', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(empresaId, clienteId, canal, dest || String(destino ?? ''), assunto, conteudo, modeloId, waTemplate,
    waParametros ? JSON.stringify(waParametros) : null, erro ? 'falha' : 'fila', campanhaId, etapaId, usuarioId, erro, agendadaPara || agora(), agora());
  return { id: Number(r.lastInsertRowid), erro };
}

let processando = false;
/** Envia o que está na fila, respeitando o horário permitido (para envios automáticos) e o limite por minuto. */
async function processarFila(db, { segundos = 15 } = {}) {
  if (processando) return 0;
  processando = true;
  try {
    let enviados = 0;
    const empresas = db.prepare("SELECT DISTINCT m.empresa_id FROM mensagens m JOIN empresas e ON e.id = m.empresa_id WHERE m.status = 'fila' AND m.agendada_para <= ? AND e.status = 'ativa'").all(agora());
    for (const { empresa_id: empresaId } of empresas) {
    const cfg = lerConfig(db, empresaId);
    const lote = Math.max(1, Math.ceil((cfg.envios_por_minuto * segundos) / 60));
    const horario = dentroDoHorario(cfg);
    const lista = db.prepare(`SELECT m.*, mo.wa_idioma FROM mensagens m LEFT JOIN modelos mo ON mo.id = m.modelo_id
      LEFT JOIN campanhas c ON c.id = m.campanha_id
      WHERE m.empresa_id = ? AND m.status = 'fila' AND m.agendada_para <= ? AND (m.campanha_id IS NULL OR c.status = 'enviando')
        ${horario ? '' : 'AND m.usuario_id IS NOT NULL AND m.campanha_id IS NULL'}
      ORDER BY m.usuario_id IS NULL, m.id LIMIT ?`).all(empresaId, agora(), lote);
    for (const m of lista) {
      db.prepare("UPDATE mensagens SET status = 'enviando', tentativas = tentativas + 1 WHERE id = ?").run(m.id);
      try {
        let id;
        if (m.canal === 'whatsapp') {
          const w = cfg.whatsapp;
            const janela = !!db.prepare("SELECT 1 FROM mensagens WHERE empresa_id = ? AND direcao = 'entrada' AND canal = 'whatsapp' AND destino = ? AND criado_em >= ?")
            .get(empresaId, m.destino, new Date(Date.now() - 24 * 3600_000).toISOString());
          id = await (PROVEDORES_WA[w.provedor] ?? simulado).enviar(w, m, { janelaAberta: janela });
        } else if (m.canal === 'sms') id = await enviarSms(cfg.sms, m);
        else id = await enviarEmail(cfg.email, cfg.empresa_nome, m);
        const simul = String(id ?? '').startsWith('sim-');
        db.prepare('UPDATE mensagens SET status = ?, provedor_id = ?, enviada_em = ?, erro = NULL WHERE id = ?').run(simul ? 'entregue' : 'enviada', id, agora(), m.id);
        if (m.cliente_id) db.prepare('UPDATE clientes SET ultimo_contato_em = ? WHERE id = ?').run(agora(), m.cliente_id);
        enviados++;
      } catch (err) {
        const definitivo = m.tentativas + 1 >= 3 || /janela|sem |opt-out/i.test(err.message);
        db.prepare('UPDATE mensagens SET status = ?, erro = ?, agendada_para = ? WHERE id = ?')
          .run(definitivo ? 'falha' : 'fila', String(err.message).slice(0, 500), new Date(Date.now() + 60_000 * (m.tentativas + 1)).toISOString(), m.id);
      }
    }
    }
    // Campanhas sem nada na fila terminam.
    db.prepare(`UPDATE campanhas SET status = 'concluida', concluida_em = ? WHERE status = 'enviando'
      AND NOT EXISTS (SELECT 1 FROM mensagens WHERE campanha_id = campanhas.id AND status IN ('fila','enviando'))`).run(agora());
    return enviados;
  } finally {
    processando = false;
  }
}

/* ------------------------------ Webhooks ------------------------------ */

const STATUS = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'falha', SENT: 'enviada', RECEIVED: 'entregue', DELIVERY_ACK: 'entregue', READ: 'lida', READ_BY_ME: 'lida', PLAYED: 'lida', SERVER_ACK: 'enviada' };
const ORDEM = { fila: 0, enviando: 1, enviada: 2, entregue: 3, lida: 4, falha: 5 };

/** Converte o corpo do webhook (oficial, Evolution ou Z-API) em eventos: { tipo: 'mensagem'|'status', ... }. */
function lerWebhook(corpo) {
  const ev = [];
  for (const entry of corpo?.entry ?? []) {
    for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {};
      const nomes = Object.fromEntries((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages ?? []) {
        const texto = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? (m.type ? `[${m.type}]` : '');
        ev.push({ tipo: 'mensagem', telefone: m.from, texto, id: m.id, nome: nomes[m.from] });
      }
      for (const s of v.statuses ?? []) ev.push({ tipo: 'status', id: s.id, status: STATUS[s.status], erro: s.errors?.[0]?.title ?? s.errors?.[0]?.message });
    }
  }
  if (corpo?.event && corpo?.data) { // Evolution API
    const d = corpo.data;
    if (/messages[._]upsert/i.test(corpo.event) && !d.key?.fromMe) {
      ev.push({ tipo: 'mensagem', telefone: String(d.key?.remoteJid ?? '').split('@')[0], texto: d.message?.conversation ?? d.message?.extendedTextMessage?.text ?? '[mídia]', id: d.key?.id, nome: d.pushName });
    }
    if (/messages[._]update/i.test(corpo.event)) for (const u of [].concat(d)) ev.push({ tipo: 'status', id: u.keyId ?? u.key?.id, status: STATUS[u.status ?? u.update?.status] });
  }
  if (corpo?.phone && corpo?.text?.message && !corpo.fromMe) ev.push({ tipo: 'mensagem', telefone: corpo.phone, texto: corpo.text.message, id: corpo.messageId, nome: corpo.senderName }); // Z-API
  if (corpo?.status && Array.isArray(corpo?.ids)) for (const id of corpo.ids) ev.push({ tipo: 'status', id, status: STATUS[corpo.status] });
  return ev;
}

const OPT_OUT = /^\s*(sair|parar|pare|stop|cancelar envio|não quero mais|nao quero mais)\s*[.!]*\s*$/i;

function aplicarWebhook(db, empresaId, corpo) {
  const eventos = lerWebhook(corpo);
  for (const e of eventos) {
    if (e.tipo === 'status' && e.id && e.status) {
      const m = db.prepare('SELECT id, status FROM mensagens WHERE empresa_id = ? AND provedor_id = ?').get(empresaId, e.id);
      if (!m || (ORDEM[e.status] ?? 0) <= (ORDEM[m.status] ?? 0)) continue;
      db.prepare('UPDATE mensagens SET status = ?, erro = COALESCE(?, erro), lida_em = CASE WHEN ? = \'lida\' THEN ? ELSE lida_em END WHERE id = ?')
        .run(e.status, e.erro ?? null, e.status, agora(), m.id);
    } else if (e.tipo === 'mensagem' && e.telefone) {
      const tel = telefoneWhatsapp(e.telefone) ?? String(e.telefone);
      if (e.id && db.prepare("SELECT 1 FROM mensagens WHERE empresa_id = ? AND provedor_id = ? AND direcao = 'entrada'").get(empresaId, e.id)) continue;
      const fim = tel.slice(-8);
      const cli = db.prepare("SELECT id, nome FROM clientes WHERE empresa_id = ? AND (substr(whatsapp, -8) = ? OR substr(telefone, -8) = ?) ORDER BY id LIMIT 1").get(empresaId, fim, fim);
      db.prepare(`INSERT INTO mensagens (empresa_id, cliente_id, direcao, canal, destino, conteudo, status, provedor_id, agendada_para, criado_em)
        VALUES (?, ?, 'entrada', 'whatsapp', ?, ?, 'recebida', ?, ?, ?)`).run(empresaId, cli?.id ?? null, tel, String(e.texto ?? '').slice(0, 4000), e.id ?? null, agora(), agora());
      if (cli) {
        db.prepare('UPDATE clientes SET ultimo_contato_em = ? WHERE id = ?').run(agora(), cli.id);
        if (OPT_OUT.test(e.texto ?? '')) {
          db.prepare('UPDATE clientes SET opt_out = 1 WHERE id = ?').run(cli.id);
          ocorrencia(db, cli.id, 'whatsapp', 'Cliente pediu para não receber mais mensagens (opt-out).', { resultado: 'opt_out' });
        }
      }
    }
  }
  return eventos.length;
}

/** Assinatura do webhook oficial (X-Hub-Signature-256) com o App Secret. */
function assinaturaValida(appSecret, bruto, cabecalho) {
  if (!appSecret) return true;
  const esperado = `sha256=${crypto.createHmac('sha256', appSecret).update(bruto ?? '').digest('hex')}`;
  const a = Buffer.from(esperado);
  const b = Buffer.from(String(cabecalho ?? ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { enfileirar, processarFila, dentroDoHorario, aplicarWebhook, lerWebhook, assinaturaValida, PROVEDORES_WA, ErroCanal };
