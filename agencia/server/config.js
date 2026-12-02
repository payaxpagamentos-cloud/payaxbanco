'use strict';

const path = require('node:path');
const crypto = require('node:crypto');

const producao = process.env.NODE_ENV === 'production';
const secret = process.env.AGENCIA_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.AGENCIA_SECRET && process.env.NODE_ENV !== 'test') {
  console.warn('[Agência] AGENCIA_SECRET não definido: usando segredo temporário (sessões expiram ao reiniciar).');
}

// Em produção, recusa iniciar com segredos ausentes ou fracos.
if (producao) {
  const faltando = ['AGENCIA_SECRET', 'AGENCIA_ADMIN_SENHA'].filter((k) => !process.env[k]);
  if (faltando.length) throw new Error(`[Agência] Produção sem configuração obrigatória: ${faltando.join(', ')}.`);
  if (process.env.AGENCIA_SECRET.length < 32) throw new Error('[Agência] AGENCIA_SECRET deve ter pelo menos 32 caracteres.');
  if (process.env.AGENCIA_ADMIN_SENHA.length < 12) throw new Error('[Agência] AGENCIA_ADMIN_SENHA deve ter pelo menos 12 caracteres.');
  if (process.env.AGENCIA_API_KEY && process.env.AGENCIA_API_KEY.length < 24) throw new Error('[Agência] AGENCIA_API_KEY deve ter pelo menos 24 caracteres.');
}

// Endereço em que o portal é publicado: '' (raiz do domínio) ou um caminho, como '/agencia'.
const basePath = String(process.env.AGENCIA_BASE_PATH || '').replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

module.exports = {
  producao,
  basePath,
  port: Number(process.env.PORT) || 3500,
  dbFile: process.env.AGENCIA_DB || path.join(__dirname, '..', 'data', 'agencia.db'),
  secret,
  tokenTtlSeconds: 12 * 60 * 60,
  trustProxy: process.env.AGENCIA_TRUST_PROXY ?? 'loopback',
  limiteLoginPorMinuto: Number(process.env.AGENCIA_LIMITE_LOGIN) || 10,
  apiKey: process.env.AGENCIA_API_KEY || null,
  // Pasta das entregas dos agentes (Sala de Operação). Vazio ou inexistente = sala sem leitura de arquivos.
  entregasDir: process.env.AGENCIA_ENTREGAS_DIR ?? path.join(__dirname, '..', '..', 'entregas'),
  // Comando que inicia um expediente dos robôs (ex.: /root/robos/expediente.sh). Com ele, o trabalho começa assim que
  // chega um pedido ou um pedido de ajustes, sem esperar o horário do automático. Vazio = desligado.
  expedienteCmd: process.env.AGENCIA_EXPEDIENTE || '',
  fuso: process.env.AGENCIA_FUSO || 'America/Sao_Paulo',
  admin: {
    nome: process.env.AGENCIA_ADMIN_NOME || 'Administração',
    email: process.env.AGENCIA_ADMIN_EMAIL || 'admin@agencia.com.br',
    senha: process.env.AGENCIA_ADMIN_SENHA || 'admin123',
  },
  pix: {
    chave: process.env.AGENCIA_PIX_CHAVE || '',
    recebedor: process.env.AGENCIA_PIX_RECEBEDOR || '',
    cidade: process.env.AGENCIA_PIX_CIDADE || '',
  },
};
