'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, montarSalao } = require('./helpers');

const MASTER = ['master@ficoumarcado.com.br', 'master123'];

test('multi-clientes: cada salão só enxerga os próprios dados', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkA = await api.login();
  await montarSalao(api, tkA);
  const tkM = await api.login(...MASTER);
  const b = await api.post('/master/saloes', { nome: 'Barbearia Navalha', plano: 'Essencial', mensalidade_centavos: 8990, admin_email: 'dono@navalha.com.br', admin_senha: 'navalha123' }, tkM);
  assert.equal(b.status, 201, JSON.stringify(b.dados));
  const tkB = await api.login('dono@navalha.com.br', 'navalha123');

  // O salão B começa vazio e não vê nada do A.
  assert.equal((await api.get('/clientes', tkB)).dados.length, 0);
  assert.equal((await api.get('/profissionais', tkB)).dados.length, 0);
  assert.equal((await api.get('/clientes', tkA)).dados.length, 1);
  assert.equal((await api.get('/auth/eu', tkB)).dados.salao.nome, 'Barbearia Navalha');
  assert.equal((await api.get('/publico')).dados.multi, true);

  // E-mail é único na plataforma (o login descobre o salão pelo e-mail).
  const dup = await api.post('/usuarios', { nome: 'X', email: 'admin@salao.com.br', perfil: 'recepcao', senha: 'qualquer123' }, tkB);
  assert.equal(dup.status, 409);
  assert.equal((await api.post('/usuarios', { nome: 'Recepção B', email: 'rec@navalha.com.br', perfil: 'recepcao', senha: 'recepcao123' }, tkB)).status, 201);
  assert.equal((await api.get('/auth/eu', await api.login('rec@navalha.com.br', 'recepcao123'))).dados.perfil, 'recepcao');
  // Trocar o e-mail atualiza o login.
  const uid = (await api.get('/usuarios', tkB)).dados.find((u) => u.email === 'rec@navalha.com.br').id;
  await api.put(`/usuarios/${uid}`, { nome: 'Recepção B', email: 'balcao@navalha.com.br', perfil: 'recepcao' }, tkB);
  assert.equal((await api.post('/auth/login', { email: 'rec@navalha.com.br', senha: 'recepcao123' })).status, 401);
  assert.ok(await api.login('balcao@navalha.com.br', 'recepcao123'));

  // Token de salão não abre o master, e o do master não serve como salão.
  assert.equal((await api.get('/master/painel', tkA)).status, 404);
  assert.equal((await api.get('/clientes', tkM)).status, 404);
  assert.equal((await api.get('/master/painel')).status, 401);
});

test('painel master: números, suporte, suspensão e configurações', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tkA = await api.login();
  const s = await montarSalao(api, tkA);
  await api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data: '2030-01-07', inicio_min: 600, servicos: [s.servico], avisar: false }, tkA);
  const tkM = await api.login(...MASTER);
  assert.equal((await api.get('/auth/eu', tkM)).dados.perfil, 'master');

  const painel = (await api.get('/master/painel', tkM)).dados;
  assert.equal(painel.resumo.ativos, 1);
  const salao = painel.saloes[0];
  assert.equal(salao.numeros.profissionais, 1);
  assert.equal(salao.numeros.clientes, 1);

  const det = (await api.get(`/master/saloes/${salao.id}`, tkM)).dados;
  assert.equal(det.usuarios[0].email, 'admin@salao.com.br');
  assert.equal((await api.put(`/master/saloes/${salao.id}`, { nome: 'Salão Novo Nome', plano: 'Profissional', mensalidade_centavos: 14990 }, tkM)).status, 200);
  assert.equal((await api.get('/configuracoes', tkA)).dados.salao_nome, 'Salão Novo Nome');

  // Suporte: entra no salão como administrador; fica registrado.
  const sup = await api.post(`/master/saloes/${salao.id}/acessar`, {}, tkM);
  assert.equal(sup.status, 200);
  const eu = (await api.get('/auth/eu', sup.dados.token)).dados;
  assert.equal(eu.perfil, 'admin');
  assert.equal(eu.suporte.nome, 'Master Ficou Marcado');
  assert.equal((await api.get('/clientes', sup.dados.token)).dados.length, 1);

  // Suspender bloqueia login e sessões abertas (o suporte continua entrando).
  assert.equal((await api.post(`/master/saloes/${salao.id}/status`, { status: 'suspenso' }, tkM)).status, 400, 'motivo obrigatório');
  await api.post(`/master/saloes/${salao.id}/status`, { status: 'suspenso', motivo: 'Mensalidade em atraso' }, tkM);
  assert.equal((await api.post('/auth/login', { email: 'admin@salao.com.br', senha: 'admin123' })).status, 403);
  assert.equal((await api.get('/clientes', tkA)).status, 401);
  assert.equal((await api.get('/clientes', sup.dados.token)).status, 200);
  await api.post(`/master/saloes/${salao.id}/status`, { status: 'ativo' }, tkM);
  assert.equal((await api.get('/clientes', tkA)).status, 200);

  // Nova senha para o dono do salão.
  await api.post(`/master/saloes/${salao.id}/usuarios/${det.usuarios[0].id}/senha`, { senha: 'novasenha1' }, tkM);
  assert.ok(await api.login('admin@salao.com.br', 'novasenha1'));

  // Configurações e usuários master.
  assert.equal((await api.put('/master/configuracoes', { plataforma_nome: 'Ficou Marcado', suporte_contato: 'WhatsApp (11) 4000-0000' }, tkM)).status, 200);
  assert.equal((await api.get('/publico')).dados.suporte_contato, 'WhatsApp (11) 4000-0000');
  assert.equal((await api.post('/master/usuarios', { nome: 'Suporte', email: 'admin@salao.com.br', senha: 'suporte12345' }, tkM)).status, 409);
  assert.equal((await api.post('/master/usuarios', { nome: 'Suporte', email: 'suporte@ficoumarcado.com.br', senha: 'suporte12345' }, tkM)).status, 201);
  assert.equal((await api.get('/master/auditoria', tkM)).dados.some((a) => a.acao === 'salao.acessar'), true);
  assert.deepEqual((await api.get('/master/whatsapp', tkM)).dados, { configurado: false, instancias: {} });
});

test('modo de um salão só (SALAO_MULTI=0) continua funcionando', () => {
  const { execFileSync } = require('node:child_process');
  const codigo = `
    process.env.SALAO_MULTI = '0';
    const { iniciar } = require('./test/helpers');
    (async () => {
      const api = await iniciar();
      const tk = await api.login();
      const r = [(await api.get('/publico')).dados.multi ?? false, (await api.get('/auth/eu', tk)).dados.perfil, (await api.get('/master/painel', tk)).status];
      await api.fechar();
      console.log(JSON.stringify(r));
    })();`;
  const saida = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', codigo], { cwd: require('node:path').join(__dirname, '..') }).toString().trim();
  assert.deepEqual(JSON.parse(saida), [false, 'admin', 404]);
});
