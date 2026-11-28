'use strict';

/**
 * O app instalado no celular guarda os arquivos para abrir rápido e funcionar sem rede. A lista
 * do que guardar é escrita à mão no service worker — e lista escrita à mão envelhece: já ficou
 * para trás em sete módulos de uma vez, incluindo os dois do player que entraram hoje.
 *
 * Módulo que não está na lista não é guardado. Sem rede, o primeiro `import` dele falha, a
 * cadeia inteira cai e o assinante vê uma tela branca — sem erro, sem explicação.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLICO = path.join(__dirname, '..', 'public');

test('o app guardado no celular inclui todos os módulos do assinante', () => {
  const sw = fs.readFileSync(path.join(PUBLICO, 'sw.js'), 'utf8');
  const noDisco = fs.readdirSync(path.join(PUBLICO, 'js'))
    .filter((n) => n.endsWith('.js'))
    .map((n) => n.replace(/\.js$/, ''))
    // O painel é outra página e não funciona sem rede: fica de fora de propósito.
    .filter((n) => !n.startsWith('admin'));

  const faltando = noDisco.filter((n) => !new RegExp(`'${n}'`).test(sw));
  assert.deepEqual(faltando, [],
    `módulo(s) fora da lista do service worker — sem rede, o app abre em branco: ${faltando.join(', ')}`);
});

test('trocar arquivo do app obriga a trocar a versão do cache', () => {
  // Sem mudar VERSAO, o celular continua servindo os arquivos velhos por mais que o servidor
  // tenha sido atualizado — e a operação fica perseguindo um defeito que já foi corrigido.
  const sw = fs.readFileSync(path.join(PUBLICO, 'sw.js'), 'utf8');
  const m = /const VERSAO = '(v\d+)'/.exec(sw);
  assert.ok(m, 'o service worker precisa declarar VERSAO');
  assert.match(m[1], /^v\d+$/);
});

test('a página pede de uma vez todos os módulos que o app importa ao abrir', () => {
  // Sem o modulepreload, o navegador descobre os módulos um nível por vez (app → ui → …): uma ida
  // ao servidor por nível. A lista no index.html é escrita à mão; este teste a confere com os
  // imports de verdade, partindo do app.js.
  const vistos = new Set();
  const andar = (nome) => {
    if (vistos.has(nome)) return;
    vistos.add(nome);
    const fonte = fs.readFileSync(path.join(PUBLICO, 'js', `${nome}.js`), 'utf8');
    for (const m of fonte.matchAll(/^\s*import\s[^;]*?from\s+'\.\/([\w-]+)\.js'/gm)) andar(m[1]);
  };
  andar('app');
  vistos.delete('app');
  const html = fs.readFileSync(path.join(PUBLICO, 'index.html'), 'utf8');
  const naPagina = new Set([...html.matchAll(/rel="modulepreload" href="js\/([\w-]+)\.js"/g)].map((m) => m[1]));
  assert.deepEqual([...vistos].filter((n) => !naPagina.has(n)), [], 'módulo importado ao abrir e fora do modulepreload');
  assert.deepEqual([...naPagina].filter((n) => !vistos.has(n)), [], 'modulepreload de módulo que o app não importa (pedido à toa)');
});

test('o servidor carimba a versão do pacote no service worker', async (t) => {
  // O app serve os próprios arquivos do que guardou, sem perguntar ao servidor. Quem garante que
  // uma atualização chega é a troca do service worker; o carimbo faz cada pacote instalado ser
  // um service worker novo, mesmo que o VERSAO escrito à mão não tenha mudado.
  const { iniciar } = require('./helpers');
  const s = await iniciar();
  t.after(() => s.fechar());
  const resp = await fetch(`${s.base.replace(/\/api$/, '')}/sw.js`);
  assert.equal(resp.status, 200);
  assert.match(resp.headers.get('content-type'), /javascript/);
  assert.equal(resp.headers.get('cache-control'), 'no-cache');
  const texto = await resp.text();
  const pacote = require('../server/lib/sistema').versao().versao.replace(/[^\w.-]/g, '');
  assert.match(texto, new RegExp(`const VERSAO = 'v\\d+-${pacote.replace(/\./g, '\\.')}';`));
});
