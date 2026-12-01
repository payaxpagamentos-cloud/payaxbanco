'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { iniciar, montarSalao } = require('./helpers');

/** Evolution API falsa: guarda as chamadas e responde como a v2. */
async function evolutionFalsa() {
  const chamadas = [];
  let existe = false;
  let estado = 'connecting';
  let n = 0;
  const srv = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (d) => { corpo += d; });
    req.on('end', () => {
      const json = corpo ? JSON.parse(corpo) : null;
      chamadas.push({ metodo: req.method, url: req.url, apikey: req.headers.apikey, corpo: json });
      const responder = (st, d) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
      if (req.headers.apikey !== 'chave-global') return responder(401, { message: 'Unauthorized' });
      if (req.url.startsWith('/instance/connectionState/')) return existe ? responder(200, { instance: { instanceName: 'salao', state: estado } }) : responder(404, { message: 'not found' });
      if (req.url === '/instance/create') { existe = true; return responder(201, { instance: { instanceName: json.instanceName }, qrcode: { base64: 'data:image/png;base64,CRIADO' } }); }
      if (req.url.startsWith('/webhook/set/')) return responder(201, { ok: true });
      if (req.url.startsWith('/instance/connect/')) return responder(200, { pairingCode: 'ABCD1234', code: '2@xyz', base64: 'data:image/png;base64,QRCODE', count: 1 });
      if (req.url.startsWith('/instance/fetchInstances')) return responder(200, [{ name: 'salao', ownerJid: '5511999990000@s.whatsapp.net', profileName: 'Studio' }]);
      if (req.url.startsWith('/instance/logout/')) { estado = 'close'; return responder(200, { status: 'SUCCESS' }); }
      if (req.url.startsWith('/message/sendText/')) return responder(201, { key: { id: `MSG${++n}` }, status: 'PENDING' });
      return responder(404, { message: 'rota' });
    });
  });
  await new Promise((r) => srv.listen(0, r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`, chamadas,
    conectar: () => { estado = 'open'; },
    enviadas: () => chamadas.filter((c) => c.url.startsWith('/message/sendText/')),
    fechar: () => new Promise((r) => srv.close(r)),
  };
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

test('robô: agenda, lista e cancela pelo simulador', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  const falar = async (texto) => (await api.post('/whatsapp/simular', { telefone: '11 97777-6666', nome: 'Carla', texto }, tk)).dados.respostas;

  let r = await falar('Oi');
  assert.match(r[0], /Carla/);
  assert.match(r.at(-1), /Agendar horário/);
  r = await falar('1');
  assert.match(r[0], /Qual serviço/);
  assert.match(r[0], /\*1\* - Barba/); // ordenado por categoria
  r = await falar('2'); // Corte (único profissional: pula a escolha)
  assert.match(r[0], /Com \*Rafa\*/);
  assert.match(r[0], /Escolha o dia/);
  r = await falar('2');
  assert.match(r[0], /Horários livres/);
  r = await falar('5');
  assert.match(r[0], /Confira seu agendamento/);
  r = await falar('1');
  assert.match(r[0], /Agendamento registrado/);

  const ag = api.db.prepare("SELECT a.*, c.nome, c.telefone, c.origem AS c_origem FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id WHERE a.origem = 'whatsapp'").get();
  assert.ok(ag, 'agendamento criado');
  assert.equal(ag.nome, 'Carla');
  assert.equal(ag.telefone, '5511977776666');
  assert.equal(ag.c_origem, 'whatsapp');
  assert.equal(ag.status, 'agendado');

  r = await falar('2');
  assert.match(r[0], /Seus próximos horários/);
  r = await falar('3');
  assert.match(r[0], /Qual agendamento deseja cancelar/);
  r = await falar('1');
  assert.match(r[0], /Cancelar \*Corte\*/);
  r = await falar('1');
  assert.match(r[0], /cancelado/);
  assert.equal(api.db.prepare('SELECT status FROM agendamentos WHERE id = ?').get(ag.id).status, 'cancelado');

  // Opção inválida e volta ao menu.
  await falar('menu');
  r = await falar('9');
  assert.match(r[0], /Não entendi/);
  r = await falar('4');
  assert.match(r[0], /atendente/);
  assert.deepEqual(await falar('olá?'), [], 'com atendente, o robô fica quieto');
  assert.match((await falar('menu')).at(-1), /Agendar horário/);

  // A conversa aparece para a equipe.
  const conv = await api.get('/whatsapp/conversas', tk);
  assert.equal(conv.dados[0].telefone, '5511977776666');
  const msgs = await api.get('/whatsapp/conversas/5511977776666', tk);
  assert.ok(msgs.dados.mensagens.length > 10);
  assert.ok(msgs.dados.mensagens.every((m) => m.status === 'simulado'));
});

test('robô: cliente sem nome no WhatsApp informa o nome; com vários profissionais pergunta a preferência', async (t) => {
  const api = await iniciar();
  t.after(api.fechar);
  const tk = await api.login();
  const s = await montarSalao(api, tk);
  await api.post('/profissionais', { nome: 'Bia', servicos: [s.servico], expedientes: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dia_semana: d, inicio_min: 0, fim_min: 1440 })) }, tk);
  const falar = async (texto) => (await api.post('/whatsapp/simular', { telefone: '21 98888-7777', texto }, tk)).dados.respostas;
  assert.match((await falar('bom dia'))[0], /Como você se chama/);
  assert.match((await falar('Marina Lopes')).join('\n'), /Prazer, Marina/);
  await falar('1');
  const r = await falar('2');
  assert.match(r[0], /Sem preferência/);
  assert.match(r[0], /\*3\* - Bia|\*2\* - Bia/);
  assert.match((await falar('1'))[0], /Escolha o dia/);
});

test('Evolution API: QR Code, webhook, respostas do robô, confirmação e lembretes', async (t) => {
  const evo = await evolutionFalsa();
  const api = await iniciar();
  t.after(async () => { await api.fechar(); await evo.fechar(); });
  const tk = await api.login();
  const s = await montarSalao(api, tk);

  assert.equal((await api.get('/whatsapp/status', tk)).dados.estado, 'nao_configurado');
  assert.equal((await api.post('/whatsapp/conectar', {}, tk)).status, 400);
  // A Evolution é configurada uma vez, no painel master; o salão não consegue alterar.
  assert.equal((await api.put('/whatsapp/configuracao', { evolution_url: evo.url }, tk)).status, 403);
  const tkMaster = await api.login('master@ficoumarcado.com.br', 'master123');
  const cfg = await api.put('/master/configuracoes', { evolution_url: `${evo.url}/`, evolution_apikey: 'chave-global', publico_url: 'https://salao.exemplo.com.br' }, tkMaster);
  assert.equal(cfg.status, 200);
  assert.equal((await api.get('/master/configuracoes', tkMaster)).dados.evolution_apikey, undefined, 'a chave não volta para a tela');
  const st = await api.get('/whatsapp/status', tk);
  assert.equal(st.dados.estado, 'inexistente');
  assert.equal(st.dados.gerenciado, true);
  assert.equal(st.dados.instancia, 'fm-salao-teste');

  // Conectar: cria a instância, aponta o webhook e devolve o QR Code.
  const con = await api.post('/whatsapp/conectar', {}, tk);
  assert.equal(con.status, 200, JSON.stringify(con.dados));
  assert.equal(con.dados.qr, 'data:image/png;base64,QRCODE');
  assert.equal(con.dados.codigo_pareamento, 'ABCD1234');
  const token = `salao-teste~${api.db.prepare("SELECT valor FROM configuracoes WHERE chave = 'webhook_token'").get().valor}`;
  const wh = evo.chamadas.find((c) => c.url === '/webhook/set/fm-salao-teste');
  assert.equal(wh.corpo.webhook.url, `https://salao.exemplo.com.br/api/whatsapp/webhook/${token}`);
  assert.equal((await api.post(`/whatsapp/webhook/outro-salao~${token.split('~')[1]}`, { event: 'messages.upsert' })).status, 404);
  assert.ok(wh.corpo.webhook.events.includes('MESSAGES_UPSERT'));
  assert.ok(evo.chamadas.some((c) => c.url === '/instance/create' && c.corpo.integration === 'WHATSAPP-BAILEYS'));

  evo.conectar();
  const aberto = await api.get('/whatsapp/status', tk);
  assert.equal(aberto.dados.estado, 'open');
  assert.equal(aberto.dados.perfil.numero, '5511999990000');

  // Webhook com token errado não existe.
  assert.equal((await api.post('/whatsapp/webhook/errado', { event: 'messages.upsert' })).status, 404);

  const mensagem = (id, texto, extra = {}) => ({ event: 'messages.upsert', instance: 'salao', data: {
    key: { remoteJid: '5511955554444@s.whatsapp.net', fromMe: false, id, ...extra.key }, pushName: 'Daniel', message: { conversation: texto }, messageType: 'conversation',
  } });
  assert.equal((await api.post(`/whatsapp/webhook/${token}`, mensagem('A1', 'Oi'))).status, 200);
  await esperar(100);
  let enviadas = evo.enviadas();
  assert.equal(enviadas.length, 2, 'boas-vindas e menu');
  assert.equal(enviadas[0].corpo.number, '5511955554444');
  assert.match(enviadas[0].corpo.text, /Daniel/);
  assert.match(enviadas[1].corpo.text, /Agendar horário/);

  // Reenvio da mesma mensagem, grupos, mensagens próprias e eventos de conexão são ignorados.
  await api.post(`/whatsapp/webhook/${token}`, mensagem('A1', 'Oi'));
  await api.post(`/whatsapp/webhook/${token}`, mensagem('G1', 'Oi', { key: { remoteJid: '120363@g.us' } }));
  await api.post(`/whatsapp/webhook/${token}`, mensagem('F1', 'Respondido pelo celular', { key: { fromMe: true } }));
  await api.post(`/whatsapp/webhook/${token}`, { event: 'CONNECTION_UPDATE', data: { state: 'open' } });
  await esperar(100);
  assert.equal(evo.enviadas().length, 2);
  const conversa = (await api.get('/whatsapp/conversas/5511955554444', tk)).dados;
  assert.ok(conversa.mensagens.some((m) => m.autor === 'equipe' && m.texto === 'Respondido pelo celular'));
  assert.ok(conversa.mensagens.filter((m) => m.direcao === 'saida' && m.autor === 'robo').every((m) => m.status === 'ok' && m.id_externo));

  // Endereçamento LID com o número no campo alternativo.
  await api.post(`/whatsapp/webhook/${token}`, { event: 'messages.upsert', data: { key: { remoteJid: '123456789@lid', senderPn: '5511955554444@s.whatsapp.net', id: 'L1' }, message: { extendedTextMessage: { text: '2' } } } });
  await esperar(100);
  assert.match(evo.enviadas().at(-1).corpo.text, /não tem agendamentos futuros/);

  // A equipe responde e assume a conversa: o robô para de responder.
  assert.equal((await api.post('/whatsapp/conversas/5511955554444/enviar', { texto: 'Olá, aqui é a Júlia!' }, tk)).status, 201);
  assert.equal(evo.enviadas().at(-1).corpo.text, 'Olá, aqui é a Júlia!');
  const antes = evo.enviadas().length;
  await api.post(`/whatsapp/webhook/${token}`, mensagem('A2', '1'));
  await esperar(100);
  assert.equal(evo.enviadas().length, antes);
  await api.post('/whatsapp/conversas/5511955554444/humano', { humano: false }, tk);

  // Agendamento pela recepção envia a confirmação; lembrete pede 1/2 e a resposta confirma.
  const ag = await api.post('/agendamentos', { cliente_id: s.cliente, profissional_id: s.prof, data: '2030-01-07', inicio_min: 780, servicos: [s.servico] }, tk);
  await esperar(100);
  assert.equal(evo.enviadas().at(-1).corpo.number, '5511987654321');
  assert.match(evo.enviadas().at(-1).corpo.text, /Agendamento registrado/);
  assert.match(evo.enviadas().at(-1).corpo.text, /13:00/);

  const { enviarLembretes } = require('../server/lib/lembretes');
  const agora = { data: '2030-01-07', minutos: 600 };
  assert.equal(await enviarLembretes(api.db, { agora }), 0, 'marcado há menos de 2 horas');
  api.db.prepare("UPDATE agendamentos SET criado_em = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(ag.dados.id);
  assert.equal(await enviarLembretes(api.db, { agora: { data: '2030-01-06', minutos: 600 } }), 0, 'mais de 24 h antes');
  assert.equal(await enviarLembretes(api.db, { agora }), 1);
  assert.equal(await enviarLembretes(api.db, { agora }), 0, 'uma vez só');
  assert.match(evo.enviadas().at(-1).corpo.text, /Responda \*1\* para confirmar/);
  await api.post(`/whatsapp/webhook/${token}`, { event: 'messages.upsert', data: { key: { remoteJid: '5511987654321@s.whatsapp.net', id: 'R1' }, pushName: 'Ana', message: { conversation: '1' } } });
  await esperar(100);
  assert.match(evo.enviadas().at(-1).corpo.text, /Presença confirmada/);
  assert.equal(api.db.prepare('SELECT status FROM agendamentos WHERE id = ?').get(ag.dados.id).status, 'confirmado');

  // Cancelamento pela recepção avisa o cliente.
  await api.post(`/agendamentos/${ag.dados.id}/status`, { status: 'cancelado' }, tk);
  await esperar(100);
  assert.match(evo.enviadas().at(-1).corpo.text, /foi cancelado/);

  // Desconectar.
  assert.equal((await api.post('/whatsapp/desconectar', {}, tk)).status, 200);
  assert.equal((await api.get('/whatsapp/status', tk)).dados.estado, 'close');
  assert.ok(evo.chamadas.every((c) => c.apikey === 'chave-global'));
});

test('publicação num caminho (/salao)', async () => {
  const { execFileSync } = require('node:child_process');
  // Roda num processo separado para não misturar a configuração.
  const codigo = `
    process.env.SALAO_BASE_PATH = '/salao';
    const { iniciar } = require('./test/helpers');
    (async () => {
      const api = await iniciar();
      const ir = (p) => fetch(api.raiz + p, { redirect: 'manual' });
      const r = [(await ir('/')).headers.get('location'), (await ir('/salao')).headers.get('location'), (await ir('/salao/')).status,
        (await ir('/salao/js/app.js')).status, (await ir('/salao/css/salao.css')).status, (await api.get('/saude')).status];
      await api.fechar();
      console.log(JSON.stringify(r));
    })();`;
  const saida = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', codigo], { cwd: require('node:path').join(__dirname, '..') }).toString().trim();
  assert.deepEqual(JSON.parse(saida), ['/salao/', '/salao/', 200, 200, 200, 200]);
});
