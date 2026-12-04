'use strict';

const config = require('../config');
const { ErroNegocio } = require('./erros');

/*
 * Cloudflare for SaaS (API v4): os domínios dos clientes entram como "custom hostnames" na zona da sua conta.
 * O tráfego passa pelo Cloudflare (WAF, DDoS e cache do plano da conta) e segue para a origem padrão (fallback origin),
 * que é o proxy próprio (Caddy) do Manager Security. O cliente só aponta um CNAME e não vê "Cloudflare".
 * Token necessário: permissão "SSL and Certificates: Edit" e "Zone: Read" na zona.
 */
class Cloudflare {
  constructor({ zoneId, token, base = config.cloudflare.api, fetchImpl = fetch }) {
    if (!zoneId || !token) throw new ErroNegocio('Configure o Cloudflare (zona e token) no Escudo antes desta operação.', 422);
    this.zoneId = zoneId;
    this.token = token;
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  async chamar(metodo, caminho, corpo) {
    let resp;
    try {
      resp = await this.fetch(`${this.base}${caminho}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: AbortSignal.timeout(config.timeoutIntegracaoMs),
      });
    } catch (err) {
      throw new ErroNegocio(`Sem resposta do Cloudflare: ${err.name === 'TimeoutError' ? 'tempo esgotado' : err.cause?.code || err.message}`, 502);
    }
    let dados = null;
    try { dados = await resp.json(); } catch { /* sem corpo */ }
    if (!resp.ok || dados?.success === false) {
      const erros = (dados?.errors ?? []).map((e) => `${e.code ? `[${e.code}] ` : ''}${e.message}`).join('; ') || `HTTP ${resp.status}`;
      throw new ErroNegocio(`Cloudflare recusou: ${erros}`, resp.status === 401 || resp.status === 403 ? 502 : 422, { cloudflare: dados?.errors });
    }
    return dados;
  }

  zona() { return this.chamar('GET', `/zones/${this.zoneId}`).then((d) => d.result); }

  criarHostname(hostname) {
    return this.chamar('POST', `/zones/${this.zoneId}/custom_hostnames`, {
      hostname,
      ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2', http2: 'on' } },
    }).then((d) => d.result);
  }

  hostname(id) { return this.chamar('GET', `/zones/${this.zoneId}/custom_hostnames/${encodeURIComponent(id)}`).then((d) => d.result); }

  removerHostname(id) { return this.chamar('DELETE', `/zones/${this.zoneId}/custom_hostnames/${encodeURIComponent(id)}`).then((d) => d.result); }

  definirFallback(origem) { return this.chamar('PUT', `/zones/${this.zoneId}/custom_hostnames/fallback_origin`, { origin: origem }).then((d) => d.result); }

  fallback() { return this.chamar('GET', `/zones/${this.zoneId}/custom_hostnames/fallback_origin`).then((d) => d.result); }

  async totalHostnames() {
    const d = await this.chamar('GET', `/zones/${this.zoneId}/custom_hostnames?per_page=5&page=1`);
    return d.result_info?.total_count ?? d.result?.length ?? 0;
  }
}

/** Registros DNS que o cliente precisa criar, a partir do custom hostname do Cloudflare. */
function registrosDoHostname(h, cnameAlvo) {
  const lista = [{ tipo: 'CNAME', nome: h.hostname, valor: cnameAlvo, para: 'Direcionar o tráfego para o escudo' }];
  if (h.ownership_verification?.name) lista.push({ tipo: 'TXT', nome: h.ownership_verification.name, valor: h.ownership_verification.value, para: 'Pré-validar o domínio (opcional, agiliza a ativação)' });
  for (const r of h.ssl?.validation_records ?? []) {
    if (r.txt_name) lista.push({ tipo: 'TXT', nome: r.txt_name, valor: r.txt_value, para: 'Emitir o certificado HTTPS' });
  }
  return lista;
}

module.exports = { Cloudflare, registrosDoHostname };
