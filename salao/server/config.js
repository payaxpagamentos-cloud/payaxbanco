'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
const secret = process.env.SALAO_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SALAO_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('[Salão] SALAO_SECRET não definido: usando segredo temporário (sessões expiram ao reiniciar).');
}

// Em produção, recusa iniciar com segredos ausentes ou fracos.
if (producao) {
  const faltando = ['SALAO_SECRET', 'SALAO_ADMIN_SENHA'].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[Salão] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (process.env.SALAO_SECRET.length < 32) throw new Error('[Salão] SALAO_SECRET deve ter pelo menos 32 caracteres.');
  if (process.env.SALAO_ADMIN_SENHA.length < 12) throw new Error('[Salão] SALAO_ADMIN_SENHA deve ter pelo menos 12 caracteres.');
}

// Endereço em que o sistema é publicado: '' (raiz do domínio) ou um caminho, como '/salao'.
const basePath = String(process.env.SALAO_BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

module.exports = {
  producao,
  basePath,
  port: Number(process.env.PORT) || 3400,
  dbFile: process.env.SALAO_DB || path.join(__dirname, '..', 'data', 'salao.db'),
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
