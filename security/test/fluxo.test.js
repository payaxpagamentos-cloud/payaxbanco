'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, preparar } = require('./helpers');

test('acesso, permissões e verificação de domínio', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const tk = await api.login();

  await t.test('login errado e rota protegida', async () => {
    assert.equal((await api.post('/auth/login', { email: 'admin@managersecurity.local', senha: 'x' })).status, 401);
    assert.equal((await api.get('/alvos')).status, 401);
  });

  await t.test('consulta não registra autorização nem roda scan', async () => {
    const r = await api.post('/organizacao/usuarios', { nome: 'Con', email: 'con@x.com', senha: 'senha-de-teste-123', perfil: 'consulta' }, tk);
    const ctk = await api.login('con@x.com', 'senha-de-teste-123');
    const c = (await api.post('/clientes', { nome: 'C' }, tk)).dados;
    assert.equal((await api.post('/autorizacoes', { cliente_id: c.id }, ctk)).status, 403);
    assert.equal((await api.post('/scans', { alvo_id: 1 }, ctk)).status, 403);
  });

  await t.test('sem verificar o domínio, o scan é bloqueado', async () => {
    const c = (await api.post('/clientes', { nome: 'Loja', segmento: 'sistema_ia' }, tk)).dados;
    const a = (await api.post('/alvos', { cliente_id: c.id, url: api.falso.BASE }, tk)).dados;
    const ano = new Date(Date.now() + 1e10).toISOString();
    const ini = new Date(Date.now() - 1e8).toISOString();
    await api.post('/autorizacoes', { cliente_id: c.id, tipo: 'contrato', nivel: 'ativo', signatario_nome: 'D', assinado_em: ini, inicio: ini, fim: ano, documento_referencia: 'X', alvos: [a.id] }, tk);
    const r = await api.post('/scans', { alvo_id: a.id }, tk);
    assert.equal(r.status, 422);
    assert.match(r.dados.erro, /[Vv]erifique o dono/);
  });

  await t.test('IP interno é recusado no cadastro do alvo', async () => {
    const c = (await api.post('/clientes', { nome: 'I' }, tk)).dados;
    assert.equal((await api.post('/alvos', { cliente_id: c.id, url: 'http://127.0.0.1' }, tk)).status, 422);
  });
});

test('autorização: sem ela e depois de revogada o scan não roda', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const tk = await api.login();
  const c = (await api.post('/clientes', { nome: 'Loja' }, tk)).dados;
  const a = (await api.post('/alvos', { cliente_id: c.id, url: api.falso.BASE }, tk)).dados;
  global.__TOKEN__ = a.token_verificacao;
  await api.post(`/alvos/${a.id}/verificar`, {}, tk);

  await t.test('verificado mas sem autorização → 422', async () => {
    const r = await api.post('/scans', { alvo_id: a.id }, tk);
    assert.equal(r.status, 422);
    assert.match(r.dados.erro, /autoriza/i);
  });

  const ano = new Date(Date.now() + 1e10).toISOString();
  const ini = new Date(Date.now() - 1e8).toISOString();
  const aut = (await api.post('/autorizacoes', { cliente_id: c.id, tipo: 'contrato', nivel: 'passivo', signatario_nome: 'D', assinado_em: ini, inicio: ini, fim: ano, documento_referencia: 'X', alvos: [a.id] }, tk)).dados;

  await t.test('autorização passiva não libera teste ativo', async () => {
    assert.equal((await api.post('/scans', { alvo_id: a.id, nivel: 'ativo' }, tk)).status, 422);
  });

  await t.test('revogada → scan passivo também é bloqueado', async () => {
    await api.post(`/autorizacoes/${aut.id}/revogar`, { motivo: 'fim do contrato' }, tk);
    assert.equal((await api.post('/scans', { alvo_id: a.id, nivel: 'passivo' }, tk)).status, 422);
  });
});

