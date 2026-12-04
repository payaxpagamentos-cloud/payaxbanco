'use strict';

const segredos = require('../segredos');

/*
 * O que o navegador baixa: HTML e JavaScript do site. Aqui aparecem os erros típicos de sistemas feitos com IA
 * (Lovable, Bolt, Cursor): chave secreta no front-end, Supabase sem RLS, Firebase aberto e rotas de API sem login.
 * Os testes de banco usam só a chave PÚBLICA encontrada no próprio site e só leem (limit=1); nenhum valor é guardado.
 */

/** Scripts do mesmo site referenciados na página inicial (inclusive os módulos do Vite/Next) e scripts embutidos. */
async function coletar(ctx) {
  const html = ctx.home.corpo ?? '';
  const fontes = [{ arquivo: ctx.home.urlFinal, texto: html }];
  const srcs = new Set();
  for (const m of html.matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/gi)) srcs.add(m[1]);
  for (const m of html.matchAll(/<link[^>]+rel\s*=\s*["']modulepreload["'][^>]+href\s*=\s*["']([^"']+)["']/gi)) srcs.add(m[1]);
  const fila = [...srcs].map((s) => { try { return new URL(s, ctx.home.urlFinal); } catch { return null; } })
    .filter((u) => u && u.hostname === ctx.hostname && /^https?:$/.test(u.protocol));
  const lidos = new Set();
  while (fila.length && lidos.size < ctx.config.maxScripts) {
    const u = fila.shift();
    if (lidos.has(u.href)) continue;
    lidos.add(u.href);
    const r = await ctx.get(u.href);
    if (r.erro || r.status !== 200) continue;
    fontes.push({ arquivo: u.href, texto: r.corpo });
    // Pedaços carregados sob demanda (import("./chunk-abc.js")) do mesmo build.
    for (const m of r.corpo.matchAll(/["'`](\.{0,2}\/?(?:assets|static|_next\/static)\/[A-Za-z0-9_./-]+\.js)["'`]/g)) {
      try { const n = new URL(m[1], u.href); if (n.hostname === ctx.hostname && !lidos.has(n.href)) fila.push(n); } catch { /* ignora */ }
    }
  }
  ctx.fontes = fontes;
  ctx.registrar(`${fontes.length - 1} arquivo(s) JavaScript lidos`);
  // Rotas de API citadas no código (para o teste de rota sem login e de CORS).
  const rotas = new Set();
  for (const f of fontes) {
    for (const m of f.texto.matchAll(/["'`](\/api\/[A-Za-z0-9_\-/.]{2,80})["'`]/g)) if (!/[:{}$]/.test(m[1])) rotas.add(m[1].replace(/\/+$/, ''));
  }
  ctx.rotasApi = [...rotas].slice(0, 15);
}

function chaves(ctx) {
  ctx.publicas = [];
  ctx.baas = { supabase: new Set(), firebase: new Set() };
  for (const f of ctx.fontes) {
    const b = segredos.servicosBaas(f.texto);
    b.supabase.forEach((x) => ctx.baas.supabase.add(x));
    b.firebase.forEach((x) => ctx.baas.firebase.add(x));
    for (const s of segredos.procurar(f.texto)) {
      if (s.publica) { ctx.publicas.push(s); continue; }
      const verificacao = s.tipo === 'supabase_service_role' ? 'supabase_service_role' : 'segredo_js';
      ctx.achar({ verificacao, chave: s.sha256, local: f.arquivo, comprovado: true, severidade: s.severidade,
        titulo: verificacao === 'segredo_js' ? `${s.nome} exposta no código do site` : undefined,
        evidencia: { resumo: `${s.nome} encontrada em ${new URL(f.arquivo).pathname} (linha ${s.linha}): ${s.mascarado}`, tipo: s.tipo, mascarado: s.mascarado, arquivo: f.arquivo, linha: s.linha, sha256: s.sha256 } });
    }
  }
}

const TABELAS_COMUNS = ['profiles', 'users', 'usuarios', 'clientes', 'customers', 'orders', 'pedidos', 'leads', 'messages', 'mensagens', 'payments', 'pagamentos', 'contatos', 'contacts'];

async function supabase(ctx) {
  const anon = ctx.publicas.filter((s) => s.tipo === 'supabase_anon');
  for (const base of ctx.baas.supabase) {
    const ref = base.slice(8, 28);
    const chave = anon.find((s) => s.jwt?.ref === ref) ?? anon[0];
    if (!chave) continue;
    const cab = { apikey: chave.valor, Authorization: `Bearer ${chave.valor}`, Accept: 'application/json' };
    let tabelas = [];
    const raiz = await ctx.get(`${base}/rest/v1/`, { cabecalhos: { ...cab, Accept: 'application/openapi+json' } });
    if (!raiz.erro && raiz.status === 200) {
      try { tabelas = Object.keys(JSON.parse(raiz.corpo).paths ?? {}).map((p) => p.replace(/^\//, '')).filter((p) => p && !p.startsWith('rpc/')); } catch { /* ignora */ }
    }
    if (!tabelas.length) tabelas = TABELAS_COMUNS;
    for (const t of tabelas.slice(0, 20)) {
      const r = await ctx.get(`${base}/rest/v1/${encodeURIComponent(t)}?select=*&limit=1`, { cabecalhos: cab, maxBytes: 64 * 1024 });
      if (r.erro || r.status !== 200) continue;
      let linhas;
      try { linhas = JSON.parse(r.corpo); } catch { continue; }
      if (!Array.isArray(linhas) || !linhas.length) continue;
      // Prova sem guardar dado: só os nomes das colunas.
      ctx.achar({ verificacao: 'supabase_rls', chave: `${ref}:${t}`, local: `${base}/rest/v1/${t}`, comprovado: true,
        evidencia: { resumo: `Tabela "${t}" devolveu registro com a chave pública (anon), sem login`, tabela: t, colunas: Object.keys(linhas[0]).slice(0, 30), chave_usada: chave.mascarado } });
    }
  }
}

async function firebase(ctx) {
  for (const base of ctx.baas.firebase) {
    const r = await ctx.get(`${base}/.json?shallow=true`, { maxBytes: 64 * 1024 });
    if (r.erro || r.status !== 200) continue;
    let dados;
    try { dados = JSON.parse(r.corpo); } catch { continue; }
    if (dados === null || typeof dados !== 'object') continue;
    const chavesTopo = Object.keys(dados);
    ctx.achar({ verificacao: 'firebase_aberto', chave: base, local: `${base}/.json`, comprovado: true,
      evidencia: { resumo: `Leitura sem login devolveu ${chavesTopo.length} nó(s) na raiz`, nos: chavesTopo.slice(0, 15) } });
  }
}

async function apiSemLogin(ctx) {
  for (const rota of ctx.rotasApi.slice(0, 10)) {
    const url = `${ctx.baseUrl}${rota}`;
    const r = await ctx.get(url, { cabecalhos: { Accept: 'application/json' }, maxBytes: 256 * 1024 });
    if (r.erro || r.status !== 200 || !/json/i.test(r.headers.get('content-type') ?? '')) continue;
    let d;
    try { d = JSON.parse(r.corpo); } catch { continue; }
    const lista = Array.isArray(d) ? d : Object.values(d ?? {}).find((x) => Array.isArray(x) && x.length && typeof x[0] === 'object');
    if (!Array.isArray(lista) || !lista.length || typeof lista[0] !== 'object' || lista[0] === null) continue;
    const campos = Object.keys(lista[0]).slice(0, 25);
    const sensivel = campos.some((c) => /email|cpf|cnpj|telefone|phone|senha|password|token|endereco|address|saldo|valor|nascimento|documento/i.test(c));
    ctx.achar({ verificacao: 'api_sem_login', chave: rota, local: url, comprovado: true, severidade: sensivel ? 'alta' : 'media',
      evidencia: { resumo: `${rota} devolveu ${lista.length} registro(s) sem login${sensivel ? ' com campos de dados pessoais' : ''}`, campos, registros: lista.length } });
  }
}

module.exports = { coletar, chaves, supabase, firebase, apiSemLogin };
