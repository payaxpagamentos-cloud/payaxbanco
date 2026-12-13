'use strict';

process.env.NODE_ENV = 'test';
process.env.COB_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.COB_LIMITE_LOGIN = '1000';

const { abrir } = require('../server/db');
const { criarApp } = require('../server/app');

/** CPF válido a partir de 9 dígitos. */
function cpf(base = String(Math.floor(Math.random() * 1e9)).padStart(9, '0')) {
  const d = base.split('').map(Number);
  for (const n of [10, 11]) {
    const soma = d.reduce((s, x, i) => s + x * (n - i), 0);
    const r = (soma * 10) % 11;
    d.push(r === 10 ? 0 : r);
  }
  return d.join('');
}

/** Data ISO (AAAA-MM-DD) somando dias a hoje. */
function dia(delta = 0) {
  const d = new Date();
  d.setDate(d.getDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function iniciar() {
  const db = abrir(':memory:');
  const servidor = criarApp(db).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  const base = `http://127.0.0.1:${servidor.address().port}${require('../server/config').basePath}/api`;

  async function req(metodo, caminho, corpo, tk) {
    const resp = await fetch(base + caminho, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resp.text();
    let dados = texto;
    try { dados = JSON.parse(texto); } catch { /* csv / vazio */ }
    return { status: resp.status, dados, headers: resp.headers };
  }

  async function login(email = 'master@managercob.com.br', senha = 'master123') {
    const r = await req('POST', '/auth/login', { email, senha });
    if (r.status !== 200) throw new Error(`Login falhou para ${email}: ${JSON.stringify(r.dados)}`);
    return r.dados.token;
  }

  /** Cria uma empresa pelo master e devolve { id, token } do gestor. */
  async function novaEmpresa(tkMaster, { nome = 'Empresa Teste', modalidade = 'departamento', modulos, email } = {}) {
    const gestorEmail = email ?? `gestor.${Math.random().toString(36).slice(2, 8)}@teste.com.br`;
    const r = await req('POST', '/master/empresas', { nome, modalidade, modulos, gestor: { nome: 'Gestora', email: gestorEmail, senha: 'senha-forte-1' } }, tkMaster);
    if (r.status !== 201) throw new Error(`Empresa não criada: ${JSON.stringify(r.dados)}`);
    return { id: r.dados.id, token: await login(gestorEmail, 'senha-forte-1') };
  }

  return {
    db, base, req, login, novaEmpresa,
    get: (c, tk) => req('GET', c, undefined, tk),
    post: (c, b, tk) => req('POST', c, b ?? {}, tk),
    patch: (c, b, tk) => req('PATCH', c, b, tk),
    put: (c, b, tk) => req('PUT', c, b, tk),
    fechar: () => new Promise((r) => servidor.close(r)),
  };
}

module.exports = { iniciar, cpf, dia };
