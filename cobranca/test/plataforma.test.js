'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');

let h;
let master;
before(async () => { h = await iniciar(); master = await h.login(); });
after(() => h.fechar());

test('saúde e nome público', async () => {
  assert.deepEqual((await h.get('/saude')).dados, { ok: true });
  assert.equal((await h.get('/publico')).dados.nome, 'Manager Cob');
});

test('login recusa senha errada e rota sem token', async () => {
  assert.equal((await h.post('/auth/login', { email: 'master@managercob.com.br', senha: 'errada' })).status, 401);
  assert.equal((await h.get('/master/painel')).status, 401);
});

test('master cria empresa com modalidade e vê no painel', async () => {
  const e = await h.novaEmpresa(master, { nome: 'Assessoria X', modalidade: 'assessoria' });
  const painel = await h.get('/master/painel', master);
  assert.equal(painel.status, 200);
  const lista = JSON.stringify(painel.dados);
  assert.match(lista, /Assessoria X/);
  const ctx = await h.get(`/empresas/${e.id}/contexto`, e.token);
  assert.equal(ctx.status, 200);
  assert.equal(ctx.dados.empresa?.modalidade ?? ctx.dados.modalidade, 'assessoria');
});

test('gestor de uma empresa não acessa outra', async () => {
  const a = await h.novaEmpresa(master, { nome: 'Empresa A' });
  const b = await h.novaEmpresa(master, { nome: 'Empresa B' });
  const r = await h.get(`/empresas/${b.id}/clientes`, a.token);
  assert.ok([403, 404].includes(r.status), `esperado 403/404, veio ${r.status}`);
  assert.equal((await h.get('/master/usuarios', a.token)).status, 403);
});

test('módulo desligado pelo master bloqueia a rota', async () => {
  const e = await h.novaEmpresa(master, { nome: 'Sem negativação', modulos: { negativacao: false } });
  assert.equal((await h.get(`/empresas/${e.id}/negativacoes`, e.token)).status, 403);
  await h.patch(`/master/empresas/${e.id}`, { modulos: { negativacao: true } }, master);
  assert.equal((await h.get(`/empresas/${e.id}/negativacoes`, e.token)).status, 200);
});

test('telas de modalidade só existem na modalidade certa', async () => {
  const dep = await h.novaEmpresa(master, { nome: 'Departamento', modalidade: 'departamento' });
  const jur = await h.novaEmpresa(master, { nome: 'Jurídico', modalidade: 'juridico' });
  assert.equal((await h.get(`/empresas/${dep.id}/processos`, dep.token)).status, 403);
  assert.equal((await h.get(`/empresas/${jur.id}/processos`, jur.token)).status, 200);
});
