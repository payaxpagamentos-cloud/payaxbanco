'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { iniciar } = require('./helpers');

const DIR = process.env.AGENCIA_ENTREGAS_DIR;
const KEY = { 'X-Api-Key': 'chave-de-integracao-de-teste-123' };
let t, admin, equipe, cliente;

const escrever = (rel, cab, corpo = '# Conteúdo\n\nTexto do post.\n') => {
  const abs = path.join(DIR, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `---\n${Object.entries(cab).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${corpo}`);
};
const sala = (tk = admin) => t.get('/agencia/sala', tk).then((r) => r.dados);
const esperar = () => new Promise((r) => setTimeout(r, 4100)); // a leitura das entregas acontece no máximo a cada 4 s

before(async () => {
  escrever('casaorganizacaolazer/2026-11-30-posts-semana/01-segunda-reels.md', { cliente: 'casaorganizacaolazer', tipo: 'roteiro', titulo: '5 achadinhos', data: '2026-11-30', status: 'aguardando-aprovacao', agente: 'social-media' });
  escrever('casaorganizacaolazer/2026-11-30-posts-semana/02-terca-carrossel.md', { cliente: 'casaorganizacaolazer', tipo: 'post', titulo: 'Checklist do Natal', data: '2026-12-01', status: 'aguardando-aprovacao', agente: 'social-media' });
  t = await iniciar();
  admin = await t.login();
  const c = (await t.post('/agencia/clientes', { nome: 'Casa Organização e Lazer', slug: 'casaorganizacaolazer' }, admin)).dados.cliente;
  await t.post('/agencia/usuarios', { nome: 'Equipe', email: 'eq@x.com', senha: 'equipe123', perfil: 'equipe' }, admin);
  await t.post('/agencia/usuarios', { nome: 'Cli', email: 'cli@x.com', senha: 'cliente123', perfil: 'cliente', cliente_id: c.id }, admin);
  equipe = await t.login('eq@x.com', 'equipe123');
  cliente = await t.login('cli@x.com', 'cliente123');
});
after(() => t.fechar());

test('os cinco funcionários estão na sala e as entregas em arquivo aparecem esperando aprovação', async () => {
  const d = await sala();
  assert.deepEqual(d.funcionarios.map((f) => f.nome), ['Gil', 'Tati', 'Caio', 'Sol', 'Rui']);
  const sol = d.funcionarios.find((f) => f.chave === 'social-media');
  assert.equal(sol.estado, 'esperando');
  assert.equal(sol.aguardando, 2);
  const esperando = d.tarefas.filter((x) => x.status === 'aguardando_aprovacao');
  assert.equal(esperando.length, 2);
  assert.equal(esperando[0].grupo, '2026-11-30-posts-semana');
  assert.match(d.atividades.map((a) => a.mensagem).join('\n'), /Sol entregou "5 achadinhos" para aprovação/);
  assert.equal((await t.get('/agencia/sala', cliente)).status, 403, 'cliente não entra na sala');
});

test('aprovar na sala grava no arquivo e no registro de aprovações; equipe não aprova', async () => {
  const d = await sala();
  const item = d.tarefas.find((x) => x.titulo === '5 achadinhos');
  assert.equal((await t.post(`/agencia/sala/tarefas/${item.id}/aprovar`, {}, equipe)).status, 403);
  const r = await t.post(`/agencia/sala/tarefas/${item.id}/aprovar`, {}, admin);
  assert.equal(r.dados.tarefa.status, 'aprovada');
  const texto = fs.readFileSync(path.join(DIR, item.arquivo), 'utf8');
  assert.match(texto, /^---\n[\s\S]*status: aprovado\n[\s\S]*aprovado_por: Administração\n/);
  assert.match(texto, /Texto do post\./, 'o corpo do arquivo continua igual');
  const registro = fs.readFileSync(path.join(DIR, 'casaorganizacaolazer', 'aprovacoes.md'), 'utf8');
  assert.match(registro, /5 achadinhos .* conteúdo aprovado na Sala de Operação .* Administração/);
  assert.equal((await t.post(`/agencia/sala/tarefas/${item.id}/aprovar`, {}, admin)).status, 409, 'não aprova duas vezes');
});

