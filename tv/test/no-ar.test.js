'use strict';

/**
 * O carrossel da tela inicial mostra o que está NO AR AGORA, pela grade (public/js/no-ar.js):
 * qual programa cada canal está passando neste instante e quais canais ganham quadro.
 * No servidor: a foto do programa que está no ar e a ligação dos canais à grade pelo nome.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Módulo do navegador (ESM) numa pasta que o Node lê como CommonJS: carregado pelo conteúdo.
let modulo = null;
const carregar = async () => {
  if (!modulo) {
    const fonte = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'no-ar.js'), 'utf8');
    modulo = await import(`data:text/javascript;base64,${Buffer.from(fonte).toString('base64')}`);
  }
  return modulo;
};

const AGORA = Date.parse('2026-12-06T15:00:00Z');
const iso = (minutos) => new Date(AGORA + minutos * 60_000).toISOString();
const programa = (titulo, de, ate) => ({ titulo, inicio: iso(de), fim: iso(ate) });
const canal = (id, nome, categoria, agora = null, depois = null) => ({ id, numero: id, nome, categoria, agora, depois });

test('no ar agora: o programa da grade, com o que vem a seguir', async () => {
  const { programaNoAr } = await carregar();
  const sbt = canal(4, 'SBT', 'aberta', programa('Domingo Legal', -60, 120), programa('Programa Silvio Santos', 120, 300));
  const p = programaNoAr(sbt, AGORA);
  assert.equal(p.titulo, 'Domingo Legal');
  assert.equal(p.depois.titulo, 'Programa Silvio Santos');
});

test('no ar agora: canal sem grade não inventa programa', async () => {
  const { programaNoAr } = await carregar();
  assert.equal(programaNoAr(canal(9, 'RedeTV!', 'aberta'), AGORA), null);
  assert.equal(programaNoAr(null, AGORA), null);
  assert.equal(programaNoAr({}, AGORA), null);
});

test('no ar agora: o programa acabou com a tela aberta — vale o seguinte, que já começou', async () => {
  const { programaNoAr } = await carregar();
  const globo = canal(5, 'Globo', 'aberta', programa('Jornal Hoje', -90, -5), programa('Sessão da Tarde', -5, 110));
  const p = programaNoAr(globo, AGORA);
  assert.equal(p.titulo, 'Sessão da Tarde', 'não anuncia o jornal que já terminou');
  assert.equal(p.depois, null, 'não sabe o que vem depois do seguinte');
});

test('no ar agora: grade vencida (os dois já acabaram) não anuncia nada', async () => {
  const { programaNoAr } = await carregar();
  const velho = canal(7, 'Record', 'aberta', programa('Cidade Alerta', -300, -200), programa('Jornal da Record', -200, -100));
  assert.equal(programaNoAr(velho, AGORA), null);
  // E o "a seguir" que ainda não começou não é o que está no ar.
  const buraco = canal(7, 'Record', 'aberta', programa('Cidade Alerta', -300, -200), programa('Jornal da Record', 30, 90));
  assert.equal(programaNoAr(buraco, AGORA), null);
});

test('no ar agora: "sem informação" na grade não vira quadro', async () => {
  const { programaNoAr } = await carregar();
  for (const titulo of ['Sem informação', 'Sem Programação', 'Programação local', 'Programação não informada', 'A definir']) {
    assert.equal(programaNoAr(canal(1, 'X', 'aberta', programa(titulo, -10, 50)), AGORA), null, titulo);
  }
});

test('andamento: quanto do programa já passou', async () => {
  const { andamentoDoPrograma } = await carregar();
  assert.equal(andamentoDoPrograma(programa('X', -30, 30), AGORA), 50);
  assert.equal(andamentoDoPrograma(programa('X', 0, 60), AGORA), 0);
  assert.equal(andamentoDoPrograma(programa('X', -120, -60), AGORA), 100, 'não passa de 100');
  assert.equal(andamentoDoPrograma({ titulo: 'X' }, AGORA), null, 'sem horário, sem barra');
  assert.equal(andamentoDoPrograma(null, AGORA), null);
});

test('carrossel: TV aberta na frente, na ordem dos canais, e depois um canal de cada tema', async () => {
  const { canaisNoAr } = await carregar();
  const noAr = (t) => programa(t, -10, 50);
  const canais = [
    canal(2, 'TV Cultura', 'aberta', noAr('Roda Viva')),
    canal(4, 'SBT', 'aberta', noAr('Domingo Legal')),
    canal(5, 'Globo', 'aberta', noAr('Jornal Hoje')),
    canal(9, 'RedeTV!', 'aberta'),                         // sem grade: fica de fora
    canal(39, 'SporTV', 'esportes', noAr('Troca de Passes')),
    canal(38, 'SporTV 2', 'esportes', noAr('Tênis ao vivo')),
    canal(40, 'Globo News', 'noticias', noAr('Estúdio i')),
    canal(101, 'Telecine Action', 'filmes', noAr('Duro de Matar')),
  ];
  const nomes = canaisNoAr(canais, { instante: AGORA }).map((c) => c.nome);
  assert.deepEqual(nomes, ['TV Cultura', 'SBT', 'Globo', 'SporTV', 'Globo News', 'Telecine Action', 'SporTV 2']);
});

test('carrossel: o mesmo programa em dois canais entra uma vez; respeita o máximo', async () => {
  const { canaisNoAr } = await carregar();
  const noAr = (t) => programa(t, -10, 50);
  const canais = [
    canal(5, 'Globo SP', 'aberta', noAr('Jornal Hoje')),
    canal(6, 'Globo RJ', 'aberta', noAr('Jornal  hoje')),
    ...Array.from({ length: 20 }, (_, k) => canal(100 + k, `Filmes ${k}`, 'filmes', noAr(`Filme ${k}`))),
  ];
  const escolhidos = canaisNoAr(canais, { instante: AGORA, maximo: 6 });
  assert.equal(escolhidos.length, 6);
  assert.deepEqual(escolhidos.slice(0, 2).map((c) => c.nome), ['Globo SP', 'Filmes 0']);
});

test('carrossel: os canais fechados de cada tema giram com o passo (não é sempre o primeiro)', async () => {
  const { canaisNoAr } = await carregar();
  const noAr = (t) => programa(t, -10, 50);
  const canais = ['A', 'B', 'C'].map((n, k) => canal(50 + k, `Filmes ${n}`, 'filmes', noAr(`Filme ${n}`)));
  assert.equal(canaisNoAr(canais, { instante: AGORA, passo: 0 })[0].nome, 'Filmes A');
  assert.equal(canaisNoAr(canais, { instante: AGORA, passo: 1 })[0].nome, 'Filmes B');
  assert.equal(canaisNoAr(canais, { instante: AGORA, passo: 5 })[0].nome, 'Filmes C');
  assert.equal(canaisNoAr(canais, { instante: AGORA, passo: -1 })[0].nome, 'Filmes C');
});

test('carrossel: sem grade em canal nenhum, lista vazia (a vitrine fica como era)', async () => {
  const { canaisNoAr } = await carregar();
  assert.deepEqual(canaisNoAr([canal(2, 'TV Cultura', 'aberta'), canal(4, 'SBT', 'aberta')], { instante: AGORA }), []);
  assert.deepEqual(canaisNoAr(null), []);
});

test('servidor: a foto do programa no ar é a da atração de mesmo nome, nunca a de um parecido', () => {
  const { fotoDoPrograma } = require('../server/lib/atracao-artes');
  const fotos = new Map([['jornalnacional', 11], ['chicagofire', 12], ['masterchefbrasil', 13], ['fantastico', 14]]);
  assert.equal(fotoDoPrograma(fotos, 'Jornal Nacional'), 11);
  assert.equal(fotoDoPrograma(fotos, 'JORNAL NACIONAL'), 11);
  assert.equal(fotoDoPrograma(fotos, 'Chicago Fire: Heróis Contra o Fogo'), 12);
  assert.equal(fotoDoPrograma(fotos, 'MasterChef Brasil - Reprise'), 13);
  assert.equal(fotoDoPrograma(fotos, 'Fantástico (ao vivo)'), 14);
  assert.equal(fotoDoPrograma(fotos, 'O Fantástico Mundo de Bobby'), null);
  assert.equal(fotoDoPrograma(fotos, 'Jornal da Record'), null);
  assert.equal(fotoDoPrograma(fotos, ''), null);
  assert.equal(fotoDoPrograma(fotos, null), null);
});

// ---------------------------------------------------------------- Servidor: a grade pelo painel

const { iniciar } = require('./helpers');

/** Data no formato do XMLTV, em UTC. */
const xmltv = (minutos) => `${new Date(Date.now() + minutos * 60_000).toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0000`;

