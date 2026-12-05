'use strict';

/**
 * Travamento com provas, de ponta a ponta: o teste de conexão que o aparelho faz, o aviso com as
 * medidas dele, os travamentos em grupo (que são do nosso lado, e corrigem os que chegaram antes),
 * a busca por assinante no painel — e o módulo do aparelho (public/js/diagnostico.js), com vídeo,
 * relógio e rede de mentira.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { iniciar } = require('./helpers');
const { abrir } = require('../server/db');
const monitoramento = require('../server/lib/monitoramento');
const player = require('../server/lib/player');

/** Um canal convertido por nós (RTMP/SRT), criado pelo painel e marcado direto no banco. */
async function canalNosso(s, admin, numero, nome) {
  const canal = (await s.post('/admin/canais', { numero, nome, url_hls: `https://origem.test/${numero}.m3u8` }, admin)).dados.canal;
  s.db.prepare("UPDATE canais SET fonte = 'rtmp' WHERE id = ?").run(canal.id);
  return canal;
}

/** Uma tela aberta num canal, como se o assinante estivesse assistindo agora. */
function telaAberta(s, cliente, canalId, dispositivo = 'Smart TV') {
  const agora = new Date().toISOString();
  return Number(s.db.prepare(`INSERT INTO sessoes_player (usuario_id, perfil_id, tipo, canal_id, dispositivo, iniciada_em, ultimo_ping)
    VALUES (?, ?, 'canal', ?, ?, ?, ?)`).run(cliente.usuario.id, cliente.perfilId, canalId, dispositivo, agora, agora).lastInsertRowid);
}

const folgado = () => monitoramento._teste.amostra({ em: Date.now() - 3000, processador: 9, atrasoMs: 6, memoriaLivreMB: 6000, saidaMbps: 40 });

test('teste de conexão do aparelho: resposta vazia, lastro de 256 KB, só para tela aberta', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  const admin = await s.adminLogin();
  const canal = await canalNosso(s, admin, 41, 'Canal da Sonda');
  const cliente = await s.assinante('sonda@exemplo.com.br', { plano: 2 });
  const sessao = telaAberta(s, cliente, canal.id);
  const token = encodeURIComponent(player.emitirToken({ s: sessao, u: cliente.usuario.id, t: 'canal', c: canal.id }));

  assert.equal((await s.get('/play/sonda')).status, 401, 'sem token não responde');
  const vazia = await s.get(`/play/sonda?t=${token}`);
  assert.equal(vazia.status, 204);
  assert.equal(vazia.headers.get('cache-control'), 'no-store');

  const resp = await fetch(`${s.base}/play/sonda?t=${token}&kb=256`);
  assert.equal(resp.status, 200);
  const lastro = Buffer.from(await resp.arrayBuffer());
  assert.equal(lastro.length, 256 * 1024);
  assert.ok(new Set(lastro.subarray(0, 4096)).size > 200, 'bytes ao acaso: nenhum proxy encolhe');
  // Pedido maior do que o teto é cortado; o segundo lastro em seguida é recusado (um a cada 5 s).
  assert.equal((await s.get(`/play/sonda?t=${token}&kb=999999`)).status, 429);
  // A resposta vazia não tem limite: é ela que mede a ida e volta.
  assert.equal((await s.get(`/play/sonda?t=${token}`)).status, 204);

  // Tela encerrada: o teste deixa de responder, como os pedaços do canal.
  s.db.prepare("UPDATE sessoes_player SET encerrada_em = ? WHERE id = ?").run(new Date().toISOString(), sessao);
  const outra = telaAberta(s, cliente, canal.id);
  s.db.prepare("UPDATE sessoes_player SET encerrada_em = ? WHERE id = ?").run(new Date().toISOString(), outra);
  const tokenFechada = encodeURIComponent(player.emitirToken({ s: outra, u: cliente.usuario.id, t: 'canal', c: canal.id }));
  assert.equal((await s.get(`/play/sonda?t=${tokenFechada}`)).status, 409);
});

