'use strict';

const config = require('../config');
const { agora } = require('../db');
const rede = require('../lib/rede');
const segredos = require('./segredos');
const { decifrar } = require('../lib/cripto');
const { GitHub, arquivosRelevantes } = require('../lib/github');
const ia = require('./ia');

/*
 * Análise profunda ("entrar" na vulnerabilidade): depois que um scan aponta a falha, o analista aprofunda um achado.
 * O motor examina de verdade o que a falha expõe — a estrutura do banco e o código — e a IA gera o laudo para o cliente.
 * Princípios mantidos: só leitura no nível passivo; nunca guarda dado de cliente nem segredo (só estrutura, contagem e
 * trechos de código que já são públicos ou do repositório autorizado); escrita de teste só com autorização ativa.
 */

/** Quais achados têm aprofundamento, e o que ele faz. */
const APROFUNDAVEIS = {
  supabase_rls: { titulo: 'Banco Supabase aberto', probe: supabase },
  supabase_service_role: { titulo: 'Chave service_role exposta', probe: supabaseServiceRole },
  firebase_aberto: { titulo: 'Banco Firebase aberto', probe: firebase },
  api_sem_login: { titulo: 'Rota de API sem login', probe: apiSemLogin },
  segredo_js: { titulo: 'Credencial exposta no código', probe: credencial },
  arquivo_exposto: { titulo: 'Arquivo sensível exposto', probe: arquivo },
  git_exposto: { titulo: 'Repositório .git exposto', probe: gitExposto },
};

const aprofundavel = (verificacao) => Boolean(APROFUNDAVEIS[verificacao]);

/** Baixa de novo o HTML e os scripts do site e indexa, para localizar no código a origem da falha. */
async function coletarCodigo(ctx) {
  if (ctx.fontes) return ctx.fontes;
  const home = await ctx.get(ctx.baseUrl.endsWith('/') ? ctx.baseUrl : `${ctx.baseUrl}/`);
  const fontes = [{ arquivo: ctx.baseUrl, texto: home.erro ? '' : home.corpo }];
  const srcs = new Set();
  for (const m of (home.corpo ?? '').matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/gi)) srcs.add(m[1]);
  for (const m of (home.corpo ?? '').matchAll(/<link[^>]+modulepreload[^>]+href\s*=\s*["']([^"']+)["']/gi)) srcs.add(m[1]);
  let lidos = 0;
  for (const s of srcs) {
    if (lidos >= config.scan.maxScripts) break;
    let u; try { u = new URL(s, ctx.baseUrl); } catch { continue; }
    if (u.hostname !== ctx.hostname) continue;
    const r = await ctx.get(u.href);
    if (!r.erro && r.status === 200) { fontes.push({ arquivo: u.href, texto: r.corpo }); lidos += 1; }
  }
  ctx.fontes = fontes;
  return fontes;
}

