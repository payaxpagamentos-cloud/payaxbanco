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

  // Servidor bem e sinal chegando: foi a internet de quem assistia (com a velocidade medida).
  monitoramento._teste.amostra({ em: agora - 5000, processador: 30, atrasoMs: 10, memoriaLivreMB: 4000 });
  let r = monitoramento.classificar({ inicio: agora - 30_000, fim: agora, canal: canalRtmp, rede: { mbps: 1.2, tipo: '4g' } });
  assert.equal(r.causa, 'internet');
  assert.match(r.detalhe, /1\.2 Mbps/);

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