test('pedir ajustes exige comentário, vai para o arquivo e volta para aprovação quando o robô refaz', async () => {
  const item = (await sala()).tarefas.find((x) => x.titulo === 'Checklist do Natal');
  assert.equal((await t.post(`/agencia/sala/tarefas/${item.id}/ajustes`, {}, admin)).status, 422);
  const r = await t.post(`/agencia/sala/tarefas/${item.id}/ajustes`, { comentario: 'Tirar a frase "eu uso": ainda não testei.' }, admin);
  assert.equal(r.dados.tarefa.status, 'ajustes');
  const abs = path.join(DIR, item.arquivo);
  const texto = fs.readFileSync(abs, 'utf8');
  assert.match(texto, /\nstatus: ajustes\n/);
  assert.match(texto, /\najustes: "Tirar a frase \\"eu uso\\": ainda não testei\."\n---/);
  assert.equal(require('../server/lib/sala').lerCabecalho(texto).ajustes, 'Tirar a frase "eu uso": ainda não testei.');
  // O robô lê o ajuste pela API, refaz e devolve para aprovação mudando o arquivo.
  const fila = (await t.req('GET', '/integracao/sala/tarefas?funcionario=social-media&status=ajustes', undefined, null, KEY)).dados.tarefas;
  assert.equal(fila.length, 1);
  assert.match(fila[0].comentario, /eu uso/);
  await esperar();
  fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace('status: ajustes', 'status: aguardando-aprovacao'));
  const d = await sala();
  assert.equal(d.tarefas.find((x) => x.id === item.id).status, 'aguardando_aprovacao');
  assert.match(d.atividades[0].mensagem, /Sol refez "Checklist do Natal"/);
});

test('pedido na sala vai para a fila do robô; o robô trabalha, avisa o andamento e não consegue se aprovar', async () => {
  const p = await t.post('/agencia/sala/tarefas', { funcionario: 'relatorios', cliente_slug: 'casaorganizacaolazer', titulo: 'Relatório da semana', prioridade: 'alta' }, equipe);
  assert.equal(p.status, 201);
  const id = p.dados.tarefa.id;
  const fila = (await t.req('GET', '/integracao/sala/tarefas?funcionario=relatorios&status=fila', undefined, null, KEY)).dados.tarefas;
  assert.deepEqual(fila.map((x) => x.id), [id]);
  assert.equal((await t.req('PATCH', `/integracao/sala/tarefas/${id}`, { status: 'trabalhando', progresso: 30, mensagem: 'Puxando números do Supermetrics' }, null, KEY)).status, 200);
  let d = await sala();
  const rui = d.funcionarios.find((f) => f.chave === 'relatorios');
  assert.equal(rui.estado, 'trabalhando');
  assert.equal(rui.tarefa_atual.id, id);
  assert.equal(rui.tarefa_atual.progresso, 30);
  assert.equal((await t.req('PATCH', `/integracao/sala/tarefas/${id}`, { status: 'aprovada' }, null, KEY)).status, 422, 'robô não aprova');
  assert.equal((await t.req('PATCH', `/integracao/sala/tarefas/${id}`, { status: 'aguardando_aprovacao' }, null, KEY)).status, 200);
  assert.equal((await t.req('PATCH', `/integracao/sala/tarefas/${id}`, { status: 'concluida' }, null, KEY)).status, 409, 'sem aprovação não conclui');
  await t.post(`/agencia/sala/tarefas/${id}/aprovar`, {}, admin);
  assert.equal((await t.req('PATCH', `/integracao/sala/tarefas/${id}`, { status: 'concluida' }, null, KEY)).dados.tarefa.status, 'concluida');
  d = await sala();
  assert.match(d.atividades.map((a) => a.mensagem).join('\n'), /Rui concluiu "Relatório da semana"/);
});

test('reprovar tira da lista, grava "descartado" e o robô não refaz', async () => {
  escrever('interno/2026-12-02-ruim/peca.md', { cliente: 'interno', tipo: 'post', titulo: 'Peça ruim', data: '2026-12-02', status: 'aguardando-aprovacao', agente: 'criativos' });
  await esperar();
  const item = (await sala()).tarefas.find((x) => x.titulo === 'Peça ruim');
  assert.equal((await t.post(`/agencia/sala/tarefas/${item.id}/reprovar`, {}, equipe)).status, 403);
  const r = await t.post(`/agencia/sala/tarefas/${item.id}/reprovar`, { comentario: 'Não é o que pedi' }, admin);
  assert.equal(r.dados.tarefa.status, 'cancelada');
  const texto = fs.readFileSync(path.join(DIR, item.arquivo), 'utf8');
  assert.match(texto, /status: descartado/);
  assert.match(texto, /reprovado_motivo: Não é o que pedi/);
  const d = await sala();
  assert.ok(!d.tarefas.some((x) => x.id === item.id && x.status === 'aguardando_aprovacao'));
  assert.match(d.atividades.map((a) => a.mensagem).join('\n'), /reprovou "Peça ruim": Não é o que pedi/);
  const fila = (await t.req('GET', '/integracao/sala/tarefas?status=fila,ajustes,trabalhando', undefined, null, KEY)).dados.tarefas;
  assert.ok(!fila.some((x) => x.id === item.id));
});

