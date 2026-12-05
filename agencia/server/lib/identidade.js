'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { ErroNegocio } = require('./erros');

/**
 * Identidade visual de cada cliente: logos, cores, fontes, estilo, o que usar/evitar, contatos e referências.
 * Fica na pasta de entregas (que a equipe já lê no servidor):
 *   entregas/<cliente>/identidade-visual.md      ← o que a equipe lê antes de criar qualquer peça
 *   entregas/<cliente>/identidade/dados.json      ← o que o portal mostra no formulário
 *   entregas/<cliente>/identidade/<logos e referências>
 */

const IMAGENS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const LOGOS = { 'logo-principal': 'Logo principal', 'logo-fundo-escuro': 'Logo para fundo escuro', simbolo: 'Símbolo / ícone' };
const CAMPOS_TEXTO = {
  fonte_titulos: ['Fonte dos títulos', 80], fonte_textos: ['Fonte dos textos', 80], estilo: ['Estilo visual', 600],
  usar: ['Usar sempre', 800], evitar: ['Evitar', 800], slogan: ['Slogan / assinatura', 160], contatos: ['Contatos que vão nas peças', 300],
  observacoes: ['Observações', 1500],
};

function raiz() {
  if (!config.entregasDir) throw new ErroNegocio('A identidade visual precisa da pasta de entregas neste servidor (AGENCIA_ENTREGAS_DIR).', 422);
  return path.resolve(config.entregasDir);
}

function pastas(slug) {
  const r = raiz();
  const cliente = path.join(r, slug);
  if (!cliente.startsWith(r + path.sep)) throw new ErroNegocio('Cliente inválido.', 400);
  return { r, cliente, dir: path.join(cliente, 'identidade'), md: path.join(cliente, 'identidade-visual.md'), json: path.join(cliente, 'identidade', 'dados.json') };
}

const rel = (r, abs) => path.relative(r, abs).split(path.sep).join('/');

function arquivos(slug) {
  const { r, dir } = pastas(slug);
  const logos = {};
  const referencias = [];
  let itens = [];
  try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* ainda não tem */ }
  for (const i of itens.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!i.isFile() || !IMAGENS[path.extname(i.name).toLowerCase()]) continue;
    const base = path.basename(i.name, path.extname(i.name));
    if (LOGOS[base]) logos[base] = rel(r, path.join(dir, i.name));
    else if (base.startsWith('referencia-')) referencias.push(rel(r, path.join(dir, i.name)));
  }
  return { logos, referencias };
}

function ler(slug) {
  const { json } = pastas(slug);
  let dados = {};
  try { dados = JSON.parse(fs.readFileSync(json, 'utf8')); } catch { /* ainda não tem */ }
  return { dados, ...arquivos(slug) };
}

/** Resumo para listas (Clientes e formulários de pedido): tem identidade? logo e cores para mostrar. */
function resumo(slug) {
  try {
    const { dados, logos } = ler(slug);
    const cores = (dados.cores ?? []).map((c) => c.hex);
    const tem = Boolean(cores.length || Object.keys(logos).length || dados.estilo);
    return { tem, cores, logo: logos['logo-principal'] ?? logos['logo-fundo-escuro'] ?? logos.simbolo ?? null, atualizado_em: dados.atualizado_em ?? null };
  } catch { return { tem: false, cores: [], logo: null, atualizado_em: null }; }
}

