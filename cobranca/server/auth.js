'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { ErroNegocio } = require('./lib/erros');
const { modulosDe } = require('./db');

const assinar = (dados) => crypto.createHmac('sha256', config.secret).update(dados).digest('base64url');

function emitirToken(usuario) {
  const payload = Buffer.from(JSON.stringify({ sub: usuario.id, aud: 'cobranca', exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

function lerToken(token) {
  const [payload, assinatura] = String(token ?? '').split('.');
  if (!payload || !assinatura) return null;
  const a = Buffer.from(assinar(payload));
  const b = Buffer.from(assinatura);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return d.aud === 'cobranca' && d.exp > Date.now() / 1000 ? d : null;
  } catch {
    return null;
  }
}

const PLATAFORMA = ['master', 'suporte'];
const GESTAO = ['master', 'suporte', 'gestor'];
const SUPERVISAO = [...GESTAO, 'supervisor'];

function autenticar(db) {
  const buscar = db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.empresa_id, u.ativo, e.nome AS empresa_nome, e.status AS empresa_status
    FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id WHERE u.id = ?`);
  return (req, _res, next) => {
    const c = req.get('authorization') || '';
    const d = lerToken(c.startsWith('Bearer ') ? c.slice(7) : null);
    if (!d) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const u = buscar.get(d.sub);
    if (!u || !u.ativo) return next(new ErroNegocio('Usuário inativo.', 401));
    if (u.empresa_id && u.empresa_status !== 'ativa') return next(new ErroNegocio('Empresa bloqueada. Fale com o suporte da plataforma.', 401));
    req.usuario = u;
    next();
  };
}

const permitir = (...perfis) => (req, _res, next) =>
  perfis.includes(req.usuario?.perfil) ? next() : next(new ErroNegocio('Seu perfil não tem permissão para esta operação.', 403));

/** /empresas/:eid: a equipe da plataforma entra em qualquer empresa; os demais, só na própria. */
function acessoEmpresa(db) {
  const buscar = db.prepare("SELECT * FROM empresas WHERE id = ? AND status <> 'excluida'");
  return (req, _res, next) => {
    const u = req.usuario;
    const eid = Number(req.params.eid);
    if (!PLATAFORMA.includes(u.perfil) && u.empresa_id !== eid) return next(new ErroNegocio('Empresa não encontrada.', 404));
    const empresa = Number.isInteger(eid) ? buscar.get(eid) : null;
    if (!empresa) return next(new ErroNegocio('Empresa não encontrada.', 404));
    req.empresa = empresa;
    req.modulos = modulosDe(empresa);
    next();
  };
}

/** Exige um módulo contratado (e, opcionalmente, uma modalidade). */
const modulo = (nome) => (req, _res, next) => (req.modulos?.[nome] ? next() : next(new ErroNegocio('Módulo não contratado. Fale com a equipe do Manager Cob para ativar.', 403)));
const modalidade = (...m) => (req, _res, next) => (m.includes(req.empresa?.modalidade) ? next() : next(new ErroNegocio('Função não disponível na modalidade desta empresa.', 403)));

module.exports = { emitirToken, lerToken, autenticar, permitir, acessoEmpresa, modulo, modalidade, PLATAFORMA, GESTAO, SUPERVISAO };
