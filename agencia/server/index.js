'use strict';

// Primeiro de tudo: se uma atualização recém-instalada não sobe, a guarda volta sozinha para a versão anterior.
const guarda = require('./lib/guardaAtualizacao');
guarda.aoIniciar();

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');

const db = abrir();
criarApp(db).listen(config.port, () => {
  console.log(`[Agência] Portal: http://localhost:${config.port}${config.basePath}/`);
  guarda.aoAtender();
});
