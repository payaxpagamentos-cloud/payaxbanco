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

test('mensalidades dos salões: geração, aviso, suspensão automática e reativação ao pagar', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const { local, somarDias } = require('../server/lib/datas');
  const hoje = local().data;
  const tkM = await api.login(...MASTER);
  const dia = Math.min(28, Number(hoje.slice(8, 10)));
  // Salão que começou a pagar há ~2 meses, vencendo no dia de hoje.
  const inicio = `${somarDias(`${hoje.slice(0, 7)}-01`, -45).slice(0, 7)}-${String(dia).padStart(2, '0')}`;
  const c = await api.post('/master/saloes', { nome: 'Salão Pagador', mensalidade_centavos: 9990, vencimento_dia: dia, inicio_cobranca: inicio,
    admin_email: 'dono@pagador.com.br', admin_senha: 'pagador123' }, tkM);
  assert.equal(c.status, 201, JSON.stringify(c.dados));
  // Salão em período grátis (cobrança começa no futuro) e salão sem mensalidade: nada gerado.
  await api.post('/master/saloes', { nome: 'Salão Teste Grátis', mensalidade_centavos: 9990, inicio_cobranca: somarDias(hoje, 20), admin_email: 'gratis@x.com.br', admin_senha: 'gratis1234' }, tkM);

  // Aviso para o administrador do salão (atraso), antes de o sistema suspender.
  const tkS = await api.login('dono@pagador.com.br', 'pagador123');
  const eu = (await api.get('/auth/eu', tkS)).dados;
  assert.equal(eu.aviso_cobranca.tipo, 'atraso');
  assert.equal(eu.aviso_cobranca.valor_centavos, 2 * 9990);

  let f = (await api.get('/master/faturas?status=todas', tkM)).dados;
  const doPagador = (await api.get(`/master/faturas?status=pendente&salao_id=${c.dados.id}`, tkM)).dados.faturas;
  assert.equal(doPagador.length, 3, 'dois meses anteriores + o atual');
  assert.ok(doPagador.every((x) => x.valor_centavos === 9990));
  assert.equal(f.faturas.filter((x) => x.salao_nome === 'Salão Teste Grátis').length, 0);

  // Atraso maior que a tolerância (10 dias): o painel suspende o salão.
  const painel = (await api.get('/master/painel', tkM)).dados;
  const pag = painel.saloes.find((s) => s.id === c.dados.id);
  assert.equal(pag.status, 'suspenso');
  assert.match(pag.motivo_status, /Mensalidade em atraso/);
  assert.equal(painel.resumo.em_atraso >= 1, true);
  assert.equal((await api.post('/auth/login', { email: 'dono@pagador.com.br', senha: 'pagador123' })).status, 403);
  assert.equal((await api.get('/auth/eu', tkS)).status, 401, 'sessão aberta também cai');

  // Pagar só a mais antiga ainda deixa atraso além da tolerância; pagar a segunda reativa.
  const [f1, f2, f3] = doPagador;
  assert.equal((await api.post(`/master/faturas/${f1.id}/pagar`, { forma: 'pix' }, tkM)).dados.reativado, false);
  const r2 = await api.post(`/master/faturas/${f2.id}/pagar`, { forma: 'boleto', data: hoje }, tkM);
  assert.equal(r2.dados.reativado, true);
  assert.ok(await api.login('dono@pagador.com.br', 'pagador123'));
  // A do mês vence hoje: aviso "vencendo".
  assert.equal((await api.get('/auth/eu', tkS)).dados.aviso_cobranca.tipo, 'vencendo');

  // Isentar exige motivo; estornar volta para em aberto.
  assert.equal((await api.post(`/master/faturas/${f3.id}/cancelar`, {}, tkM)).status, 400);
  assert.equal((await api.post(`/master/faturas/${f3.id}/cancelar`, { motivo: 'Cortesia' }, tkM)).status, 200);
  assert.equal((await api.get('/auth/eu', tkS)).dados.aviso_cobranca, null);
  assert.equal((await api.post(`/master/faturas/${f2.id}/estornar`, {}, tkM)).status, 200);

  // Cobrança avulsa e resumo.
  assert.equal((await api.post('/master/faturas', { salao_id: c.dados.id, descricao: 'Implantação', vencimento: somarDias(hoje, 5), valor_centavos: 30000 }, tkM)).status, 201);
  f = (await api.get('/master/faturas', tkM)).dados;
  assert.ok(f.faturas.some((x) => x.descricao === 'Implantação'));
  assert.ok(f.resumo.em_atraso >= 9990);

  // Suspensão manual não é desfeita pelo pagamento; suspensão automática pode ser desligada.
  await api.put('/master/configuracoes', { cobranca_suspender: false, cobranca_instrucoes: 'PIX: financeiro@ficoumarcado.com.br' }, tkM);
  assert.equal((await api.get('/master/configuracoes', tkM)).dados.cobranca_suspender, '0');
  // O estorno deixou o salão em atraso de novo (e a listagem o suspendeu); reativado manualmente, continua ativo.
  assert.equal((await api.get(`/master/saloes/${c.dados.id}`, tkM)).dados.status, 'suspenso');
  await api.post(`/master/saloes/${c.dados.id}/status`, { status: 'ativo' }, tkM);
  await api.get('/master/painel', tkM);
  assert.equal((await api.get(`/master/saloes/${c.dados.id}`, tkM)).dados.status, 'ativo');
  const det = (await api.get(`/master/saloes/${c.dados.id}`, tkM)).dados;
  assert.ok(det.faturas.length >= 4);
  assert.equal(det.financeiro.em_dia, false);
  assert.equal((await api.get('/auth/eu', tkS)).dados.aviso_cobranca.instrucoes, 'PIX: financeiro@ficoumarcado.com.br');
  assert.equal((await api.get('/auth/eu', tkS)).dados.aviso_cobranca.suspensao_em, null, 'sem suspensão automática, não há data');
  // Recepção não vê o aviso de cobrança.
  await api.post('/usuarios', { nome: 'Rec', email: 'rec@pagador.com.br', perfil: 'recepcao', senha: 'recepcao123' }, tkS);
  assert.equal((await api.get('/auth/eu', await api.login('rec@pagador.com.br', 'recepcao123'))).dados.aviso_cobranca, null);
});
