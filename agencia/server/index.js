'use strict';

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');

const db = abrir();
criarApp(db).listen(config.port, () => {
  console.log(`[Agência] Portal: http://localhost:${config.port}${config.basePath}/`);
});
