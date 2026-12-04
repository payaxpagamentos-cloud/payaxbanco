'use strict';

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');
const { Fila } = require('./motor/fila');

const db = abrir();
const fila = new Fila(db);
criarApp(db, { fila }).listen(config.port, () => console.log(`[Security] Painel: http://localhost:${config.port}${config.basePath}/`));
if (config.scan.filaAutomatica) fila.iniciar();