function validar(b) {
  const out = {};
  for (const [k, [rotulo, max]] of Object.entries(CAMPOS_TEXTO)) {
    const v = String(b?.[k] ?? '').trim();
    if (v.length > max) throw new ErroNegocio(`${rotulo}: no máximo ${max} caracteres.`, 422);
    out[k] = v;
  }
  const cores = Array.isArray(b?.cores) ? b.cores : [];
  if (cores.length > 8) throw new ErroNegocio('No máximo 8 cores.', 422);
  out.cores = cores.map((c) => ({ nome: String(c?.nome ?? '').trim().slice(0, 40), hex: String(c?.hex ?? '').trim().toUpperCase() }))
    .filter((c) => c.hex)
    .map((c) => {
      if (!/^#[0-9A-F]{6}$/.test(c.hex)) throw new ErroNegocio(`Cor inválida: ${c.hex} (use o formato #F5C400).`, 422);
      return c;
    });
  return out;
}

/** Texto que a equipe lê antes de criar qualquer peça do cliente. */
function montarMd(slug, nome, d, arqs) {
  const linhas = [`# Identidade visual — ${nome}`, '',
    '> Use em toda peça deste cliente (arte, banner, flyer, post, vídeo, anúncio). Logo e cores são estes: nunca redesenhar o logo nem trocar as cores.', '',
    `Atualizado em: ${d.atualizado_em}`, ''];
  linhas.push('## Logos (arquivos)');
  const logos = Object.entries(LOGOS).filter(([k]) => arqs.logos[k]);
  if (logos.length) for (const [k, r] of logos) linhas.push(`- ${r}: \`entregas/${arqs.logos[k]}\``);
  else linhas.push('- Nenhum logo cadastrado ainda: pergunte à dona antes de usar logo.');
  linhas.push('', '## Cores');
  if (d.cores.length) { linhas.push('| Nome | Cor |', '|---|---|'); for (const c of d.cores) linhas.push(`| ${c.nome || '—'} | ${c.hex} |`); } else linhas.push('- Não cadastradas.');
  linhas.push('', '## Fontes', `- Títulos: ${d.fonte_titulos || 'não definida'}`, `- Textos: ${d.fonte_textos || 'não definida'}`,
    '- Se a fonte não existir no servidor, use uma parecida (sem serifa/com serifa igual) e avise na entrega.');
  for (const [k, titulo] of [['estilo', 'Estilo visual'], ['usar', 'Usar sempre'], ['evitar', 'Evitar'], ['slogan', 'Slogan / assinatura'], ['contatos', 'Contatos que vão nas peças'], ['observacoes', 'Observações']]) {
    if (d[k]) linhas.push('', `## ${titulo}`, d[k]);
  }
  if (arqs.referencias.length) { linhas.push('', '## Referências (peças que o cliente gosta: siga o estilo, não copie)'); for (const r of arqs.referencias) linhas.push(`- \`entregas/${r}\``); }
  return `${linhas.join('\n')}\n`;
}

function regravarMd(slug, nome) {
  const { md, json, dir } = pastas(slug);
  const { dados } = ler(slug);
  if (!dados.atualizado_em) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(md, montarMd(slug, nome, { cores: [], ...dados }, arquivos(slug)));
  if (!fs.existsSync(json)) fs.writeFileSync(json, JSON.stringify(dados, null, 2));
}

function salvar(slug, nome, corpo, usuario) {
  const { dir, json } = pastas(slug);
  const dados = { ...validar(corpo), atualizado_em: new Date().toISOString().slice(0, 10), atualizado_por: usuario?.nome ?? null };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(json, JSON.stringify(dados, null, 2));
  regravarMd(slug, nome);
  return ler(slug);
}

/** Grava um logo (tipo = logo-principal | logo-fundo-escuro | simbolo) ou uma referência (tipo = referencia). */
function gravarArquivo(slug, nome, tipo, nomeOriginal, buffer) {
  const ext = path.extname(String(nomeOriginal ?? '')).toLowerCase();
  if (!IMAGENS[ext]) throw new ErroNegocio('Envie imagem PNG, JPG, WEBP ou SVG.', 415);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new ErroNegocio('Arquivo vazio.', 422);
  if (tipo !== 'referencia' && !LOGOS[tipo]) throw new ErroNegocio('Tipo de arquivo inválido.', 400);
  const { dir } = pastas(slug);
  fs.mkdirSync(dir, { recursive: true });
  let base = tipo;
  if (tipo === 'referencia') {
    const atuais = arquivos(slug).referencias;
    if (atuais.length >= 12) throw new ErroNegocio('No máximo 12 referências: apague uma antes.', 422);
    let n = 1;
    while (fs.readdirSync(dir).some((f) => f.startsWith(`referencia-${String(n).padStart(2, '0')}.`))) n++;
    base = `referencia-${String(n).padStart(2, '0')}`;
  } else {
    // Um arquivo por tipo de logo: troca o anterior (mesmo que a extensão mude).
    for (const f of fs.readdirSync(dir)) if (path.basename(f, path.extname(f)) === tipo) fs.rmSync(path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, base + ext), buffer);
  if (!ler(slug).dados.atualizado_em) salvar(slug, nome, {}, null);
  else regravarMd(slug, nome);
  return ler(slug);
}

function apagarArquivo(slug, nome, caminho) {
  const { r, dir } = pastas(slug);
  const abs = path.resolve(r, String(caminho ?? ''));
  if (path.dirname(abs) !== dir || !IMAGENS[path.extname(abs).toLowerCase()]) throw new ErroNegocio('Arquivo inválido.', 400);
  fs.rmSync(abs, { force: true });
  regravarMd(slug, nome);
  return ler(slug);
}

/** Linha que vai junto de todo pedido do cliente, para a equipe achar a identidade visual. */
function linhaDoPedido(slug) {
  if (!slug || !config.entregasDir) return null;
  try { return fs.existsSync(pastas(slug).md) ? `Identidade visual: entregas/${slug}/identidade-visual.md (logos em entregas/${slug}/identidade/)` : null; } catch { return null; }
}

/** Acrescenta a linha da identidade visual aos detalhes do pedido (uma vez só). */
function comIdentidade(descricao, slug) {
  const linha = linhaDoPedido(slug);
  if (!linha || String(descricao ?? '').includes('Identidade visual: ')) return descricao;
  return descricao ? `${descricao}\n${linha}` : linha;
}

module.exports = { LOGOS, ler, resumo, salvar, gravarArquivo, apagarArquivo, linhaDoPedido, comIdentidade, IMAGENS };
