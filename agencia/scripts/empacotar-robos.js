'use strict';

// Gera dist/robos-konquiste.zip: os funcionários-robôs (CLAUDE.md, .claude/agents e commands, bases das marcas,
// ferramentas) prontos para trabalhar no servidor ao lado do portal. Uso: node scripts/empacotar-robos.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const raiz = path.join(__dirname, '..', '..');
const saida = path.join(__dirname, '..', 'dist');
const pasta = path.join(saida, 'robos');
fs.rmSync(pasta, { recursive: true, force: true });
fs.mkdirSync(path.join(pasta, '.claude'), { recursive: true });

fs.copyFileSync(path.join(raiz, 'CLAUDE.md'), path.join(pasta, 'CLAUDE.md'));
for (const d of ['agents', 'commands']) fs.cpSync(path.join(raiz, '.claude', d), path.join(pasta, '.claude', d), { recursive: true });
fs.copyFileSync(path.join(__dirname, 'robos', 'settings.json'), path.join(pasta, '.claude', 'settings.json'));
fs.cpSync(path.join(raiz, 'clientes'), path.join(pasta, 'clientes'), { recursive: true });
fs.cpSync(path.join(raiz, 'ferramentas'), path.join(pasta, 'ferramentas'), { recursive: true });
// Entregas que ainda não estão no servidor: o instalador copia sem sobrescrever as que já existem.
// Vai em "entregas-novas" (não em "entregas", que no servidor é o atalho para a pasta do portal): assim o unzip nunca
// sobrescreve uma entrega que já está lá (por exemplo, uma que a dona já aprovou na sala).
fs.cpSync(path.join(raiz, 'entregas'), path.join(pasta, 'entregas-novas'), { recursive: true });
for (const f of ['instalar.sh', 'expediente.sh', 'sala.sh', 'LEIA-ME-ROBOS.txt']) fs.copyFileSync(path.join(__dirname, 'robos', f), path.join(pasta, f));
fs.chmodSync(path.join(pasta, 'instalar.sh'), 0o755);
fs.chmodSync(path.join(pasta, 'expediente.sh'), 0o755);
fs.chmodSync(path.join(pasta, 'sala.sh'), 0o755);

// Nome com a versão (data + commit), para não confundir com um zip antigo baixado com o mesmo nome.
let commit = 'sem-git';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: raiz }).toString().trim(); } catch { /* fora do git */ }
const versao = `${new Date().toISOString().slice(0, 10)}-${commit}`;
fs.writeFileSync(path.join(pasta, 'VERSAO.txt'), `${versao}\n`);
for (const f of fs.readdirSync(saida)) if (/^robos-konquiste.*\.zip$/.test(f)) fs.rmSync(path.join(saida, f));
const zip = path.join(saida, `robos-konquiste-${versao}.zip`);
execFileSync('zip', ['-qr', zip, 'robos'], { cwd: saida });
console.log(`Robôs: ${zip} (${Math.round(fs.statSync(zip).size / 1024)} KB)`);
