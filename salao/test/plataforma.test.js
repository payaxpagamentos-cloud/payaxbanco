'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');

const MASTER = ['master@ficoumarcado.com.br', 'master123'];

test('planos e serviços: salão cadastrado com plano + adicionais soma a mensalidade', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkM = await api.login(...MASTER);
  const catalogo = (await api.get('/master/planos', tkM)).dados;
  const plano = catalogo.find((p) => p.tipo === 'plano');
  const site = catalogo.find((p) => p.tipo === 'adicional');
  assert.ok(plano && site, 'catálogo inicial');

  const novo = await api.post('/master/planos', { nome: 'Plano Rede', tipo: 'plano', valor_centavos: 49900 }, tkM);
  assert.equal(novo.status, 201);
  const s = await api.post('/master/saloes', { nome: 'Salão Com Plano', plano_id: novo.dados.id, adicionais: [site.id], admin_email: 'plano@x.com.br', admin_senha: 'plano12345' }, tkM);
  assert.equal(s.status, 201, JSON.stringify(s.dados));
  const det = (await api.get(`/master/saloes/${s.dados.id}`, tkM)).dados;
  const salao = det.salao ?? det;
  assert.equal(salao.plano, 'Plano Rede');
  assert.equal(salao.mensalidade_centavos, 49900 + site.valor_centavos);
  assert.equal((await api.get('/master/planos', tkM)).dados.find((p) => p.id === novo.dados.id).saloes, 1);
});

test('financeiro do master: lançamentos, pagar e resumo do mês', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkM = await api.login(...MASTER);
  const mes = new Date().toISOString().slice(0, 7);
  const d = await api.post('/master/financeiro', { tipo: 'despesa', descricao: 'VPS', categoria: 'Servidor e hospedagem', valor_centavos: 4000, data: `${mes}-05` }, tkM);
  assert.equal(d.status, 201, JSON.stringify(d.dados));
  await api.post('/master/financeiro', { tipo: 'receita', descricao: 'Site', categoria: 'Site', valor_centavos: 150000, data: `${mes}-06`, status: 'pago', forma: 'pix' }, tkM);
  let f = (await api.get(`/master/financeiro?mes=${mes}`, tkM)).dados;
  assert.equal(f.resumo.a_pagar_centavos, 4000);
  assert.equal(f.resumo.recebido_outras_centavos, 150000);
  assert.equal((await api.post(`/master/financeiro/${d.dados.id}/pagar`, { forma: 'pix' }, tkM)).status, 200);
  f = (await api.get(`/master/financeiro?mes=${mes}`, tkM)).dados;
  assert.equal(f.resumo.pago_centavos, 4000);
  assert.equal(f.resumo.saldo_centavos, f.resumo.recebido_centavos - 4000);
});

test('administrador da plataforma vê tudo menos Configuração', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkM = await api.login(...MASTER);
  const u = await api.post('/master/usuarios', { nome: 'Adm', email: 'adm@ficoumarcado.com.br', senha: 'administrador1', papel: 'administrador' }, tkM);
  assert.equal(u.status, 201);
  const tk = await api.login('adm@ficoumarcado.com.br', 'administrador1');
  assert.equal((await api.get('/master/painel', tk)).status, 200);
  assert.equal((await api.get('/master/financeiro', tk)).status, 200);
  assert.equal((await api.get('/master/planos', tk)).status, 200);
  for (const c of ['/master/configuracoes', '/master/usuarios', '/master/auditoria']) assert.equal((await api.get(c, tk)).status, 403, c);
  assert.equal((await api.post('/master/planos', { nome: 'X', tipo: 'plano', valor_centavos: 1 }, tk)).status, 403);
  assert.equal((await api.post('/master/atualizar', {}, tk)).status, 403);
});

test('salão demo: criado com dados e logins próprios, sem mensalidade', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkM = await api.login(...MASTER);
  const r = await api.post('/master/saloes/demo', {}, tkM);
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.equal((await api.post('/master/saloes/demo', {}, tkM)).dados.ja_existia, true);
  const tkD = await api.login(r.dados.email, r.dados.senha);
  assert.ok((await api.get('/profissionais', tkD)).dados.length >= 3);
  await api.login('recepcao.demo@ficoumarcado.com.br', r.dados.senha);
  const det = (await api.get(`/master/saloes/${r.dados.id}`, tkM)).dados;
  assert.equal(det.mensalidade_centavos, 0);
  assert.equal(det.faturas.length, 0);
});

test('servidor: situação, backup, bloqueio automático de IP e só o master acessa', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkM = await api.login(...MASTER);
  const s = await api.get('/master/servidor', tkM);
  assert.equal(s.status, 200, JSON.stringify(s.dados));
  assert.ok(s.dados.memoria.total > 0 && Array.isArray(s.dados.servicos));
  const b = await api.post('/master/servidor/backups', {}, tkM);
  assert.equal(b.status, 201, JSON.stringify(b.dados));
  assert.equal((await api.get('/master/servidor/backups', tkM)).dados.backups[0].nome, b.dados.nome);
  assert.equal((await api.get(`/master/servidor/backups/${b.dados.nome}`, tkM)).status, 403, 'baixar pede a senha');
  assert.equal((await api.post('/master/servidor/reiniciar', { senha: 'errada' }, tkM)).status, 403);

  await api.post('/master/usuarios', { nome: 'Adm', email: 'adm2@ficoumarcado.com.br', senha: 'administrador1', papel: 'administrador' }, tkM);
  const tkAdm = await api.login('adm2@ficoumarcado.com.br', 'administrador1');
  assert.equal((await api.get('/master/servidor', tkAdm)).status, 403);

  // 10 senhas erradas: o IP fica bloqueado até para quem tem a senha certa.
  for (let i = 0; i < 10; i++) assert.equal((await api.post('/auth/login', { email: 'ninguem@x.com.br', senha: 'errada' })).status, 401);
  assert.equal((await api.post('/auth/login', { email: MASTER[0], senha: MASTER[1] })).status, 403);
  assert.equal((await api.get('/master/servidor/seguranca', tkM)).status, 403, 'IP bloqueado não acessa nem o painel');
  const bloqueado = api.ger.master.prepare('SELECT * FROM ips_bloqueados').get();
  assert.ok(bloqueado.ate, 'bloqueio automático tem prazo');
  api.ger.master.prepare('DELETE FROM ips_bloqueados').run();
  assert.equal((await api.get('/master/servidor/seguranca', tkM)).dados.falhas_24h, 10);
  assert.equal((await api.del(`/master/servidor/ips/${encodeURIComponent(bloqueado.ip)}`, tkM)).status, 200);
  assert.equal((await api.post('/auth/login', { email: MASTER[0], senha: MASTER[1] })).status, 200);
});