test('scan completo acha as vulnerabilidades do site falso', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const { tk, alvo } = await preparar(api, { nivel: 'ativo' });

  const criado = await api.post('/scans', { alvo_id: alvo.id, nivel: 'passivo' }, tk);
  assert.equal(criado.status, 201);
  await api.fila.esvaziar();

  const scan = (await api.get(`/scans/${criado.dados.id}`, tk)).dados;
  assert.equal(scan.status, 'concluido', JSON.stringify(scan.erro));
  const porVerif = Object.fromEntries(scan.achados.map((a) => [a.verificacao, a]));

  await t.test('credenciais expostas (OpenAI e service_role)', () => {
    assert.ok(scan.achados.some((a) => a.verificacao === 'segredo_js' && a.severidade === 'critica'));
    assert.ok(porVerif.supabase_service_role, 'service_role detectada');
  });
  await t.test('Supabase sem RLS, com a tabela lida pela chave anon', () => {
    const rls = scan.achados.filter((a) => a.verificacao === 'supabase_rls');
    assert.ok(rls.length, 'supabase_rls');
    const clientes = rls.find((a) => a.evidencia.tabela === 'clientes');
    assert.ok(clientes, 'achado da tabela clientes');
    assert.equal(clientes.comprovado, 1);
    assert.ok(clientes.evidencia.colunas.includes('cpf'));
  });
  await t.test('arquivo .env e .git expostos, rota de API sem login', () => {
    assert.ok(porVerif.arquivo_exposto, 'arquivo_exposto');
    assert.ok(porVerif.arquivo_exposto.evidencia.variaveis.includes('DATABASE_URL'));
    assert.ok(porVerif.git_exposto, 'git_exposto');
    assert.ok(porVerif.api_sem_login, 'api_sem_login');
  });
  await t.test('segredo é guardado mascarado, nunca inteiro', () => {
    const bruto = JSON.stringify(scan.achados);
    assert.ok(!bruto.includes(api.falso.OPENAI), 'a chave inteira não aparece');
  });
  await t.test('sem escudo detectado', () => {
    assert.ok(porVerif.sem_escudo);
  });
  await t.test('dependência vulnerável detectada (lodash 4.17.11 via nome de arquivo)', () => {
    assert.ok(porVerif.dependencia_vulneravel, 'dependencia_vulneravel');
    const d = porVerif.dependencia_vulneravel;
    assert.equal(d.comprovado, 1, 'versão exata lida do bundle → comprovado');
    assert.equal(d.evidencia.pacote, 'lodash');
    assert.equal(d.evidencia.versao, '4.17.11');
    assert.equal(d.evidencia.versao_corrigida, '4.17.12');
    assert.ok(d.evidencia.vulnerabilidades.some((v) => /CVE-2019-10744/.test(v.id)));
  });
  await t.test('tomada de subdomínio comprovada (CNAME órfão para GitHub Pages)', () => {
    assert.ok(porVerif.subdominio_takeover, 'subdominio_takeover');
    assert.equal(porVerif.subdominio_takeover.comprovado, 1);
    assert.match(porVerif.subdominio_takeover.evidencia.provedor, /GitHub/);
    assert.match(porVerif.subdominio_takeover.evidencia.cname, /github\.io/);
  });
  await t.test('resiliência: aponta falta de limite de requisições (sem provar ausência)', () => {
    assert.ok(porVerif.dos_sem_rate_limit, 'dos_sem_rate_limit');
    assert.equal(porVerif.dos_sem_rate_limit.comprovado, 0, 'nunca comprovado: não geramos carga');
    assert.equal(porVerif.dos_sem_rate_limit.evidencia.escudo, 'nenhum');
  });
  await t.test('a IA simulada preencheu o resumo', () => {
    assert.equal(scan.ia_status, 'concluida');
    assert.ok(scan.ia_resumo);
  });

  await t.test('relatório HTML sai com a marca e os achados', async () => {
    const r = await api.get(`/scans/${scan.id}/relatorio`, tk);
    assert.equal(r.status, 200);
    assert.match(r.dados, /Manager/);
    assert.match(r.dados, /Supabase|RLS|clientes/);
  });
});

