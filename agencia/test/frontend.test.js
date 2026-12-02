'use strict';

// Confere a sintaxe dos arquivos da tela (módulos do navegador): um erro aqui deixa o portal em branco.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pasta = path.join(__dirname, '..', 'public', 'js');
for (const arquivo of fs.readdirSync(pasta).filter((f) => f.endsWith('.js'))) {
  test(`sintaxe de public/js/${arquivo}`, () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: fs.readFileSync(path.join(pasta, arquivo)) });
    assert.equal(r.status, 0, r.stderr.toString());
  });
}