test('pedido novo chama os robôs na hora', async () => {
  await new Promise((r) => setTimeout(r, 3100)); // intervalo mínimo entre chamadas
  const r = await t.post('/agencia/sala/tarefas', { funcionario: 'social-media', cliente_slug: 'interno', titulo: 'Posts urgentes' }, admin);
  assert.equal(r.dados.robos_chamados, true);
  await new Promise((ok) => setTimeout(ok, 400));
  assert.match(fs.readFileSync(process.env.AGENCIA_ROBOS_CHAMADOS, 'utf8'), /pedido/);
});

test('pedido Interno (trabalho da própria agência) não precisa de cliente cadastrado', async () => {
  const r = await t.post('/agencia/sala/tarefas', { funcionario: 'criativos', cliente_slug: 'interno', titulo: 'Post de apresentação da Konquiste' }, admin);
  assert.equal(r.status, 201);
  assert.equal(r.dados.tarefa.cliente_slug, 'interno');
  assert.equal((await t.post('/agencia/sala/tarefas', { funcionario: 'criativos', cliente_slug: 'nao-existe', titulo: 'X' }, admin)).status, 404);
});

test('sinal de vida deixa o robô trabalhando; API exige a chave', async () => {
  assert.equal((await t.post('/integracao/sala/sinal', { funcionario: 'criativos' })).status, 401);
  assert.equal((await t.req('POST', '/integracao/sala/sinal', { funcionario: 'ninguem' }, null, KEY)).status, 404);
  await t.req('POST', '/integracao/sala/sinal', { funcionario: 'criativos', mensagem: 'Escrevendo 3 roteiros de Reels' }, null, KEY);
  const caio = (await sala()).funcionarios.find((f) => f.chave === 'criativos');
  assert.equal(caio.estado, 'trabalhando');
  assert.equal(caio.mensagem, 'Escrevendo 3 roteiros de Reels');
});

test('entrega aprovada e executada vira "publicado" no arquivo', async () => {
  const item = (await sala()).tarefas.find((x) => x.titulo === '5 achadinhos');
  const r = await t.req('PATCH', `/integracao/sala/tarefas/${item.id}`, { status: 'concluida', mensagem: 'Post publicado' }, null, KEY);
  assert.equal(r.dados.tarefa.status, 'concluida');
  assert.match(fs.readFileSync(path.join(DIR, item.arquivo), 'utf8'), /status: publicado/);
});

