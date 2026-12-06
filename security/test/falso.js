'use strict';

// Site vulnerável falso + dependências injetáveis (DNS, fetch, Cloudflare, GitHub, IA) para os testes de ponta a ponta.
// Nenhuma rede real é tocada.

const HOST = 'vuln.example.com';
const BASE = `https://${HOST}`;
const SUPA = 'https://abcdefghijklmnop0rst.supabase.co';
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFiY2RlZmdoaWprbG1ub3AwcnN0Iiwicm9sZSI6ImFub24ifQ.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SERVICE = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFiY2RlZmdoaWprbG1ub3AwcnN0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSJ9.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OPENAI = 'sk-proj-' + 'A'.repeat(48) + 'T3BlbkFJ' + 'B'.repeat(48);

const APP_JS = `
const SUPABASE_URL = "${SUPA}";
const SUPABASE_ANON_KEY = "${ANON}";
// esquecido pelo dev:
const ADMIN = "${SERVICE}";
const OPENAI_KEY = "${OPENAI}";
async function carregarClientes(){ return fetch("/api/clientes").then(r=>r.json()); }
const q = supabase.from('clientes').select('*');
`;

const HOME = `<!doctype html><html><head><title>Loja Vulnerável</title></head>
<body><h1>Loja</h1><script src="/assets/vendor-lodash-4.17.11.min.js"></script><script src="/assets/app.js"></script></body></html>`;

const CLIENTES = [{ id: 1, nome: 'Fulano', email: 'f@x.com', cpf: '00011122233' }];
const OPENAPI = { paths: { '/clientes': {}, '/pedidos': {}, '/rpc/f': {} }, definitions: { clientes: { properties: { id: {}, nome: {}, email: {}, cpf: {} } }, pedidos: { properties: { id: {}, valor: {} } } } };

function resp(body, { status = 200, headers = {} } = {}) {
  const b = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(b, { status, headers: { 'content-type': typeof body === 'string' ? (body.startsWith('{') || body.startsWith('[') ? 'application/json' : 'text/html') : 'application/json', ...headers } });
}

function fetchFalso(url, opts = {}) {
  const u = new URL(url);
  const p = u.pathname;
  const metodo = opts.method ?? 'GET';
  // Site
  if (u.origin === BASE) {
    if (p === '/' || p === '') return Promise.resolve(resp(HOME, { headers: { server: 'nginx/1.18.0', 'set-cookie': 'sessao=abc; Path=/' } }));
    if (p === '/assets/app.js') return Promise.resolve(resp(APP_JS, { headers: { 'content-type': 'application/javascript' } }));
    if (p === '/assets/vendor-lodash-4.17.11.min.js') return Promise.resolve(resp('/* lodash 4.17.11 */ ;(function(){}())', { headers: { 'content-type': 'application/javascript' } }));
    if (p === '/.env') return Promise.resolve(resp('DATABASE_URL=postgres://u:p@h/db\nSTRIPE_SECRET=sk_live_x\nJWT_SECRET=abc\n', { headers: { 'content-type': 'text/plain' } }));
    if (p === '/.git/HEAD') return Promise.resolve(resp('ref: refs/heads/main\n', { headers: { 'content-type': 'text/plain' } }));
    if (p === '/.git/config') return Promise.resolve(resp('[core]\n[remote "origin"]\n\turl = https://github.com/cliente/loja.git\n', { headers: { 'content-type': 'text/plain' } }));
    if (p === '/api/clientes') return Promise.resolve(resp(CLIENTES));
    if (p.startsWith('/manager-security-') || p === '/.well-known/manager-security.txt') return Promise.resolve(resp('nao encontrado', { status: 404 }));
    return Promise.resolve(resp('<title>404</title>', { status: 404 }));
  }
  // Subdomínio órfão: CNAME para GitHub Pages sem recurso publicado (takeover comprovável).
  if (u.origin === `https://old.${HOST}`) {
    return Promise.resolve(resp("<html><body>There isn't a GitHub Pages site here.</body></html>", { status: 404 }));
  }
  // Supabase
  if (u.origin === SUPA) {
    if (p === '/rest/v1/' ) return Promise.resolve(resp(OPENAPI));
    if (p === '/rest/v1/clientes') {
      if (metodo === 'POST') return Promise.resolve(resp({ message: 'null value' }, { status: 400 }));
      return Promise.resolve(resp(CLIENTES, { headers: { 'content-range': '0-0/1' } }));
    }
    if (p === '/rest/v1/pedidos') return Promise.resolve(resp([{ id: 1, valor: 10 }], { headers: { 'content-range': '0-0/5' } }));
    return Promise.resolve(resp([], { status: 200 }));
  }
  return Promise.resolve(resp('bloqueado', { status: 403 }));
}

