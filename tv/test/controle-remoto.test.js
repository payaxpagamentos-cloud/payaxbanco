'use strict';

/**
 * "Assistir na TV" (lib/controle-remoto.js): o celular manda um canal para a TV que está com o
 * app aberto na mesma conta. O que importa: a ordem chega só à TV certa, só da mesma conta, e
 * a TV que fechou o app some da lista.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');
const controleRemoto = require('../server/lib/controle-remoto');

test('o celular manda o canal e a TV da mesma conta recebe', async (t) => {
  const s = await iniciar();
  t.after(async () => { controleRemoto.limpar(); await s.fechar(); });
  const cliente = await s.assinante('sala@exemplo.com.br', { plano: 2 });
  const outro = await s.assinante('vizinho@exemplo.com.br', { plano: 2 });

  // A TV abre o app e fica esperando.
  const tvEspera = s.get('/tv/controle/esperar?aparelho=tv-sala-12345&nome=Samsung%20Smart%20TV', cliente.token, cliente.comPerfil);
  await new Promise((x) => setTimeout(x, 150));

  // O celular vê a TV; outra conta não vê.
  const tvs = (await s.get('/tv/controle/tvs', cliente.token, cliente.comPerfil)).dados.tvs;
  assert.deepEqual(tvs, [{ id: 'tv-sala-12345', nome: 'Samsung Smart TV' }]);
  assert.deepEqual((await s.get('/tv/controle/tvs', outro.token, outro.comPerfil)).dados.tvs, []);

  // Outra conta não consegue mandar ordem para a TV desta.
  const intruso = await s.post('/tv/controle/enviar', { tv: 'tv-sala-12345', tipo: 'canal', canal_id: 1 }, outro.token, outro.comPerfil);
  assert.equal(intruso.status, 404);

  // O celular manda; a TV recebe na hora, pelo pedido que estava aberto.
  const envio = await s.post('/tv/controle/enviar', { tv: 'tv-sala-12345', tipo: 'canal', canal_id: 7 }, cliente.token, cliente.comPerfil);
  assert.equal(envio.status, 202, JSON.stringify(envio.dados));
  const recebido = await tvEspera;
  assert.equal(recebido.status, 200);
  assert.deepEqual(recebido.dados.ordem, { tipo: 'canal', canal_id: 7 });
});

test('ordem mandada entre dois pedidos da TV espera por ela; pedido torto é recusado', async (t) => {
  const s = await iniciar();
  t.after(async () => { controleRemoto.limpar(); await s.fechar(); });
  const cliente = await s.assinante('quarto@exemplo.com.br', { plano: 2 });

  // A TV está esperando: a ordem sai pelo pedido aberto.
  const primeiro = s.get('/tv/controle/esperar?aparelho=tv-quarto-999&nome=LG', cliente.token, cliente.comPerfil);
  await new Promise((x) => setTimeout(x, 100));
  assert.equal(controleRemoto.enviar(-1, 'tv-quarto-999', { tipo: 'canal', canal_id: 1 }), false, 'outra conta não alcança esta TV');
  const envio = await s.post('/tv/controle/enviar', { tv: 'tv-quarto-999', tipo: 'filme', titulo_id: 3 }, cliente.token, cliente.comPerfil);
  assert.equal(envio.status, 202);
  assert.deepEqual((await primeiro).dados.ordem, { tipo: 'filme', titulo_id: 3 });
  // Agora não há pedido aberto: a ordem fica guardada e sai, na hora, no próximo pedido.
  assert.equal((await s.post('/tv/controle/enviar', { tv: 'tv-quarto-999', tipo: 'canal', canal_id: 9 }, cliente.token, cliente.comPerfil)).status, 202);
  const inicio = Date.now();
  const proximo = await s.get('/tv/controle/esperar?aparelho=tv-quarto-999&nome=LG', cliente.token, cliente.comPerfil);
  assert.deepEqual(proximo.dados.ordem, { tipo: 'canal', canal_id: 9 });
  assert.ok(Date.now() - inicio < 2000, 'a ordem guardada sai na hora');

  // Aparelho com nome torto e ordem de tipo desconhecido: recusados.
  assert.equal((await s.get('/tv/controle/esperar?aparelho=../x&nome=TV', cliente.token, cliente.comPerfil)).status, 422);
  assert.equal((await s.post('/tv/controle/enviar', { tv: 'tv-quarto-999', tipo: 'apagar' }, cliente.token, cliente.comPerfil)).status, 422);
  // TV que não existe: 404 com explicação.
  const sumiu = await s.post('/tv/controle/enviar', { tv: 'tv-nao-existe', tipo: 'canal', canal_id: 1 }, cliente.token, cliente.comPerfil);
  assert.equal(sumiu.status, 404);
  assert.match(sumiu.dados.erro, /app aberto/);
});