test('o aviso leva as medidas do aparelho e o painel mostra as provas, por assinante e com busca', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  monitoramento._teste.limpar();
  folgado();
  const admin = await s.adminLogin();
  const canal = await canalNosso(s, admin, 42, 'Canal das Provas');
  const ana = await s.assinante('ana@exemplo.com.br', { plano: 2 });
  const bia = await s.assinante('bia@exemplo.com.br', { plano: 2 });
  const telaAna = telaAberta(s, ana, canal.id, 'iPhone');
  const telaBia = telaAberta(s, bia, canal.id, 'Smart TV LG');

  // A tela da Bia recebe vídeo sem parar; a da Ana ficou 20 s sem conseguir pedir nada.
  const agora = Date.now();
  for (let seg = 60; seg >= 0; seg -= 4) {
    monitoramento.pedido(telaBia, agora - seg * 1000);
    if (seg > 30 || seg < 10) monitoramento.pedido(telaAna, agora - seg * 1000);
  }
  const aviso = await s.post('/play/travamento', {
    sessao_id: telaAna, segundos: 18, mbps: 22, rede: 'wifi', atraso_s: 9,
    prova: { motor: 'hls', reserva_s: 0, lista_parada_s: 0, online: true, sonda: { ms: null, falha: 'tempo' }, erros: [{ d: 'fragLoadTimeOut', http: 0, n: 2 }] },
  }, ana.token);
  assert.equal(aviso.status, 201, JSON.stringify(aviso.dados));
  assert.equal(aviso.dados.causa, 'internet');
  assert.match(aviso.dados.detalhe, /pararam de chegar ao servidor por 2\d s/);

  // O travamento é posto na hora em que foi (9 s antes do aviso), não na hora em que o aviso chegou.
  const gravado = s.db.prepare('SELECT criado_em, inicio, medidas FROM travamentos').get();
  const fim = Date.parse(gravado.criado_em);
  assert.ok(Math.abs(Date.now() - 9000 - fim) < 3000, 'o fim do travamento desconta o atraso do aviso');
  assert.equal(Math.round((fim - Date.parse(gravado.inicio)) / 1000), 18);
  assert.equal(JSON.parse(gravado.medidas).sonda.falha, 'tempo');

  let painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.equal(painel.travamentos_24h.internet, 1);
  assert.deepEqual(painel.travamentos_24h_lado, { nosso: 0, assinante: 1, indefinido: 0 });
  const linha = painel.ultimos[0];
  assert.equal(linha.assinante, 'Cliente de Teste');
  assert.ok(linha.provas.some((p) => p.lado === 'assinante' && /pararam de chegar/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'assinante' && /ficou sem resposta do servidor/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'assinante' && /fragLoadTimeOut/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'limpo' && /1 outro assinante assistia ao Canal das Provas/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'limpo' && /Servidor folgado/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'info' && /Wi-Fi/.test(p.texto)));
  assert.ok(linha.provas.some((p) => p.lado === 'info' && /primeiro travamento deste assinante/.test(p.texto)));
  assert.equal(painel.causas.internet, 'Conexão do assinante');
  assert.equal(painel.causas.indefinido, 'Sem causa comprovada');

  // A Bia avisa um travamento sem medida nenhuma (aplicativo antigo): sem causa comprovada.
  const antigo = await s.post('/play/travamento', { sessao_id: telaBia, segundos: 9 }, bia.token);
  assert.equal(antigo.dados.causa, 'indefinido');
  painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.ok(painel.ultimos[0].provas.some((p) => /não mandou medidas da conexão/.test(p.texto)));
  assert.equal(painel.assinantes.length, 2);

  // Busca por assinante: pelo e-mail, sem diferença de maiúsculas, e sem curinga do banco.
  const daAna = (await s.get('/admin/monitoramento?assinante=ANA@exemplo', admin)).dados;
  assert.equal(daAna.busca, 'ANA@exemplo');
  assert.equal(daAna.ultimos.length, 1);
  assert.equal(daAna.ultimos[0].email, 'ana@exemplo.com.br');
  assert.equal((await s.get('/admin/monitoramento?assinante=%25', admin)).dados.ultimos.length, 0, '% é texto, não curinga');
  assert.equal((await s.get('/admin/monitoramento?assinante=ninguem', admin)).dados.ultimos.length, 0);
});

