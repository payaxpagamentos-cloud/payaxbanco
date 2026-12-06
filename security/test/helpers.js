'use strict';

process.env.NODE_ENV = 'test';
process.env.SECURITY_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.SECURITY_LIMITE_LOGIN = '1000';
process.env.SECURITY_FILA = '0';

const { abrir } = require('../server/db');
const { criarApp } = require('../server/app');
const { Fila } = require('../server/motor/fila');
const falso = require('./falso');

async function iniciar() {
  const db = abrir(':memory:');
  // Dependências injetadas: fetch/dns do site falso, Cloudflare/GitHub/IA falsos; portas fechadas; sem TLS real.
  const deps = {
    dns: falso.dnsFalso,
    fetchImpl: falso.fetchFalso,
    cloudflareFetch: falso.cloudflareFalso,
    githubFetch: falso.githubFalso,
    iaCriar: (corpo) => falso.iaFalsa(corpo),
    conectar: async () => false,
    getIp: async () => ({ erro: 'recusado' }),
    osvConsultar: (pacotes) => falso.osvFalso(pacotes),
    semTls: true,
    aguardarAnalise: true,
    // Relógio controlável: os testes de janela horária fixam global.__AGORA__ (ISO) para "viajar no tempo".
    relogio: () => (global.__AGORA__ ? new Date(global.__AGORA__) : new Date()),
  };
  const fila = new Fila(db, deps);
  const extras = { ...deps, fila };
  const servidor = criarApp(db, extras).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  const base = `http://127.0.0.1:${servidor.address().port}/api`;

  async function req(metodo, caminho, corpo, tk, h = {}) {
    const resp = await fetch(base + caminho, { method: metodo,
      headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}), ...h },
      body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const txt = await resp.text();
    let dados = txt; try { dados = JSON.parse(txt); } catch { /* texto */ }
    return { status: resp.status, dados, headers: resp.headers };
  }
  const login = async (email = 'admin@managersecurity.local', senha = 'admin12345') => {
    const r = await req('POST', '/auth/login', { email, senha });
    if (r.status !== 200) throw new Error(`login falhou: ${JSON.stringify(r.dados)}`);
    return r.dados.token;
  };
  return {
    db, fila, deps, falso,
    get: (c, tk) => req('GET', c, undefined, tk),
    post: (c, b, tk, h) => req('POST', c, b ?? {}, tk, h),
    patch: (c, b, tk) => req('PATCH', c, b, tk),
    put: (c, b, tk) => req('PUT', c, b, tk),
    del: (c, tk) => req('DELETE', c, undefined, tk),
    login, req,
    fechar: () => new Promise((r) => servidor.close(r)),
  };
}

/** Caminho feliz: cliente verificado, autorização ativa e alvo pronto para scan. Devolve ids e token. */
async function preparar(api, { nivel = 'ativo' } = {}) {
  const tk = await api.login();
  const cliente = (await api.post('/clientes', { nome: 'Loja Cliente', segmento: 'sistema_ia' }, tk)).dados;
  const alvo = (await api.post('/alvos', { cliente_id: cliente.id, url: api.falso.BASE, tipo: 'site' }, tk)).dados;
  global.__TOKEN__ = alvo.token_verificacao;
  const ver = await api.post(`/alvos/${alvo.id}/verificar`, {}, tk);
  const ano = new Date(Date.now() + 365 * 86400000).toISOString();
  const ini = new Date(Date.now() - 86400000).toISOString();
  const aut = await api.post('/autorizacoes', { cliente_id: cliente.id, tipo: 'contrato', nivel, signatario_nome: 'Dono', assinado_em: ini, inicio: ini, fim: ano,
    intensidade: 'baixa', documento_referencia: 'Contrato 1', alvos: [alvo.id] }, tk);
  return { tk, cliente, alvo, ver: ver.dados, aut: aut.dados };
}

module.exports = { iniciar, preparar };
