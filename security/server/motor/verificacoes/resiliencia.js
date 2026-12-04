'use strict';

/*
 * Resiliência a sobrecarga (DoS) — SEM atacar.
 *
 * Princípio: nunca geramos carga. Não derrubamos nem tentamos derrubar o site do cliente.
 * Medimos a EXPOSIÇÃO a uma sobrecarga, não a resistência a um ataque real.
 *
 * Dois sinais:
 *  - dos_sem_rate_limit: não encontramos limite de requisições nem um escudo (CDN/WAF) que segure um excesso.
 *      Passivo (qualquer nível): ausência de cabeçalhos de rate limit. Sozinho não prova nada — por isso
 *      comprovado = false; provar que NÃO existe limite exigiria carga real, que recusamos fazer.
 *      Ativo (só no teste ativo, logo só dentro da janela autorizada): algumas poucas requisições
 *      identificadas e espaçadas que só podem CONFIRMAR que existe um limite (um 429/503 ou um cabeçalho),
 *      nunca provar que não existe. Se confirmarmos o limite, não há achado.
 *  - dos_resposta_pesada: a home respondeu devagar e sem cache (o servidor refaz todo o trabalho a cada acesso).
 */

// Cabeçalhos que denunciam que o servidor conta/limita requisições.
const CAB_LIMITE = ['ratelimit-limit', 'ratelimit-remaining', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-rate-limit-limit', 'retry-after'];

const cabecalhosLimite = (h) => CAB_LIMITE.filter((c) => h.get(c));

/** O site mostra que cacheia a resposta (CDN HIT ou cache-control permitindo guardar)? */
function cacheavel(h) {
  if (/hit/i.test(h.get('cf-cache-status') || h.get('x-cache') || h.get('x-vercel-cache') || h.get('x-drupal-cache') || '')) return true;
  const cc = (h.get('cache-control') || '').toLowerCase();
  if (!cc) return false;
  if (/no-store|no-cache|private/.test(cc)) return false;
  const m = cc.match(/(?:s-maxage|max-age)=(\d+)/);
  if (m && Number(m[1]) > 0) return true;
  return /public/.test(cc);
}

/**
 * Sonda leve (só no teste ativo): poucas requisições espaçadas e identificadas, só para ver se o servidor
 * reage com um limite. Para na primeira reação (429/503/cabeçalho). NUNCA é uma carga: é gentil e curta.
 */
async function sondar(ctx, n) {
  let feitas = 0;
  for (let i = 0; i < n; i += 1) {
    const r = await ctx.get(ctx.baseUrl, { cabecalhos: { 'X-Manager-Security': 'sonda-resiliencia' } });
    feitas += 1;
    if (r.erro) continue;
    const cabs = cabecalhosLimite(r.headers);
    if (r.status === 429 || r.status === 503 || cabs.length) {
      return { feitas, limitado: true, motivo: r.status === 429 ? 'HTTP 429 (muitas requisições)' : r.status === 503 ? 'HTTP 503 (indisponível)' : `cabeçalho ${cabs[0]}` };
    }
  }
  return { feitas, limitado: false };
}

async function resiliencia(ctx) {
  const h = ctx.home.headers;
  const cfg = ctx.config;
  // CDN/WAF reconhecido já traz proteção contra excesso de requisições: não acusamos falta de limite.
  const temEscudo = ctx.escudo === 'cloudflare' || ctx.escudo === 'manager' || ctx.escudo === 'outro';
  const limitePassivo = cabecalhosLimite(h);

  // --- (a) Limite de requisições ---
  let confirmado = limitePassivo.length > 0;
  let sonda = null;
  if (ctx.nivel === 'ativo' && cfg.dosProbe && !temEscudo && !confirmado) {
    sonda = await sondar(ctx, cfg.dosProbeReqs);
    confirmado = sonda.limitado;
    ctx.registrar(sonda.limitado
      ? `Resiliência: limite de requisições confirmado após ${sonda.feitas} acesso(s) espaçado(s) (${sonda.motivo})`
      : `Resiliência: ${sonda.feitas} acesso(s) espaçado(s) sem sinal de limite (não prova ausência)`);
  }

  if (!confirmado && !temEscudo) {
    ctx.achar({
      verificacao: 'dos_sem_rate_limit',
      local: ctx.hostname,
      comprovado: false,
      evidencia: {
        resumo: sonda
          ? `${sonda.feitas} requisições espaçadas não encontraram limite, nenhum cabeçalho de rate limit e nenhum escudo (CDN/WAF) na frente`
          : 'Nenhum cabeçalho de rate limit na resposta e nenhum escudo (CDN/WAF) na frente',
        escudo: ctx.escudo,
        cabecalhos_limite: limitePassivo,
        sonda: sonda ?? undefined,
        nota: 'Não geramos carga: a ausência de limite não é provada, apenas indicada. Medimos exposição, não derrubamos o site.',
      },
    });
  }

  // --- (b) Resposta pesada e sem cache ---
  const t0 = Date.now();
  const r = await ctx.get(ctx.baseUrl);
  const ms = Date.now() - t0;
  if (!r.erro) {
    const cacheado = cacheavel(r.headers);
    const cacheStatus = r.headers.get('cf-cache-status') || r.headers.get('x-cache') || r.headers.get('x-vercel-cache') || '';
    const cc = (r.headers.get('cache-control') || '').toLowerCase();
    if (ms > cfg.dosLentoMs && !cacheado) {
      ctx.achar({
        verificacao: 'dos_resposta_pesada',
        local: ctx.hostname,
        comprovado: false,
        evidencia: {
          resumo: `A home respondeu em ${(ms / 1000).toFixed(1)}s, sem cache (${cacheStatus || cc || 'sem cache-control'})`,
          ms, limite_ms: cfg.dosLentoMs, cache_status: cacheStatus || undefined, cache_control: cc || undefined,
        },
      });
    }
    ctx.registrar(`Resiliência: home em ${(ms / 1000).toFixed(1)}s, cache ${cacheado ? 'sim' : 'não'}`);
  }
}

module.exports = { resiliencia, cabecalhosLimite, cacheavel };
