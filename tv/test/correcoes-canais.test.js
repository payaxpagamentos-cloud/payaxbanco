'use strict';

/**
 * Correções de cadastro que chegam com o pacote (server/lib/correcoes-canais.js): o sinal que o
 * fornecedor chama de REALITY é o GNT. O canal é renomeado e ganha o logo certo, uma vez, sem
 * tocar no que a operação já tiver mudado.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
require('./helpers');
const { abrir, lerConfig } = require('../server/db');
const correcoes = require('../server/lib/correcoes-canais');

const SRT = (origem) => `srt://45.190.156.152:5000?streamid=#!::r=${origem},m=request&latency=2000000`;
const novoCanal = (db, numero, nome, url, idEpg = null) => db.prepare(`INSERT INTO canais (numero, nome, slug, categoria, fonte, url_hls, ordem, ativo, id_epg, criado_em, atualizado_em)
  VALUES (?, ?, ?, 'variedades', 'rtmp', ?, ?, 1, ?, ?, ?)`).run(numero, nome, nome.toLowerCase().replace(/[^a-z0-9]+/g, '-'), url, numero, idEpg, new Date().toISOString(), new Date().toISOString()).lastInsertRowid;
const canal = (db, id) => db.prepare('SELECT * FROM canais WHERE id = ?').get(id);

test('o identificador do canal na origem do fornecedor', () => {
  assert.equal(correcoes.origemDe(SRT('REALITY')), 'REALITY');
  assert.equal(correcoes.origemDe(SRT('UNIVERSAL_REALITY')), 'UNIVERSAL_REALITY');
  assert.equal(correcoes.origemDe('https://origem.test/reality.m3u8'), null);
  assert.equal(correcoes.origemDe(null), null);
});

test('o sinal REALITY do fornecedor é o GNT: o canal muda de nome e de logo, uma vez só', () => {
  const db = abrir(':memory:');
  const id = novoCanal(db, 46, 'Reality', SRT('REALITY'), 'reality.antigo');
  const universal = novoCanal(db, 170, 'Universal Reality', SRT('UNIVERSAL_REALITY'));
  db.prepare('INSERT INTO programas (canal_id, titulo, inicio, fim, classificacao, ao_vivo, criado_em) VALUES (?, ?, ?, ?, 0, 0, ?)')
    .run(id, 'Grade do nome errado', '2026-12-04T10:00:00.000Z', '2026-12-04T11:00:00.000Z', new Date().toISOString());

  // Com o servidor subindo não se espera por programa de fora: a claridade do logo vem anotada
  // na correção, e o ffmpeg (aqui, um que nunca responde) não é chamado.
  const config = require('../server/config');
  const ffmpegDeVerdade = config.ffmpeg;
  config.ffmpeg = path.join(__dirname, 'ffmpeg-falso.js');
  const t0 = Date.now();
  try { assert.deepEqual(correcoes.aplicar(db), ['GNT']); } finally { config.ffmpeg = ffmpegDeVerdade; }
  assert.ok(Date.now() - t0 < 3000, `a correção levou ${Date.now() - t0} ms`);
  const depois = canal(db, id);
  assert.equal(depois.logo_luz, 0.98);
  assert.equal(depois.nome, 'GNT');
  assert.equal(depois.numero, 46, 'o número que o assinante já decorou não muda');
  assert.equal(depois.slug, 'reality', 'nem o endereço interno do canal');
  assert.equal(depois.url_hls, SRT('REALITY'), 'nem o sinal');
  assert.equal(depois.id_epg, null, 'a grade é ligada de novo, pelo nome certo');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM programas WHERE canal_id = ?').get(id).n, 0);
  // O logo é o arquivo que vai no pacote.
  const arquivo = path.join(__dirname, '..', 'logos-canais', '16-gnt.png');
  const soma = crypto.createHash('sha256').update(fs.readFileSync(arquivo)).digest('hex');
  assert.equal(db.prepare('SELECT sha256 FROM midias WHERE id = ?').get(depois.logo_midia_id).sha256, soma);
  assert.equal(canal(db, universal).nome, 'Universal Reality', 'o outro canal com "Reality" no nome não é tocado');
  assert.match(lerConfig(db).correcoes_canais, /reality-e-o-gnt/);

  // De novo: nada a fazer, e o logo não é gravado outra vez.
  const midias = db.prepare('SELECT COUNT(*) n FROM midias').get().n;
  assert.deepEqual(correcoes.aplicar(db), []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM midias').get().n, midias);
  // A operação resolve chamar o canal de outra coisa: fica como ela deixou.
  db.prepare("UPDATE canais SET nome = 'Reality' WHERE id = ?").run(id);
  assert.deepEqual(correcoes.aplicar(db), []);
  assert.equal(canal(db, id).nome, 'Reality');
  db.close();
});

test('correção não se aplica a canal que não é o do fornecedor, nem cria dois canais com o mesmo nome', () => {
  // Um "Reality" de outra origem é outro canal.
  const outro = abrir(':memory:');
  const a = novoCanal(outro, 46, 'Reality', 'https://origem.test/reality.m3u8');
  assert.deepEqual(correcoes.aplicar(outro), []);
  assert.equal(canal(outro, a).nome, 'Reality');
  // Fica anotada: um canal do fornecedor importado depois já nasce com o nome certo (ver abaixo).
  assert.match(lerConfig(outro).correcoes_canais, /reality-e-o-gnt/);
  outro.close();

  // A operação já tinha criado o GNT à mão: o "Reality" não vira um segundo GNT.
  const db = abrir(':memory:');
  const b = novoCanal(db, 46, 'Reality', SRT('REALITY'));
  novoCanal(db, 41, 'GNT', 'https://origem.test/gnt.m3u8');
  assert.deepEqual(correcoes.aplicar(db), []);
  assert.equal(canal(db, b).nome, 'Reality');
  db.close();

  // Sem a pasta dos logos (instalação fora do padrão), o nome é corrigido assim mesmo.
  const semPasta = abrir(':memory:');
  const c = novoCanal(semPasta, 46, 'Reality', SRT('REALITY'));
  assert.deepEqual(correcoes.aplicar(semPasta, { pasta: path.join(__dirname, 'pasta-que-nao-existe') }), ['GNT']);
  assert.equal(canal(semPasta, c).nome, 'GNT');
  assert.equal(canal(semPasta, c).logo_midia_id, null);
  semPasta.close();
});

test('lista do fornecedor: o sinal REALITY já é importado como GNT, no canal 46', () => {
  const fornecedor = require('../server/lib/canais-fornecedor');
  const texto = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'canais-fornecedor.txt'), 'utf8');
  const { canais } = fornecedor.montar(texto);
  const gnt = canais.find((x) => x.nome === 'GNT');
  assert.ok(gnt, 'o GNT está na lista');
  assert.equal(gnt.numero, 46);
  assert.equal(gnt.categoria, 'variedades');
  assert.match(gnt.endereco, /r=REALITY,/);
  assert.equal(canais.find((x) => x.nome === 'Reality'), undefined);
  assert.ok(canais.find((x) => x.nome === 'Universal Reality'));
});

test('grade: depois da correção o GNT é ligado à grade pelo nome', () => {
  const epg = require('../server/lib/epg');
  const db = abrir(':memory:');
  const id = novoCanal(db, 46, 'Reality', SRT('REALITY'));
  correcoes.aplicar(db);
  const xmltv = (minutos) => `${new Date(Date.now() + minutos * 60_000).toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0000`;
  const r = epg.importarXmltv(db, `<?xml version="1.0"?><tv><channel id="GNT.br"><display-name>GNT HD</display-name></channel>
    <programme start="${xmltv(-30)}" stop="${xmltv(30)}" channel="GNT.br"><title>Saia Justa</title></programme></tv>`);
  assert.equal(r.casados, 1);
  assert.equal(canal(db, id).id_epg, 'GNT.br');
  assert.equal(epg.noAr(db, id).titulo, 'Saia Justa');
  db.close();
});
