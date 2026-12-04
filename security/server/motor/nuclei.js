'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');
const config = require('../config');

/*
 * Nuclei (ProjectDiscovery, licença MIT) como motor adicional, se instalado (SECURITY_NUCLEI=/caminho/nuclei).
 * Passivo: só modelos de exposição/configuração, sem os marcados como intrusivos, fuzz, força bruta ou DoS.
 * Ativo (com autorização de teste ativo): libera os modelos de vulnerabilidade, mantendo DoS e força bruta fora.
 */
const SEV = { critical: 'critica', high: 'alta', medium: 'media', low: 'baixa', info: 'info', unknown: 'info' };
const TAXA = { baixa: 5, media: 15, alta: 40 };

function argumentos(url, nivel, intensidade = 'baixa') {
  const comum = ['-u', url, '-jsonl', '-silent', '-nc', '-duc', '-rl', String(TAXA[intensidade] ?? 5), '-timeout', '10', '-H', `User-Agent: ${config.scan.agente}`];
  if (nivel === 'ativo') return [...comum, '-severity', 'low,medium,high,critical', '-etags', 'dos,bruteforce,brute-force'];
  return [...comum, '-severity', 'low,medium,high,critical', '-tags', 'exposure,misconfig,config,tech,ssl,takeover,default-login-page',
    '-etags', 'intrusive,fuzz,dos,bruteforce,brute-force,sqli,xss,rce,lfi,ssrf'];
}

/** Converte uma linha JSONL do Nuclei em achado do Manager Security. */
function converter(linha) {
  let d;
  try { d = JSON.parse(linha); } catch { return null; }
  if (!d?.['template-id']) return null;
  const info = d.info ?? {};
  const local = d['matched-at'] ?? d.host ?? '';
  const extraido = Array.isArray(d['extracted-results']) ? d['extracted-results'].slice(0, 5).map((x) => String(x).slice(0, 120)) : undefined;
  return {
    verificacao: `nuclei:${d['template-id']}`,
    fonte: 'nuclei',
    chave: `${d['template-id']}|${d['matcher-name'] ?? ''}|${local}`,
    severidade: SEV[info.severity] ?? 'info',
    titulo: info.name ?? d['template-id'],
    local,
    comprovado: false,
    correcao: info.remediation ?? null,
    explicacao: info.description ?? null,
    evidencia: { resumo: `${info.name ?? d['template-id']} em ${local}`, modelo: d['template-id'], tags: info.tags, referencia: info.reference, extraido },
  };
}

/** Roda o Nuclei se configurado. Devolve { executado, achados, erro }. */
function executar(url, { nivel, intensidade, executavel = config.scan.nuclei, timeoutMs = config.scan.nucleiTimeoutMs } = {}) {
  if (!executavel) return Promise.resolve({ executado: false, achados: [], erro: null });
  if (!fs.existsSync(executavel)) return Promise.resolve({ executado: false, achados: [], erro: `Nuclei não encontrado em ${executavel}` });
  return new Promise((resolve) => {
    const p = spawn(executavel, argumentos(url, nivel, intensidade), { stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let erro = '';
    const achados = [];
    const timer = setTimeout(() => { p.kill('SIGTERM'); erro = 'tempo máximo do Nuclei atingido'; }, timeoutMs);
    p.stdout.on('data', (c) => {
      buffer += c;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const a = converter(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        if (a) achados.push(a);
      }
    });
    p.stderr.on('data', (c) => { erro = (erro + c).slice(-2000); });
    p.on('error', (err) => { clearTimeout(timer); resolve({ executado: false, achados, erro: err.message }); });
    p.on('close', (codigo) => {
      clearTimeout(timer);
      const a = converter(buffer);
      if (a) achados.push(a);
      resolve({ executado: codigo === 0 || achados.length > 0, achados, erro: codigo === 0 ? null : erro.trim() || `código de saída ${codigo}` });
    });
  });
}

module.exports = { executar, converter, argumentos };
