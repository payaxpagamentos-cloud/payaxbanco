'use strict';

const config = require('../config');
const { ErroNegocio } = require('./erros');

/**
 * Cliente da Evolution API (WhatsApp). Segue a v2 e tenta o formato da v1 quando a v2 recusa o corpo.
 * cfg: { url, apikey, instancia } — vem das configurações do sistema (menu WhatsApp).
 */
function criarCliente(cfg) {
  const base = String(cfg.url || '').trim().replace(/\/+$/, '');
  const instancia = encodeURIComponent(cfg.instancia || 'salao');
  const configurado = Boolean(base && cfg.apikey);

  async function chamar(metodo, caminho, corpo, { tolerar = [] } = {}) {
    if (!configurado) throw new ErroNegocio('Configure o endereço e a chave (API key) da Evolution API.', 400);
    let resp;
    try {
      resp = await fetch(base + caminho, {
        method: metodo,
        headers: { apikey: cfg.apikey, 'Content-Type': 'application/json' },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: AbortSignal.timeout(config.evolution.timeoutMs),
      });
    } catch (err) {
      throw new ErroNegocio(`Não foi possível falar com a Evolution API (${err.name === 'TimeoutError' ? 'tempo esgotado' : err.cause?.code || err.message}).`, 502);
    }
    const texto = await resp.text();
    let dados = null;
    try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { texto }; }
    if (!resp.ok && !tolerar.includes(resp.status)) {
      const msg = dados?.response?.message ?? dados?.message ?? dados?.error ?? texto;
      const err = new ErroNegocio(`Evolution API respondeu ${resp.status}: ${String(Array.isArray(msg) ? msg.flat().join('; ') : typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 200)}`, 502);
      err.statusEvolution = resp.status;
      throw err;
    }
    return { status: resp.status, dados };
  }

  /** 'open' (conectado), 'connecting' (aguardando QR), 'close' (desconectado) ou 'inexistente'. */
  async function estado() {
    const r = await chamar('GET', `/instance/connectionState/${instancia}`, undefined, { tolerar: [404] });
    if (r.status === 404) return 'inexistente';
    return r.dados?.instance?.state ?? r.dados?.state ?? 'close';
  }

  async function criar() {
    const r = await chamar('POST', '/instance/create', { instanceName: cfg.instancia, qrcode: true, integration: 'WHATSAPP-BAILEYS' }, { tolerar: [403, 409] });
    return r.dados;
  }

  /** Pede o QR Code de conexão. Devolve { base64, code, pairingCode } ou { conectado: true }. */
  async function conectar() {
    const r = await chamar('GET', `/instance/connect/${instancia}`);
    const d = r.dados ?? {};
    if (d.instance?.state === 'open') return { conectado: true };
    const base64 = d.base64 ?? d.qrcode?.base64 ?? null;
    return { base64: base64 && !base64.startsWith('data:') ? `data:image/png;base64,${base64}` : base64, code: d.code ?? null, pairingCode: d.pairingCode ?? null };
  }

  /** Número e nome do perfil conectado (quando disponível). */
  async function perfil() {
    const r = await chamar('GET', `/instance/fetchInstances?instanceName=${instancia}`, undefined, { tolerar: [404] });
    const lista = Array.isArray(r.dados) ? r.dados : [r.dados].filter(Boolean);
    const i = lista[0]?.instance ?? lista[0] ?? {};
    const jid = i.ownerJid ?? i.owner ?? i.number ?? '';
    return { numero: String(jid).split('@')[0] || null, nome: i.profileName ?? null, foto: i.profilePicUrl ?? i.profilePictureUrl ?? null };
  }

  /** Todas as instâncias do servidor Evolution: nome -> { estado, numero } (painel master). */
  async function listarInstancias() {
    const r = await chamar('GET', '/instance/fetchInstances');
    const lista = Array.isArray(r.dados) ? r.dados : [];
    return Object.fromEntries(lista.map((x) => {
      const i = x.instance ?? x;
      const nome = i.name ?? i.instanceName;
      const jid = i.ownerJid ?? i.owner ?? '';
      return [nome, { estado: i.connectionStatus ?? i.status ?? i.state ?? null, numero: String(jid).split('@')[0] || null, perfil: i.profileName ?? null }];
    }));
  }

  const desconectar = () => chamar('DELETE', `/instance/logout/${instancia}`, undefined, { tolerar: [400, 404] });
  const excluir = () => chamar('DELETE', `/instance/delete/${instancia}`, undefined, { tolerar: [404] });

  /** Aponta o webhook da instância para o sistema (mensagens recebidas, conexão e QR Code). */
  async function definirWebhook(url) {
    const events = ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'];
    try {
      return await chamar('POST', `/webhook/set/${instancia}`, {
        webhook: { enabled: true, url, byEvents: false, base64: false, webhookByEvents: false, webhookBase64: false, events },
      });
    } catch (err) {
      if (err.statusEvolution !== 400) throw err;
      return chamar('POST', `/webhook/set/${instancia}`, { enabled: true, url, webhook_by_events: false, events });
    }
  }

  /** Envia texto. `numero` só com dígitos (DDI + DDD + número). Devolve o id da mensagem no WhatsApp. */
  async function enviarTexto(numero, texto) {
    let r;
    try {
      r = await chamar('POST', `/message/sendText/${instancia}`, { number: numero, text: texto });
    } catch (err) {
      if (err.statusEvolution !== 400 || /exists/i.test(err.message)) throw err;
      r = await chamar('POST', `/message/sendText/${instancia}`, { number: numero, options: { delay: 0 }, textMessage: { text: texto } });
    }
    return r.dados?.key?.id ?? null;
  }

  return { configurado, estado, criar, conectar, perfil, desconectar, excluir, definirWebhook, enviarTexto, listarInstancias };
}

module.exports = { criarCliente };
