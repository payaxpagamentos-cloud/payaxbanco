'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { lerConfig } = require('../db');
const whatsapp = require('../lib/whatsapp');

/** POST /api/whatsapp/webhook/:token — eventos da Evolution API (mensagens, conexão, QR Code). */
module.exports = (db) => {
  const r = express.Router();
  r.post('/:token', async (req, res) => {
    const esperado = Buffer.from(lerConfig(db).webhook_token ?? '');
    const recebido = Buffer.from(String(req.params.token));
    if (!esperado.length || esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) {
      return res.status(404).json({ erro: 'Não encontrado.' });
    }
    try {
      await whatsapp.processarWebhook(db, req.body);
    } catch (err) {
      console.error('[Salão] Webhook do WhatsApp:', err);
    }
    // Responde sempre 200 para a Evolution não ficar reenviando.
    res.json({ ok: true });
  });
  return r;
};
