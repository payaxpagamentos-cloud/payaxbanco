'use strict';

/**
 * As atrações de cada canal (lib/programas-canal.js): a lista de programas que o canal anuncia
 * na vitrine da tela inicial. Não é a grade — é texto escrito à mão no cadastro do canal.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');
const { conferirProgramas, lerProgramas, sugerirProgramas, chaveDoNome } = require('../server/lib/programas-canal');

test('a lista do painel é limpa antes de gravar', () => {
  assert.equal(conferirProgramas(''), null);
  assert.equal(conferirProgramas(undefined), null);
  // Linha em branco some, espaço sobrando some, nome repetido entra uma vez.
  assert.equal(conferirProgramas('  Chicago Fire \r\n\r\nChicago   P.D.\nchicago fire\n'), 'Chicago Fire\nChicago P.D.');
  assert.deepEqual(lerProgramas('Chicago Fire\nChicago P.D.'), ['Chicago Fire', 'Chicago P.D.']);
  assert.deepEqual(lerProgramas(null), []);
  assert.throws(() => conferirProgramas(Array.from({ length: 9 }, (_, i) => `Programa ${i}`)), /até 8/);
  assert.throws(() => conferirProgramas('x'.repeat(61)), /60 letras/);
});

test('o nome do canal casa com a sugestão sem depender de acento, espaço ou caixa', () => {
  assert.equal(chaveDoNome('Universal TV'), 'universaltv');
  assert.equal(chaveDoNome(' UNIVERSAL_TV '), 'universaltv');
  assert.equal(chaveDoNome('Canal Ação!'), 'canalacao');
});

test('o assinante recebe as atrações do canal, e o painel troca na hora', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const criado = await s.post('/admin/canais', {
    numero: 46, nome: 'Universal TV', categoria: 'series', url_hls: 'https://origem.test/u.m3u8', atracoes: 'Chicago Fire\nChicago Med',
  }, admin);
  assert.equal(criado.status, 201, JSON.stringify(criado.dados));
  const c = await s.assinante('series@exemplo.com.br', { plano: 2 });
  const doCanal = async () => (await s.get('/tv/canais', c.token, c.comPerfil)).dados.canais.find((x) => x.id === criado.dados.canal.id);
  assert.deepEqual((await doCanal()).atracoes, ['Chicago Fire', 'Chicago Med']);

  // Mexer em outro campo não apaga a lista (o PATCH parte do que já está gravado).
  await s.patch(`/admin/canais/${criado.dados.canal.id}`, { regiao: 'Nacional' }, admin);
  assert.deepEqual((await doCanal()).atracoes, ['Chicago Fire', 'Chicago Med']);

  // Trocar a lista vale no pedido seguinte, apesar da memória de 20 s dos canais.
  const troca = await s.patch(`/admin/canais/${criado.dados.canal.id}`, { atracoes: 'Lei & Ordem: SVU' }, admin);
  assert.equal(troca.status, 200, JSON.stringify(troca.dados));
  assert.deepEqual((await doCanal()).atracoes, ['Lei & Ordem: SVU']);

  // Lista demais é recusada com explicação, e nada muda.
  const demais = await s.patch(`/admin/canais/${criado.dados.canal.id}`, { atracoes: Array.from({ length: 9 }, (_, i) => `P${i}`).join('\n') }, admin);
  assert.equal(demais.status, 422);
  assert.deepEqual((await doCanal()).atracoes, ['Lei & Ordem: SVU']);
});

test('a sugestão inicial só preenche canal conhecido e com a lista vazia', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const novo = async (numero, nome, extra = {}) => (await s.post('/admin/canais', { numero, nome, url_hls: `https://origem.test/${numero}.m3u8`, ...extra }, admin)).dados.canal;
  const universal = await novo(46, 'Universal TV');
  const warner = await novo(72, 'Warner Channel', { atracoes: 'Só o que a operação escreveu' });
  const desconhecido = await novo(99, 'Canal do Bairro');

  assert.equal(sugerirProgramas(s.db), 1);
  const lista = (id) => s.db.prepare('SELECT atracoes FROM canais WHERE id = ?').get(id).atracoes;
  assert.match(lista(universal.id), /^Chicago Fire\n/);
  assert.equal(lista(warner.id), 'Só o que a operação escreveu');
  assert.equal(lista(desconhecido.id), null);
  // Rodar de novo não mexe em nada.
  assert.equal(sugerirProgramas(s.db), 0);
});

test('a foto do programa vai do painel para a vitrine, e tirar a foto vale', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const novo = async (numero, nome, atracoes) => (await s.post('/admin/canais', { numero, nome, url_hls: `https://origem.test/${numero}.m3u8`, atracoes }, admin)).dados.canal;
  const universal = await novo(46, 'Universal TV', 'Chicago Fire\nChicago Med');
  const outro = await novo(47, 'Canal Reprise', 'CHICAGO FIRE');
  const c = await s.assinante('fotos@exemplo.com.br', { plano: 2 });
  const canais = async () => (await s.get('/tv/canais', c.token, c.comPerfil)).dados.canais;
  const doCanal = async (id) => (await canais()).find((x) => x.id === id);
  assert.deepEqual((await doCanal(universal.id)).atracoes_arte, {});

  // O painel lista cada programa uma vez, com os canais em que aparece.
  const lista = (await s.get('/admin/atracoes', admin)).dados;
  assert.equal(lista.tmdb_ligado, false);
  assert.deepEqual(lista.atracoes.map((a) => [a.nome, a.canais, a.arte]), [
    ['Chicago Fire', ['Universal TV', 'Canal Reprise'], null], ['Chicago Med', ['Universal TV'], null]]);

  // A foto é do programa: vale nos dois canais, mesmo escrito com outra caixa.
  const foto = await s.enviarImagem(admin);
  const posta = await s.put('/admin/atracoes/arte', { nome: 'Chicago Fire', midia_id: foto }, admin);
  assert.equal(posta.status, 200, JSON.stringify(posta.dados));
  assert.deepEqual((await doCanal(universal.id)).atracoes_arte, { 'Chicago Fire': foto });
  assert.deepEqual((await doCanal(outro.id)).atracoes_arte, { 'CHICAGO FIRE': foto });
  // E a imagem em uso não pode ser apagada do acervo por engano.
  assert.notEqual((await s.del(`/admin/midias/${foto}`, undefined, admin)).status, 200);

  // Tirar a foto: some da vitrine e fica anotado, para a busca automática não trazer de volta.
  await s.put('/admin/atracoes/arte', { nome: 'Chicago Fire', midia_id: null }, admin);
  assert.deepEqual((await doCanal(universal.id)).atracoes_arte, {});
  assert.equal((await s.get('/admin/atracoes', admin)).dados.atracoes[0].origem, 'removida');

  // Sem token do TMDB, a busca automática responde que está desligada, sem erro.
  const busca = await s.post('/admin/atracoes/buscar', {}, admin);
  assert.equal(busca.status, 200);
  assert.equal(busca.dados.ligado, false);
});

test('o token do TMDB digitado no painel é conferido e nunca volta em resposta', async (t) => {
  const s = await iniciar();
  t.after(() => s.fechar());
  const admin = await s.adminLogin();
  const curto = await s.put('/admin/atracoes/tmdb-token', { token: 'abc' }, admin);
  assert.equal(curto.status, 422);
  // Nada do token aparece nas configurações que o painel lê.
  s.db.prepare("INSERT INTO configuracoes (chave, valor) VALUES ('tmdb_token', 'segredo-do-tmdb-0123456789')").run();
  const config = await s.get('/admin/config', admin);
  assert.ok(!JSON.stringify(config.dados).includes('segredo-do-tmdb'));
});

test('a busca só aceita resultado que é mesmo o programa procurado', () => {
  const { parecido } = require('../server/lib/atracao-artes');
  assert.ok(parecido('Chicago Fire', 'Chicago Fire: Heróis Contra o Fogo'));
  assert.ok(parecido('Lei & Ordem: SVU', 'Lei & Ordem: Unidade de Vítimas Especiais'));
  assert.ok(!parecido('Chicago Fire', 'Chicago Med'));
  assert.ok(!parecido('Trato Feito', 'Tratamento de Choque'));
});