test('análise profunda: entra na vulnerabilidade, examina banco e código, gera laudo', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const { tk, cliente, alvo } = await preparar(api, { nivel: 'ativo' });
  // repositório do cliente para a análise ler o código-fonte
  await api.post('/repositorios', { cliente_id: cliente.id, alvo_id: alvo.id, dono: 'cliente', nome: 'loja', token: 'ghp_x' }, tk);

  const scan = await api.post('/scans', { alvo_id: alvo.id, nivel: 'passivo' }, tk);
  await api.fila.esvaziar();
  const det = (await api.get(`/scans/${scan.dados.id}`, tk)).dados;
  const rls = det.achados.find((a) => a.verificacao === 'supabase_rls');
  assert.ok(rls, 'achado de RLS existe');

  await t.test('aprofundar exige autorização (passa) e conclui', async () => {
    const r = await api.post(`/achados/${rls.id}/aprofundar`, { nivel: 'passivo' }, tk);
    assert.equal(r.status, 201);
    const analise = (await api.get(`/analises/${r.dados.analise_id}`, tk)).dados;
    assert.equal(analise.status, 'concluida', JSON.stringify(analise.erro));
    assert.equal(analise.ia_status, 'concluida', JSON.stringify(analise.ia_erro));
    // examinou o banco de verdade
    assert.ok(analise.coleta.bancos?.[0]?.tabelas_legiveis >= 1);
    assert.ok(analise.coleta.bancos[0].tabelas_com_dados_pessoais.includes('clientes'));
    // leu o código do repositório
    assert.ok(analise.coleta.codigo_repositorio?.arquivos?.length, 'leu arquivos do repo');
    // laudo para o cliente
    assert.equal(analise.laudo.gravidade, 'critica');
    assert.match(analise.laudo.resumo_cliente, /RLS|banco/i);
  });

  await t.test('achado não aprofundável recusa', async () => {
    const cab = det.achados.find((a) => a.verificacao === 'cabecalhos_ausentes' || a.verificacao === 'sem_escudo');
    if (cab) assert.equal((await api.post(`/achados/${cab.id}/aprofundar`, {}, tk)).status, 422);
  });

  await t.test('o laudo entra no relatório do cliente', async () => {
    const r = await api.get(`/scans/${scan.dados.id}/relatorio`, tk);
    assert.match(r.dados, /Análise profunda/);
  });
});

test('escudo: configura Cloudflare, adiciona site e gera Caddyfile + firewall', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const { tk, cliente } = await preparar(api);

  await api.put('/escudo/config', { cf_zone_id: 'zone1', cf_token: 'cf-token', cf_cname_alvo: 'escudo.suaempresa.com.br', proxy_ips: '198.51.100.7' }, tk);
  assert.equal((await api.post('/escudo/config/testar', {}, tk)).dados.ok, true);

  const site = await api.post('/escudo/sites', { cliente_id: cliente.id, hostname: 'loja.cliente.com.br', origem: 'https://10.0.0.5', modo: 'cloudflare' }, tk);
  assert.equal(site.status, 201);
  assert.ok(site.dados.cf_registros.some((r) => r.tipo === 'CNAME'));

  await t.test('on_demand_tls só libera hostname ativo', async () => {
    assert.equal((await api.get(`/escudo/permitido?domain=loja.cliente.com.br`)).status, 404);
    await api.patch(`/escudo/sites/${site.dados.id}`, { status: 'ativo', versao: site.dados.versao }, tk);
    assert.equal((await api.get(`/escudo/permitido?domain=loja.cliente.com.br`)).status, 200);
  });

  await t.test('Caddyfile tem o site, o WAF e o rate limit', async () => {
    const r = await api.get('/escudo/caddyfile', tk);
    assert.match(r.dados, /loja\.cliente\.com\.br/);
    assert.match(r.dados, /coraza_waf/);
    assert.match(r.dados, /rate_limit/);
  });

  await t.test('instruções trazem DNS e firewall da origem', async () => {
    const r = (await api.get(`/escudo/sites/${site.dados.id}/instrucoes`, tk)).dados;
    assert.ok(r.dns.some((x) => x.tipo === 'CNAME'));
    assert.match(r.firewall_origem.ufw, /198\.51\.100\.7/);
    assert.match(r.firewall_origem.mikrotik, /address-list/);
  });
});