test('a entrega mostra as imagens da pasta, e só imagens de dentro da pasta de entregas', async () => {
  escrever('interno/2026-12-02-logo/logo.md', { cliente: 'interno', tipo: 'post', titulo: 'Logo novo', data: '2026-12-02', status: 'aguardando-aprovacao', agente: 'criativos' });
  fs.mkdirSync(path.join(DIR, 'interno/2026-12-02-logo/arquivos'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'interno/2026-12-02-logo/logo-a.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#F5C400"/></svg>');
  fs.writeFileSync(path.join(DIR, 'interno/2026-12-02-logo/arquivos/icone.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.writeFileSync(path.join(DIR, 'interno/2026-12-02-logo/notas.txt'), 'não é imagem');
  await esperar();
  const item = (await sala()).tarefas.find((x) => x.titulo === 'Logo novo');
  const d = (await t.get(`/agencia/sala/tarefas/${item.id}`, admin)).dados;
  assert.deepEqual(d.imagens, ['interno/2026-12-02-logo/arquivos/icone.png', 'interno/2026-12-02-logo/logo-a.svg']);
  const img = await t.get(`/agencia/sala/imagem?caminho=${encodeURIComponent(d.imagens[1])}`, admin);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(img.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await t.get('/agencia/sala/imagem?caminho=../../etc/passwd', admin)).status, 400);
  assert.equal((await t.get('/agencia/sala/imagem?caminho=interno/2026-12-02-logo/notas.txt', admin)).status, 400);
  assert.equal((await t.get(`/agencia/sala/imagem?caminho=${encodeURIComponent(d.imagens[1])}`, cliente)).status, 403);
});

test('arquivo fora da pasta de entregas é recusado', () => {
  const { caminhoSeguro } = require('../server/lib/sala');
  assert.throws(() => caminhoSeguro('../../CLAUDE.md'));
  assert.throws(() => caminhoSeguro('cliente/x.txt'));
});

test('atualizar o sistema: só a administração e com a senha', async () => {
  const zip = Buffer.alloc(600, 1);
  const enviar = (tk, senha) => fetch(`${t.base}/agencia/sistema/atualizar`, { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/zip', 'x-confirmacao': senha }, body: zip });
  assert.equal((await enviar(equipe, 'equipe123')).status, 403);
  assert.equal((await enviar(admin, 'senha-errada')).status, 403);
  const r = await enviar(admin, 'admin123');
  assert.equal(r.status, 400);
  assert.match((await r.json()).erro, /não é um .zip/);
  assert.equal((await t.get('/agencia/sistema', admin)).status, 200);
});

test('perguntas ao cliente: sugere, gera link, cliente responde sem login e a entrega volta para o robô', async () => {
  const { sugerirPerguntas } = require('../server/lib/questionarios');
  assert.deepEqual(sugerirPerguntas('# X\n\nTexto\n\n## Perguntas para o cliente\n1. Qual o nome correto do chip?\n2. Onde acontece a venda?\n\n## Outra'),
    ['Qual o nome correto do chip?', 'Onde acontece a venda?']);
  assert.deepEqual(sugerirPerguntas('| # | Item | Situação |\n|---|---|---|\n| 1 | Nome correto do produto e da marca | [CONFIRMAR] |\n- Verba por dia: [PREENCHER]'),
    ['Nome correto do produto e da marca', 'Verba por dia']);

  escrever('interno/2026-12-02-campanha/roteiro.md', { cliente: 'interno', tipo: 'revisao', titulo: 'Roteiro da campanha', data: '2026-12-02', status: 'aguardando-aprovacao', agente: 'gerente' },
    '# Roteiro\n\n## Perguntas para o cliente\n1. Qual o nome correto do chip?\n2. Qual a verba?\n');
  await esperar();
  const item = (await sala()).tarefas.find((x) => x.titulo === 'Roteiro da campanha');
  const sug = (await t.get(`/agencia/sala/tarefas/${item.id}/perguntas`, equipe)).dados;
  assert.deepEqual(sug.sugeridas, ['Qual o nome correto do chip?', 'Qual a verba?']);
  assert.equal((await t.get(`/agencia/sala/tarefas/${item.id}/perguntas`, cliente)).status, 403);
  const criado = (await t.post(`/agencia/sala/tarefas/${item.id}/perguntas`, { perguntas: sug.sugeridas.join('\n') }, admin)).dados;
  assert.equal(criado.perguntas.length, 2);

  // O cliente abre o link sem login
  const pub = await t.get(`/perguntas/${criado.token}`);
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.dados.perguntas, ['Qual o nome correto do chip?', 'Qual a verba?']);
  assert.equal((await t.get('/perguntas/codigo-que-nao-existe')).status, 404);
  assert.equal((await t.post(`/perguntas/${criado.token}`, { respostas: ['', ''] })).status, 422);
  await new Promise((r) => setTimeout(r, 3100)); // intervalo mínimo entre chamadas aos robôs
  assert.equal((await t.post(`/perguntas/${criado.token}`, { nome: 'João', respostas: ['ConnectMóvel', 'R$ 500 em 10 dias'] })).status, 200);
  assert.equal((await t.post(`/perguntas/${criado.token}`, { respostas: ['x'] })).status, 409, 'não responde duas vezes');

  // A entrega volta para o robô com as respostas
  const depois = (await t.get(`/agencia/sala/tarefas/${item.id}`, admin)).dados;
  assert.equal(depois.tarefa.status, 'ajustes');
  assert.match(depois.tarefa.comentario, /João.*ConnectMóvel.*R\$ 500 em 10 dias/);
  assert.equal(depois.questionario.status, 'respondido');
  assert.match(fs.readFileSync(path.join(DIR, item.arquivo), 'utf8'), /status: ajustes/);
  const fila = (await t.req('GET', '/integracao/sala/tarefas?funcionario=gerente&status=ajustes', undefined, null, KEY)).dados.tarefas;
  assert.ok(fila.some((x) => x.id === item.id && /ConnectMóvel/.test(x.comentario)));
  await new Promise((ok) => setTimeout(ok, 300));
  assert.match(fs.readFileSync(process.env.AGENCIA_ROBOS_CHAMADOS, 'utf8'), /respostas/);
});

test('anexos do pedido (menus Criação e Campanhas): sobem para a pasta do pedido e o caminho vai para os detalhes', async () => {
  const p = (await t.post('/agencia/sala/tarefas', { funcionario: 'criativos', cliente_slug: 'casaorganizacaolazer', titulo: 'Flyer — Promoção de Natal', descricao: 'Serviço: Flyer\nFormato: A5' }, equipe)).dados.tarefa;
  const enviar = (nome, corpo, tk = equipe) => fetch(`${t.base}/agencia/sala/tarefas/${p.id}/anexos`, {
    method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/octet-stream', 'X-Nome-Arquivo': encodeURIComponent(nome) }, body: corpo,
  }).then(async (r) => ({ status: r.status, dados: await r.json() }));

  const ok = await enviar('Foto do Produto ção.JPG', Buffer.from('imagem-falsa'));
  assert.equal(ok.status, 201);
  assert.equal(ok.dados.anexo, `casaorganizacaolazer/anexos/pedido-${p.id}/Foto-do-Produto-cao.JPG`);
  assert.equal(fs.readFileSync(path.join(DIR, ok.dados.anexo), 'utf8'), 'imagem-falsa');
  const repetido = await enviar('Foto do Produto ção.JPG', Buffer.from('outra'));
  assert.match(repetido.dados.anexo, /Foto-do-Produto-cao-2\.JPG$/, 'não sobrescreve um anexo com o mesmo nome');

  assert.equal((await enviar('../../../etc/passwd.png', Buffer.from('x'))).dados.anexo, `casaorganizacaolazer/anexos/pedido-${p.id}/passwd.png`, 'nome sem pastas');
  assert.equal((await enviar('script.sh', Buffer.from('x'))).status, 415);
  assert.equal((await enviar('vazio.png', Buffer.alloc(0))).status, 422);
  assert.equal((await enviar('x.png', Buffer.from('x'), cliente)).status, 403, 'cliente não anexa na sala');

  const d = (await t.get(`/agencia/sala/tarefas/${p.id}`, admin)).dados;
  assert.match(d.tarefa.descricao, /^Serviço: Flyer\nFormato: A5\nAnexo: entregas\/casaorganizacaolazer\/anexos\/pedido-\d+\/Foto-do-Produto-cao\.JPG/);
  assert.equal(d.anexos.length, 3);
  const img = await fetch(`${t.base}/agencia/sala/imagem?caminho=${encodeURIComponent(ok.dados.anexo)}`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  // A pasta de anexos não vira "entrega" na sala.
  await esperar();
  assert.ok(!(await sala()).tarefas.some((x) => x.arquivo?.includes('/anexos/')));
  await t.post(`/agencia/sala/tarefas/${p.id}/cancelar`, {}, admin);
  assert.equal((await enviar('depois.png', Buffer.from('x'))).status, 409, 'pedido cancelado não recebe anexo');
});

test('identidade visual no cadastro do cliente: grava, gera o texto para a equipe e vai junto de todo pedido do cliente', async () => {
  const base = '/agencia/identidade/casaorganizacaolazer';
  const enviar = (tipo, nome, corpo, tk = admin) => fetch(`${t.base}${base}/arquivo?tipo=${tipo}`, {
    method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/octet-stream', 'X-Nome-Arquivo': encodeURIComponent(nome) }, body: corpo,
  }).then(async (r) => ({ status: r.status, dados: await r.json() }));

  // antes de cadastrar: pedido sem a linha da identidade
  const antes = (await t.post('/agencia/sala/tarefas', { funcionario: 'criativos', cliente_slug: 'casaorganizacaolazer', titulo: 'Flyer — Antes' }, admin)).dados.tarefa;
  assert.equal(antes.descricao, null);
  assert.equal((await t.get('/agencia/identidade', admin)).dados.identidades.casaorganizacaolazer.tem, false);

  assert.equal((await t.req('PUT', base, { cores: [{ nome: 'Principal', hex: 'vermelho' }] }, admin)).status, 422, 'cor fora do formato #RRGGBB');
  const r = await t.req('PUT', base, { cores: [{ nome: 'Principal', hex: '#f5c400' }, { nome: 'Texto', hex: '#111111' }, { nome: '', hex: '' }], fonte_titulos: 'Montserrat Bold', estilo: 'Limpo e claro', evitar: 'Fundo vermelho' }, equipe);
  assert.equal(r.status, 200);
  assert.deepEqual(r.dados.dados.cores, [{ nome: 'Principal', hex: '#F5C400' }, { nome: 'Texto', hex: '#111111' }]);

  assert.equal((await enviar('logo-principal', 'logo.png', Buffer.from('png1'))).status, 201);
  const troca = await enviar('logo-principal', 'logo-novo.svg', Buffer.from('<svg/>'));
  assert.equal(troca.dados.logos['logo-principal'], 'casaorganizacaolazer/identidade/logo-principal.svg', 'trocar o logo substitui o anterior');
  assert.ok(!fs.existsSync(path.join(DIR, 'casaorganizacaolazer/identidade/logo-principal.png')));
  const ref = await enviar('referencia', 'post que gosto.jpg', Buffer.from('jpg'));
  assert.deepEqual(ref.dados.referencias, ['casaorganizacaolazer/identidade/referencia-01.jpg']);
  assert.equal((await enviar('logo-principal', 'x.exe', Buffer.from('x'))).status, 415);
  assert.equal((await enviar('qualquer', 'x.png', Buffer.from('x'))).status, 400);
  assert.equal((await enviar('simbolo', 'x.png', Buffer.from('x'), cliente)).status, 403, 'cliente final não mexe na identidade');
  assert.equal((await t.get('/agencia/identidade/naoexiste', admin)).status, 404);
  assert.equal((await t.req('DELETE', `${base}/arquivo?caminho=${encodeURIComponent('../aprovacoes.md')}`, undefined, admin)).status, 400, 'só apaga arquivo da pasta da identidade');

  const md = fs.readFileSync(path.join(DIR, 'casaorganizacaolazer/identidade-visual.md'), 'utf8');
  assert.match(md, /^# Identidade visual — Casa Organização e Lazer/);
  assert.match(md, /Logo principal: `entregas\/casaorganizacaolazer\/identidade\/logo-principal\.svg`/);
  assert.match(md, /\| Principal \| #F5C400 \|/);
  assert.match(md, /Títulos: Montserrat Bold/);
  assert.match(md, /## Evitar\nFundo vermelho/);
  assert.match(md, /referencia-01\.jpg/);

  // depois: todo pedido do cliente (portal ou equipe pela integração) leva a identidade
  const depois = (await t.post('/agencia/sala/tarefas', { funcionario: 'criativos', cliente_slug: 'casaorganizacaolazer', titulo: 'Flyer — Depois', descricao: 'Serviço: Flyer' }, admin)).dados.tarefa;
  assert.equal(depois.descricao, 'Serviço: Flyer\nIdentidade visual: entregas/casaorganizacaolazer/identidade-visual.md (logos em entregas/casaorganizacaolazer/identidade/)');
  const doGil = (await t.req('POST', '/integracao/sala/tarefas', { funcionario: 'criativos', cliente: 'casaorganizacaolazer', titulo: 'Arte — pedida pelo Gil' }, undefined, KEY)).dados.tarefa;
  assert.match(doGil.descricao, /^Identidade visual: entregas\/casaorganizacaolazer\/identidade-visual\.md/);
  const resumo = (await t.get('/agencia/identidade', admin)).dados.identidades.casaorganizacaolazer;
  assert.deepEqual([resumo.tem, resumo.cores, resumo.logo], [true, ['#F5C400', '#111111'], 'casaorganizacaolazer/identidade/logo-principal.svg']);
  // a pasta da identidade nunca vira "entrega" na sala
  await esperar();
  assert.ok(!(await sala()).tarefas.some((x) => /identidade/.test(x.arquivo ?? '')));
  await t.post(`/agencia/sala/tarefas/${antes.id}/cancelar`, {}, admin);
  await t.post(`/agencia/sala/tarefas/${depois.id}/cancelar`, {}, admin);
});
