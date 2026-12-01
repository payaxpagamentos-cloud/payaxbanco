'use strict';

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');
const { enviarLembretes } = require('./lib/lembretes');
const { gerarMensalidades } = require('./lib/beneficios');

const db = abrir();
criarApp(db).listen(config.port, () => {
  console.log(`[Salão] Sistema em http://localhost:${config.port}${config.basePath}/`);
});

// Lembretes pelo WhatsApp: confere a cada minuto, mesmo sem ninguém usando o sistema.
let rodando = false;
setInterval(async () => {
  if (rodando) return;
  rodando = true;
  try { gerarMensalidades(db); await enviarLembretes(db); } catch (err) { console.error('[Salão] Falha nos lembretes:', err.message); } finally { rodando = false; }
}, 60_000).unref();
