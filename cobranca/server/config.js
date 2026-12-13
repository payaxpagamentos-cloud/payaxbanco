'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
const secret = process.env.COB_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.COB_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('[Manager Cob] COB_SECRET não definido: usando segredo temporário (sessões expiram ao reiniciar).');
}
if (producao) {
  const faltando = ['COB_SECRET', 'COB_ADMIN_SENHA'].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[Manager Cob] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (process.env.COB_SECRET.length < 32) throw new Error('[Manager Cob] COB_SECRET deve ter pelo menos 32 caracteres.');
  if (process.env.COB_ADMIN_SENHA.length < 12) throw new Error('[Manager Cob] COB_ADMIN_SENHA deve ter pelo menos 12 caracteres.');
}

const basePath = String(process.env.COB_BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

module.exports = {
  producao,
  basePath,
  port: Number(process.env.PORT) || 3400,
  dbFile: process.env.COB_DB || path.join(__dirname, '..', 'data', 'cobranca.db'),
  secret,
  tokenTtlSeconds: 12 * 60 * 60,
  trustProxy: process.env.COB_TRUST_PROXY ?? 'loopback',
  limiteLoginPorMinuto: Number(process.env.COB_LIMITE_LOGIN) || 10,
  fuso: process.env.COB_FUSO || 'America/Sao_Paulo',
  // Endereço público, usado nos links de autonegociação enviados ao cliente (ex.: https://cobranca.seudominio.com.br).
  urlPublica: String(process.env.COB_URL_PUBLICA || '').replace(/\/+$/, ''),
  // Motor da régua (minutos entre execuções) e fila de envio (segundos).
  motorMinutos: Number(process.env.COB_MOTOR_MINUTOS) || 10,
  filaSegundos: Number(process.env.COB_FILA_SEGUNDOS) || 15,
  admin: {
    nome: process.env.COB_ADMIN_NOME || 'Master',
    email: process.env.COB_ADMIN_EMAIL || 'master@managercob.com.br',
    senha: process.env.COB_ADMIN_SENHA || 'master123',
  },
};
