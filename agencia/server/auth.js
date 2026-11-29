'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { ErroNegocio } = require('./lib/erros');

const assinar = (dados) => crypto.createHmac('sha256', config.secret).update(dados).digest('base64url');

/** Token assinado (HMAC) com o id do usuário e a validade. Perfil, cliente e situação são sempre lidos do banco. */
function emitirToken(usuario) {
  const payload = Buffer.from(JSON.stringify({ sub: usuario.id, aud: 'agencia', exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

function lerToken(token) {
  const [payload, assinatura] = String(token ?? '').split('.');
  if (!payload || !assinatura) return null;
  const esperado = Buffer.from(assinar(payload));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return dados.aud === 'agencia' && dados.exp > Date.now() / 1000 ? dados : null;
  } catch {
    return null;
  }
}

const AGENCIA = ['admin', 'equipe'];

function autenticar(db) {
  const buscar = db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.cliente_id, u.ativo, c.nome AS cliente_nome, c.ativo AS cliente_ativo
    FROM usuarios u LEFT JOIN clientes c ON c.id = u.cliente_id WHERE u.id = ?`);
  return (req, _res, next) => {
    const c = req.get('authorization') || '';
    const dados = lerToken(c.startsWith('Bearer ') ? c.slice(7) : null);
    if (!dados) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const usuario = buscar.get(dados.sub);
    if (!usuario || !usuario.ativo) return next(new ErroNegocio('Usuário inativo.', 401));
    if (usuario.cliente_id && !usuario.cliente_ativo) return next(new ErroNegocio('Acesso suspenso. Fale com a agência.', 401));
    req.usuario = usuario;
    next();
  };
}

/** Restringe a rota aos perfis informados. */
const permitir = (...perfis) => (req, _res, next) =>
  perfis.includes(req.usuario?.perfil) ? next() : next(new ErroNegocio('Seu perfil não tem permissão para esta operação.', 403));

/** /clientes/:cid — a agência entra em qualquer cliente; o usuário do cliente, só no próprio. */
function acessoCliente(db) {
  const buscar = db.prepare('SELECT * FROM clientes WHERE id = ?');
  return (req, _res, next) => {
    const u = req.usuario;
    const cid = Number(req.params.cid);
    if (!AGENCIA.includes(u.perfil) && u.cliente_id !== cid) return next(new ErroNegocio('Cliente não encontrado.', 404));
    const cliente = Number.isInteger(cid) ? buscar.get(cid) : null;
    if (!cliente) return next(new ErroNegocio('Cliente não encontrado.', 404));
    req.cliente = cliente;
    next();
  };
}

module.exports = { emitirToken, lerToken, autenticar, permitir, acessoCliente, AGENCIA };