test('scan agendado: respeita a janela horária e dispara sozinho na madrugada', async (t) => {
  const api = await iniciar();
  t.after(() => { api.fechar(); delete global.__AGORA__; delete global.__TOKEN__; });
  const tk = await api.login();
  const cliente = (await api.post('/clientes', { nome: 'Cliente Janela', segmento: 'empresa' }, tk)).dados;
  const alvo = (await api.post('/alvos', { cliente_id: cliente.id, url: api.falso.BASE, tipo: 'site' }, tk)).dados;
  global.__TOKEN__ = alvo.token_verificacao;
  await api.post(`/alvos/${alvo.id}/verificar`, {}, tk);
  // Vigência ampla e fixa, cobrindo as duas horas falsas usadas abaixo. Janela de madrugada 02:00–05:00 (America/Sao_Paulo).
  const aut = await api.post('/autorizacoes', { cliente_id: cliente.id, tipo: 'contrato', nivel: 'ativo', signatario_nome: 'Dono',
    assinado_em: '2026-01-01T00:00:00Z', inicio: '2026-01-01T00:00:00Z', fim: '2027-12-31T00:00:00Z', intensidade: 'baixa',
    documento_referencia: 'C1', janela_inicio: '02:00', janela_fim: '05:00', alvos: [alvo.id] }, tk);
  assert.equal(aut.status, 201);

  // 15:00 em São Paulo (18:00Z) — FORA da janela: o scan ativo é AGENDADO, não recusado.
  global.__AGORA__ = '2026-06-15T18:00:00Z';
  const criado = await api.post('/scans', { alvo_id: alvo.id, nivel: 'ativo' }, tk);
  assert.equal(criado.status, 201, JSON.stringify(criado.dados));
  const scanId = criado.dados.id;

  await t.test('fora da janela: fica agendado, não roda', async () => {
    assert.equal(criado.dados.status, 'na_fila');
    assert.equal(criado.dados.aguardando_janela, 1);
    assert.equal(criado.dados.janela_inicio, '02:00');
    await api.fila.processar();
    const s = (await api.get(`/scans/${scanId}`, tk)).dados;
    assert.equal(s.status, 'na_fila');
    assert.equal(s.aguardando_janela, 1);
  });

  await t.test('ao entrar na janela: dispara sozinho e conclui', async () => {
    global.__AGORA__ = '2026-06-15T06:00:00Z'; // 03:00 em São Paulo — DENTRO da janela
    await api.fila.esvaziar();
    const s = (await api.get(`/scans/${scanId}`, tk)).dados;
    assert.equal(s.status, 'concluido');
    assert.equal(s.aguardando_janela, 0);
    assert.ok(s.achados.length > 0);
  });
});

test('isolamento entre organizações', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const { tk, alvo } = await preparar(api);
  // segunda organização
  const { criarOrganizacao, agora } = require('../server/db');
  const { hashSenha } = require('../server/lib/senha');
  const org2 = criarOrganizacao(api.db, { nome: 'Outra' });
  api.db.prepare("INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, criado_em) VALUES (?, 'B', 'b@x.com', ?, 'admin', ?)").run(org2, hashSenha('senha-de-teste-123'), agora());
  const tk2 = await api.login('b@x.com', 'senha-de-teste-123');
  assert.equal((await api.get(`/alvos/${alvo.id}`, tk2)).status, 404);
  assert.equal((await api.get('/alvos', tk2)).dados.length, 0);
});
