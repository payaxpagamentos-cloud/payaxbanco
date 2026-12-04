'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
const teste = process.env.NODE_ENV === 'test';
const env = (k, padrao) => process.env[`SECURITY_${k}`] ?? padrao;

const secret = env('SECRET') || crypto.randomBytes(32).toString('hex');
if (!env('SECRET') && !teste) {
  console.warn('[Security] SECURITY_SECRET não definido: usando segredo temporário (sessões expiram ao reiniciar).');
}

// Em produção, recusa iniciar com segredos ausentes ou fracos.
if (producao) {
  const faltando = ['SECURITY_SECRET', 'SECURITY_ADMIN_SENHA', 'SECURITY_CHAVE_CREDENCIAIS'].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[Security] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (env('SECRET').length < 32) throw new Error('[Security] SECURITY_SECRET deve ter pelo menos 32 caracteres.');
  if (env('ADMIN_SENHA').length < 12) throw new Error('[Security] SECURITY_ADMIN_SENHA deve ter pelo menos 12 caracteres.');
  if (!/^[0-9a-f]{64}$/i.test(env('CHAVE_CREDENCIAIS'))) throw new Error('[Security] SECURITY_CHAVE_CREDENCIAIS deve ter 64 caracteres hexadecimais (32 bytes).');
}

// Cifra o token do Cloudflare e outras credenciais guardadas no banco (AES-256-GCM). Fora de produção, deriva do segredo.
const chaveCredenciais = env('CHAVE_CREDENCIAIS')
  ? Buffer.from(env('CHAVE_CREDENCIAIS'), 'hex')
  : crypto.createHash('sha256').update(`credenciais:${secret}`).digest();

const basePath = String(env('BASE_PATH', '')).replace(/\/+$/, '').replace(/^(?=[^/])/, '/');
const dados = env('DADOS') || path.join(__dirname, '..', 'data');
const num = (k, padrao) => (Number.isFinite(Number(env(k))) && env(k) !== '' && env(k) !== undefined ? Number(env(k)) : padrao);

module.exports = {
  producao,
  teste,
  basePath,
  port: Number(process.env.PORT) || 3600,
  dbFile: env('DB') || path.join(dados, 'security.db'),
  secret,
  chaveCredenciais,
  tokenTtlSeconds: 12 * 60 * 60,
  trustProxy: env('TRUST_PROXY', 'loopback'),
  limiteLoginPorMinuto: num('LIMITE_LOGIN', 10),
  fusoPadrao: env('FUSO', 'America/Sao_Paulo'),
  admin: {
    organizacao: env('ORGANIZACAO', 'Manager Security'),
    nome: env('ADMIN_NOME', 'Administrador'),
    email: env('ADMIN_EMAIL', 'admin@managersecurity.local'),
    senha: env('ADMIN_SENHA', 'admin12345'),
  },
  verificacao: {
    // Nome do registro TXT e do arquivo usados para provar que o domínio é do cliente.
    prefixoTxt: '_manager-security',
    arquivo: '/.well-known/manager-security.txt',
    // Depois deste prazo a verificação precisa ser refeita antes de um novo scan.
    validadeDias: num('VERIFICACAO_DIAS', 90),
  },
  scan: {
    // Permite alvos em endereços internos (127.0.0.1, 10.x, 192.168.x). Desligado: só alvos públicos (proteção contra SSRF).
    redeInterna: env('ALVO_REDE_INTERNA') === '1',
    // Scans simultâneos no servidor e por organização (a fila controla a carga).
    simultaneos: num('SCANS_SIMULTANEOS', 2),
    porOrganizacao: num('SCANS_POR_ORGANIZACAO', 1),
    timeoutMs: num('SCAN_TIMEOUT_MS', 10_000),
    maxBytes: num('SCAN_MAX_BYTES', 3 * 1024 * 1024),
    maxScripts: num('SCAN_MAX_SCRIPTS', 25),
    intervaloMs: num('SCAN_INTERVALO_MS', 150),
    agente: 'ManagerSecurity/1.0 (+scan autorizado pelo dono do dominio)',
    // Nuclei (opcional): caminho do executável. Sem ele, o motor usa só as verificações próprias.
    nuclei: env('NUCLEI', ''),
    nucleiTimeoutMs: num('NUCLEI_TIMEOUT_MS', 15 * 60_000),
    // Resiliência a DoS (sem atacar): sonda leve de limite de requisições, só em teste ativo (logo, dentro da janela).
    // dosProbeReqs: poucas requisições identificadas e espaçadas, só para confirmar se existe limite (nunca uma carga).
    dosProbe: env('DOS_PROBE', '1') !== '0',
    dosProbeReqs: Math.min(30, num('DOS_PROBE_REQS', 12)),
    dosLentoMs: num('DOS_LENTO_MS', 2500),
    filaAutomatica: env('FILA', '1') !== '0' && !teste,
  },
  ia: {
    // Chave da API da Anthropic (Claude). Sem ela, o relatório usa as explicações e correções do catálogo próprio.
    chave: process.env.ANTHROPIC_API_KEY || '',
    modelo: env('IA_MODELO', 'claude-opus-5-5'),
    esforco: env('IA_ESFORCO', 'medium'),
  },
  cloudflare: {
    api: env('CLOUDFLARE_API', 'https://api.cloudflare.com/client/v4'),
    hostnamesGratis: 100,
    precoHostnameUsd: 0.10,
  },
  // Endereço em que o Caddy alcança este painel (para a consulta do on_demand_tls). Ex.: http://127.0.0.1:3600/security
  urlInterna: env('URL_INTERNA', `http://127.0.0.1:${Number(process.env.PORT) || 3600}${basePath}`),
  timeoutIntegracaoMs: num('INTEGRACAO_TIMEOUT_MS', 15_000),
};
