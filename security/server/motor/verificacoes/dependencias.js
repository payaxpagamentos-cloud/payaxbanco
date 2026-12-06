'use strict';

/*
 * Dependências com vulnerabilidade conhecida (SCA — Software Composition Analysis), sem acesso ao repositório.
 *
 * Sistemas gerados por IA (Claude Code, Lovable, Bolt, Cursor) acumulam dezenas de dependências que ninguém
 * revisou. Como o scan é remoto, extraímos as versões de três fontes que esses apps costumam vazar e cruzamos
 * com a base pública OSV.dev:
 *   1. Manifestos expostos na raiz (package.json, package-lock.json, composer.lock, requirements.txt).
 *   2. Versão carimbada dentro do bundle (banners "jQuery v3.4.1", "/*! bootstrap vX.Y.Z").
 *   3. Nome de arquivo versionado (vendor-lodash-4.17.11.min.js, bootstrap.min.js?ver=4.3.1).
 */

const LIMITE = 40;

// Bibliotecas reconhecidas por nome de arquivo ou parâmetro ?ver=.
const LIBS = ['jquery', 'bootstrap', 'lodash', 'underscore', 'moment', 'axios', 'vue', 'angular', 'react', 'react-dom',
  'swiper', 'tinymce', 'ckeditor', 'handlebars', 'dompurify', 'chart.js', 'chartjs', 'd3', 'three', 'alpinejs', 'htmx'];

