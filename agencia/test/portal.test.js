'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');
const { hoje } = require('../server/db');
const { somarDias } = require('../server/lib/painel');
const { crc16 } = require('../server/lib/pix');

let t, admin, equipe, cliente, outro, cid, cid2, c1, c2;

before(async () => {
  t = await iniciar();
  admin = await t.login();
  cid = (await t.post('/agencia/clientes', { nome: 'Casa Organização e Lazer', slug: '@casaorganizacaolazer' }, admin)).dados.cliente.id;
  cid2 = (await t.post('/agencia/clientes', { nome: 'Outra Marca' }, admin)).dados.cliente.id;
  assert.equal((await t.post('/agencia/usuarios', { nome: 'Equipe', email: 'equipe@x.com', senha: 'equipe123', perfil: 'equipe' }, admin)).status, 201);
  await t.post('/agencia/usuarios', { nome: 'Cliente', email: 'cliente@x.com', senha: 'cliente123', perfil: 'cliente', cliente_id: cid }, admin);
  await t.post('/agencia/usuarios', { nome: 'Outro', email: 'outro@x.com', senha: 'outro1234', perfil: 'cliente', cliente_id: cid2 }, admin);
  equipe = await t.login('equipe@x.com', 'equipe123');
  cliente = await t.login('cliente@x.com', 'cliente123');
  outro = await t.login('outro@x.com', 'outro1234');
  c1 = (await t.post(`/clientes/${cid}/campanhas`, { nome: 'Organizadores', plataforma: 'meta', status: 'ativa', orcamento_diario: '30,00', id_externo: 'META-1' }, equipe)).dados.campanha.id;
  c2 = (await t.post(`/clientes/${cid}/campanhas`, { nome: 'Camping', plataforma: 'google', status: 'ativa', orcamento_diario: 20 }, equipe)).dados.campanha.id;
});
after(() => t.fechar());

test('slug do cliente vem do perfil sem @', async () => {
  const { dados } = await t.get('/agencia/clientes', admin);
  assert.equal(dados.clientes.find((c) => c.id === cid).slug, 'casaorganizacaolazer');
  assert.equal(dados.clientes.find((c) => c.id === cid2).slug, 'outra-marca');
});

test('cliente só vê o próprio portal e não entra na área da agência', async () => {
  assert.equal((await t.get(`/clientes/${cid}/painel`, cliente)).status, 200);
  assert.equal((await t.get(`/clientes/${cid}/painel`, outro)).status, 404);
  assert.equal((await t.get('/agencia/resumo', cliente)).status, 403);
  assert.equal((await t.post(`/clientes/${cid}/campanhas`, { nome: 'X', plataforma: 'meta' }, cliente)).status, 403);
  assert.equal((await t.put(`/clientes/${cid}/campanhas/${c1}/metricas`, { data: hoje() }, cliente)).status, 403);
});

test('recarga por PIX: o cliente gera, só a admin confirma e o saldo entra na carteira', async () => {
  const baixa = await t.post(`/clientes/${cid}/recargas`, { valor: '10,00' }, cliente);
  assert.equal(baixa.status, 422, 'abaixo do mínimo de R$ 50');
  const r = await t.post(`/clientes/${cid}/recargas`, { valor: '1.000,00', forma: 'pix' }, cliente);
  assert.equal(r.status, 201);
  const rec = r.dados.recarga;
  assert.equal(rec.valor_centavos, 100000);
  assert.equal(rec.status, 'pendente');
  assert.match(rec.copia_e_cola, /^000201.*br\.gov\.bcb\.pix.*54071000\.00/);
  assert.equal(rec.copia_e_cola.slice(-4), crc16(rec.copia_e_cola.slice(0, -4)), 'CRC do BR Code');
  assert.match(rec.qr_svg, /^<svg/);

  assert.equal((await t.get(`/clientes/${cid}/extrato`, cliente)).dados.saldo_centavos, 0, 'pendente não vira saldo');
  assert.equal((await t.post(`/clientes/${cid}/recargas/${rec.id}/confirmar`, {}, cliente)).status, 403);
  assert.equal((await t.post(`/clientes/${cid}/recargas/${rec.id}/confirmar`, {}, equipe)).status, 403);
  const ok = await t.post(`/clientes/${cid}/recargas/${rec.id}/confirmar`, {}, admin);
  assert.equal(ok.status, 200);
  assert.equal(ok.dados.saldo_centavos, 100000);
  assert.equal((await t.post(`/clientes/${cid}/recargas/${rec.id}/confirmar`, {}, admin)).status, 409, 'não confirma duas vezes');
  assert.equal((await t.post(`/clientes/${cid2}/recargas/${rec.id}/confirmar`, {}, admin)).status, 404, 'recarga de outro cliente');
});

