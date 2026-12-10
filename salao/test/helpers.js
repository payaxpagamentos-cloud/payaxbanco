'use strict';

process.env.NODE_ENV = 'test';
process.env.SALAO_SECRET = 'segredo-de-teste';
process.env.SALAO_LIMITE_LOGIN = '1000';
process.env.SALAO_DADOS = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fm-teste-')); // backups e arquivos dos testes fora do data/

const config = require('../server/config');
const { abrir } = require('../server/db');
const { criarApp } = require('../server/app');
const { abrirMaster } = require('../server/master/db');
const { criarGerenciador } = require('../server/master/saloes');

/**
 * Sobe o sistema em memória. No multi-clientes (padrão), cria um salão com o administrador admin@salao.com.br / admin123;
 * `api.db` é o banco desse salão e `api.ger` o gerenciador (para criar outros).
 */
async function iniciar() {
  let db;
  let ger = null;
  if (config.multi) {
    ger = criarGerenciador(abrirMaster(':memory:'), { arquivo: () => ':memory:' });
    db = ger.obter(ger.criar({ nome: 'Salão Teste', admin_nome: 'Administrador', admin_email: 'admin@salao.com.br', admin_senha: 'admin123' })).db;
  } else {
    db = abrir(':memory:');
  }
  const servidor = criarApp(ger ?? db).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  const raiz = `http://127.0.0.1:${servidor.address().port}`;
  const base = `${raiz}${require('../server/config').basePath}/api`;

  async function req(metodo, caminho, corpo, tk) {
    const resp = await fetch(base + caminho, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resp.text();
    let dados = texto;
    try { dados = JSON.parse(texto); } catch { /* vazio */ }
    return { status: resp.status, dados };
  }

  async function login(email = 'admin@salao.com.br', senha = 'admin123') {
    const r = await req('POST', '/auth/login', { email, senha });
    if (r.status !== 200) throw new Error(`Login falhou para ${email}: ${JSON.stringify(r.dados)}`);
    return r.dados.token;
  }

  return {
    db, ger, raiz, req, login,
    get: (c, tk) => req('GET', c, undefined, tk),
    post: (c, b, tk) => req('POST', c, b ?? {}, tk),
    put: (c, b, tk) => req('PUT', c, b, tk),
    del: (c, tk) => req('DELETE', c, undefined, tk),
    fechar: () => new Promise((r) => servidor.close(r)),
  };
}

/** Profissional com expediente nos 7 dias (00:00–24:00, sem pausa ou com a informada) e um serviço de 30 min a R$ 50. */
async function montarSalao(api, tk, { expediente = { inicio_min: 0, fim_min: 1440 }, comissao = 40 } = {}) {
  const s = await api.post('/servicos', { nome: 'Corte', categoria: 'Cabelo', duracao_min: 30, preco_centavos: 5000 }, tk);
  const s2 = await api.post('/servicos', { nome: 'Barba', categoria: 'Barbearia', duracao_min: 30, preco_centavos: 3000, comissao_pct: 50 }, tk);
  const p = await api.post('/profissionais', {
    nome: 'Rafa', especialidade: 'Barbeiro', comissao_pct: comissao, servicos: [s.dados.id, s2.dados.id],
    expedientes: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dia_semana: d, ...expediente })),
  }, tk);
  const c = await api.post('/clientes', { nome: 'Ana Souza', telefone: '(11) 98765-4321' }, tk);
  return { servico: s.dados.id, barba: s2.dados.id, prof: p.dados.id, cliente: c.dados.id };
}

module.exports = { iniciar, montarSalao };
