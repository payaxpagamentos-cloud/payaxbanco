'use strict';

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');
const { enviarLembretes } = require('./lib/lembretes');
const { marcarFaltas } = require('./lib/encaixes');
const { gerarMensalidades } = require('./lib/beneficios');

// Multi-clientes (padrão): painel master + um banco por salão. SALAO_MULTI=0: um salão só.
let saloes;
if (config.multi) {
  const { abrirMaster } = require('./master/db');
  const { criarGerenciador } = require('./master/saloes');
  const ger = criarGerenciador(abrirMaster());
  criarApp(ger).listen(config.port, () => console.log(`[Ficou Marcado] Multi-clientes em http://localhost:${config.port}${config.basePath}/`));
  saloes = () => {
    // Mensalidades dos salões e suspensão automática por atraso.
    try {
      const cob = require('./master/cobranca');
      cob.gerarFaturas(ger.master);
      cob.aplicarSuspensoes(ger.master);
    } catch (err) { console.error('[Ficou Marcado] Falha na cobrança dos salões:', err.message); }
    return ger.ativos().map((t) => t.db);
  };
} else {
  const db = abrir();
  criarApp(db).listen(config.port, () => console.log(`[Ficou Marcado] Sistema em http://localhost:${config.port}${config.basePath}/`));
  saloes = () => [db];
}

// Mensalidades e lembretes pelo WhatsApp de todos os salões: confere a cada minuto, mesmo sem ninguém usando o sistema.
let rodando = false;
setInterval(async () => {
  if (rodando) return;
  rodando = true;
  try {
    for (const db of saloes()) {
      try { gerarMensalidades(db); marcarFaltas(db); await enviarLembretes(db); } catch (err) { console.error('[Ficou Marcado] Falha nos lembretes:', err.message); }
    }
  } finally { rodando = false; }
}, 60_000).unref();