test('recarga cancelada não entra no saldo', async () => {
  const rec = (await t.post(`/clientes/${cid}/recargas`, { valor: 80 }, cliente)).dados.recarga;
  assert.equal((await t.post(`/clientes/${cid}/recargas/${rec.id}/cancelar`, { motivo: 'errei o valor' }, cliente)).dados.recarga.status, 'cancelada');
  assert.equal((await t.post(`/clientes/${cid}/recargas/${rec.id}/confirmar`, {}, admin)).status, 409);
  assert.equal((await t.get(`/clientes/${cid}/extrato`, cliente)).dados.saldo_centavos, 100000);
});

test('distribuir saldo: pedido do cliente espera a admin; saldo é conferido', async () => {
  assert.equal((await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c1, valor: '2.000,00' }, cliente)).status, 422, 'mais que a carteira');
  const p = await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c1, valor: '600,00' }, cliente);
  assert.equal(p.status, 201);
  assert.equal(p.dados.alocacao.status, 'pendente');
  assert.equal((await t.get(`/clientes/${cid}/extrato`, cliente)).dados.saldo_centavos, 100000, 'pendente não move dinheiro');
  assert.equal((await t.post(`/clientes/${cid}/alocacoes/${p.dados.alocacao.id}/aprovar`, {}, equipe)).status, 403);
  const pend = (await t.get('/agencia/pendencias', admin)).dados;
  assert.ok(pend.alocacoes.some((a) => a.id === p.dados.alocacao.id));
  assert.equal((await t.post(`/clientes/${cid}/alocacoes/${p.dados.alocacao.id}/aprovar`, {}, admin)).dados.alocacao.status, 'aprovada');
  assert.equal((await t.get(`/clientes/${cid}/extrato`, cliente)).dados.saldo_centavos, 40000);

  // Dois pedidos que, somados, passam da carteira: o segundo é barrado na aprovação.
  const a = (await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c2, valor: 300 }, cliente)).dados.alocacao;
  const b = (await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c2, valor: 300 }, cliente)).dados.alocacao;
  assert.equal((await t.post(`/clientes/${cid}/alocacoes/${a.id}/aprovar`, {}, admin)).status, 200);
  const falha = await t.post(`/clientes/${cid}/alocacoes/${b.id}/aprovar`, {}, admin);
  assert.equal(falha.status, 422);
  assert.equal(falha.dados.detalhes.disponivel_centavos, 10000);
  assert.equal((await t.post(`/clientes/${cid}/alocacoes/${b.id}/recusar`, { motivo: 'Sem saldo' }, admin)).dados.alocacao.status, 'recusada');
});

test('métricas consomem o saldo da campanha e geram o aviso de saldo acabando', async () => {
  const d = hoje();
  const linhas = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ data: somarDias(d, -i), impressoes: 4000, alcance: 3000, cliques: 80, conversoes: 4, gasto: '75,00', receita: '30,00' }));
  assert.equal((await t.put(`/clientes/${cid}/campanhas/${c1}/metricas`, { linhas }, equipe)).dados.gravadas, 7);
  // Regravar o mesmo dia substitui (não soma).
  await t.put(`/clientes/${cid}/campanhas/${c1}/metricas`, linhas[0], equipe);
  const p = (await t.get(`/clientes/${cid}/painel`, cliente)).dados;
  const camp = p.campanhas.find((c) => c.id === c1);
  assert.equal(camp.saldo.alocado_centavos, 60000);
  assert.equal(camp.saldo.gasto_total_centavos, 52500);
  assert.equal(camp.saldo.saldo_centavos, 7500);
  assert.equal(camp.saldo.ritmo_diario_centavos, 7500);
  assert.equal(camp.saldo.dias_restantes, 1);
  assert.equal(camp.saldo.alerta, 'acabando');
  assert.ok(p.alertas.some((a) => a.campanha_id === c1));
  assert.equal(p.indicadores.gasto_centavos, 52500);
  assert.equal(p.indicadores.cliques, 560);
  assert.equal(p.indicadores.ctr, 0.02);
  assert.equal(p.indicadores.cpa_centavos, 1875);
  assert.equal(p.serie.length, 30);
  assert.equal(p.saldos.carteira_centavos, 10000);
});

