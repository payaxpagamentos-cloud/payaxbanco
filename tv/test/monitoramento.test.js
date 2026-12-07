'use strict';

/**
 * Monitoramento (lib/monitoramento.js): o travamento que o aparelho avisa é cruzado com o que o
 * servidor viu, para dizer de onde veio — canal (fornecedor), servidor ou internet do assinante.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');
const monitoramento = require('../server/lib/monitoramento');

const canalRtmp = { id: 1, nome: 'SBT', fonte: 'rtmp' };

test('a causa sai do que o servidor viu no mesmo instante', (t) => {
  t.after(() => monitoramento._teste.limpar());
  const agora = Date.now();
  monitoramento._teste.limpar();

  // Servidor bem, sinal chegando e nenhuma medida do caminho até o aparelho: NÃO é "internet do
  // assinante". Sem prova, fica sem causa comprovada — com o que foi conferido do nosso lado.
  monitoramento._teste.amostra({ em: agora - 5000, processador: 30, atrasoMs: 10, memoriaLivreMB: 4000 });
  let r = monitoramento.classificar({ inicio: agora - 30_000, fim: agora, canal: canalRtmp, rede: { mbps: 1.2, tipo: '4g' } });
  assert.equal(r.causa, 'indefinido');
  assert.match(r.detalhe, /Causa não comprovada/);
  assert.ok(r.provas.some((p) => p.lado === 'limpo' && /Servidor folgado.*processador em no máximo 30%/.test(p.texto)));
  assert.ok(r.provas.some((p) => /1,2 Mbps/.test(p.texto)), 'a velocidade medida aparece como informação');
  assert.ok(!r.provas.some((p) => p.lado === 'assinante'), 'nada aponta para o assinante sem prova');

  // O servidor no teto no mesmo minuto: servidor.
  monitoramento._teste.amostra({ em: agora - 15_000, processador: 97, atrasoMs: 20, memoriaLivreMB: 4000 });
  r = monitoramento.classificar({ inicio: agora - 30_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'servidor');
  assert.match(r.detalhe, /processador em 97%/);

  // O sinal do canal parou no mesmo período: o canal vem antes de tudo.
  monitoramento._teste.evento({ canal_id: 1, tipo: 'sinal_parou', inicio: agora - 40_000, fim: agora - 10_000, detalhe: '' });
  r = monitoramento.classificar({ inicio: agora - 30_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'canal');
  assert.match(r.detalhe, /SBT parou de chegar do fornecedor por 30 s/);

  // Outro canal, no mesmo instante, não é afetado pelo sinal do SBT (mas sim pelo servidor).
  r = monitoramento.classificar({ inicio: agora - 30_000, fim: agora, canal: { id: 2, nome: 'Band', fonte: 'rtmp' }, rede: null });
  assert.equal(r.causa, 'servidor');
});

// O servidor folgado e gente assistindo sem travar: o cenário em que dá para olhar o assinante.
const folgado = (agora) => monitoramento._teste.amostra({ em: agora - 5000, processador: 12, atrasoMs: 8, memoriaLivreMB: 6000, saidaMbps: 80 });
const comparado = { assistindo: 40, assistindoNoCanal: 6, travaramNoCanal: 0, telasServidas: 38, canalMbps: 4.2, historico: { n: 0, canais: 0 } };
const classificarCom = (prova, contexto = comparado, extra = {}) => {
  const agora = Date.now();
  return monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null, prova: monitoramento.lerProva(prova), contexto, ...extra });
};

test('conexão do assinante só com prova: pedidos que pararam de chegar, pedaços lentos, teste de conexão', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  folgado(Date.now());

  // Os pedidos daquela tela pararam de chegar por 18 s, com as outras recebendo vídeo.
  let r = classificarCom({ motor: 'hls', reserva_s: 0 }, { ...comparado, silencioMs: 18_000 });
  assert.equal(r.causa, 'internet');
  assert.match(r.detalhe, /pararam de chegar ao servidor por 18 s/);
  assert.match(r.detalhe, /atendia normalmente as outras telas/);
  assert.ok(r.provas.some((p) => p.lado === 'limpo' && /6 outros assinantes assistiam ao SBT no mesmo momento, sem travar/.test(p.texto)));
  assert.ok(r.provas.some((p) => p.lado === 'limpo' && /38 outras telas/.test(p.texto)));

  // Os pedaços vinham a 1,8 Mbps e o canal pesa 4,2.
  r = classificarCom({ motor: 'hls', reserva_s: 0.2, pedacos: { n: 3, mbps: 1.8, ttfb_ms: 90 } }, { ...comparado, silencioMs: 0 });
  assert.equal(r.causa, 'internet');
  assert.match(r.detalhe, /1,8 Mbps, e o canal precisa de 4,2 Mbps/);
  assert.ok(r.provas.some((p) => p.lado === 'info' && /continuou pedindo vídeo/.test(p.texto)));

  // O teste de conexão feito na hora ficou sem resposta; ou demorou; ou não baixou o lastro.
  assert.match(classificarCom({ sonda: { ms: null, falha: 'rede' } }).detalhe, /ficou sem resposta do servidor/);
  assert.match(classificarCom({ sonda: { ms: 2600, mbps: 9 } }).detalhe, /levou 2,6 s para chegar/);
  assert.match(classificarCom({ sonda: { ms: 120, falha: 'tempo' } }).detalhe, /não conseguiu baixar 256 KB em 8 segundos/);
  assert.match(classificarCom({ sonda: { ms: 120, mbps: 1.1 } }).detalhe, /mediu 1,1 Mbps, e o canal precisa de 4,2/);
  for (const prova of [{ sonda: { ms: null, falha: 'rede' } }, { sonda: { ms: 2600 } }, { sonda: { ms: 120, falha: 'tempo' } }, { sonda: { ms: 120, mbps: 1.1 } }]) {
    assert.equal(classificarCom(prova).causa, 'internet');
  }
  // Resposta de erro do servidor ao teste (tela já fechada, por exemplo) não é falta de conexão.
  assert.equal(classificarCom({ sonda: { ms: 90, falha: 'http' } }).causa, 'indefinido');

  // O player não conseguiu baixar pedaços (sem resposta nenhuma do servidor).
  r = classificarCom({ erros: [{ d: 'fragLoadTimeOut', http: 0, n: 3 }, { d: 'levelLoadError', http: 0, n: 1 }] });
  assert.equal(r.causa, 'internet');
  assert.match(r.detalhe, /não conseguiu baixar 4 pedidos de vídeo \(fragLoadTimeOut, levelLoadError\)/);

  // O aparelho disse que estava sem rede, ou numa rede de celular lenta: vale sozinho.
  assert.equal(classificarCom({ online: false }, {}).causa, 'internet');
  assert.equal(classificarCom({}, {}, { rede: { mbps: null, tipo: '3g' } }).causa, 'internet');
});

test('a mesma falha sem ninguém para comparar não vai para a conta do assinante', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  folgado(Date.now());
  const sozinho = { assistindo: 0, assistindoNoCanal: 0, travaramNoCanal: 0, telasServidas: 0, canalMbps: 4.2, silencioMs: 18_000 };
  const r = classificarCom({ motor: 'hls', reserva_s: 0, sonda: { ms: null, falha: 'tempo' } }, sozinho);
  assert.equal(r.causa, 'indefinido');
  assert.match(r.detalhe, /ninguém mais assistia naquele momento/);
  assert.ok(r.provas.some((p) => p.lado === 'info' && /Ninguém mais assistia ao SBT/.test(p.texto)));
  assert.ok(r.provas.some((p) => p.lado === 'info' && /Nenhuma outra tela recebia vídeo/.test(p.texto)));

  // Conexão boa no teste e nada mais: sem causa comprovada, dizendo que a conexão respondia bem.
  const boa = classificarCom({ motor: 'hls', reserva_s: 0.3, sonda: { ms: 45, mbps: 38 }, pedacos: { n: 3, mbps: 30, ttfb_ms: 40 } }, { ...comparado, silencioMs: 0 });
  assert.equal(boa.causa, 'indefinido');
  assert.match(boa.detalhe, /a conexão do aparelho respondia bem/);
  assert.ok(boa.provas.some((p) => /resposta do servidor em 45 ms e 38 Mbps/.test(p.texto)));
  assert.ok(boa.provas.some((p) => /chegava ao aparelho a 30 Mbps, com folga/.test(p.texto)));
});

test('aparelho: vídeo já baixado e imagem parada, ou quadros descartados', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  folgado(Date.now());
  let r = classificarCom({ motor: 'hls', reserva_s: 14.6 }, { ...comparado, silencioMs: 0 });
  assert.equal(r.causa, 'aparelho');
  assert.match(r.detalhe, /Havia 15 s de vídeo já baixados/);

  // Sozinho no canal, o mesmo retrato pode ser defeito do sinal: não se afirma.
  r = classificarCom({ motor: 'hls', reserva_s: 14.6 }, { assistindo: 3, assistindoNoCanal: 0, travaramNoCanal: 0, telasServidas: 3, silencioMs: 0 });
  assert.equal(r.causa, 'indefinido');
  assert.match(r.detalhe, /pode ter sido o aparelho ou um defeito no próprio sinal/);

  r = classificarCom({ quadros: { perdidos: 120, total: 400 } });
  assert.equal(r.causa, 'aparelho');
  assert.match(r.detalhe, /descartou 30% dos quadros/);
  // Poucos quadros descartados não dizem nada.
  assert.equal(classificarCom({ quadros: { perdidos: 8, total: 400 } }).causa, 'indefinido');
});

test('o que o aparelho viu do nosso lado: lista sem pedaço novo e erro 5xx', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  folgado(Date.now());
  let r = classificarCom({ motor: 'hls', lista_parada_s: 17.4, reserva_s: 0 });
  assert.equal(r.causa, 'canal');
  assert.match(r.detalhe, /recebeu a lista do SBT por 17 s sem nenhum pedaço novo/);
  assert.equal(classificarCom({ motor: 'hls', lista_parada_s: 7 }).causa, 'indefinido', 'lista um pouco atrasada é normal');

  r = classificarCom({ erros: [{ d: 'fragLoadError', http: 503, n: 2 }] });
  assert.equal(r.causa, 'servidor');
  assert.match(r.detalhe, /respondeu erro 503/);
  // 404 de pedaço que saiu do ar é informação, não culpa de ninguém.
  r = classificarCom({ erros: [{ d: 'fragLoadError', http: 404, n: 1 }] });
  assert.equal(r.causa, 'indefinido');
  assert.ok(r.provas.some((p) => /já tinha saído do ar/.test(p.texto)));
});

test('as medidas do aparelho são conferidas campo a campo', () => {
  assert.equal(monitoramento.lerProva(null), null);
  assert.equal(monitoramento.lerProva('texto'), null);
  assert.equal(monitoramento.lerProva([1]), null);
  const p = monitoramento.lerProva({
    motor: '<script>', reserva_s: -3, lista_parada_s: '12.5', kbps_canal: 1e9, oculto: 'sim', online: false,
    pedacos: { n: 3, mbps: 'x' }, quadros: { perdidos: 900, total: 100 }, sonda: { ms: 131.7, mbps: 12.34, falha: 'DROP TABLE' },
    erros: [{ d: 'fragLoadError', http: 503, n: 2 }, { d: 'x y; rm', http: 1 }, null, { d: 'bufferStalledError', http: 99999 }],
  });
  assert.deepEqual(p, {
    motor: null, reserva_s: null, lista_parada_s: 12.5, kbps_canal: null, oculto: false, online: false,
    pedacos: null, quadros: null, sonda: { ms: 132, mbps: 12.3, falha: null },
    erros: [{ d: 'fragLoadError', http: 503, n: 2 }, { d: 'bufferStalledError', http: 0, n: 1 }],
  });
  assert.equal(monitoramento.lerProva({ erros: Array.from({ length: 30 }, () => ({ d: 'fragLoadError' })) }).erros.length, 6);
});

test('os pedidos de cada tela dizem se a conexão dela caiu, e quantas outras seguiam recebendo', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  const t0 = Date.now() - 120_000;
  // Três telas pedindo a cada 4 s por um minuto; a tela 1 fica muda de 20 s a 44 s.
  for (let s = 0; s <= 60; s += 4) {
    if (s < 20 || s > 44) monitoramento.pedido(1, t0 + s * 1000);
    monitoramento.pedido(2, t0 + s * 1000);
    monitoramento.pedido(3, t0 + s * 1000);
  }
  assert.equal(monitoramento.silencioDaTela(1, t0 + 25_000, t0 + 50_000), 32_000, 'do pedido dos 16 s ao dos 48 s');
  assert.equal(monitoramento.silencioDaTela(1, t0 + 50_000, t0 + 60_000), 0);
  assert.equal(monitoramento.silencioDaTela(2, t0 + 25_000, t0 + 50_000), 0);
  assert.equal(monitoramento.silencioDaTela(99, t0, t0 + 60_000), null, 'tela que o servidor não acompanha');
  // Ainda muda quando o travamento acaba (fechou travado): o silêncio em aberto também conta.
  assert.equal(monitoramento.silencioDaTela(2, t0 + 50_000, t0 + 80_000), 20_000);
  assert.equal(monitoramento.telasServidas(1, t0 + 20_000, t0 + 44_000), 2);
  assert.equal(monitoramento.telasServidas(2, t0 + 20_000, t0 + 44_000), 1, 'a tela 1 estava muda nesse intervalo');
  assert.equal(monitoramento.pedido(0), undefined, 'prévia do painel (sem tela) não entra na conta');
});

test('canal de origem externa: não dá para afirmar que foi a internet', (t) => {
  t.after(() => monitoramento._teste.limpar());
  monitoramento._teste.limpar();
  const r = monitoramento.classificar({ inicio: Date.now() - 20_000, fim: Date.now(), canal: { id: 3, nome: 'Externo', fonte: 'hls' }, rede: null });
  assert.equal(r.causa, 'origem_externa');
});

test('o aparelho avisa o travamento, ele aparece no painel; tela de outro não vale', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  monitoramento._teste.limpar();
  const admin = await s.adminLogin();
  const canal = (await s.post('/admin/canais', { numero: 40, nome: 'Canal Monitorado', url_hls: 'https://origem.test/m.m3u8' }, admin)).dados.canal;
  const cliente = await s.assinante('travou@exemplo.com.br', { plano: 2 });
  const outro = await s.assinante('outro-travou@exemplo.com.br', { plano: 2 });
  const agoraIso = new Date().toISOString();
  const sessao = Number(s.db.prepare(`INSERT INTO sessoes_player (usuario_id, perfil_id, tipo, canal_id, dispositivo, iniciada_em, ultimo_ping)
    VALUES (?, ?, 'canal', ?, 'iPhone', ?, ?)`).run(cliente.usuario.id, cliente.perfilId, canal.id, agoraIso, agoraIso).lastInsertRowid);

  // Tela de outra conta: não existe para ele.
  assert.equal((await s.post('/play/travamento', { sessao_id: sessao, segundos: 20 }, outro.token)).status, 404);

  const aviso = await s.post('/play/travamento', { sessao_id: sessao, segundos: 20, mbps: 0.8, rede: '4g' }, cliente.token);
  assert.equal(aviso.status, 201, JSON.stringify(aviso.dados));
  assert.equal(aviso.dados.causa, 'origem_externa'); // canal HLS de origem externa, servidor sem medidas de sobrecarga

  // Um aviso a cada 15 s por tela: o segundo, logo em seguida, não grava.
  assert.equal((await s.post('/play/travamento', { sessao_id: sessao, segundos: 5 }, cliente.token)).dados.registrado, false);
  // Rede com valor desconhecido é ignorada, sem erro.
  const painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.equal(painel.travamentos_24h.origem_externa, 1);
  assert.equal(painel.ultimos.length, 1);
  assert.equal(painel.ultimos[0].canal_nome, 'Canal Monitorado');
  assert.equal(painel.ultimos[0].mbps, 0.8);
  assert.equal(painel.ultimos[0].rede, '4g');
  assert.equal(painel.ultimos[0].dispositivo, 'iPhone');
  assert.equal(painel.canais.find((c) => c.canal_id === canal.id).travamentos, 1);

  // Canal de origem externa, sem medida nenhuma: fica do lado "sem causa comprovada".
  assert.deepEqual(painel.travamentos_24h_lado, { nosso: 0, assinante: 0, indefinido: 1 });
  assert.ok(painel.ultimos[0].provas.length > 0, 'o travamento chega ao painel com as provas');
  assert.equal(painel.assinantes.length, 1);
  assert.equal(painel.assinantes[0].total, 1);
  assert.equal(painel.assinantes[0].leitura, 'Caso isolado.');

  // O assinante não acessa o painel.
  assert.notEqual((await s.get('/admin/monitoramento', cliente.token)).status, 200);
});

test('o painel mostra quem usa o processador e aponta o canal com tratamento de imagem', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  const admin = await s.adminLogin();
  const painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.ok(painel.processador, 'há o bloco do processador');
  assert.ok(Array.isArray(painel.processador.canais));
  assert.equal(typeof painel.processador.nucleos, 'number');
});

test('núcleos do processador: o painel mostra os da máquina de verdade, sem limite fixo no pacote', async (t) => {
  const s = await iniciar();
  t.after(async () => { monitoramento._teste.limpar(); await s.fechar(); });
  const os = require('node:os');
  const aovivo = require('../server/lib/aovivo');
  // Lido a cada consulta, não guardado na partida: máquina que ganha núcleos aparece sozinha.
  const r = aovivo.recursos();
  assert.equal(r.nucleosDaMaquina, os.cpus().length);
  assert.ok(r.nucleos > 0 && r.nucleos <= r.nucleosDaMaquina);
  const admin = await s.adminLogin();
  const painel = (await s.get('/admin/monitoramento', admin)).dados;
  assert.equal(painel.processador.nucleos_maquina, os.cpus().length);

  // O compose não pode voltar a ter um número fixo de núcleos: era o que escondia o processador
  // novo do servidor (CPUS_APP=2 gravado no .env na instalação). O padrão é 0 = sem limite, e a
  // variável antiga não é mais lida.
  const fs = require('node:fs');
  const path = require('node:path');
  const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
  assert.match(compose, /^\s+cpus: "\$\{LIMITE_NUCLEOS:-0\}"$/m);
  assert.doesNotMatch(compose.replace(/^\s*#.*$/gm, ''), /CPUS_APP/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'instalar-servidor.sh'), 'utf8'), /^CPUS_APP=/m);
});

test('sinal chegando com perda: um canal só é do canal; vários juntos é do caminho — ou do servidor, se foi ele que descartou', (t) => {
  t.after(() => monitoramento._teste.limpar());
  const agora = Date.now();
  monitoramento._teste.limpar();
  monitoramento._teste.amostra({ em: agora - 5000, processador: 12, atrasoMs: 10, memoriaLivreMB: 6000 });
  const perda = { canal_id: 1, tipo: 'sinal_com_perda', inicio: agora - 25_000, fim: null, pacotes: 340, avisos: 20, ultimo: agora - 2000, detalhe: '' };
  monitoramento._teste.evento(perda);

  // Só o SBT com perda: defeito do sinal dele no fornecedor.
  let r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'canal');
  assert.match(r.detalhe, /sinal do SBT chegou com perda \(340 pacotes perdidos\).*Só este canal estava assim/);

  // Vários canais ao mesmo tempo, e o servidor não descartou nada: a perda foi no caminho.
  const episodio = { inicio: agora - 22_000, fim: null, canais: 14, convertendo: 26, pacotes: 5000, entradaMbps: 98.4, descartados: 0 };
  monitoramento._teste.episodio(episodio);
  r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'rede');
  assert.match(r.detalhe, /Outros 13 canais estavam assim ao mesmo tempo, de 26 ligados, com 98,4 Mbps de sinal entrando.*não registrou descarte.*link de entrada do servidor ou saída do fornecedor/);
  assert.ok(r.provas.some((p) => p.lado === 'limpo' && /Servidor folgado/.test(p.texto)), 'e o servidor folgado fica como prova ao lado');

  // O servidor recebeu e descartou: a perda foi dentro dele.
  episodio.descartados = 812;
  r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'servidor');
  assert.match(r.detalhe, /o servidor recebeu e descartou 812 pacotes de sinal.*dentro do servidor/);

  // Servidor sobrecarregado no mesmo instante: quem responde é a sobrecarga, com a perda ao lado.
  episodio.descartados = 0;
  monitoramento._teste.amostra({ em: agora - 15_000, processador: 98, atrasoMs: 20, memoriaLivreMB: 4000 });
  r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'servidor');
  assert.match(r.detalhe, /sobrecarregado: processador em 98%/);
  assert.ok(r.provas.some((p) => /chegou com perda/.test(p.texto)));

  // Sinal que já saiu corrompido da origem (o conversor avisa, mas nenhum pacote se perdeu no
  // caminho): é do canal, mesmo com outros canais perdendo pacote no mesmo instante.
  perda.pacotes = 0;
  monitoramento._teste.limpar();
  monitoramento._teste.amostra({ em: agora - 5000, processador: 12, atrasoMs: 10, memoriaLivreMB: 6000 });
  monitoramento._teste.evento(perda);
  monitoramento._teste.episodio(episodio);
  r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: canalRtmp, rede: null });
  assert.equal(r.causa, 'canal');
  assert.match(r.detalhe, /chegou corrompido da origem \(20 avisos do conversor, sem pacote perdido no caminho\)/);
  perda.pacotes = 340;

  // Outro canal, sem perda nenhuma no sinal dele, não herda a causa.
  monitoramento._teste.limpar();
  monitoramento._teste.amostra({ em: agora - 5000, processador: 12, atrasoMs: 10, memoriaLivreMB: 6000 });
  monitoramento._teste.evento(perda);
  r = monitoramento.classificar({ inicio: agora - 20_000, fim: agora, canal: { id: 2, nome: 'Band', fonte: 'rtmp' }, rede: null });
  assert.equal(r.causa, 'indefinido');
});
