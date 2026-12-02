'use strict';

// Atualização pelo portal: testada numa CÓPIA da instalação (AGENCIA_RAIZ_ATUALIZACAO), nunca no código de verdade.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ORIGEM = path.join(__dirname, '..');
const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'agencia-raiz-'));
process.env.AGENCIA_RAIZ_ATUALIZACAO = RAIZ;
process.env.NODE_ENV = 'test';
process.env.AGENCIA_SECRET = 'segredo-de-teste';

let atualizador, guarda;
const TRABALHO = fs.mkdtempSync(path.join(os.tmpdir(), 'agencia-pacotes-'));

/** Monta um zip de atualização a partir do código atual, com a versão e uma alteração opcional. */
function pacote(versao, mexer) {
  const dir = path.join(TRABALHO, `p-${versao}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'agencia'), { recursive: true });
  for (const p of ['server', 'public']) fs.cpSync(path.join(ORIGEM, p), path.join(dir, 'agencia', p), { recursive: true });
  fs.writeFileSync(path.join(dir, 'agencia', 'server', 'versao.json'), JSON.stringify({ versao }));
  mexer?.(path.join(dir, 'agencia'));
  const zip = path.join(TRABALHO, `${versao}.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync('zip', ['-qr', zip, 'agencia'], { cwd: dir });
  return fs.readFileSync(zip);
}

before(() => {
  for (const p of ['server', 'public']) fs.cpSync(path.join(ORIGEM, p), path.join(RAIZ, p), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, 'server', 'versao.json'), JSON.stringify({ versao: 'v1' }));
  fs.symlinkSync(path.join(ORIGEM, 'node_modules'), path.join(RAIZ, 'node_modules'));
  atualizador = require('../server/lib/atualizador');
  guarda = require('../server/lib/guardaAtualizacao');
});
after(() => fs.rmSync(RAIZ, { recursive: true, force: true }));

test('instala a versão nova, guarda a anterior e marca para a guarda', () => {
  const out = atualizador.aplicar(pacote('v2', (b) => fs.appendFileSync(path.join(b, 'public', 'index.html'), '<!-- v2 -->')));
  assert.deepEqual(out, { versao: 'v2', anterior: 'v1' });
  assert.equal(atualizador.versaoAtual(), 'v2');
  assert.match(fs.readFileSync(path.join(RAIZ, 'public', 'index.html'), 'utf8'), /v2/);
  assert.equal(atualizador.estado().backups, 1);
  assert.equal(guarda.pendente().de, 'v1');
});

test('recusa pacote com erro na tela ou no servidor, sem mexer em nada', () => {
  assert.throws(() => atualizador.aplicar(pacote('v3', (b) => fs.appendFileSync(path.join(b, 'public', 'js', 'app.js'), '\nconst = ;'))), /tela tem um arquivo com erro/);
  assert.throws(() => atualizador.aplicar(pacote('v4', (b) => fs.appendFileSync(path.join(b, 'server', 'app.js'), '\nfunction ('))), /arquivo com erro/);
  assert.equal(atualizador.versaoAtual(), 'v2');
  assert.throws(() => atualizador.aplicar(Buffer.from('não é zip'.repeat(100))), /não é um .zip/);
});

test('voltar versão restaura a anterior', () => {
  const out = atualizador.reverter();
  assert.equal(out.versao, 'v1');
  assert.doesNotMatch(fs.readFileSync(path.join(RAIZ, 'public', 'index.html'), 'utf8'), /v2/);
});

test('a guarda volta sozinha quando a versão nova não sobe', () => {
  atualizador.aplicar(pacote('v5'));
  const p = guarda.pendente();
  assert.equal(p.de, 'v1');
  assert.equal(guarda.restaurar({ ...p, tentativas: 2, erro: 'Cannot find module x' }), true);
  assert.equal(atualizador.versaoAtual(), 'v1');
  assert.equal(guarda.ultimaFalha().versao, 'v5');
});
