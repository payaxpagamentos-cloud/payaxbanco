'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./helpers');

test('app da Área do Cliente: CORS só para as origens do app', async (t) => {
  const api = await iniciar();
  t.after(() => api.fechar());
  const tk = await api.equipe();
  const { token } = await api.cliente(tk.admin);

  for (const origem of ['capacitor://localhost', 'https://localhost']) {
    await t.test(`consulta prévia de ${origem}`, async () => {
      const r = await fetch(`${api.raiz}/cliente/api/auth/login`, { method: 'OPTIONS', headers: {
        Origin: origem, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,idempotency-key' } });
      assert.equal(r.status, 204);
      assert.equal(r.headers.get('access-control-allow-origin'), origem);
      assert.match(r.headers.get('access-control-allow-headers'), /Idempotency-Key/);
      assert.equal(r.headers.get('access-control-allow-credentials'), null);
    });
  }

  await t.test('pedido do app com token recebe a resposta liberada', async () => {
    const r = await api.req('GET', '/cliente/api/auth/eu', undefined, token, { Origin: 'capacitor://localhost' });
    assert.equal(r.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  });

  await t.test('outra origem não é liberada', async () => {
    const r = await api.req('GET', '/cliente/api/auth/eu', undefined, token, { Origin: 'https://site-qualquer.example' });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    const p = await fetch(`${api.raiz}/cliente/api/auth/login`, { method: 'OPTIONS', headers: { Origin: 'https://site-qualquer.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(p.headers.get('access-control-allow-origin'), null);
  });

  await t.test('o Backoffice não é liberado para o app', async () => {
    const r = await fetch(`${api.raiz}/api/auth/login`, { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  });
});
