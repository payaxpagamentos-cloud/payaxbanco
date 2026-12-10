'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
// Multi-clientes (padrão): um painel master com vários salões, cada um com o próprio banco. SALAO_MULTI=0 = um salão só.
const multi = process.env.SALAO_MULTI !== '0';
const secret = process.env.SALAO_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SALAO_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('[Salão] SALAO_SECRET não definido: usando segredo temporário (sessões expiram ao reiniciar).');
}

// Em produção, recusa iniciar com segredos ausentes ou fracos.
if (producao) {
  const senha = multi ? 'SALAO_MASTER_SENHA' : 'SALAO_ADMIN_SENHA';
  const faltando = ['SALAO_SECRET', senha].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[Salão] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (process.env.SALAO_SECRET.length < 32) throw new Error('[Salão] SALAO_SECRET deve ter pelo menos 32 caracteres.');
  if (process.env[senha].length < 12) throw new Error(`[Salão] ${senha} deve ter pelo menos 12 caracteres.`);
}

// Endereço em que o sistema é publicado: '' (raiz do domínio) ou um caminho, como '/salao'.
const basePath = String(process.env.SALAO_BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

const dados = process.env.SALAO_DADOS || path.join(__dirname, '..', 'data');

module.exports = {
  producao,
  multi,
  // Multi-clientes: banco master e uma pasta com um banco por salão.
  dados,
  masterDb: process.env.SALAO_MASTER_DB || path.join(dados, 'master.db'),
  saloesDir: process.env.SALAO_SALOES_DIR || path.join(dados, 'saloes'),
  master: {
    nome: process.env.SALAO_MASTER_NOME || 'Master Ficou Marcado',
    email: process.env.SALAO_MASTER_EMAIL || 'master@ficoumarcado.com.br',
    senha: process.env.SALAO_MASTER_SENHA || 'master123',
  },
  basePath,
  port: Number(process.env.PORT) || 3400,
  dbFile: process.env.SALAO_DB || path.join(dados, 'salao.db'),
  secret,
  tokenTtlSeconds: 12 * 60 * 60,
  trustProxy: process.env.SALAO_TRUST_PROXY ?? 'loopback',
  limiteLoginPorMinuto: Number(process.env.SALAO_LIMITE_LOGIN) || 10,
  // Fuso do salão: "agora", "hoje" e os lembretes seguem este fuso.
  fuso: process.env.SALAO_FUSO || 'America/Sao_Paulo',
  // Contato do suporte mostrado em "Precisa de ajuda?" no login (ex.: WhatsApp ou e-mail).
  suporte: process.env.SALAO_SUPORTE || '',
  // Evolution API: valores iniciais. Depois de instalado, tudo se ajusta pelo menu WhatsApp.
  evolution: {
    url: process.env.EVOLUTION_URL || '',
    apikey: process.env.EVOLUTION_APIKEY || '',
    instancia: process.env.EVOLUTION_INSTANCIA || 'salao',
    timeoutMs: Number(process.env.EVOLUTION_TIMEOUT_MS) || 15000,
  },
  admin: {
    nome: process.env.SALAO_ADMIN_NOME || 'Administrador',
    email: process.env.SALAO_ADMIN_EMAIL || 'admin@salao.com.br',
    senha: process.env.SALAO_ADMIN_SENHA || 'admin123',
  },
};
