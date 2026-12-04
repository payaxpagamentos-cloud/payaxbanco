'use strict';

const config = require('../config');
const { ErroNegocio } = require('./erros');

/*
 * Leitura (somente leitura) do repositório de código do cliente no GitHub, para a análise profunda confirmar a causa
 * da falha no código-fonte (ex.: a query sem checagem de login, a migração que não ativou o RLS).
 * Token do cliente com permissão de leitura (repo). Nada é escrito; nenhum segredo do repositório é guardado.
 */
class GitHub {
  constructor({ dono, nome, ref, token, fetchImpl = fetch, base = 'https://api.github.com' }) {
    this.dono = dono;
    this.nome = nome;
    this.ref = ref;
    this.token = token;
    this.fetch = fetchImpl;
    this.base = base;
  }

  async chamar(caminho, { raw = false } = {}) {
    let resp;
    try {
      resp = await this.fetch(`${this.base}${caminho}`, {
        headers: { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': config.scan.agente, ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        signal: AbortSignal.timeout(config.timeoutIntegracaoMs),
      });
    } catch (err) {
      throw new ErroNegocio(`Sem resposta do GitHub: ${err.name === 'TimeoutError' ? 'tempo esgotado' : err.cause?.code || err.message}`, 502);
    }
    if (resp.status === 404) return null;
    if (resp.status === 401 || resp.status === 403) throw new ErroNegocio('O GitHub recusou o acesso ao repositório (token sem permissão ou limite atingido).', 502);
    if (!resp.ok) throw new ErroNegocio(`GitHub respondeu ${resp.status}.`, 502);
    return raw ? resp.text() : resp.json();
  }

  async repo() {
    const r = await this.chamar(`/repos/${this.dono}/${this.nome}`);
    if (!r) throw new ErroNegocio('Repositório não encontrado (ou o token não o enxerga).', 404);
    this.ref = this.ref || r.default_branch;
    return r;
  }

  /** Lista todos os caminhos de arquivo do repositório (uma chamada à árvore recursiva). */
  async arvore() {
    if (!this.ref) await this.repo();
    const r = await this.chamar(`/repos/${this.dono}/${this.nome}/git/trees/${encodeURIComponent(this.ref)}?recursive=1`);
    return (r?.tree ?? []).filter((n) => n.type === 'blob').map((n) => ({ caminho: n.path, bytes: n.size ?? 0 }));
  }

  arquivo(caminho) {
    return this.chamar(`/repos/${this.dono}/${this.nome}/contents/${caminho.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(this.ref)}`, { raw: true });
  }
}

/** Escolhe os arquivos mais prováveis de conter a causa, a partir dos termos (nome da tabela, rota, serviço). */
function arquivosRelevantes(arvore, termos, { limite = 12 } = {}) {
  const codigo = /\.(js|jsx|ts|tsx|mjs|cjs|sql|py|rb|php|go|env\.example|toml|ya?ml|json)$/i;
  const interessantes = /(supabase|firebase|migrat|schema|policy|policies|rls|auth|middleware|guard|route|api|controller|handler|server|security|config|\.env)/i;
  const termoRe = termos.filter(Boolean).length ? new RegExp(termos.filter(Boolean).map((t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null;
  return arvore
    .filter((n) => codigo.test(n.caminho) && n.bytes > 0 && n.bytes < 400 * 1024 && !/(^|\/)(node_modules|dist|build|vendor|\.next)\//.test(n.caminho))
    .map((n) => ({ ...n, pontos: (interessantes.test(n.caminho) ? 2 : 0) + (termoRe && termoRe.test(n.caminho) ? 5 : 0) + (/\.(sql)$/i.test(n.caminho) ? 1 : 0) }))
    .filter((n) => n.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos)
    .slice(0, limite);
}

module.exports = { GitHub, arquivosRelevantes };