/** Trechos do código do front-end que citam um termo (nome de tabela, rota), com algumas linhas de contexto. */
function trechosNoCodigo(fontes, termo, { max = 6, contexto = 2 } = {}) {
  const achados = [];
  const re = new RegExp(String(termo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
  for (const f of fontes) {
    const linhas = f.texto.split('\n');
    for (let i = 0; i < linhas.length && achados.length < max; i++) {
      if (!re.test(linhas[i])) { re.lastIndex = 0; continue; }
      re.lastIndex = 0;
      const ini = Math.max(0, i - contexto);
      achados.push({ arquivo: new URL(f.arquivo).pathname, linha: i + 1, trecho: linhas.slice(ini, i + contexto + 1).join('\n').slice(0, 600) });
    }
  }
  return achados;
}

/** Examina um projeto Supabase pela chave anon pública: lista as tabelas e testa leitura/escrita e contagem em cada uma. */
async function examinarSupabase(ctx, base, chave, { nivel }) {
  const cab = { apikey: chave, Authorization: `Bearer ${chave}`, Accept: 'application/json' };
  let tabelas = [];
  const openapi = await ctx.get(`${base}/rest/v1/`, { cabecalhos: { ...cab, Accept: 'application/openapi+json' } });
  const definicoes = {};
  if (!openapi.erro && openapi.status === 200) {
    try {
      const doc = JSON.parse(openapi.corpo);
      tabelas = Object.keys(doc.paths ?? {}).map((p) => p.replace(/^\//, '')).filter((p) => p && !p.startsWith('rpc/'));
      for (const [nome, def] of Object.entries(doc.definitions ?? {})) definicoes[nome] = Object.keys(def.properties ?? {});
    } catch { /* ignora */ }
  }
  if (!tabelas.length) tabelas = ['profiles', 'users', 'usuarios', 'clientes', 'customers', 'orders', 'pedidos', 'leads', 'messages', 'payments', 'pagamentos'];
  const SENSIVEL = /email|cpf|cnpj|telefone|phone|senha|password|hash|token|secret|endereco|address|cep|saldo|valor|salario|cartao|card|nascimento|birth|documento|rg\b|api_?key/i;
  const resultado = { base, ref: base.slice(8, 28), chave_mascarada: segredos.mascarar(chave), tabelas: [] };
  for (const t of tabelas.slice(0, 40)) {
    const sel = await ctx.get(`${base}/rest/v1/${encodeURIComponent(t)}?select=*&limit=1`, { cabecalhos: cab, maxBytes: 48 * 1024 });
    if (sel.erro) continue;
    const item = { nome: t, legivel: false };
    if (sel.status === 200) {
      let linhas; try { linhas = JSON.parse(sel.corpo); } catch { linhas = null; }
      if (Array.isArray(linhas)) {
        item.legivel = true;
        const colunas = definicoes[t] ?? (linhas[0] ? Object.keys(linhas[0]) : []);
        item.colunas = colunas.slice(0, 40);
        item.colunas_sensiveis = colunas.filter((c) => SENSIVEL.test(c));
        // Contagem exata, sem trazer os dados.
        const cont = await ctx.get(`${base}/rest/v1/${encodeURIComponent(t)}?select=*&limit=1`, { cabecalhos: { ...cab, Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' }, maxBytes: 2048 });
        const cr = cont.headers?.get?.('content-range');
        item.registros = cr && cr.includes('/') ? Number(cr.split('/')[1]) : (linhas.length ? '≥1' : 0);
      }
    } else if (sel.status === 401 || sel.status === 403) item.protegida = true;
    // Teste de ESCRITA só com autorização de teste ativo: envia um corpo vazio e lê a resposta (não cria registro válido).
    if (nivel === 'ativo' && item.legivel) {
      const esc = await ctx.get(`${base}/rest/v1/${encodeURIComponent(t)}`, { metodo: 'POST', cabecalhos: { ...cab, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, maxBytes: 4096 });
      // 401/403 = escrita bloqueada (bom). 4xx de validação (400/409/422) sem auth = escrita provavelmente aberta.
      item.escrita_bloqueada = esc.status === 401 || esc.status === 403;
    }
    resultado.tabelas.push(item);
  }
  resultado.tabelas_legiveis = resultado.tabelas.filter((t) => t.legivel).length;
  resultado.tabelas_com_dados_pessoais = resultado.tabelas.filter((t) => t.colunas_sensiveis?.length).map((t) => t.nome);
  return resultado;
}

async function supabase(ctx, achado) {
  const fontes = await coletarCodigo(ctx);
  const chaves = [];
  for (const f of fontes) for (const s of segredos.procurar(f.texto)) if (s.tipo === 'supabase_anon' || s.jwt?.role === 'anon') chaves.push(s.valor);
  const bases = new Set();
  for (const f of fontes) segredos.servicosBaas(f.texto).supabase.forEach((b) => bases.add(b));
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const bancos = [];
  for (const base of bases) {
    const ref = base.slice(8, 28);
    const chave = chaves[0];
    if (chave) bancos.push(await examinarSupabase(ctx, base, chave, { nivel: ctx.nivel }));
  }
  const alvoTabela = ev.tabela;
  return {
    resumo: bancos.length ? `Banco Supabase examinado com a chave pública: ${bancos.reduce((n, b) => n + b.tabelas_legiveis, 0)} tabela(s) legíveis sem login.` : 'Não foi possível reexaminar o banco (chave anon não reencontrada).',
    bancos,
    codigo: alvoTabela ? trechosNoCodigo(fontes, `'${alvoTabela}'`).concat(trechosNoCodigo(fontes, `"${alvoTabela}"`)) : [],
  };
}

async function supabaseServiceRole(ctx, achado) {
  // A service_role ignora o RLS: com ela, todas as tabelas são legíveis/graváveis. Reusa o exame, destacando o alcance total.
  const fontes = await coletarCodigo(ctx);
  let chave = null;
  for (const f of fontes) for (const s of segredos.procurar(f.texto)) if (s.tipo === 'supabase_service_role') chave = s.valor;
  const bases = new Set();
  for (const f of fontes) segredos.servicosBaas(f.texto).supabase.forEach((b) => bases.add(b));
  const bancos = [];
  if (chave) for (const base of bases) bancos.push(await examinarSupabase(ctx, base, chave, { nivel: 'passivo' }));
  return { resumo: 'A chave service_role ignora todas as regras (RLS): acesso total de leitura e escrita a todo o banco.', alcance: 'total', bancos };
}

async function firebase(ctx, achado) {
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const base = (ev && achado.local ? achado.local.replace(/\/\.json.*$/, '') : null) || [...segredos.servicosBaas((await coletarCodigo(ctx)).map((f) => f.texto).join('\n')).firebase][0];
  if (!base) return { resumo: 'Base do Firebase não identificada.' };
  const raiz = await ctx.get(`${base}/.json?shallow=true`, { maxBytes: 48 * 1024 });
  let nos = [];
  try { nos = Object.keys(JSON.parse(raiz.corpo) ?? {}); } catch { /* ignora */ }
  const ramos = [];
  for (const no of nos.slice(0, 20)) {
    const r = await ctx.get(`${base}/${encodeURIComponent(no)}.json?shallow=true`, { maxBytes: 16 * 1024 });
    let filhos = null;
    try { const d = JSON.parse(r.corpo); filhos = d && typeof d === 'object' ? Object.keys(d).length : (d === true ? 'valor' : null); } catch { /* ignora */ }
    ramos.push({ no, legivel: r.status === 200, filhos });
  }
  let escrita;
  if (ctx.nivel === 'ativo') { const w = await ctx.get(`${base}/.json`, { metodo: 'GET' }); escrita = undefined; }
  return { resumo: `Leitura sem login na raiz devolveu ${nos.length} nó(s).`, base, nos: ramos };
}

async function apiSemLogin(ctx, achado) {
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const fontes = await coletarCodigo(ctx);
  const rota = ev.rota || (achado.local ? new URL(achado.local).pathname : null);
  const parecidas = new Set();
  for (const f of fontes) for (const m of f.texto.matchAll(/["'`](\/api\/[A-Za-z0-9_\-/.]{2,80})["'`]/g)) if (!/[:{}$]/.test(m[1])) parecidas.add(m[1].replace(/\/+$/, ''));
  const expostas = [];
  for (const p of [...parecidas].slice(0, 15)) {
    const r = await ctx.get(`${ctx.baseUrl}${p}`, { cabecalhos: { Accept: 'application/json' }, maxBytes: 64 * 1024 });
    if (r.erro || !/json/i.test(r.headers.get('content-type') ?? '')) continue;
    let d; try { d = JSON.parse(r.corpo); } catch { continue; }
    const lista = Array.isArray(d) ? d : Object.values(d ?? {}).find((x) => Array.isArray(x));
    expostas.push({ rota: p, status: r.status, protegida: r.status === 401 || r.status === 403, registros: Array.isArray(lista) ? lista.length : null,
      campos: Array.isArray(lista) && lista[0] && typeof lista[0] === 'object' ? Object.keys(lista[0]).slice(0, 25) : null });
  }
  return { resumo: `${expostas.filter((e) => e.status === 200 && !e.protegida).length} de ${expostas.length} rota(s) de API respondem sem login.`,
    rota_original: rota, rotas: expostas, codigo: rota ? trechosNoCodigo(fontes, rota) : [] };
}

async function credencial(ctx, achado) {
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const fontes = await coletarCodigo(ctx);
  return { resumo: `Credencial do tipo "${ev.tipo}" exposta no código do site (${ev.mascarado}).`, tipo: ev.tipo, mascarado: ev.mascarado,
    ocorrencias: ev.sha256 ? trechosNoCodigo(fontes, ev.mascarado?.split('…')[0] ?? '') : [], observacao: 'A chave inteira não é reproduzida: o primeiro passo da correção é revogá-la.' };
}

async function arquivo(ctx, achado) {
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const r = await ctx.get(achado.local, { maxBytes: 96 * 1024 });
  const variaveis = r.erro ? [] : [...r.corpo.matchAll(/^([A-Z][A-Z0-9_]{1,60})\s*=/gm)].map((m) => m[1]);
  return { resumo: `${achado.local} segue acessível (HTTP ${r.status}).`, status: r.status, variaveis: variaveis.slice(0, 60),
    observacao: 'Os valores do arquivo não são guardados. Considere todas as credenciais que estavam nele como vazadas.' };
}

async function gitExposto(ctx) {
  const config = await ctx.get(`${ctx.baseUrl}/.git/config`, { maxBytes: 16 * 1024 });
  const url = /url\s*=\s*(\S+)/.exec(config.corpo ?? '')?.[1];
  return { resumo: 'A pasta .git está publicada: dá para reconstruir o código-fonte e ler o histórico.', remoto: url ?? null,
    observacao: 'Credenciais que já passaram pelo histórico do Git devem ser trocadas.' };
}

/** Lê o repositório de código do cliente (se cadastrado) procurando a causa da falha. */
async function examinarRepositorio(db, achado, coleta, deps) {
  const repo = db.prepare(`SELECT * FROM repositorios WHERE organizacao_id = ? AND (alvo_id = ? OR alvo_id IS NULL) AND cliente_id = (SELECT cliente_id FROM alvos WHERE id = ?)
    ORDER BY alvo_id IS NOT NULL DESC LIMIT 1`).get(achado.organizacao_id, achado.alvo_id, achado.alvo_id);
  if (!repo) return null;
  const gh = new GitHub({ dono: repo.dono, nome: repo.nome, ref: repo.ref, token: repo.token_cifrado ? decifrar(repo.token_cifrado) : null, fetchImpl: deps.githubFetch });
  const info = await gh.repo();
  const arvore = await gh.arvore();
  const ev = achado.evidencia ? JSON.parse(achado.evidencia) : {};
  const termos = [ev.tabela, ev.rota, ev.tipo, achado.local ? new URL(achado.local).pathname.split('/').pop() : null,
    ...(coleta.bancos?.flatMap((b) => b.tabelas_com_dados_pessoais) ?? [])];
  const alvos = arquivosRelevantes(arvore, termos);
  const arquivos = [];
  for (const a of alvos) {
    try {
      const texto = await gh.arquivo(a.caminho);
      if (texto) arquivos.push({ caminho: a.caminho, trecho: String(texto).slice(0, 4000) });
    } catch { /* pula arquivo */ }
  }
  return { repositorio: `${repo.dono}/${repo.nome}@${gh.ref}`, branch: gh.ref, arquivos_totais: arvore.length, arquivos };
}

/**
 * Executa a análise profunda de um achado e grava. deps: { dns, fetchImpl, githubFetch, iaCriar } (testes).
 */
async function aprofundarAchado(db, analiseId, deps = {}) {
  const analise = db.prepare('SELECT * FROM analises WHERE id = ?').get(analiseId);
  const achado = db.prepare('SELECT * FROM achados WHERE id = ?').get(analise.achado_id);
  const alvo = db.prepare('SELECT * FROM alvos WHERE id = ?').get(analise.alvo_id);
  const def = APROFUNDAVEIS[achado.verificacao];
  let ultimaReq = 0;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const ctx = {
    hostname: alvo.hostname, baseUrl: new URL(alvo.url).origin, nivel: analise.nivel,
    get: async (url, o = {}) => {
      const espera = ultimaReq + config.scan.intervaloMs - Date.now();
      if (espera > 0) await rede.esperar(espera);
      ultimaReq = Date.now();
      return rede.requisitar(url, { ...o, fetchImpl });
    },
  };
  try {
    const coleta = def ? await def.probe(ctx, achado) : { resumo: 'Sem sondagem específica para este tipo de achado.' };
    try { coleta.codigo_repositorio = await examinarRepositorio(db, achado, coleta, deps); }
    catch (err) { coleta.codigo_repositorio = { erro: err.message }; }
    db.prepare("UPDATE analises SET status = 'concluida', coleta = ?, concluido_em = ? WHERE id = ?").run(JSON.stringify(coleta), agora(), analiseId);
  } catch (err) {
    db.prepare("UPDATE analises SET status = 'falhou', erro = ?, concluido_em = ?, ia_status = 'nao_aplicavel' WHERE id = ?").run(String(err.message).slice(0, 500), agora(), analiseId);
    return { status: 'falhou', erro: err.message };
  }
  await ia.analisarAprofundamento(db, analiseId, { criar: deps.iaCriar });
  return { status: 'concluida' };
}

module.exports = { aprofundarAchado, aprofundavel, APROFUNDAVEIS, trechosNoCodigo, examinarSupabase };
