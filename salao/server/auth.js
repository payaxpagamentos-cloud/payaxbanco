'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { ErroNegocio } = require('./lib/erros');

const assinar = (dados) => crypto.createHmac('sha256', config.secret).update(dados).digest('base64url');

/**
 * Token assinado (HMAC) com o id do usuário e a validade. O perfil é sempre lido do banco.
 * extra.t = salão (multi-clientes): o token só vale nele. extra.sup = acesso de suporte aberto pelo master.
 * aud: 'salao' (usuários dos salões) ou 'master' (painel master).
 */
function emitirToken(usuario, extra = {}, aud = 'salao') {
  const payload = Buffer.from(JSON.stringify({ sub: usuario.id, aud, ...extra, exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

/** Lê o token (de qualquer audiência); quem usa confere a audiência. */
function lerTokenBruto(token) {
  const [payload, assinatura] = String(token ?? '').split('.');
  if (!payload || !assinatura) return null;
  const esperado = Buffer.from(assinar(payload));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return dados.exp > Date.now() / 1000 ? dados : null;
  } catch {
    return null;
  }
}

const tokenDaRequisicao = (req) => { const c = req.get('authorization') || ''; return c.startsWith('Bearer ') ? c.slice(7) : null; };

function lerToken(token) {
  const [payload, assinatura] = String(token ?? '').split('.');
  if (!payload || !assinatura) return null;
  const esperado = Buffer.from(assinar(payload));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return dados.aud === 'salao' && dados.exp > Date.now() / 1000 ? dados : null;
  } catch {
    return null;
  }
}

function autenticar(db) {
  const buscar = db.prepare('SELECT id, nome, email, perfil, profissional_id, ativo FROM usuarios WHERE id = ?');
  const salao = db.contexto?.salao.slug ?? null;
  return (req, _res, next) => {
    const dados = lerToken(tokenDaRequisicao(req));
    // Token de outro salão (ou de um salão no modo de um salão só) não vale aqui.
    if (!dados || (dados.t ?? null) !== salao) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const usuario = buscar.get(dados.sub);
    if (!usuario || !usuario.ativo) return next(new ErroNegocio('Usuário inativo.', 401));
    req.usuario = usuario;
    req.suporte = dados.sup ?? null;
    next();
  };
}

/** Restringe a rota aos perfis informados. */
const permitir = (...perfis) => (req, _res, next) =>
  perfis.includes(req.usuario?.perfil) ? next() : next(new ErroNegocio('Seu perfil não tem permissão para esta operação.', 403));

module.exports = { emitirToken, lerToken, lerTokenBruto, tokenDaRequisicao, autenticar, permitir };