const dnsFalso = {
  lookup: async (h) => (h === HOST || h.endsWith(`.${HOST}`) ? [{ address: '203.0.113.10', family: 4 }] : (() => { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; })()),
  resolve4: async (h) => (h === HOST ? ['203.0.113.10'] : h === `old.${HOST}` ? ['185.199.108.153'] : (() => { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; })()),
  resolveCname: async (h) => (h === `old.${HOST}` ? ['cliente-loja-fantasma.github.io'] : (() => { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; })()),
  resolveTxt: async (nome) => (nome === `_manager-security.${HOST}` ? [['manager-security-verificacao=' + (global.__TOKEN__ ?? '')]] : (() => { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; })()),
  resolveMx: async () => { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; },
};

// IA falsa: responde conforme o schema pedido (análise do scan x laudo do aprofundamento).
function iaFalsa(corpo) {
  const req = corpo.output_config?.format?.schema?.required ?? [];
  const texto = req.includes('resumo_executivo')
    ? JSON.stringify({ resumo_executivo: 'Foram encontrados problemas graves, começando por credenciais expostas.',
        achados: (JSON.parse(corpo.messages[0].content.match(/Achados \((\d+)\)/) ? corpo.messages[0].content.split('<dados>')[2].split('</dados>')[0] : '[]')).map((a) => ({ id: a.id, falso_positivo: false, confianca: 'alta', explicacao: 'x', risco: 'y', correcao: 'z' })) })
    : JSON.stringify({ titulo: 'Banco aberto', o_que_examinamos: 'O banco e o código.', o_que_esta_errado: 'RLS desligado na tabela clientes.', impacto: 'Leitura de todos os clientes.', dados_em_risco: 'E-mail e CPF (LGPD).', gravidade: 'critica', causa_no_codigo: 'Migração sem enable row level security.', passos_correcao: ['alter table clientes enable row level security;'], resumo_cliente: 'Seu banco está aberto; ative o RLS.' });
  return Promise.resolve({ stop_reason: 'end_turn', model: 'claude-opus-5-5-falso', content: [{ type: 'text', text: texto }] });
}

const githubFalso = (url) => {
  const u = new URL(url);
  if (/\/repos\/[^/]+\/[^/]+$/.test(u.pathname)) return Promise.resolve(resp({ full_name: 'cliente/loja', default_branch: 'main', private: true, pushed_at: '2026-01-01' }));
  if (u.pathname.includes('/git/trees/')) return Promise.resolve(resp({ tree: [{ type: 'blob', path: 'supabase/migrations/001_init.sql', size: 500 }, { type: 'blob', path: 'src/App.tsx', size: 1000 }] }));
  if (u.pathname.includes('/contents/')) return Promise.resolve(new Response('create table clientes (id int);', { status: 200, headers: { 'content-type': 'text/plain' } }));
  return Promise.resolve(resp({}, { status: 404 }));
};

const cloudflareFalso = (url, opts = {}) => {
  const u = new URL(url);
  const metodo = opts.method ?? 'GET';
  if (/\/zones\/[^/]+$/.test(u.pathname)) return Promise.resolve(resp({ success: true, result: { name: 'suaempresa.com.br', status: 'active' } }));
  if (u.pathname.endsWith('/custom_hostnames') && metodo === 'POST') return Promise.resolve(resp({ success: true, result: { id: 'cf123', hostname: JSON.parse(opts.body).hostname, status: 'pending', ssl: { status: 'pending_validation', validation_records: [{ txt_name: '_cf.x', txt_value: 'v' }] }, ownership_verification: { name: '_cf-custom-hostname.x', value: 'own' } } }));
  if (u.pathname.includes('/custom_hostnames/cf123')) return Promise.resolve(resp({ success: true, result: { id: 'cf123', hostname: 'loja.cliente.com.br', status: 'active', ssl: { status: 'active', validation_records: [] } } }));
  return Promise.resolve(resp({ success: true, result: {} }));
};

// OSV falso: só conhece o lodash 4.17.11 (poluição de protótipo, CVE real) plantado no site falso.
function osvFalso(pacotes) {
  const mapa = new Map();
  for (const p of pacotes) {
    if (p.nome.toLowerCase() === 'lodash' && p.versao === '4.17.11') {
      mapa.set(`${p.ecossistema}:${p.nome}@${p.versao}`, {
        vulns: [{ id: 'CVE-2019-10744', resumo: 'Prototype Pollution em lodash', severidade: 'alta', corrigido: '4.17.12', referencia: 'https://osv.dev/vulnerability/GHSA-jf85-cpcp-j695' }],
        pior: 'alta', corrigido: '4.17.12',
      });
    }
  }
  return mapa;
}

module.exports = { HOST, BASE, SUPA, ANON, SERVICE, OPENAI, fetchFalso, dnsFalso, iaFalsa, githubFalso, cloudflareFalso, osvFalso };
