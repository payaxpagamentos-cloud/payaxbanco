'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, montarSalao } = require('./helpers');

const DIA = '2030-01-07'; // segunda-feira

test('agenda: expediente, conflitos, horários livres e remarcação', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk, { expediente: { inicio_min: 540, fim_min: 1080, pausa_inicio_min: 720, pausa_fim_min: 780 } });

  const novo = (inicio, extra = {}) => api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data: DIA, inicio_min: inicio, servicos: [s.servico], avisar: false, ...extra }, tk);
  const a = await novo(600);
  assert.equal(a.status, 201, JSON.stringify(a.dados));
  assert.equal(a.dados.fim_min, 630);
  assert.equal(a.dados.total_centavos, 5000);
  assert.equal(a.dados.status, 'agendado');

  assert.equal((await novo(615)).status, 409, 'sobreposição');
  assert.match((await novo(480)).dados.erro, /expediente/);
  assert.match((await novo(720)).dados.erro, /intervalo/);
  assert.equal((await novo(615, { forcar: true })).status, 201, 'encaixe forçado');

  // Dois serviços seguidos somam a duração.
  const b = await api.post('/agendamentos', { cliente: { nome: 'Bruno', telefone: '11 91234-5678' }, profissional_id: s.prof, data: DIA, hora: '14:00', servicos: [s.servico, s.barba], avisar: false }, tk);
  assert.equal(b.status, 201);
  assert.equal(b.dados.fim_min, 900);
  assert.equal(b.dados.total_centavos, 8000);

  const livres = await api.get(`/agenda/livres?profissional_id=${s.prof}&data=${DIA}&servicos=${s.servico}`, tk);
  assert.ok(livres.dados.horarios.includes(540));
  assert.ok(!livres.dados.horarios.includes(600));
  assert.ok(!livres.dados.horarios.includes(720), 'pausa');
  assert.ok(!livres.dados.horarios.includes(840), 'ocupado pelo segundo agendamento');
  assert.ok(!livres.dados.horarios.includes(1080 - 15), 'não passa do fim');

  // Bloqueio do salão inteiro tira o horário.
  assert.equal((await api.post('/bloqueios', { de: DIA, inicio: '16:00', fim: '17:00', motivo: 'Reunião' }, tk)).status, 201);
  assert.match((await novo(960)).dados.erro, /bloqueado/);

  // Remarcar para um horário livre; para um ocupado, recusa.
  assert.equal((await api.put(`/agendamentos/${a.dados.id}`, { hora: '09:00', avisar: false }, tk)).dados.inicio_min, 540);
  assert.equal((await api.put(`/agendamentos/${a.dados.id}`, { hora: '14:00' }, tk)).status, 409);

  const dia = await api.get(`/agenda/dia?data=${DIA}`, tk);
  assert.equal(dia.dados.profissionais.length, 1);
  assert.equal(dia.dados.agendamentos.length, 3);
  assert.equal(dia.dados.bloqueios.length, 1);
  const semana = await api.get(`/agenda/profissional/${s.prof}?inicio=${DIA}`, tk);
  assert.equal(semana.dados.dias.length, 7);
  assert.equal(semana.dados.agendamentos.length, 3);

  // Cancelado libera o horário; reabrir só se continuar livre.
  await api.post(`/agendamentos/${b.dados.id}/status`, { status: 'cancelado', motivo: 'Cliente pediu', avisar: false }, tk);
  assert.equal((await novo(840)).status, 201);
  assert.equal((await api.post(`/agendamentos/${b.dados.id}/status`, { status: 'agendado' }, tk)).status, 409);
});

test('baixa: comanda, desconto, pagamento dividido, comissões, estoque, caixa e estorno', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const prod = await api.post('/produtos', { nome: 'Pomada', preco_centavos: 4000, estoque: 5, comissao_pct: 10 }, tk);
  const a = (await api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data: DIA, inicio_min: 600, servicos: [s.servico, s.barba], avisar: false }, tk)).dados;

  await api.post(`/agendamentos/${a.id}/status`, { status: 'em_atendimento' }, tk);
  const comItem = await api.post(`/agendamentos/${a.id}/itens`, { tipo: 'produto', produto_id: prod.dados.id, quantidade: 2 }, tk);
  assert.equal(comItem.dados.subtotal_centavos, 5000 + 3000 + 8000);

  // Pagamentos precisam fechar o total.
  const errado = await api.post(`/agendamentos/${a.id}/baixa`, { desconto_centavos: 1600, pagamentos: [{ forma: 'pix', valor_centavos: 1000 }] }, tk);
  assert.equal(errado.status, 400);
  const ok = await api.post(`/agendamentos/${a.id}/baixa`, {
    desconto_centavos: 1600, pagamentos: [{ forma: 'pix', valor_centavos: 10000 }, { forma: 'dinheiro', valor_centavos: 4400 }],
  }, tk);
  assert.equal(ok.status, 200, JSON.stringify(ok.dados));
  assert.equal(ok.dados.status, 'concluido');
  assert.equal(ok.dados.total_centavos, 14400);
  // Desconto de 10%: comissão sobre o valor cobrado. Corte 4500×40% = 1800; barba 2700×50% = 1350; pomada 7200×10% = 720.
  assert.deepEqual(ok.dados.itens.map((i) => i.comissao_centavos), [1800, 1350, 720]);
  assert.equal((await api.get('/produtos', tk)).dados[0].estoque, 3);
  assert.equal((await api.post(`/agendamentos/${a.id}/baixa`, { pagamentos: [{ forma: 'pix', valor_centavos: 14400 }] }, tk)).status, 400, 'baixa em dobro');

  const caixa = await api.get(`/caixa?data=${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}`, tk);
  assert.equal(caixa.dados.entradas, 14400);
  assert.equal(caixa.dados.por_forma.dinheiro.entradas, 4400);

  const com = await api.get(`/relatorios/comissoes?de=${DIA}&ate=${DIA}`, tk);
  assert.equal(com.dados.profissionais[0].comissao_centavos, 3870);
  const geral = await api.get(`/relatorios/geral?de=${DIA}&ate=${DIA}`, tk);
  assert.equal(geral.dados.resumo.faturado, 14400);
  assert.equal(geral.dados.resumo.ticket_medio, 14400);

  // Estorno (só administrador) devolve tudo.
  const recep = await api.post('/usuarios', { nome: 'Recepção', email: 'rec@salao.com.br', perfil: 'recepcao', senha: 'recepcao123' }, tk);
  assert.equal(recep.status, 201);
  const tkRec = await api.login('rec@salao.com.br', 'recepcao123');
  assert.equal((await api.post(`/agendamentos/${a.id}/estorno`, {}, tkRec)).status, 403);
  const est = await api.post(`/agendamentos/${a.id}/estorno`, {}, tk);
  assert.equal(est.dados.status, 'em_atendimento');
  assert.equal((await api.get('/produtos', tk)).dados[0].estoque, 5);
  assert.equal((await api.get(`/relatorios/comissoes?de=${DIA}&ate=${DIA}`, tk)).dados.profissionais[0].comissao_centavos, 0);
});