test('vários travando juntos em canais diferentes: rede do nosso lado, e os que chegaram antes são corrigidos', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  monitoramento._teste.limpar();
  folgado();
  const admin = await s.adminLogin();
  const canais = [await canalNosso(s, admin, 43, 'Canal Um'), await canalNosso(s, admin, 44, 'Canal Dois'), await canalNosso(s, admin, 45, 'Canal Três')];
  const gente = [];
  for (let i = 0; i < 6; i += 1) gente.push(await s.assinante(`grupo${i}@exemplo.com.br`, { plano: 2 }));
  const telas = gente.map((g, i) => telaAberta(s, g, canais[i % 3].id));
  const avisar = (i) => s.post('/play/travamento', { sessao_id: telas[i], segundos: 12, prova: { motor: 'hls', reserva_s: 0, sonda: { ms: null, falha: 'tempo' } } }, gente[i].token);

  // Os dois primeiros ainda não formam grupo: cada um é julgado sozinho.
  assert.notEqual((await avisar(0)).dados.causa, 'rede');
  assert.notEqual((await avisar(1)).dados.causa, 'rede');
  // O terceiro, noutro canal, no mesmo minuto: 3 de 6 assistindo, em 3 canais — é do nosso lado.
  const terceiro = await avisar(2);
  assert.equal(terceiro.dados.causa, 'rede');
  assert.match(terceiro.dados.detalhe, /3 assinantes travaram no mesmo minuto, em 3 canais diferentes/);

  const linhas = s.db.prepare('SELECT causa, detalhe, provas FROM travamentos ORDER BY id').all();
  assert.deepEqual(linhas.map((l) => l.causa), ['rede', 'rede', 'rede'], 'os dois primeiros foram corrigidos');
  for (const l of linhas) {
    const provas = JSON.parse(l.provas);
    assert.equal(provas.filter((p) => /travaram no mesmo minuto/.test(p.texto)).length, 1, 'a prova do grupo entra uma vez só');
    assert.equal(provas.find((p) => /travaram no mesmo minuto/.test(p.texto)).lado, 'nosso');
  }
  const painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.equal(painel.travamentos_24h.rede, 3);
  assert.deepEqual(painel.travamentos_24h_lado, { nosso: 3, assinante: 0, indefinido: 0 });
  assert.match(painel.assinantes[0].leitura, /veio do nosso lado/);
});

test('vários travando juntos no mesmo canal, e só nele: o defeito é do sinal do canal', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  monitoramento._teste.limpar();
  folgado();
  const admin = await s.adminLogin();
  const ruim = await canalNosso(s, admin, 46, 'Canal Ruim');
  const bom = await canalNosso(s, admin, 47, 'Canal Bom');
  const gente = [];
  for (let i = 0; i < 5; i += 1) gente.push(await s.assinante(`canal${i}@exemplo.com.br`, { plano: 2 }));
  // Três no canal ruim, dois no bom (que seguem assistindo sem travar).
  const telas = gente.map((g, i) => telaAberta(s, g, i < 3 ? ruim.id : bom.id));

  const primeiro = await s.post('/play/travamento', { sessao_id: telas[0], segundos: 10, prova: { motor: 'hls', reserva_s: 6 } }, gente[0].token);
  assert.equal(primeiro.dados.causa, 'aparelho', 'sozinho, com vídeo baixado e outros assistindo bem, parece o aparelho');
  const segundo = await s.post('/play/travamento', { sessao_id: telas[1], segundos: 11, prova: { motor: 'hls', reserva_s: 5 } }, gente[1].token);
  assert.equal(segundo.dados.causa, 'canal');
  assert.match(segundo.dados.detalhe, /2 assinantes travaram no mesmo minuto no Canal Ruim, e só nele/);
  assert.deepEqual(s.db.prepare('SELECT causa FROM travamentos ORDER BY id').all().map((l) => l.causa), ['canal', 'canal'],
    'o primeiro deixou de ser "aparelho": dois aparelhos diferentes não quebram juntos no mesmo canal');

  // Um travamento no outro canal, com prova de conexão, continua sendo do assinante.
  const noBom = await s.post('/play/travamento', { sessao_id: telas[4], segundos: 8, prova: { online: false } }, gente[4].token);
  assert.equal(noBom.dados.causa, 'internet');
});

