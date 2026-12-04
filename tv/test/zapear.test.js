'use strict';

/**
 * Trocar de canal sem sair do player (public/js/zapear.js): qual é o canal vizinho na ordem da
 * lista e quando um movimento do dedo conta como deslize de lado.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Módulo do navegador (ESM) numa pasta que o Node lê como CommonJS: carregado pelo conteúdo.
let modulo = null;
const carregar = async () => {
  if (!modulo) {
    const fonte = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'zapear.js'), 'utf8');
    modulo = await import(`data:text/javascript;base64,${Buffer.from(fonte).toString('base64')}`);
  }
  return modulo;
};

// A ordem de verdade da TV aberta: 2, 4, 5, 7 — os números pulam, a lista não.
const CANAIS = [
  { id: 10, numero: 2, nome: 'Cultura' },
  { id: 11, numero: 4, nome: 'SBT' },
  { id: 12, numero: 5, nome: 'Globo' },
  { id: 13, numero: 7, nome: 'Record' },
];

test('o próximo canal é o seguinte da lista, não o número seguinte', async () => {
  const { vizinho } = await carregar();
  assert.equal(vizinho(CANAIS, 10, 1).numero, 4);
  assert.equal(vizinho(CANAIS, 11, 1).numero, 5);
  assert.equal(vizinho(CANAIS, 12, 1).numero, 7);
  assert.equal(vizinho(CANAIS, 12, -1).numero, 4);
});

test('no fim da lista volta para o começo, e do começo vai para o fim', async () => {
  const { vizinho } = await carregar();
  assert.equal(vizinho(CANAIS, 13, 1).numero, 2);
  assert.equal(vizinho(CANAIS, 10, -1).numero, 7);
});

test('canal bloqueado pelo plano é pulado', async () => {
  const { vizinho } = await carregar();
  const lista = [CANAIS[0], { ...CANAIS[1], bloqueado: true }, { ...CANAIS[2], bloqueado: true }, CANAIS[3]];
  assert.equal(vizinho(lista, 10, 1).numero, 7);
  assert.equal(vizinho(lista, 13, -1).numero, 2);
});

test('sem outro canal para onde ir, não troca', async () => {
  const { vizinho } = await carregar();
  assert.equal(vizinho([CANAIS[0]], 10, 1), null);
  assert.equal(vizinho([], 10, 1), null);
  assert.equal(vizinho(null, 10, 1), null);
  assert.equal(vizinho([CANAIS[0], { ...CANAIS[1], bloqueado: true }], 10, 1), null);
});

test('canal que saiu da lista enquanto tocava: próximo é o primeiro, anterior é o último', async () => {
  const { vizinho } = await carregar();
  assert.equal(vizinho(CANAIS, 999, 1).numero, 2);
  assert.equal(vizinho(CANAIS, 999, -1).numero, 7);
});

test('deslize: dedo para a esquerda é o próximo canal, para a direita é o anterior', async () => {
  const { lerDeslize } = await carregar();
  assert.equal(lerDeslize({ dx: -120, dy: 10, ms: 200 }), 1);
  assert.equal(lerDeslize({ dx: 120, dy: -15, ms: 200 }), -1);
});

test('toque, arrasto inclinado e dedo parado na tela não trocam de canal', async () => {
  const { lerDeslize } = await carregar();
  assert.equal(lerDeslize({ dx: -20, dy: 2, ms: 120 }), 0, 'curto demais: é um toque');
  assert.equal(lerDeslize({ dx: -90, dy: 80, ms: 200 }), 0, 'na diagonal');
  assert.equal(lerDeslize({ dx: 5, dy: 200, ms: 200 }), 0, 'para cima ou para baixo');
  assert.equal(lerDeslize({ dx: -200, dy: 0, ms: 2500 }), 0, 'lento demais');
});
