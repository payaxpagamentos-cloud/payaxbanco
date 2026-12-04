'use strict';

const crypto = require('node:crypto');

/*
 * Padrões de credenciais no código que o navegador baixa. Cada achado guarda só a versão mascarada e o SHA-256 do valor:
 * o segredo inteiro nunca é gravado no banco nem enviado para a IA.
 * publica: chave feita para ficar no navegador (não é falha por si só, mas habilita outras verificações).
 */
const PADROES = [
  { tipo: 'openai', nome: 'Chave da OpenAI', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}\b|\bsk-proj-[A-Za-z0-9_-]{40,}\b/g, severidade: 'critica' },
  { tipo: 'anthropic', nome: 'Chave da Anthropic (Claude)', re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{60,}\b/g, severidade: 'critica' },
  { tipo: 'stripe_secreta', nome: 'Chave secreta do Stripe', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g, severidade: 'critica' },
  { tipo: 'stripe_teste', nome: 'Chave secreta de teste do Stripe', re: /\b(?:sk|rk)_test_[A-Za-z0-9]{20,}\b/g, severidade: 'media' },
  { tipo: 'aws', nome: 'Chave de acesso da AWS', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, severidade: 'critica' },
  { tipo: 'github', nome: 'Token do GitHub', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/g, severidade: 'critica' },
  { tipo: 'slack', nome: 'Token do Slack', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, severidade: 'alta' },
  { tipo: 'sendgrid', nome: 'Chave do SendGrid', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g, severidade: 'critica' },
  { tipo: 'resend', nome: 'Chave do Resend', re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/g, severidade: 'alta' },
  { tipo: 'mercadopago', nome: 'Token do Mercado Pago', re: /\bAPP_USR-\d{6,}-\d{6}-[a-f0-9]{32}-\d{6,}\b/g, severidade: 'critica' },
  { tipo: 'asaas', nome: 'Chave do Asaas', re: /\$aact_[A-Za-z0-9_$-]{40,}/g, severidade: 'critica' },
  { tipo: 'chave_privada', nome: 'Chave privada', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g, severidade: 'critica' },
  { tipo: 'google', nome: 'Chave de API do Google/Firebase', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, severidade: 'info', publica: true },
  { tipo: 'jwt', nome: 'Token JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, severidade: 'info', publica: true },
  { tipo: 'conexao_banco', nome: 'Endereço de banco com senha', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:"'@/]+:[^\s"'@]{3,}@[^\s"'/]+/g, severidade: 'critica' },
];

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

/** Mostra só o começo e o fim do segredo. */
function mascarar(v) {
  const t = String(v);
  if (t.length <= 12) return `${t.slice(0, 2)}…${t.slice(-2)}`;
  return `${t.slice(0, 6)}…${t.slice(-4)} (${t.length} caracteres)`;
}

/** Lê o payload de um JWT (sem validar assinatura). */
function lerJwt(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}

/** Encontra credenciais num texto. Devolve [{ tipo, nome, severidade, publica, valor, mascarado, sha256, linha }]. */
function procurar(texto) {
  const achados = [];
  const vistos = new Set();
  for (const p of PADROES) {
    for (const m of texto.matchAll(p.re)) {
      const valor = m[0];
      if (vistos.has(valor)) continue;
      vistos.add(valor);
      const item = { tipo: p.tipo, nome: p.nome, severidade: p.severidade, publica: Boolean(p.publica), valor, mascarado: mascarar(valor), sha256: sha256(valor),
        linha: texto.slice(0, m.index).split('\n').length };
      if (p.tipo === 'jwt') {
        const dados = lerJwt(valor);
        item.jwt = dados ? { iss: dados.iss, role: dados.role, ref: dados.ref } : null;
        if (dados?.role === 'service_role') { item.tipo = 'supabase_service_role'; item.nome = 'Chave service_role do Supabase'; item.severidade = 'critica'; item.publica = false; }
        else if (dados?.role === 'anon' && (dados.iss === 'supabase' || dados.ref)) { item.tipo = 'supabase_anon'; item.nome = 'Chave anon do Supabase'; }
      }
      achados.push(item);
    }
  }
  return achados;
}

/** URLs de projetos Supabase e configurações do Firebase no texto. */
function servicosBaas(texto) {
  const supabase = [...new Set([...texto.matchAll(/https:\/\/([a-z0-9]{20})\.supabase\.co/g)].map((m) => m[0]))];
  const firebase = [...new Set([...texto.matchAll(/https:\/\/[a-z0-9-]+(?:-default-rtdb)?\.(?:firebaseio\.com|[a-z0-9-]+\.firebasedatabase\.app)/g)].map((m) => m[0]))];
  return { supabase, firebase };
}

module.exports = { procurar, mascarar, servicosBaas, lerJwt, sha256 };