test('quem trava de novo e de novo, com prova do lado dele, aparece como caso para o suporte', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  monitoramento._teste.limpar();
  const admin = await s.adminLogin();
  const canais = [await canalNosso(s, admin, 48, 'Canal A'), await canalNosso(s, admin, 49, 'Canal B')];
  const cliente = await s.assinante('recorrente@exemplo.com.br', { plano: 2 });
  const vizinho = await s.assinante('vizinho@exemplo.com.br', { plano: 2 });
  canais.forEach((c) => telaAberta(s, vizinho, c.id));
  const gravar = s.db.prepare(`INSERT INTO travamentos (criado_em, inicio, usuario_id, canal_id, dispositivo, segundos, causa, detalhe, provas)
    VALUES (?, ?, ?, ?, 'Smart TV Samsung', 12, 'internet', 'x', '[]')`);
  for (let dia = 1; dia <= 3; dia += 1) {
    const quando = new Date(Date.now() - dia * 86_400_000 - 60_000).toISOString();
    gravar.run(quando, quando, cliente.usuario.id, canais[dia % 2].id);
  }
  const painel = (await s.get('/admin/monitoramento', admin)).dados;
  const linha = painel.assinantes.find((a) => a.email === 'recorrente@exemplo.com.br');
  assert.equal(linha.total, 3);
  assert.equal(linha.canais, 2);
  assert.equal(linha.internet, 3);
  assert.match(linha.leitura, /Recorrente, em 2 canais, com prova do lado dele e sempre no mesmo aparelho/);
  // Os de ontem para trás não entram na conta das últimas 24 horas, mas entram na busca de 7 dias.
  assert.equal(painel.travamentos_24h.internet, 0);
  assert.equal((await s.get('/admin/monitoramento?assinante=recorrente', admin)).dados.ultimos.length, 3);
  // E o que passou dos 7 dias não aparece: nem na busca, nem na lista dos últimos.
  const velho = new Date(Date.now() - 9 * 86_400_000).toISOString();
  gravar.run(velho, velho, cliente.usuario.id, canais[0].id);
  assert.equal((await s.get('/admin/monitoramento?assinante=recorrente', admin)).dados.ultimos.length, 3);
  assert.equal((await s.get('/admin/monitoramento', admin)).dados.ultimos.filter((x) => x.email === 'recorrente@exemplo.com.br').length, 3);
});

test('banco antigo: travamentos gravados como "internet" por eliminação viram "sem causa comprovada"', () => {
  const pasta = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ptv-travamentos-'));
  const arquivo = path.join(pasta, 'antigo.db');
  const { DatabaseSync } = require('node:sqlite');
  // O banco como era antes desta versão: a tabela sem as colunas das provas.
  let db = abrir(arquivo);
  db.exec('ALTER TABLE travamentos DROP COLUMN provas');
  db.exec('ALTER TABLE travamentos DROP COLUMN medidas');
  const gravar = db.prepare("INSERT INTO travamentos (criado_em, inicio, segundos, causa, detalhe) VALUES (?, ?, 10, ?, 'como era')");
  const agora = new Date().toISOString();
  gravar.run(agora, agora, 'internet');
  gravar.run(agora, agora, 'canal');
  db.close();

  db = abrir(arquivo);
  const linhas = db.prepare('SELECT causa, detalhe, provas FROM travamentos ORDER BY id').all();
  assert.equal(linhas[0].causa, 'indefinido');
  assert.match(linhas[0].detalhe, /Registrado antes da análise com provas/);
  assert.equal(linhas[1].causa, 'canal', 'o que já era do nosso lado fica como estava');
  assert.equal(linhas[1].detalhe, 'como era');
  // Abrir de novo não mexe em mais nada (a correção é uma vez só).
  db.prepare("INSERT INTO travamentos (criado_em, inicio, segundos, causa, detalhe, provas) VALUES (?, ?, 5, 'internet', 'com prova', '[]')").run(agora, agora);
  db.close();
  db = abrir(arquivo);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM travamentos WHERE causa = 'internet'").get().n, 1);
  db.close();
  assert.ok(DatabaseSync);
  fs.rmSync(pasta, { recursive: true, force: true });
});

