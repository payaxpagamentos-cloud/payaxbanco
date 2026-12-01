'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, montarSalao } = require('./helpers');
const { local, somarDias } = require('../server/lib/datas');

const hoje = () => local().data;

async function atender(api, tk, s, servicos, data = hoje(), inicio = 600) {
  const r = await api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data, inicio_min: inicio, servicos, avisar: false, forcar: true }, tk);
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  return r.dados;
}

test('módulos ficam desligados por padrão', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const ag = await atender(api, tk, s, [s.servico]);
  const ben = await api.get(`/agendamentos/${ag.id}/beneficios`, tk);
  assert.equal(ben.dados.assinatura, null);
  assert.equal(ben.dados.fidelidade, null);
  await api.post(`/agendamentos/${ag.id}/baixa`, { pagamentos: [{ forma: 'pix', valor_centavos: 5000 }] }, tk);
  assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM fidelidade_movimentos').get().n, 0);
  const menu = (await api.post('/whatsapp/simular', { telefone: '11 96666-5555', nome: 'Zé', texto: 'oi' }, tk)).dados.respostas.at(-1);
  assert.doesNotMatch(menu, /pontos|plano/i);
});

test('fidelidade: ganha pontos na baixa, resgata recompensa, estorno devolve', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  assert.equal((await api.put('/configuracoes', { modulo_fidelidade: true, fidelidade_pontos_por_real: 2 }, tk)).status, 200);
  const desc = await api.post('/fidelidade/recompensas', { nome: 'R$ 10 de desconto', pontos: 150, tipo: 'desconto', valor_centavos: 1000 }, tk);
  const barba = await api.post('/fidelidade/recompensas', { nome: 'Barba grátis', pontos: 100, tipo: 'servico', servico_id: s.barba }, tk);
  assert.equal(desc.status, 201);

  // R$ 80 pagos × 2 pontos = 160 pontos.
  const a1 = await atender(api, tk, s, [s.servico, s.barba]);
  const b1 = await api.post(`/agendamentos/${a1.id}/baixa`, { pagamentos: [{ forma: 'pix', valor_centavos: 8000 }] }, tk);
  assert.equal(b1.dados.pontos_ganhos, 160);
  assert.equal((await api.get(`/fidelidade/clientes/${s.cliente}`, tk)).dados.saldo, 160);

  // Recompensa de serviço exige o serviço na comanda.
  const a2 = await atender(api, tk, s, [s.servico], hoje(), 700);
  let ben = (await api.get(`/agendamentos/${a2.id}/beneficios`, tk)).dados;
  assert.equal(ben.fidelidade.saldo, 160);
  assert.equal(ben.fidelidade.recompensas.find((r) => r.id === barba.dados.id).disponivel, false);
  assert.equal((await api.post(`/agendamentos/${a2.id}/baixa`, { recompensa_id: barba.dados.id, pagamentos: [{ forma: 'pix', valor_centavos: 5000 }] }, tk)).status, 400);

  // Desconto de R$ 10: paga R$ 40, gasta 150 e ganha 80 → 160 − 150 + 80 = 90.
  ben = (await api.get(`/agendamentos/${a2.id}/beneficios`, tk)).dados;
  assert.equal(ben.fidelidade.recompensas.find((r) => r.id === desc.dados.id).valor_centavos, 1000);
  const b2 = await api.post(`/agendamentos/${a2.id}/baixa`, { recompensa_id: desc.dados.id, pagamentos: [{ forma: 'dinheiro', valor_centavos: 4000 }] }, tk);
  assert.equal(b2.status, 200, JSON.stringify(b2.dados));
  assert.equal(b2.dados.desconto_fidelidade_centavos, 1000);
  assert.equal(b2.dados.recompensa_nome, 'R$ 10 de desconto');
  assert.equal(b2.dados.itens[0].comissao_centavos, 1600, 'comissão sobre o valor cobrado (40% de R$ 40)');
  assert.equal((await api.get(`/fidelidade/clientes/${s.cliente}`, tk)).dados.saldo, 90);

  // Sem pontos suficientes.
  const a3 = await atender(api, tk, s, [s.barba], hoje(), 800);
  assert.match((await api.post(`/agendamentos/${a3.id}/baixa`, { recompensa_id: desc.dados.id, pagamentos: [] }, tk)).dados.erro, /insuficientes/);

  // Estorno desfaz ganho e resgate.
  await api.post(`/agendamentos/${a2.id}/estorno`, {}, tk);
  assert.equal((await api.get(`/fidelidade/clientes/${s.cliente}`, tk)).dados.saldo, 160);

  // Ajuste manual e resumo.
  assert.equal((await api.post(`/fidelidade/clientes/${s.cliente}/ajuste`, { pontos: -500, descricao: 'teste' }, tk)).status, 400);
  assert.equal((await api.post(`/fidelidade/clientes/${s.cliente}/ajuste`, { pontos: 40, descricao: 'Indicou uma amiga' }, tk)).dados.saldo, 200);
  const resumo = (await api.get('/fidelidade/resumo', tk)).dados;
  assert.equal(resumo.em_circulacao, 200);

  // Robô mostra os pontos (opção 5).
  await api.put(`/clientes/${s.cliente}`, { nome: 'Ana Souza', telefone: '11987654321' }, tk);
  await api.post('/whatsapp/simular', { telefone: '11987654321', texto: 'oi' }, tk);
  const r = (await api.post('/whatsapp/simular', { telefone: '11987654321', texto: '5' }, tk)).dados.respostas.join('\n');
  assert.match(r, /200 pontos/);
  assert.match(r, /✅ Barba grátis/);
});