// Banners de versão que aparecem no próprio código minificado.
const BANNERS = [
  { nome: 'jquery', re: /jQuery(?:\s+JavaScript\s+Library)?\s+v?(\d+\.\d+\.\d+)/i },
  { nome: 'bootstrap', re: /Bootstrap\s+v?(\d+\.\d+\.\d+)/i },
  { nome: 'vue', re: /Vue(?:\.js)?\s+v(\d+\.\d+\.\d+)/i },
  { nome: 'angular', re: /AngularJS\s+v(\d+\.\d+\.\d+)/i },
  { nome: 'swiper', re: /Swiper\s+(\d+\.\d+\.\d+)/i },
  { nome: 'moment', re: /\/\/!\s*moment\.js[\s\S]{0,60}?["'](\d+\.\d+\.\d+)["']/i },
  { nome: 'dompurify', re: /DOMPurify[\s\S]{0,30}?(\d+\.\d+\.\d+)/i },
  { nome: 'tinymce', re: /tinymce[\s\S]{0,30}?(\d+\.\d+\.\d+)/i },
];

const limparVersao = (v) => String(v).replace(/^[\^~>=<\s]+/, '').replace(/\s.*$/, '').trim();
const versaoExata = (v) => /^\d+\.\d+(\.\d+)?$/.test(limparVersao(v));

/** Procura "nome-1.2.3" ou "nome.min.js?ver=1.2.3" numa URL/caminho de script. */
function deNomeArquivo(url) {
  const achados = [];
  const caminho = url.split('?')[0].toLowerCase();
  const ver = url.match(/[?&]ver=(\d+\.\d+(?:\.\d+)?)/i)?.[1];
  for (const lib of LIBS) {
    const esc = lib.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = caminho.match(new RegExp(`(?:^|[/_-])${esc}[._-]v?(\\d+\\.\\d+(?:\\.\\d+)?)`, 'i'));
    if (m) achados.push({ nome: lib.replace('chartjs', 'chart.js'), versao: m[1] });
    else if (ver && new RegExp(`(?:^|[/_-])${esc}[._-]`, 'i').test(caminho)) achados.push({ nome: lib.replace('chartjs', 'chart.js'), versao: ver });
  }
  return achados;
}

/** Dependências de manifestos JS/PHP/Python expostos na raiz do site. */
async function deManifestos(ctx) {
  const comps = [];
  const pegar = async (caminho) => { const r = await ctx.get(`${ctx.baseUrl}${caminho}`, { maxBytes: 512 * 1024 }); return (!r.erro && r.status === 200) ? r.corpo : null; };

  const lock = await pegar('/package-lock.json');
  if (lock) {
    try {
      const j = JSON.parse(lock);
      const pacotes = j.packages ?? {};
      for (const [k, v] of Object.entries(pacotes)) {
        const nome = k.startsWith('node_modules/') ? k.split('node_modules/').pop() : v.name;
        if (nome && v.version && versaoExata(v.version)) comps.push({ ecossistema: 'npm', nome, versao: v.version, fonte: 'package-lock.json', local: `${ctx.baseUrl}/package-lock.json`, exato: true });
      }
      for (const [nome, v] of Object.entries(j.dependencies ?? {})) if (v.version && versaoExata(v.version)) comps.push({ ecossistema: 'npm', nome, versao: v.version, fonte: 'package-lock.json', local: `${ctx.baseUrl}/package-lock.json`, exato: true });
    } catch { /* ignora */ }
  }
  if (!comps.length) {
    const pkg = await pegar('/package.json');
    if (pkg) {
      try {
        const j = JSON.parse(pkg);
        for (const [nome, faixa] of Object.entries({ ...j.dependencies, ...j.devDependencies })) {
          if (versaoExata(faixa)) comps.push({ ecossistema: 'npm', nome, versao: limparVersao(faixa), fonte: 'package.json', local: `${ctx.baseUrl}/package.json`, exato: false });
        }
      } catch { /* ignora */ }
    }
  }
  const composer = await pegar('/composer.lock');
  if (composer) {
    try { for (const p of JSON.parse(composer).packages ?? []) if (p.name && p.version) comps.push({ ecossistema: 'Packagist', nome: p.name, versao: limparVersao(p.version.replace(/^v/, '')), fonte: 'composer.lock', local: `${ctx.baseUrl}/composer.lock`, exato: true }); } catch { /* ignora */ }
  }
  const reqs = await pegar('/requirements.txt');
  if (reqs) {
    for (const linha of reqs.split('\n')) {
      const m = linha.match(/^\s*([A-Za-z0-9._-]+)\s*==\s*(\d+\.\d+(?:\.\d+)?)/);
      if (m) comps.push({ ecossistema: 'PyPI', nome: m[1], versao: m[2], fonte: 'requirements.txt', local: `${ctx.baseUrl}/requirements.txt`, exato: true });
    }
  }
  return comps;
}

/** Dependências carimbadas no bundle (banner interno ou nome de arquivo). */
function deBundle(ctx) {
  const comps = [];
  for (const f of ctx.fontes ?? []) {
    for (const d of deNomeArquivo(f.arquivo)) comps.push({ ecossistema: 'npm', ...d, fonte: 'nome do arquivo', local: f.arquivo, exato: true });
    for (const b of BANNERS) { const m = f.texto.match(b.re); if (m) comps.push({ ecossistema: 'npm', nome: b.nome, versao: m[1], fonte: 'banner no código', local: f.arquivo, exato: true }); }
  }
  // Scripts de terceiros (CDN) citados na home também contam pela URL.
  for (const m of (ctx.home?.corpo ?? '').matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/gi)) {
    for (const d of deNomeArquivo(m[1])) comps.push({ ecossistema: 'npm', ...d, fonte: 'nome do arquivo', local: m[1], exato: true });
  }
  return comps;
}

/** Remove duplicatas por ecossistema:nome@versao, preferindo a fonte exata. */
function unir(listas) {
  const mapa = new Map();
  for (const c of listas.flat()) {
    const k = `${c.ecossistema}:${c.nome.toLowerCase()}@${c.versao}`;
    if (!mapa.has(k) || (c.exato && !mapa.get(k).exato)) mapa.set(k, c);
  }
  return [...mapa.values()].slice(0, LIMITE);
}

const CMD = { npm: 'npm install nome@versao (e atualize o package-lock.json)', PyPI: 'pip install -U nome', Packagist: 'composer update vendor/nome' };

async function dependencias(ctx) {
  const comps = unir([await deManifestos(ctx), deBundle(ctx)]);
  if (!comps.length) { ctx.registrar('Dependências: nenhuma versão identificável no que é público'); return; }
  ctx.registrar(`Dependências: ${comps.length} com versão identificada; consultando OSV`);
  const vulns = await ctx.osv(comps);
  if (!vulns.size) { ctx.registrar('Dependências: nenhuma vulnerabilidade conhecida nas versões vistas'); return; }
  for (const c of comps) {
    const v = vulns.get(`${c.ecossistema}:${c.nome.toLowerCase()}@${c.versao}`) ?? vulns.get(`${c.ecossistema}:${c.nome}@${c.versao}`);
    if (!v) continue;
    const ids = v.vulns.map((x) => x.id);
    ctx.achar({
      verificacao: 'dependencia_vulneravel',
      chave: `${c.ecossistema}:${c.nome}@${c.versao}`,
      local: c.local,
      // Comprovado quando lemos a versão exata (lockfile, banner, nome de arquivo); indício quando é faixa do package.json.
      comprovado: Boolean(c.exato),
      severidade: v.pior,
      titulo: `${c.nome} ${c.versao} tem vulnerabilidade conhecida (${ids.length} aviso${ids.length > 1 ? 's' : ''})`,
      correcao: `Atualize ${c.nome} para ${v.corrigido ? `a versão ${v.corrigido}` : 'uma versão corrigida'} ou superior e refaça o deploy — ${CMD[c.ecossistema] ?? 'atualize o pacote'}. Em apps gerados por IA, confira o lockfile: a IA costuma fixar versões antigas.`,
      evidencia: {
        resumo: `${c.nome}@${c.versao} (${c.ecossistema}) tem ${v.vulns.length} vulnerabilidade(s) conhecida(s)${c.exato ? '' : ' — versão declarada no package.json'}; ${v.corrigido ? `corrigida na ${v.corrigido}` : 'veja a correção'}`,
        pacote: c.nome, versao: c.versao, ecossistema: c.ecossistema, fonte: c.fonte, versao_corrigida: v.corrigido,
        vulnerabilidades: v.vulns.map((x) => ({ id: x.id, severidade: x.severidade, resumo: x.resumo, referencia: x.referencia })),
      },
    });
  }
}

module.exports = { dependencias, deNomeArquivo, limparVersao, versaoExata };
