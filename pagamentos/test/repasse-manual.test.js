'use strict';

/*
 * Repasse manual: enquanto a API do banco não está ligada, a equipe faz o PIX no internet banking e registra.
 * O sistema mostra quanto pagar a cada cliente (recebido − tarifas) e não tenta PIX sozinho.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.PAYAX_REPASSE_MANUAL = '1';
const { iniciar } = require('./helpers');
const { dataLocal, somarDias } = require('../server/lib/datas');
const repassesLib = require('../server/lib/repasses');

const hoje = () => dataLocal('America/Sao_Paulo');

test('repasse manual: lista a pagar e registro do PIX feito pela equipe', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const tk = await api.equipe();
  await api.conta(tk.admin);
  await api.precoPadrao(tk.admin);
  const a = await api.cliente(tk.admin);
  const venc = somarDias(hoje(), 10);
  const emitir = (valor) => api.boleto(tk.admin, a.cliente.id, { valor, vencimento: venc });
  const liquidar = (b, valor) => api.post(`/api/boletos/${b.id}/liquidar`, { pago_em: hoje(), valor_pago: valor, meio: 'pix' }, tk.financeiro);

  const b1 = await emitir('1.000,00');
  const b2 = await emitir('500,00');
  assert.equal((await liquidar(b1, '1.000,00')).status, 200);
  assert.equal((await liquidar(b2, '500,00')).status, 200);

  await t.test('o PIX não sai sozinho e a rodada não registra falhas', async () => {
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM repasses').get().n, 0);
    const r = (await api.post('/api/repasses/rotina', {}, tk.admin)).dados;
    assert.equal(r.manual, true);
    assert.equal(r.falhas, 0);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM repasses').get().n, 0);
  });

  let aPagar;
  await t.test('a lista mostra o cliente, para onde mandar e quanto: recebido menos tarifas', async () => {
    const d = (await api.get('/api/repasses/a-pagar', tk.consulta)).dados;
    assert.equal(d.manual, true);
    assert.equal(d.clientes, 1);
    const [x] = d.itens;
    aPagar = x.a_pagar_centavos;
    assert.equal(x.cliente_id, a.cliente.id);
    assert.ok(x.destino?.descricao, 'para onde mandar o PIX');
    assert.equal(x.composicao.boletos_pagos, 2);
    assert.equal(x.composicao.recebido_centavos, 150000);
    assert.equal(x.composicao.recebido_centavos - x.composicao.tarifas_centavos + x.composicao.saldo_anterior_centavos, x.disponivel_centavos);
    assert.equal(aPagar, x.disponivel_centavos - x.taxa_repasse_centavos);
    assert.ok(aPagar > 0 && aPagar < 150000);
    assert.equal(d.total_centavos, aPagar);
    const conta = (await api.get('/cliente/api/conta', a.token)).dados;
    assert.equal(conta.transferencias.a_caminho_centavos, aPagar, 'o cliente vê o valor a caminho');
  });

  await t.test('CSV da lista', async () => {
    const r = await api.get('/api/repasses/a-pagar.csv', tk.admin);
    assert.equal(r.status, 200);
    assert.match(r.dados, /A pagar \(R\$\)/);
  });

  await t.test('quem só consulta não registra pagamento', async () => {
    const r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor_centavos: aPagar, end_to_end: 'E00000000202612281200ABCDEF12345' }, tk.consulta);
    assert.equal(r.status, 403);
  });

  await t.test('valor acima do devido ou sem identificação do PIX é recusado', async () => {
    let r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor_centavos: aPagar + 1, end_to_end: 'E00000000202612281200ABCDEF12345' }, tk.admin);
    assert.equal(r.status, 409);
    r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor_centavos: aPagar, end_to_end: '' }, tk.admin);
    assert.equal(r.status, 422);
  });

  await t.test('registrar o PIX tira o valor do saldo e o cliente vê como transferido', async () => {
    const r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor: (aPagar / 100).toFixed(2).replace('.', ','), end_to_end: 'e0000000 0202612281200ABCDEF12345' }, tk.admin);
    assert.equal(r.status, 201, JSON.stringify(r.dados));
    assert.equal(r.dados.situacao, 'confirmado');
    assert.equal(r.dados.manual, 1);
    assert.equal(r.dados.valor_liquido_centavos, aPagar);
    assert.equal(r.dados.end_to_end, 'E00000000202612281200ABCDEF12345');
    const d = (await api.get('/api/repasses/a-pagar', tk.admin)).dados;
    assert.equal(d.itens.length, 0, 'nada mais a pagar');
    const conta = (await api.get('/cliente/api/conta', a.token)).dados;
    assert.equal(conta.saldo.disponivel_centavos, 0);
    assert.equal(conta.transferencias.transferido_hoje_centavos, aPagar);
    assert.equal(repassesLib.parados(api.db).length, 0);
  });

  await t.test('o mesmo PIX não é registrado duas vezes; pagamento novo entra só com o que é novo', async () => {
    const b3 = await emitir('200,00');
    await liquidar(b3, '200,00');
    const d = (await api.get('/api/repasses/a-pagar', tk.admin)).dados;
    const [x] = d.itens;
    assert.equal(x.composicao.boletos_pagos, 1, 'só o boleto pago depois do último repasse');
    assert.equal(x.composicao.recebido_centavos, 20000);
    assert.equal(x.composicao.saldo_anterior_centavos, 0);
    const r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor_centavos: x.a_pagar_centavos, end_to_end: 'E00000000202612281200ABCDEF12345' }, tk.admin);
    assert.equal(r.status, 409);
  });

  await t.test('pagamento parcial deixa a diferença na lista', async () => {
    const [x] = (await api.get('/api/repasses/a-pagar', tk.admin)).dados.itens;
    const r = await api.post('/api/repasses/manual', { cliente_id: a.cliente.id, valor_centavos: x.a_pagar_centavos - 100, end_to_end: 'E99999999202612281300ZZZZZZ00001' }, tk.admin);
    assert.equal(r.status, 201);
    const [y] = (await api.get('/api/repasses/a-pagar', tk.admin)).dados.itens;
    assert.equal(y.a_pagar_centavos, 100);
  });
});
