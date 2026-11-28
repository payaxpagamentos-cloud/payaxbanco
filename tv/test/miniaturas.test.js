'use strict';

/**
 * As versões menores das imagens (lib/miniaturas.js): `?l=<largura>` na rota da arte entrega um
 * WebP reduzido em vez do arquivo original. O que importa aqui: a versão menor é mesmo menor, o
 * original continua disponível, e nada quebra quando a redução não é possível.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { iniciar } = require('./helpers');
const miniaturas = require('../server/lib/miniaturas');

const FOTO = fs.readFileSync(path.join(__dirname, '../public/img/temas/esportes-futebol.jpg'));
// Sem ffmpeg com WebP na máquina dos testes, a rota cai no original: os testes conferem isso.
const TEM_WEBP = /libwebp/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '');

const enviar = async (s, admin, conteudo, tipo, nome) => {
  const r = await s.req('POST', `/admin/midias/imagem?nome=${nome}`, conteudo, admin, { headers: { 'Content-Type': tipo } });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  return r.dados.midia.id;
};
const baixar = async (s, caminho) => {
  const resp = await fetch(`${s.base}${caminho}`);
  return { status: resp.status, tipo: resp.headers.get('content-type'), cache: resp.headers.get('cache-control'), corpo: Buffer.from(await resp.arrayBuffer()) };
};

test('a largura pedida sobe para a versão que existe, e pedido torto é ignorado', () => {
  assert.equal(miniaturas.larguraPedida('100'), 160);
  assert.equal(miniaturas.larguraPedida('960'), 960);
  assert.equal(miniaturas.larguraPedida('961'), 1280);
  assert.equal(miniaturas.larguraPedida('3000'), 1280);
  for (const torto of [undefined, '', 'abc', '0', '-5', '99999', '1e9']) assert.equal(miniaturas.larguraPedida(torto), null);
});

test('a foto pedida com largura sai menor; sem largura, sai o original', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const id = await enviar(s, admin, FOTO, 'image/jpeg', 'estadio.jpg');

  const original = await baixar(s, `/arte/${id}`);
  assert.equal(original.status, 200);
  assert.equal(original.tipo, 'image/jpeg');
  assert.equal(original.corpo.length, FOTO.length);

  // A rota não espera a conversão: enquanto ela não termina, entrega o original com validade
  // curta. Então pede até a versão menor aparecer (numa máquina livre, é na primeira).
  let menor = await baixar(s, `/arte/${id}?l=480`);
  assert.equal(menor.status, 200);
  for (let n = 0; TEM_WEBP && menor.tipo !== 'image/webp' && n < 40; n += 1) {
    assert.match(menor.cache, /max-age=30$/, 'o original provisório não pode ser guardado para sempre');
    assert.equal(menor.corpo.length, FOTO.length);
    await new Promise((x) => setTimeout(x, 250));
    menor = await baixar(s, `/arte/${id}?l=480`);
  }
  assert.match(menor.cache, /immutable/);
  if (TEM_WEBP) {
    assert.equal(menor.tipo, 'image/webp');
    assert.ok(menor.corpo.length < FOTO.length / 4, `esperava bem menos que ${FOTO.length} bytes, vieram ${menor.corpo.length}`);
    // A segunda vez sai do disco, igual.
    assert.equal((await baixar(s, `/arte/${id}?l=480`)).corpo.length, menor.corpo.length);
  } else {
    assert.equal(menor.corpo.length, FOTO.length);
  }

  // Pedido torto não é erro: sai o original.
  assert.equal((await baixar(s, `/arte/${id}?l=abc`)).corpo.length, FOTO.length);
});

test('imagem que não dá para reduzir sai inteira, sem erro', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  // O PNG de 1×1 dos testes: a versão "menor" sairia maior que ele, então fica o original.
  const pequena = await s.enviarImagem(admin);
  const r = await baixar(s, `/arte/${pequena}?l=160`);
  assert.equal(r.status, 200);
  assert.equal(r.tipo, 'image/png');
  // SVG nunca é convertido (é desenho, já é leve) e continua saindo com a proteção de sempre.
  const svg = await enviar(s, admin, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'), 'image/svg+xml', 'logo.svg');
  assert.equal((await baixar(s, `/arte/${svg}?l=160`)).tipo, 'image/svg+xml');
});

test('apagar a imagem leva as versões menores junto', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const id = await enviar(s, admin, FOTO, 'image/jpeg', 'estadio.jpg');
  await baixar(s, `/arte/${id}?l=320`);
  const config = require('../server/config');
  const versao = path.join(config.midiaDir, 'miniaturas', `${id}-320.webp`);
  for (let n = 0; TEM_WEBP && !fs.existsSync(versao) && n < 40; n += 1) await new Promise((x) => setTimeout(x, 250));
  if (TEM_WEBP) assert.ok(fs.existsSync(versao));
  assert.equal((await s.del(`/admin/midias/${id}`, undefined, admin)).status, 204);
  assert.ok(!fs.existsSync(versao));
  assert.equal((await baixar(s, `/arte/${id}?l=320`)).status, 404);
});

test('conversão lenta não segura o pedido: sai o original na hora, com validade curta', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const id = await enviar(s, admin, FOTO, 'image/jpeg', 'estadio.jpg');
  // Um "ffmpeg" que nunca termina: é o servidor com o processador tomado pelos canais.
  const config = require('../server/config');
  const anterior = config.ffmpeg;
  config.ffmpeg = path.join(__dirname, 'ffmpeg-parado.js');
  t.after(() => { config.ffmpeg = anterior; });
  const m = s.db.prepare('SELECT * FROM midias WHERE id = ?').get(id);
  const inicio = Date.now();
  const r = await miniaturas.obterSemEspera({ ...m, id: 987654 }, 1280, 150);
  assert.ok(Date.now() - inicio < 1500, 'o pedido não pode esperar a conversão');
  assert.deepEqual(r, { registro: null, definitivo: false });
});