// ---------------------------------------------------------------- o módulo do aparelho

// Módulo do navegador (ESM) numa pasta que o Node lê como CommonJS: carregado pelo conteúdo.
let modulo = null;
const carregar = async () => {
  if (!modulo) {
    const fonte = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'diagnostico.js'), 'utf8');
    modulo = await import(`data:text/javascript;base64,${Buffer.from(fonte).toString('base64')}`);
  }
  return modulo;
};

/** hls.js de mentira: guarda quem ouve cada evento e deixa o teste disparar. */
function hlsFalso() {
  const ouvintes = new Map();
  return {
    H: { Events: { FRAG_LOADED: 'frag', LEVEL_LOADED: 'lista', ERROR: 'erro' } },
    hls: { on: (nome, fn) => ouvintes.set(nome, fn) },
    disparar: (nome, dados) => ouvintes.get(nome)?.(nome, dados),
  };
}

/** <video> de mentira: posição, o que já foi baixado e a contagem de quadros. */
const videoFalso = (estado) => ({
  get currentTime() { return estado.tempo; },
  get buffered() { return { length: estado.faixas.length, start: (i) => estado.faixas[i][0], end: (i) => estado.faixas[i][1] }; },
  getVideoPlaybackQuality: () => ({ droppedVideoFrames: estado.perdidos, totalVideoFrames: estado.total }),
});

test('aparelho: junta reserva, velocidade dos pedaços, lista parada, erros e o teste de conexão', async () => {
  const { criarDiagnostico } = await carregar();
  let relogio = 1_000_000;
  const estado = { tempo: 100, faixas: [[80, 100.2]], perdidos: 0, total: 0 };
  const pedidos = [];
  const buscar = async (url) => {
    pedidos.push(url);
    const kb = Number(/[?&]kb=(\d+)/.exec(url)[1]);
    relogio += kb ? 1100 : 100;      // 100 ms de ida e volta; o lastro leva 1 s a mais
    return { ok: true, status: kb ? 200 : 204, arrayBuffer: async () => new ArrayBuffer(kb * 1024) };
  };
  const d = criarDiagnostico({ video: videoFalso(estado), urlDaSonda: 'https://tv.test/api/play/sonda?t=abc', agora: () => relogio, buscar,
    documento: { visibilityState: 'visible' }, navegador: { onLine: true } });
  const { H, hls, disparar } = hlsFalso();
  d.ligarHls(hls, H);

  // Três pedaços de 4 s e 2 MB cada: os dois primeiros em 0,5 s, o último em 8 s (a rede piorou).
  const pedaco = (ms) => disparar('frag', { frag: { duration: 4, stats: { total: 2_000_000, loading: { start: 1000, first: 1080, end: 1000 + ms } } } });
  pedaco(500); relogio += 4000; pedaco(500); relogio += 4000; pedaco(8000);
  // Quadros: 300 tocados, 12 descartados, em duas leituras com 5 s entre elas.
  estado.total = 100; estado.perdidos = 2; d.andando();
  relogio += 6000; estado.total = 400; estado.perdidos = 14; d.andando();
  // A lista chega três vezes sem pedaço novo (14 s parada) e o player leva dois tempos esgotados.
  disparar('lista', { details: { live: true, endSN: 50 } });
  relogio += 6000; disparar('lista', { details: { live: true, endSN: 50 } });
  relogio += 8000; disparar('lista', { details: { live: true, endSN: 50 } });
  disparar('erro', { details: 'fragLoadTimeOut' });
  disparar('erro', { details: 'fragLoadTimeOut' });
  disparar('erro', { details: 'fragLoadError', response: { code: 503 } });

  d.travou();
  d.travou();   // chamado de novo a cada remédio do vigia: a foto e o teste são do primeiro
  const prova = await d.relatorio();
  assert.deepEqual(prova, {
    motor: 'hls',
    reserva_s: 0.2,
    lista_parada_s: 14,
    kbps_canal: 4000,
    oculto: false,
    online: true,
    pedacos: { n: 3, mbps: 32, ttfb_ms: 80 },
    quadros: { perdidos: 12, total: 300 },
    sonda: { ms: 100, mbps: 2.1, falha: null },
    erros: [{ d: 'fragLoadTimeOut', http: 0, n: 2 }, { d: 'fragLoadError', http: 503, n: 1 }],
  });
  assert.equal(pedidos.length, 2, 'uma ida vazia e um lastro, uma vez só por travamento');
  assert.match(pedidos[0], /sonda\?t=abc&kb=0&n=\d+$/);
  assert.match(pedidos[1], /&kb=256&/);
  // O servidor aceita o relatório inteiro, sem perder campo.
  assert.deepEqual(monitoramento.lerProva(prova), prova);
  // Relatório entregue: o próximo começa do zero.
  assert.equal(await d.relatorio(), null);
});

