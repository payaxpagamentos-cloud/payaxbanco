'use strict';

// Primeiro de tudo: se uma atualização recém-instalada não sobe, a guarda volta sozinha para a versão anterior.
const guarda = require('./lib/guardaAtualizacao');
guarda.aoIniciar();

const config = require('./config');
const { abrir } = require('./db');
const { criarApp } = require('./app');

const db = abrir();
const servidor = criarApp(db).listen(config.port, () => {
  console.log(`[Agência] Portal: http://localhost:${config.port}${config.basePath}/`);
  guarda.aoAtender();
});
// Anexos grandes (vídeo pelo celular) podem levar mais que os 5 minutos padrão para subir.
servidor.requestTimeout = 30 * 60 * 1000;