test('assinatura: serviços inclusos com limite mensal, desconto, mensalidade e atraso', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  await api.put('/configuracoes', { modulo_assinatura: true, assinatura_tolerancia_dias: 5 }, tk);
  const plano = await api.post('/planos', { nome: 'Clube do Corte', preco_centavos: 9900, desconto_servicos_pct: 20, servicos: [{ servico_id: s.servico, quantidade: 2 }] }, tk);
  assert.equal(plano.status, 201);
  const ass = await api.post('/assinaturas', { cliente_id: s.cliente, plano_id: plano.dados.id }, tk);
  assert.equal(ass.status, 201, JSON.stringify(ass.dados));
  assert.equal((await api.post('/assinaturas', { cliente_id: s.cliente, plano_id: plano.dados.id }, tk)).status, 409);

  const lista = (await api.get('/assinaturas', tk)).dados;
  assert.equal(lista.resumo.ativas, 1);
  assert.equal(lista.resumo.recorrente_centavos, 9900);
  assert.equal(lista.assinaturas[0].situacao, 'em_dia');

  // 1º atendimento: corte coberto, barba com 20% → paga R$ 24.
  const a1 = await atender(api, tk, s, [s.servico, s.barba]);
  const ben = (await api.get(`/agendamentos/${a1.id}/beneficios`, tk)).dados;
  assert.equal(ben.assinatura.total, 5000 + 600);
  const b1 = await api.post(`/agendamentos/${a1.id}/baixa`, { pagamentos: [{ forma: 'pix', valor_centavos: 2400 }] }, tk);
  assert.equal(b1.status, 200, JSON.stringify(b1.dados));
  assert.equal(b1.dados.total_centavos, 2400);
  assert.equal(b1.dados.plano_nome, 'Clube do Corte');
  assert.equal(b1.dados.itens[0].coberto_assinatura, 1);
  assert.equal(b1.dados.itens[0].comissao_centavos, 2000, 'coberto: comissão sobre a tabela (40% de R$ 50)');
  assert.equal(b1.dados.itens[1].comissao_centavos, 1200, 'barba: 50% de R$ 24');

  // 2º corte coberto (total zero, sem pagamento); 3º já paga.
  const a2 = await atender(api, tk, s, [s.servico], hoje(), 700);
  assert.equal((await api.post(`/agendamentos/${a2.id}/baixa`, { pagamentos: [] }, tk)).dados.total_centavos, 0);
  const a3 = await atender(api, tk, s, [s.servico], hoje(), 800);
  assert.equal((await api.get(`/agendamentos/${a3.id}/beneficios`, tk)).dados.assinatura.total, 1000, 'limite atingido: só os 20%');
  // Estornar a 2ª libera o uso de novo.
  await api.post(`/agendamentos/${a2.id}/estorno`, {}, tk);
  assert.equal((await api.get(`/agendamentos/${a3.id}/beneficios`, tk)).dados.assinatura.total, 5000);

  // Comissão "nenhuma" para serviço coberto.
  await api.put('/configuracoes', { assinatura_comissao: 'nenhuma' }, tk);
  const b3 = await api.post(`/agendamentos/${a3.id}/baixa`, { pagamentos: [] }, tk);
  assert.equal(b3.dados.itens[0].comissao_centavos, 0);

  // Mensalidade paga entra no caixa; estorno volta para pendente.
  const det = (await api.get(`/assinaturas/${ass.dados.id}`, tk)).dados;
  assert.equal(det.mensalidades.length, 1);
  assert.equal(det.uso_mes[0].usados, 2);
  const mid = det.mensalidades[0].id;
  assert.equal((await api.post(`/mensalidades/${mid}/pagar`, { forma: 'pix' }, tk)).status, 200);
  const caixa = (await api.get('/caixa', tk)).dados;
  const mov = caixa.movimentos.find((m) => m.categoria === 'assinatura');
  assert.equal(mov.valor_centavos, 9900);
  assert.equal((await api.post(`/caixa/${mov.id}/estornar`, {}, tk)).status, 400);
  assert.equal((await api.post(`/mensalidades/${mid}/estornar`, {}, tk)).status, 200);
  assert.equal((await api.get('/caixa', tk)).dados.entradas, 2400);

  // Mensalidade vencida além da tolerância suspende os benefícios.
  api.db.prepare('UPDATE mensalidades SET vencimento = ? WHERE id = ?').run(somarDias(hoje(), -6), mid);
  const a4 = await atender(api, tk, s, [s.servico], somarDias(hoje(), 1), 600);
  const ben4 = (await api.get(`/agendamentos/${a4.id}/beneficios`, tk)).dados;
  assert.equal(ben4.assinatura.situacao, 'atrasada');
  assert.equal(ben4.assinatura.total, 0);
  assert.match(ben4.assinatura.aviso, /atraso/);

  // Robô: opção 6 mostra o plano.
  await api.post('/whatsapp/simular', { telefone: '11987654321', texto: 'oi' }, tk);
  const r = (await api.post('/whatsapp/simular', { telefone: '11987654321', texto: '5' }, tk)).dados.respostas.join('\n');
  assert.match(r, /Clube do Corte/);
  assert.match(r, /atraso/);

  // Cancelar.
  assert.equal((await api.post(`/assinaturas/${ass.dados.id}/status`, { status: 'cancelada' }, tk)).status, 200);
  assert.equal((await api.get(`/agendamentos/${a4.id}/beneficios`, tk)).dados.assinatura, null);
});

test('banco da versão anterior recebe as colunas novas', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'salao-')), 'antigo.db');
  const { abrir, SCHEMA } = require('../server/db');
  // As colunas novas não fazem parte do CREATE TABLE: o esquema sozinho é o banco da versão anterior.
  const antigo = new DatabaseSync(arq);
  antigo.exec(SCHEMA);
  assert.ok(!antigo.prepare('PRAGMA table_info(agendamentos)').all().some((c) => c.name === 'recompensa_id'));
  antigo.close();
  const db = abrir(arq);
  const cols = db.prepare('PRAGMA table_info(agendamentos)').all().map((c) => c.name);
  assert.ok(cols.includes('desconto_assinatura_centavos') && cols.includes('recompensa_id'));
  assert.ok(db.prepare('PRAGMA table_info(caixa)').all().some((c) => c.name === 'mensalidade_id'));
  db.close();
});
