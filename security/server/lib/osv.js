'use strict';

const config = require('../config');

/*
 * Consulta a base pública OSV.dev (https://osv.dev) para saber se uma versão de dependência tem vulnerabilidade
 * conhecida. Só manda {ecossistema, nome, versão} — nenhum dado do cliente. Degrada em silêncio: se a consulta
 * falhar, a dependência simplesmente não vira achado (nunca derruba o scan).
 */

const OSV = 'https://api.osv.dev/v1/query';

const SEV = { CRITICAL: 'critica', HIGH: 'alta', MODERATE: 'media', MEDIUM: 'media', LOW: 'baixa' };
const PESO = { critica: 4, alta: 3, media: 2, baixa: 1, info: 0 };

/** Severidade legível a partir de um registro OSV (GHSA/CVE). Sem string de severidade, assume média. */
function severidade(vuln) {
  const s = vuln.database_specific?.severity
    ?? vuln.affected?.map((a) => a.database_specific?.severity).find(Boolean)
    ?? vuln.ecosystem_specific?.severity;
  return SEV[String(s ?? '').toUpperCase()] ?? 'media';
}

/** Primeira versão corrigida declarada nos intervalos afetados. */
function corrigidoEm(vuln) {
  for (const a of vuln.affected ?? []) {
    for (const r of a.ranges ?? []) {
      for (const e of r.events ?? []) if (e.fixed) return e.fixed;
    }
  }
  return null;
}

async function consultarUm(pkg, fetchImpl) {
  try {
    const resp = await fetchImpl(OSV, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: pkg.versao, package: { name: pkg.nome, ecosystem: pkg.ecossistema } }),
      signal: AbortSignal.timeout(config.timeoutIntegracaoMs),
    });
    if (!resp.ok) return [];
    const { vulns } = await resp.json();
    if (!Array.isArray(vulns) || !vulns.length) return [];
    return vulns.map((v) => ({
      id: v.aliases?.find((a) => /^CVE-/.test(a)) ?? v.id,
      resumo: v.summary ?? v.details?.slice(0, 160) ?? v.id,
      severidade: severidade(v),
      corrigido: corrigidoEm(v),
      referencia: v.references?.[0]?.url ?? `https://osv.dev/vulnerability/${v.id}`,
    }));
  } catch {
    return [];
  }
}

/**
 * Consulta uma lista de pacotes. Devolve um Map "ecossistema:nome@versao" -> { vulns, pior, corrigido }.
 * Só entram no Map os pacotes que têm ao menos uma vulnerabilidade.
 */
async function consultar(pacotes, { fetchImpl = fetch } = {}) {
  const fora = new Map();
  for (let i = 0; i < pacotes.length; i += 5) {
    const lote = pacotes.slice(i, i + 5);
    const res = await Promise.all(lote.map((p) => consultarUm(p, fetchImpl)));
    lote.forEach((p, j) => {
      const vulns = res[j];
      if (!vulns.length) return;
      const pior = vulns.reduce((m, v) => (PESO[v.severidade] > PESO[m] ? v.severidade : m), 'baixa');
      const corrigido = vulns.map((v) => v.corrigido).find(Boolean) ?? null;
      fora.set(`${p.ecossistema}:${p.nome}@${p.versao}`, { vulns, pior, corrigido });
    });
  }
  return fora;
}

module.exports = { consultar, severidade, corrigidoEm };
