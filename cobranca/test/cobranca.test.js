'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar, cpf, dia } = require('./helpers');

let h;
let e;
let E;
before(async () => {
  h = await iniciar();
  e = await h.novaEmpresa(await h.login(), { nome: 'Provedor Teste' });
  E = (p) => `/empresas/${e.id}${p}`;
});
after(() => h.fechar());

async function clienteComDivida(valor = 15000, diasAtraso = 40) {
  const c = await h.post(E('/clientes'), { nome: 'Maria Teste da Silva', documento: cpf(), whatsapp: '11999990000' }, e.token);
  assert.equal(c.status, 201, JSON.stringify(c.dados));
  const t = await h.post(E(`/clientes/${c.dados.id}/titulos`), { descricao: 'Mensalidade', valor, vencimento: dia(-diasAtraso) }, e.token);
  assert.equal(t.status, 201, JSON.stringify(t.dados));
  return { cliente: c.dados.id, titulo: t.dados.id };
}

test('cadastro recusa CPF inválido e aceita valor em reais', async () => {
  assert.equal((await h.post(E('/clientes'), { nome: 'Fulano', documento: '11111111111' }, e.token)).status, 422);
  const c = await h.post(E('/clientes'), { nome: 'Fulano de Tal', documento: cpf() }, e.token);
  const t = await h.post(E(`/clientes/${c.dados.id}/titulos`), { valor: '1.234,56', vencimento: dia(-5) }, e.token);
  assert.equal(t.status, 201);
  assert.equal(h.db.prepare('SELECT valor_centavos v FROM titulos WHERE id = ?').get(t.dados.id).v, 123456);
});

test('pagamento baixa o título e entra no painel como recuperado', async () => {
  const { titulo } = await clienteComDivida(20000, 30);
  const p = await h.post(E(`/titulos/${titulo}/pagamento`), { forma: 'pix' }, e.token);
  assert.equal(p.status, 200, JSON.stringify(p.dados));
  assert.equal(h.db.prepare('SELECT status FROM titulos WHERE id = ?').get(titulo).status, 'pago');
  assert.equal((await h.post(E(`/titulos/${titulo}/pagamento`), {}, e.token)).status, 409);
  const d = await h.get(E('/dashboard?periodo=mes'), e.token);
  assert.equal(d.status, 200);
  assert.ok(d.dados.kpis.recuperado >= 20000, JSON.stringify(d.dados.kpis));
});

test('acordo: simulação aplica desconto e criação gera parcelas', async () => {
  const { cliente, titulo } = await clienteComDivida(30000, 60);
  const sim = await h.post(E(`/clientes/${cliente}/acordos/simular`), { titulo_ids: [titulo], parcelas: 3, desconto_bp: 1000 }, e.token);
  assert.equal(sim.status, 200, JSON.stringify(sim.dados));
  const a = await h.post(E(`/clientes/${cliente}/acordos`), { titulo_ids: [titulo], parcelas: 3, desconto_bp: 1000, enviar_whatsapp: false }, e.token);
  assert.equal(a.status, 201, JSON.stringify(a.dados));
  assert.equal(a.dados.parcelas.length, 3);
  assert.equal(a.dados.parcelas.reduce((s, p) => s + p.valor_centavos, 0), a.dados.total);
  assert.equal(h.db.prepare('SELECT status FROM titulos WHERE id = ?').get(titulo).status, 'negociado');
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM titulos WHERE acordo_id = ? AND origem = 'acordo'").get(a.dados.id).n, 3);
});

test('negativação respeita o prazo de aviso antes de incluir', async () => {
  const { cliente } = await clienteComDivida(25000, 45);
  const r = await h.post(E(`/clientes/${cliente}/negativar`), { bureau: ['spc', 'boavista'] }, e.token);
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  const linhas = h.db.prepare('SELECT bureau, status, incluir_em FROM negativacoes WHERE cliente_id = ?').all(cliente);
  assert.equal(linhas.length, 2);
  for (const l of linhas) {
    assert.equal(l.status, 'aguardando_prazo');
    assert.ok(l.incluir_em > dia(0));
  }
  const semDivida = await h.post(E('/clientes'), { nome: 'Sem Dívida', documento: cpf() }, e.token);
  assert.equal((await h.post(E(`/clientes/${semDivida.dados.id}/negativar`), { bureau: 'spc' }, e.token)).status, 422);
});

test('portal do devedor: consulta, acordo e opt-out pelo link', async () => {
  const { cliente } = await clienteComDivida(18000, 20);
  const { portal_token: tk } = h.db.prepare('SELECT portal_token FROM clientes WHERE id = ?').get(cliente);
  const p = await h.get(`/portal/${tk}`);
  assert.equal(p.status, 200, JSON.stringify(p.dados));
  assert.equal((await h.get('/portal/token-que-nao-existe')).status, 404);
  const a = await h.post(`/portal/${tk}/acordo`, { parcelas: 1 });
  assert.equal(a.status, 201, JSON.stringify(a.dados));
  assert.ok([200, 204].includes((await h.post(`/portal/${tk}/optout`, {})).status));
  assert.equal(h.db.prepare('SELECT opt_out FROM clientes WHERE id = ?').get(cliente).opt_out, 1);
});

test('cobrador só vê a própria carteira', async () => {
  const novo = await h.post(E('/equipe'), { nome: 'Cobrador Um', email: 'cob1@teste.com.br', senha: 'senha-forte-1', perfil: 'cobrador' }, e.token);
  assert.equal(novo.status, 201, JSON.stringify(novo.dados));
  const tk = await h.login('cob1@teste.com.br', 'senha-forte-1');
  const meu = await h.post(E('/clientes'), { nome: 'Cliente do Cobrador', documento: cpf() }, tk);
  assert.equal(meu.status, 201);
  const lista = await h.get(E('/clientes'), tk);
  assert.equal(lista.status, 200);
  const itens = lista.dados.itens ?? lista.dados.clientes ?? lista.dados;
  assert.ok(itens.length >= 1);
  assert.ok(itens.every((c) => c.cobrador_id === novo.dados.id || c.cobrador === 'Cobrador Um'), JSON.stringify(itens.slice(0, 2)));
  assert.equal((await h.get(E('/config'), tk)).status, 403);
});

test('régua roda sem erro e devolve o resumo', async () => {
  const r = await h.post(E('/regua/executar'), {}, e.token);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.ok('etapas' in r.dados);
});