test('perfis: profissional só vê a própria agenda', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const outro = await api.post('/profissionais', { nome: 'Outra', servicos: [s.servico], expedientes: [{ dia_semana: 1, inicio_min: 540, fim_min: 1080 }] }, tk);
  await api.post('/usuarios', { nome: 'Rafa', email: 'rafa@salao.com.br', perfil: 'profissional', profissional_id: s.prof, senha: 'profissional1' }, tk);
  const tkP = await api.login('rafa@salao.com.br', 'profissional1');
  const a = await api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: outro.dados.id, data: DIA, inicio_min: 600, servicos: [s.servico], avisar: false }, tk);
  assert.equal((await api.get(`/agendamentos/${a.dados.id}`, tkP)).status, 403);
  assert.equal((await api.get(`/agenda/profissional/${outro.dados.id}`, tkP)).status, 403);
  assert.equal((await api.get(`/agenda/dia?data=${DIA}`, tkP)).dados.profissionais.length, 1);
  assert.equal((await api.get('/clientes', tkP)).status, 403);
  assert.equal((await api.get('/caixa', tkP)).status, 403);
  assert.equal((await api.post('/agendamentos', {}, tkP)).status, 403);
  assert.equal((await api.get('/relatorios/comissoes', tkP)).dados.profissionais.length, 1);
});

test('seed de demonstração', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const { semear } = require('../server/seed');
  assert.equal(semear(api.db), true);
  assert.equal(semear(api.db), false);
  const tk = await api.login('recepcao@salao.com.br', 'salao2026');
  const painel = await api.get('/painel', tk);
  assert.equal(painel.status, 200);
  assert.ok(painel.dados.semana.some((d) => d.faturado > 0));
});

test('tela de atendimento (balcão): situação dos profissionais, fila, baixa e recentes', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const outra = await api.post('/profissionais', { nome: 'Bia', servicos: [s.servico], expedientes: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dia_semana: d, inicio_min: 0, fim_min: 1440 })) }, tk);
  const { local } = require('../server/lib/datas');
  const agora = local();
  // Encaixe agora com o Rafa; um agendamento futuro (ou já atrasado, perto da meia-noite) com a Bia pelo "WhatsApp".
  await api.post('/agendamentos', { encaixe: true, cliente_id: s.cliente, profissional_id: s.prof, servicos: [s.servico] }, tk);
  const inicio = Math.min(1380, agora.minutos + 90);
  const futuro = await api.post('/agendamentos', { cliente: { nome: 'Caio' }, profissional_id: outra.dados.id, data: agora.data, inicio_min: inicio, servicos: [s.servico], avisar: false, forcar: true }, tk);
  api.db.prepare("UPDATE agendamentos SET origem = 'whatsapp' WHERE id = ?").run(futuro.dados.id);

  const r = await api.get('/recepcao', tk);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const rafa = r.dados.profissionais.find((p) => p.id === s.prof);
  const bia = r.dados.profissionais.find((p) => p.id === outra.dados.id);
  assert.equal(rafa.status, 'atendendo');
  assert.equal(rafa.atual.cliente_nome, 'Ana Souza');
  assert.equal(bia.proximo.id, futuro.dados.id);
  assert.equal(r.dados.em_atendimento.length, 1);
  assert.equal(r.dados.fila.length, 1);
  assert.equal(r.dados.resumo.whatsapp_hoje, 1);
  assert.equal(r.dados.recentes[0].id, futuro.dados.id);
  assert.equal(r.dados.recentes[1].criado_por_nome, 'Administrador');
  if (agora.minutos + 90 < 1380) {
    assert.ok(['livre', 'aguardando'].includes(bia.status));
    assert.ok(bia.vagas.length > 0 && bia.vagas[0] >= agora.minutos);
  }
  // Profissional não acessa a tela do balcão.
  await api.post('/usuarios', { nome: 'Rafa', email: 'rafa2@salao.com.br', perfil: 'profissional', profissional_id: s.prof, senha: 'profissional1' }, tk);
  assert.equal((await api.get('/recepcao', await api.login('rafa2@salao.com.br', 'profissional1'))).status, 403);
});