test('devolução: volta o saldo não gasto da campanha para a carteira', async () => {
  assert.equal((await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c1, valor: 100, tipo: 'devolver' }, cliente)).status, 422, 'mais que o saldo da campanha');
  const r = await t.post(`/clientes/${cid}/alocacoes`, { campanha_id: c1, valor: 50, tipo: 'devolver' }, admin);
  assert.equal(r.dados.alocacao.status, 'aprovada', 'a admin já aprova ao pedir');
  assert.equal((await t.get(`/clientes/${cid}/extrato`, cliente)).dados.saldo_centavos, 15000);
  const camp = (await t.get(`/clientes/${cid}/campanhas/${c1}`, cliente)).dados;
  assert.equal(camp.campanha.saldo.saldo_centavos, 2500);
  assert.equal(camp.movimentos.length, 2);
});

test('importação de CSV casa a campanha pelo id da plataforma ou pelo nome e recusa linha ruim', async () => {
  const csv = 'campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita\nMETA-1;01/11/2026;1000;800;20;1;10,50;5,00\nCamping;2026-11-01;500;400;10;0;8,00;0\nNinguem;2026-11-01;1;1;1;0;1;0';
  const falha = await t.post(`/clientes/${cid}/metricas/importar`, { csv }, equipe);
  assert.equal(falha.status, 422);
  assert.match(falha.dados.detalhes.erros[0], /Ninguem/);
  const ok = await t.post(`/clientes/${cid}/metricas/importar`, { csv, ignorar_erros: true }, equipe);
  assert.equal(ok.dados.gravadas, 2);
  const m = t.db.prepare("SELECT * FROM metricas WHERE campanha_id = ? AND data = '2026-11-01'").get(c1);
  assert.equal(m.gasto_centavos, 1050);
  const csvExport = await t.get(`/clientes/${cid}/metricas.csv?de=2026-11-01&ate=2026-11-01`, cliente);
  assert.match(csvExport.dados, /2026-11-01;Organizadores;meta;1000;800;20;1;10,50;5,00/);
});

test('API de integração exige a chave e grava métricas pelo slug do cliente', async () => {
  assert.equal((await t.post('/integracao/clientes/casaorganizacaolazer/metricas', { linhas: [] })).status, 401);
  const h = { 'X-Api-Key': 'chave-de-integracao-de-teste-123' };
  const r = await t.req('POST', '/integracao/clientes/casaorganizacaolazer/metricas', { linhas: [{ campanha: 'META-1', data: '2026-10-31', impressoes: 10, cliques: 1, gasto: 1.5 }] }, null, h);
  assert.equal(r.status, 200);
  assert.equal(r.dados.gravadas, 1);
  const res = await t.req('GET', '/integracao/clientes/casaorganizacaolazer/resumo', undefined, null, h);
  assert.equal(res.dados.cliente.slug, 'casaorganizacaolazer');
});

test('ajuste só pela admin e sem deixar a carteira negativa', async () => {
  assert.equal((await t.post(`/clientes/${cid}/ajustes`, { valor: 10, descricao: 'bônus' }, equipe)).status, 403);
  assert.equal((await t.post(`/clientes/${cid}/ajustes`, { valor: '-999,00', descricao: 'erro' }, admin)).status, 422);
  assert.equal((await t.post(`/clientes/${cid}/ajustes`, { valor: '25,00', descricao: 'bônus de boas-vindas' }, admin)).dados.saldo_centavos, 17500);
});

test('visão geral da agência soma os clientes', async () => {
  const { dados } = await t.get('/agencia/resumo', equipe);
  const c = dados.clientes.find((x) => x.id === cid);
  assert.equal(c.carteira_centavos, 17500);
  assert.equal(c.campanhas_ativas, 2);
  assert.ok(c.alertas.length >= 1);
  assert.equal((await t.get('/agencia/configuracoes', equipe)).status, 403);
});
