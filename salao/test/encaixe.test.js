'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, montarSalao } = require('./helpers');
const { local } = require('../server/lib/datas');

test('encaixe: cliente pede pelo WhatsApp, a recepção vê no painel e aprova ou recusa', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const falar = async (texto, telefone = '11 97777-1111', nome = 'Mariana') => (await api.post('/whatsapp/simular', { telefone, nome, texto }, tk)).dados.respostas;

  await falar('Oi');
  await falar('1');
  await falar('2'); // Corte, com Rafa
  let r = await falar('2'); // amanhã
  const opcao = /\*(\d+)\* - 🙋 Nenhum serve\? \*Pedir um encaixe\*/.exec(r[0]);
  assert.ok(opcao, 'oferece o encaixe na lista de horários');
  r = await falar(opcao[1]);
  assert.match(r[0], /Qual horário seria melhor/);
  r = await falar('quero às tantas');
  assert.match(r[0], /Me diga um horário/);
  r = await falar('15h30');
  assert.match(r[0], /Pedido de encaixe enviado/);
  assert.match(r[0], /15:30/);

  const painel = (await api.get('/recepcao', tk)).dados;
  assert.equal(painel.encaixes.length, 1);
  const p = painel.encaixes[0];
  assert.equal(p.cliente_nome, 'Mariana');
  assert.equal(p.servico, 'Corte');
  assert.equal(p.inicio_min, 930);

  const ag = await api.post(`/encaixes/${p.id}/aprovar`, { profissional_id: s.prof, inicio_min: 945 }, tk);
  assert.equal(ag.status, 200, JSON.stringify(ag.dados));
  assert.equal(ag.dados.origem, 'encaixe');
  assert.equal(ag.dados.status, 'confirmado');
  assert.equal(ag.dados.inicio_min, 945);
  const ultima = api.db.prepare("SELECT texto FROM whatsapp_mensagens WHERE telefone = '5511977771111' ORDER BY id DESC LIMIT 1").get().texto;
  assert.match(ultima, /Encaixe confirmado/);
  assert.match(ultima, /15:45/);
  assert.equal((await api.get('/recepcao', tk)).dados.encaixes.length, 0, 'sai da lista depois de respondido');
  assert.notEqual((await api.post(`/encaixes/${p.id}/recusar`, {}, tk)).status, 200, 'não responde duas vezes');

  // Segundo pedido, recusado.
  await falar('menu', '11 96666-2222', 'Paula');
  await falar('1', '11 96666-2222', 'Paula');
  await falar('2', '11 96666-2222', 'Paula');
  r = await falar('2', '11 96666-2222', 'Paula');
  await falar(/\*(\d+)\* - 🙋/.exec(r[0])[1], '11 96666-2222', 'Paula');
  await falar('10', '11 96666-2222', 'Paula');
  const p2 = (await api.get('/encaixes', tk)).dados[0];
  assert.equal((await api.post(`/encaixes/${p2.id}/recusar`, {}, tk)).status, 200);
  const msg = api.db.prepare("SELECT texto FROM whatsapp_mensagens WHERE telefone = '5511966662222' ORDER BY id DESC LIMIT 1").get().texto;
  assert.match(msg, /não conseguimos encaixar/);
});

test('falta automática: passou a tolerância, o horário é cancelado, sai da fila e o cliente é avisado', async (t) => {
  const agora = local();
  if (agora.minutos < 30) return t.skip('logo depois da meia-noite');
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const criar = (atraso) => api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data: agora.data, inicio_min: agora.minutos - atraso,
    servicos: [s.servico], forcar: true, avisar: false }, tk);
  const atrasado = (await criar(15)).dados;
  const dentro = (await criar(5)).dados;
  let painel = (await api.get('/recepcao', tk)).dados;
  assert.equal(painel.tolerancia_falta, 10);
  assert.equal(painel.fila.length, 2);

  assert.equal((await api.post('/faltas/verificar', {}, tk)).dados.marcados, 1);
  const ag = api.db.prepare('SELECT status, motivo_cancelamento FROM agendamentos WHERE id = ?').get(atrasado.id);
  assert.equal(ag.status, 'faltou');
  assert.match(ag.motivo_cancelamento, /tolerância de 10 min/);
  assert.equal(api.db.prepare('SELECT status FROM agendamentos WHERE id = ?').get(dentro.id).status, 'agendado', 'dentro da tolerância continua');
  painel = (await api.get('/recepcao', tk)).dados;
  assert.deepEqual(painel.fila.map((a) => a.id), [dentro.id]);
  assert.equal(painel.saidas[0].id, atrasado.id);
  const msg = api.db.prepare("SELECT texto FROM whatsapp_mensagens WHERE telefone = '5511987654321' ORDER BY id DESC LIMIT 1").get().texto;
  assert.match(msg, /tolerância de 10 minutos/);

  // Desligada: ninguém é marcado.
  await api.put('/configuracoes', { falta_automatica: false }, tk);
  await criar(40);
  assert.equal((await api.post('/faltas/verificar', {}, tk)).dados.marcados, 0);
});