test('aparelho: sem rede, o teste de conexão diz que falhou; sem hls.js, vai o que o <video> dá', async () => {
  const { criarDiagnostico } = await carregar();
  let relogio = 5_000_000;
  const estado = { tempo: 30, faixas: [[0, 42.5]], perdidos: 0, total: 0 };
  const semRede = criarDiagnostico({ video: videoFalso(estado), urlDaSonda: '/tv/api/play/sonda?t=x', agora: () => relogio,
    buscar: async () => { throw new TypeError('Failed to fetch'); }, documento: { visibilityState: 'hidden' }, navegador: { onLine: false } });
  semRede.travou();
  let prova = await semRede.relatorio();
  assert.deepEqual(prova, {
    motor: 'nativo', reserva_s: 12.5, lista_parada_s: null, kbps_canal: null, oculto: true, online: false,
    pedacos: null, quadros: null, sonda: { ms: null, mbps: null, falha: 'rede' }, erros: [],
  });

  // Servidor que responde erro (a tela já tinha sido encerrada): não é falta de conexão.
  const comErro = criarDiagnostico({ video: videoFalso(estado), urlDaSonda: '/s?t=x', agora: () => relogio,
    buscar: async () => { relogio += 60; return { ok: false, status: 409 }; }, documento: null, navegador: null });
  comErro.travou();
  assert.deepEqual((await comErro.relatorio()).sonda, { ms: 60, mbps: null, falha: 'http' });

  // Teste que não termina a tempo: o relatório sai sem ele, em vez de segurar o aviso.
  const lento = criarDiagnostico({ video: videoFalso(estado), urlDaSonda: '/s?t=x', agora: () => relogio,
    buscar: () => new Promise(() => {}), documento: null, navegador: null });
  lento.travou();
  prova = await lento.relatorio({ esperarMs: 20 });
  assert.equal(prova.sonda, null);
  assert.equal(prova.reserva_s, 12.5);

  // Sem endereço de teste (canal de emissora, por exemplo) e parada que se resolveu sozinha.
  const semSonda = criarDiagnostico({ video: videoFalso(estado), agora: () => relogio, documento: null, navegador: null });
  semSonda.travou();
  semSonda.esquecer();
  assert.equal(await semSonda.relatorio(), null);
  // AVPlay da Samsung não informa o que já baixou: a reserva vai vazia, sem erro.
  const avplay = criarDiagnostico({ video: { currentTime: 3 }, motor: 'avplay', agora: () => relogio, documento: null, navegador: null });
  avplay.travou();
  prova = await avplay.relatorio();
  assert.equal(prova.motor, 'avplay');
  assert.equal(prova.reserva_s, null);
});