test('grade importada pelo painel liga os canais pelo nome, sozinha, e o app recebe o que está no ar', async (t) => {
  const s = await iniciar();
  t.after(s.fechar);
  const admin = await s.adminLogin();
  const novo = async (numero, nome, extras = {}) => (await s.post('/admin/canais', { numero, nome, categoria: 'aberta', url_hls: `https://origem.test/${numero}.m3u8`, ...extras }, admin)).dados.canal;
  await novo(5, 'Globo');
  await novo(4, 'SBT');
  await novo(20, 'TV Brasil');
  await novo(7, 'Record', { id_epg: 'record-manual' });   // preenchido à mão: não é trocado
  await novo(13, 'Band');                                  // não está no arquivo
  await novo(60, 'A&E');                                   // nome com "&": no arquivo vem "&amp;"

  const programa = (canal, titulo, de, ate) => `<programme start="${xmltv(de)}" stop="${xmltv(ate)}" channel="${canal}"><title>${titulo}</title></programme>`;
  const xml = `<?xml version="1.0"?><tv>
    <channel id="globo.sp"><display-name>São Paulo/SP  Globo HD</display-name></channel>
    <channel id="globo.vazio"><display-name>Globo</display-name></channel>
    <channel id="sbt.br"><display-name>SBT</display-name></channel>
    <channel id="redebrasil.br"><display-name>Rede Brasil</display-name></channel>
    <channel id="record.br"><display-name>Record</display-name></channel>
    <channel id="record-manual"><display-name>Outra coisa</display-name></channel>
    <channel id="A&amp;E.br"><display-name>A&amp;E HD</display-name></channel>
    ${programa('A&amp;E.br', 'Detetives do Crime', -10, 50)}
    ${programa('globo.sp', 'Jornal Hoje', -30, 30)}${programa('globo.sp', 'Sessão da Tarde', 30, 150)}
    ${programa('sbt.br', 'Domingo Legal', -60, 120)}
    ${programa('redebrasil.br', 'Programa da Rede Brasil', -10, 50)}
    ${programa('record.br', 'Não é deste canal', -10, 50)}
    ${programa('record-manual', 'Cidade Alerta', -10, 50)}
  </tv>`;

  const r = await s.post('/admin/epg/xmltv', xml, admin, { headers: { 'Content-Type': 'application/xml' } });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal(r.dados.casados, 3, 'Globo, SBT e A&E ligados pelo nome');
  assert.equal(r.dados.canais, 4, 'Globo, SBT, A&E e a Record (que já tinha o identificador)');

  const cliente = await s.assinante('noar@exemplo.com.br', { plano: 2 });
  const lista = (await s.get('/tv/canais', cliente.token, cliente.comPerfil)).dados.canais;
  const noAr = Object.fromEntries(lista.map((c) => [c.nome, c.agora?.titulo ?? null]));
  assert.equal(noAr.Globo, 'Jornal Hoje', 'o canal do arquivo que TEM programas, não o homônimo vazio');
  assert.equal(noAr.SBT, 'Domingo Legal');
  assert.equal(noAr.Record, 'Cidade Alerta', 'o identificador preenchido à mão continua valendo');
  assert.equal(noAr['TV Brasil'], null, '"Rede Brasil" não é a "TV Brasil"');
  assert.equal(noAr.Band, null);
  assert.equal(noAr['A&E'], 'Detetives do Crime', 'identificador com "&amp;" no arquivo casa com o canal');
  assert.equal(lista.find((c) => c.nome === 'Globo').depois.titulo, 'Sessão da Tarde');

  // Importar de novo não liga nada outra vez nem duplica a grade.
  const denovo = await s.post('/admin/epg/xmltv', xml, admin, { headers: { 'Content-Type': 'application/xml' } });
  assert.equal(denovo.dados.casados, 0);
  assert.equal(denovo.dados.importados, r.dados.importados);
});

test('grade que não casa com canal nenhum: a importação falha e nenhum canal fica ligado pela metade', async (t) => {
  const s = await iniciar();
  t.after(s.fechar);
  const admin = await s.adminLogin();
  const canal = (await s.post('/admin/canais', { numero: 5, nome: 'Globo', categoria: 'aberta', url_hls: 'https://origem.test/5.m3u8' }, admin)).dados.canal;
  // O canal casa pelo nome, mas o único programa dele é inválido (termina antes de começar).
  const xml = `<tv><channel id="globo.sp"><display-name>Globo</display-name></channel>
    <programme start="${xmltv(60)}" stop="${xmltv(-60)}" channel="globo.sp"><title>Invertido</title></programme></tv>`;
  const r = await s.post('/admin/epg/xmltv', xml, admin, { headers: { 'Content-Type': 'application/xml' } });
  assert.equal(r.status, 422, JSON.stringify(r.dados));
  const depois = (await s.get('/admin/canais', admin)).dados.canais.find((c) => c.id === canal.id);
  assert.equal(depois.id_epg ?? null, null, 'a ligação foi desfeita junto com a importação que falhou');
});
