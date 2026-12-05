'use strict';

/**
 * A grade de programação publicada sozinha: várias fontes XMLTV juntas (uma completa a outra),
 * canal preso a um identificador vazio ligado de novo, aviso de "canal não disponível" que não
 * vira programa, e o Guia do app oferecendo só os dias que têm grade — inclusive os que passaram.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { iniciar } = require('./helpers');
const epg = require('../server/lib/epg');
const config = require('../server/config');
const { abrir, lerConfig, gravarConfig } = require('../server/db');
const { hoje, somarDias, inicioDia } = require('../server/lib/datas');

const FORA = 'http://93.184.216.34';
const xmltv = (minutos, base = Date.now()) => new Date(base + minutos * 60_000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
const programa = (canal, titulo, de, ate, base) => `<programme start="${xmltv(de, base)}" stop="${xmltv(ate, base)}" channel="${canal}"><title lang="pt">${titulo}</title></programme>`;
const arquivo = (...partes) => `<?xml version="1.0" encoding="UTF-8"?><tv>${partes.join('')}</tv>`;
const canalXml = (id, nome) => `<channel id="${id}"><display-name>${nome}</display-name></channel>`;

async function comFetchFalso(responder, fn) {
  const original = globalThis.fetch;
  const pedidos = [];
  globalThis.fetch = async (url, opcoes) => { pedidos.push(String(url)); return responder(String(url), opcoes); };
  try { await fn(pedidos); } finally { globalThis.fetch = original; }
  return pedidos;
}

const novoCanal = (db, numero, nome, idEpg = null) => db.prepare(`INSERT INTO canais (numero, nome, slug, categoria, url_hls, ordem, ativo, id_epg, criado_em, atualizado_em)
  VALUES (?, ?, ?, 'aberta', ?, ?, 1, ?, ?, ?)`).run(numero, nome, `canal-${numero}`, `https://origem.test/${numero}.m3u8`, numero, idEpg, new Date().toISOString(), new Date().toISOString()).lastInsertRowid;
const noAr = (db, nome) => db.prepare(`SELECT p.titulo FROM programas p JOIN canais c ON c.id = p.canal_id
  WHERE c.nome = ? AND p.inicio <= ? AND p.fim > ?`).get(nome, new Date().toISOString(), new Date().toISOString())?.titulo ?? null;

test('endereços da grade: um ou vários, separados por espaço, linha ou vírgula', () => {
  assert.deepEqual(epg.enderecosDaGrade(''), []);
  assert.deepEqual(epg.enderecosDaGrade('https://a.test/1.xml'), ['https://a.test/1.xml']);
  assert.deepEqual(epg.enderecosDaGrade(' https://a.test/1.xml\nhttps://b.test/2.xml.gz, http://c.test/3.xml  https://a.test/1.xml '),
    ['https://a.test/1.xml', 'https://b.test/2.xml.gz', 'http://c.test/3.xml'], 'sem repetir');
  assert.deepEqual(epg.enderecosDaGrade('ftp://a.test/1.xml isto-não-é-endereço'), []);
  assert.equal(epg.enderecosDaGrade(Array.from({ length: 30 }, (_, i) => `https://a.test/${i}.xml`).join(' ')).length, 8, 'tem teto');
});

test('várias fontes juntas: o identificador repetido vale só na primeira e os programas não dobram', () => {
  const a = arquivo(canalXml('Globo.br', 'Globo'), programa('Globo.br', 'Jornal Hoje', -30, 30));
  const b = arquivo(canalXml('Globo.br', 'Globo'), canalXml('SBT.br', 'SBT'),
    programa('Globo.br', 'Jornal Hoje (da outra fonte)', -30, 30), programa('SBT.br', 'Fofocalizando', -30, 30));
  const junto = epg.juntarXmltv([a, b]);
  assert.equal((junto.match(/<channel /g) ?? []).length, 2);
  assert.equal((junto.match(/<programme /g) ?? []).length, 2);
  assert.ok(!junto.includes('da outra fonte'));
  assert.equal(epg.juntarXmltv([a]), a, 'um arquivo só passa como veio');
});

test('grade por vários endereços: uma fonte completa a outra, e fonte fora do ar não derruba as demais', async () => {
  const db = abrir(':memory:');
  novoCanal(db, 5, 'Globo');
  novoCanal(db, 4, 'SBT');
  novoCanal(db, 35, 'Canal OFF');
  // A primeira fonte traz a Globo sem programa nenhum (acontece nas fontes públicas); a segunda tem.
  const primeira = arquivo(canalXml('SP.Globo.br', 'São Paulo/SP  Globo HD'), canalXml('SBT.br', 'SBT'), programa('SBT.br', 'Fofocalizando', -30, 30));
  const segunda = zlib.gzipSync(arquivo(canalXml('Globo.br', 'Globo.br'), canalXml('OFF.HD.br', 'OFF HD.br'),
    programa('Globo.br', 'Sessão da Tarde', -30, 30), programa('OFF.HD.br', 'Brava Mente', -30, 30)));
  const responder = (url) => (url.endsWith('/1.xml') ? new Response(primeira)
    : url.endsWith('/2.xml.gz') ? new Response(segunda) : new Response('fora do ar', { status: 503 }));

  await comFetchFalso(responder, async () => {
    const r = await epg.importarDeUrl(db, `${FORA}/1.xml ${FORA}/caiu.xml\n${FORA}/2.xml.gz`);
    assert.equal(r.canais, 3);
    assert.equal(r.casados, 3);
    assert.deepEqual(r.fontes.map((f) => f.ok), [true, false, true]);
    assert.match(r.fontes[1].erro, /503/);
  });
  assert.equal(noAr(db, 'Globo'), 'Sessão da Tarde', 'veio da segunda fonte: na primeira o canal estava vazio');
  assert.equal(noAr(db, 'SBT'), 'Fofocalizando');
  assert.equal(noAr(db, 'Canal OFF'), 'Brava Mente', '"Canal OFF" é o "OFF" da grade (e o ".br" do nome não atrapalha)');
  assert.ok(lerConfig(db).epg_importado_em);

  // Todas fora do ar: a importação falha e a grade que estava fica.
  await comFetchFalso(() => new Response('fora do ar', { status: 503 }), async () => {
    await assert.rejects(epg.importarDeUrl(db, `${FORA}/1.xml ${FORA}/2.xml.gz`), /503/);
  });
  assert.equal(noAr(db, 'Globo'), 'Sessão da Tarde');
  // Um endereço só continua como sempre foi.
  await comFetchFalso(responder, async () => {
    const r = await epg.importarDeUrl(db, `${FORA}/1.xml`);
    assert.equal(r.url, `${FORA}/1.xml`);
    assert.equal(r.comprimido, false);
    assert.equal(r.fontes, undefined);
  });
  db.close();
});

test('canal preso a um identificador que veio vazio é ligado de novo a um que tem grade', () => {
  const db = abrir(':memory:');
  novoCanal(db, 5, 'Globo', 'SP.Globo.br');          // ligado numa importação antiga
  novoCanal(db, 7, 'Record', 'record-do-fornecedor'); // preenchido à mão e com grade: não muda
  const xml = arquivo(canalXml('SP.Globo.br', 'São Paulo/SP  Globo HD'), canalXml('Globo.br', 'Globo'),
    canalXml('record-do-fornecedor', 'Qualquer nome'), canalXml('Record.TV.br', 'Record'),
    programa('Globo.br', 'Jornal Nacional', -30, 30), programa('record-do-fornecedor', 'Cidade Alerta', -30, 30),
    programa('Record.TV.br', 'Não é a do fornecedor', -30, 30));
  const r = epg.importarXmltv(db, xml);
  assert.equal(r.casados, 1);
  assert.equal(db.prepare("SELECT id_epg FROM canais WHERE nome = 'Globo'").get().id_epg, 'Globo.br');
  assert.equal(db.prepare("SELECT id_epg FROM canais WHERE nome = 'Record'").get().id_epg, 'record-do-fornecedor');
  assert.equal(noAr(db, 'Globo'), 'Jornal Nacional');
  assert.equal(noAr(db, 'Record'), 'Cidade Alerta');
  db.close();
});

test('fonte boa caiu num dia: o canal vai para a que sobrou e volta sozinho quando ela reaparece', async (t) => {
  const s = await iniciar();
  t.after(s.fechar);
  const admin = await s.adminLogin();
  const novo = async (numero, nome, extras = {}) => (await s.post('/admin/canais', { numero, nome, categoria: 'aberta', url_hls: `https://origem.test/${numero}.m3u8`, ...extras }, admin)).dados.canal;
  const globo = await novo(5, 'Globo');
  const record = await novo(7, 'Record', { id_epg: 'record.curta' });   // escolhido à mão pela operação
  const idDe = (c) => s.db.prepare('SELECT id_epg, id_epg_auto FROM canais WHERE id = ?').get(c.id);
  const varios = (canal, n) => Array.from({ length: n }, (_, i) => programa(canal, `Programa ${i + 1}`, -30 + i * 60, 30 + i * 60)).join('');
  const cheia = [canalXml('globo.cheia', 'Globo'), canalXml('record.cheia', 'Record'), varios('globo.cheia', 12), varios('record.cheia', 12)];
  const curta = [canalXml('globo.curta', 'Globo HD'), canalXml('record.curta', 'Record HD'), varios('globo.curta', 4), varios('record.curta', 4)];

  epg.importarXmltv(s.db, arquivo(...cheia, ...curta));
  assert.deepEqual({ ...idDe(globo) }, { id_epg: 'globo.cheia', id_epg_auto: 1 });
  assert.deepEqual({ ...idDe(record) }, { id_epg: 'record.curta', id_epg_auto: 0 }, 'o que a operação escolheu não é trocado, nem por grade mais cheia');

  // A fonte cheia saiu do ar: só a curta veio.
  assert.equal(epg.importarXmltv(s.db, arquivo(...curta)).casados, 1);
  assert.equal(idDe(globo).id_epg, 'globo.curta');
  // Voltou: o canal volta para ela sozinho.
  assert.equal(epg.importarXmltv(s.db, arquivo(...cheia, ...curta)).casados, 1);
  assert.equal(idDe(globo).id_epg, 'globo.cheia');
  // E não fica pulando de fonte por pouca diferença.
  const quaseIgual = [canalXml('globo.outra', 'Globo'), varios('globo.outra', 14)];
  assert.equal(epg.importarXmltv(s.db, arquivo(...cheia, ...curta, ...quaseIgual)).casados, 0);
  assert.equal(idDe(globo).id_epg, 'globo.cheia');
  assert.equal(idDe(record).id_epg, 'record.curta');

  // A operação troca o identificador no painel: passa a valer como escolha dela.
  const r = await s.patch(`/admin/canais/${globo.id}`, { id_epg: 'globo.curta' }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.deepEqual({ ...idDe(globo) }, { id_epg: 'globo.curta', id_epg_auto: 0 });
  epg.importarXmltv(s.db, arquivo(...cheia, ...curta));
  assert.equal(idDe(globo).id_epg, 'globo.curta', 'escolhido à mão: fica');
  // Salvar o canal sem mexer no identificador não muda quem o ligou.
  const sbt = await novo(4, 'SBT');
  epg.importarXmltv(s.db, arquivo(canalXml('sbt.br', 'SBT'), varios('sbt.br', 3), ...curta));
  await s.patch(`/admin/canais/${sbt.id}`, { nome: 'SBT', id_epg: 'sbt.br' }, admin);
  assert.deepEqual({ ...idDe(sbt) }, { id_epg: 'sbt.br', id_epg_auto: 1 });
});

test('identificador preenchido à mão vale também em arquivo que só traz os programas dele', () => {
  const db = abrir(':memory:');
  novoCanal(db, 5, 'Globo', 'tvg-do-fornecedor');
  const xml = arquivo(canalXml('Globo.br', 'Globo'), programa('Globo.br', 'De outra praça', -30, 30), programa('tvg-do-fornecedor', 'Jornal da praça certa', -30, 30));
  assert.equal(epg.importarXmltv(db, xml).casados, 0);
  assert.equal(noAr(db, 'Globo'), 'Jornal da praça certa');
  db.close();
});

test('"canal não disponível" não é programa: não entra na grade nem conta como grade do canal', () => {
  const db = abrir(':memory:');
  novoCanal(db, 106, 'Nick Jr.');
  novoCanal(db, 102, 'Baby TV');
  novoCanal(db, 60, 'Premiere 2');
  const xml = arquivo(canalXml('nickjr.a', 'Nick Jr. HD'), canalXml('nickjr.b', 'NICK JR'), canalXml('baby', 'Baby TV'),
    canalXml('p2.a', 'Premiere 2'), canalXml('p2.b', 'PREMIERE 2 HD'),
    programa('nickjr.a', 'Canal Não Disponível', -600, 600), programa('nickjr.a', 'Canal Não Disponível', 600, 1800),
    programa('nickjr.b', 'Patrulha Canina', -30, 30),
    programa('baby', 'COMUNICADO IMPORTANTE', -600, 600),
    // Uma fonte preenche o buraco com o nome do canal; a outra tem a programação.
    programa('p2.a', 'Premiere 2', -600, 600), programa('p2.a', 'Premiere 2', 600, 1800), programa('p2.a', 'Premiere 2', 1800, 3000),
    programa('p2.b', 'Grêmio x Palmeiras', -30, 90));
  const r = epg.importarXmltv(db, xml);
  assert.equal(noAr(db, 'Nick Jr.'), 'Patrulha Canina', 'a fonte que só tem o aviso perde para a que tem programa');
  assert.equal(noAr(db, 'Baby TV'), null, 'só tinha o aviso: o canal fica sem grade, que é a verdade');
  assert.equal(noAr(db, 'Premiere 2'), 'Grêmio x Palmeiras');
  assert.equal(r.canais, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM programas WHERE titulo LIKE 'Canal N%' OR titulo LIKE 'COMUNICADO%'").get().n, 0);
  db.close();
});

test('título com apóstrofo escrito como &apos; chega legível', () => {
  const db = abrir(':memory:');
  novoCanal(db, 5, 'ESPN');
  epg.importarXmltv(db, arquivo(canalXml('ESPN.br', 'ESPN'), programa('ESPN.br', 'Shriners Children&apos;s Open', -30, 30)));
  assert.equal(noAr(db, 'ESPN'), "Shriners Children's Open");
  db.close();
});

test('fonte pública que mudou de endereço: os quatro arquivos antigos viram o atual, e o resto da lista fica', () => {
  const db = abrir(':memory:');
  const oficial = 'https://fornecedor.test/grade.xml';
  gravarConfig(db, { epg_url: [
    'https://epgshare01.online/epgshare01/epg_ripper_BR1.xml.gz',
    'https://www.open-epg.com/files/brazil1.xml.gz',
    'https://www.open-epg.com/files/brazil2.xml.gz',
    oficial,
    'https://www.open-epg.com/files/brazil3.xml.gz',
    'https://open-epg.com/files/brazil4.xml',
  ].join(' ') });
  assert.equal(epg.atualizarFontesAposentadas(db), true);
  assert.equal(lerConfig(db).epg_url, `https://epgshare01.online/epgshare01/epg_ripper_BR1.xml.gz https://www.open-epg.com/files/brazil.xml.gz ${oficial}`);
  assert.equal(epg.atualizarFontesAposentadas(db), false, 'já está certo: não mexe de novo');

  // Lista sem os endereços antigos fica como está — inclusive vazia (a operação apagou) e a de outro país.
  for (const lista of ['', oficial, 'https://www.open-epg.com/files/brazil.xml.gz', 'https://www.open-epg.com/files/portugal1.xml.gz']) {
    gravarConfig(db, { epg_url: lista });
    assert.equal(epg.atualizarFontesAposentadas(db), false, lista);
    assert.equal(lerConfig(db).epg_url, lista);
  }
  db.close();
  // A lista de fábrica não traz mais endereço aposentado.
  const fabrica = require('node:fs').readFileSync(require('node:path').join(__dirname, '../server/config.js'), 'utf8');
  assert.doesNotMatch(fabrica, /^\s*'https:\/\/www\.open-epg\.com\/files\/brazil\d/m);
  assert.match(fabrica, /'https:\/\/www\.open-epg\.com\/files\/brazil\.xml\.gz'/);
});

test('fontes públicas entram uma vez só: endereço já cadastrado fica, e o que a operação apagou não volta', () => {
  const guardado = config.grade.fontesPadrao;
  config.grade.fontesPadrao = ['https://grade.test/a.xml.gz', 'https://grade.test/b.xml.gz'];
  try {
    const db = abrir(':memory:');
    assert.equal(epg.aplicarFontesPadrao(db), true);
    assert.equal(lerConfig(db).epg_url, 'https://grade.test/a.xml.gz https://grade.test/b.xml.gz');
    assert.equal(epg.aplicarFontesPadrao(db), false, 'já aplicou');
    gravarConfig(db, { epg_url: '' });
    assert.equal(epg.aplicarFontesPadrao(db), false, 'a operação apagou: não volta sozinho');
    assert.equal(lerConfig(db).epg_url, '');
    db.close();

    const comOficial = abrir(':memory:');
    gravarConfig(comOficial, { epg_url: 'https://fornecedor.test/grade.xml' });
    assert.equal(epg.aplicarFontesPadrao(comOficial), false);
    assert.equal(lerConfig(comOficial).epg_url, 'https://fornecedor.test/grade.xml', 'a grade oficial não é trocada');
    comOficial.close();

    config.grade.fontesPadrao = [];
    const desligado = abrir(':memory:');
    assert.equal(epg.aplicarFontesPadrao(desligado), false);
    assert.equal(lerConfig(desligado).epg_url, '');
    desligado.close();
  } finally { config.grade.fontesPadrao = guardado; }
});

test('nos testes a plataforma não sai para a internet atrás de grade', () => {
  assert.deepEqual(config.grade.fontesPadrao, []);
  assert.ok(config.grade.atualizarHoras >= 1);
});

test('guia do app: hoje mostra também o que já passou, e só são oferecidos os dias que têm grade', async (t) => {
  const s = await iniciar();
  t.after(s.fechar);
  const admin = await s.adminLogin();
  const canal = (await s.post('/admin/canais', { numero: 5, nome: 'Globo', categoria: 'aberta', url_hls: 'https://origem.test/5.m3u8' }, admin)).dados.canal;
  const semGrade = (await s.post('/admin/canais', { numero: 110, nome: 'Chaves', categoria: 'infantil', url_hls: 'https://origem.test/110.m3u8' }, admin)).dados.canal;
  const d = hoje();
  const inicioDeHoje = Date.parse(inicioDia(d));
  const gravar = s.db.prepare('INSERT INTO programas (canal_id, titulo, inicio, fim, classificacao, ao_vivo, criado_em) VALUES (?, ?, ?, ?, 0, 0, ?)');
  const pr = (titulo, de, ate) => gravar.run(canal.id, titulo, new Date(de).toISOString(), new Date(ate).toISOString(), new Date().toISOString());
  const H = 3600_000;
  pr('Manhã de ontem', inicioDeHoje - 20 * H, inicioDeHoje - 14 * H);
  pr('Noite de ontem', inicioDeHoje - 14 * H, inicioDeHoje - 2 * H);
  pr('Só a ponta de anteontem', inicioDeHoje - 26 * H, inicioDeHoje - 24 * H);   // duas horas não fazem um dia
  pr('Primeiro de hoje', inicioDeHoje, inicioDeHoje + 60_000);          // meia-noite e um minuto: já passou
  pr('O dia inteiro', inicioDeHoje + 60_000, inicioDeHoje + 24 * H);    // está no ar a qualquer hora de hoje
  pr('Madrugada de amanhã', inicioDeHoje + 24 * H, inicioDeHoje + 27 * H);
  pr('Tarde de amanhã', inicioDeHoje + 38 * H, inicioDeHoje + 40 * H);
  pr('Passa da meia-noite', inicioDeHoje + 46 * H, inicioDeHoje + 50 * H);         // acaba depois de amanhã, que não tem grade
  require('../server/lib/embed').invalidar();

  const cliente = await s.assinante('guia-dias@exemplo.com.br', { plano: 2 });
  const guia = (await s.get('/tv/guia', cliente.token, cliente.comPerfil)).dados;
  assert.equal(guia.hoje, d);
  assert.deepEqual(guia.dias, [somarDias(d, -1), d, somarDias(d, 1)],
    'ontem, hoje e amanhã têm grade; anteontem só tem uma ponta e depois de amanhã só o fim de um programa: não são oferecidos');
  const titulos = guia.canais.find((c) => c.id === canal.id).programas.map((p) => p.titulo);
  assert.deepEqual(titulos, ['Primeiro de hoje', 'O dia inteiro', 'Madrugada de amanhã'], 'do começo do dia até a madrugada seguinte');
  assert.deepEqual(guia.canais.find((c) => c.id === semGrade.id).programas, [], 'canal sem grade vem na lista, sem programa inventado');

  const ontem = (await s.get(`/tv/guia?dia=${somarDias(d, -1)}`, cliente.token, cliente.comPerfil)).dados;
  assert.deepEqual(ontem.canais.find((c) => c.id === canal.id).programas.map((p) => p.titulo), ['Manhã de ontem', 'Noite de ontem']);
  assert.equal(ontem.hoje, d);
  assert.deepEqual(ontem.dias, guia.dias);

  // Dia em que só uma ponta dos canais tem grade não é oferecido: abriria quase todo em branco.
  for (let n = 201; n <= 204; n += 1) {
    const outro = (await s.post('/admin/canais', { numero: n, nome: `Canal ${n}`, categoria: 'filmes', url_hls: `https://origem.test/${n}.m3u8` }, admin)).dados.canal;
    gravar.run(outro.id, 'Filme de hoje', new Date(inicioDeHoje + H).toISOString(), new Date(inicioDeHoje + 23 * H).toISOString(), new Date().toISOString());
  }
  require('../server/lib/embed').invalidar();
  const depois = (await s.get('/tv/guia', cliente.token, cliente.comPerfil)).dados;
  assert.deepEqual(depois.dias, [d], 'cinco canais com grade hoje; ontem e amanhã só um tem — menos de um terço');
});

test('painel: vários endereços de grade são guardados separados por espaço', async (t) => {
  const s = await iniciar();
  t.after(s.fechar);
  const admin = await s.adminLogin();
  const r = await s.put('/admin/config', { epg_url: ' https://a.test/1.xml.gz\nhttps://b.test/2.xml.gz \n' }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal(lerConfig(s.db).epg_url, 'https://a.test/1.xml.gz https://b.test/2.xml.gz');
});
