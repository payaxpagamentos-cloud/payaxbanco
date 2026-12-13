'use strict';

const config = require('./config');
const { abrir, lerConfig } = require('./db');
const { criarApp } = require('./app');
const { rodar } = require('./lib/motor');
const { processarFila } = require('./lib/canais');
const { sincronizar } = require('./lib/ixc');

const db = abrir();
criarApp(db).listen(config.port, () => {
  console.log(`[Manager Cob] Painel: http://localhost:${config.port}${config.basePath}/`);
});

// Fila de envio (WhatsApp, e-mail, SMS).
setInterval(() => processarFila(db, { segundos: config.filaSegundos }).catch((e) => console.error('[Fila]', e.message)), config.filaSegundos * 1000).unref();

// Motor da régua, birôs, promessas e acordos.
const motor = () => rodar(db).catch((e) => console.error('[Motor]', e.message));
setTimeout(motor, 5_000).unref();
setInterval(motor, config.motorMinutos * 60_000).unref();

// Sincronização com o IXC no intervalo de cada empresa.
const ultimaSync = new Map();
setInterval(async () => {
  for (const e of db.prepare("SELECT id, modulos FROM empresas WHERE status = 'ativa'").all()) {
    const ixc = lerConfig(db, e.id).ixc;
    if (!ixc.ativo || !ixc.url || !ixc.token) continue;
    if (Date.now() - (ultimaSync.get(e.id) ?? 0) < Math.max(0.25, Number(ixc.sincronizar_horas) || 1) * 3600_000) continue;
    ultimaSync.set(e.id, Date.now());
    await sincronizar(db, e.id).catch((err) => console.error(`[IXC] Empresa ${e.id}:`, err.message));
  }
}, 60_000).unref();
