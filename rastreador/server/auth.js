'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

const crypto = require('node:crypto');
const config = require('./config');
const { ErroNegocio } = require('./lib/erros');

const assinar = (dados) => crypto.createHmac('sha256', config.secret).update(dados).digest('base64url');

/**
 * Marca da senha dentro do token: trocar a senha muda a marca e derruba as sessões abertas com a senha antiga
 * (quem roubou um token perde o acesso na hora em que o dono troca a senha).
 */
const marcaSenha = (hash) => crypto.createHash('sha256').update(String(hash ?? '')).digest('base64url').slice(0, 12);
/** Token antigo (sem a marca) vale até vencer; com a marca, só enquanto a senha for a mesma. */
const senhaConfere = (dados, hash) => dados.k === undefined || dados.k === marcaSenha(hash);

/** Token assinado (HMAC) com o id do usuário e a validade. Perfil, empresa e situação são sempre lidos do banco. */
function emitirToken(usuario) {
  const payload = Buffer.from(JSON.stringify({ sub: usuario.id, aud: 'rastreador', k: marcaSenha(usuario.senha_hash), exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

/** Token do app do motorista: outro público ("rastreador-motorista"), com o id do motorista. */
function emitirTokenMotorista(motorista) {
  const payload = Buffer.from(JSON.stringify({ sub: motorista.id, aud: 'rastreador-motorista', k: marcaSenha(motorista.senha_hash), exp: Math.floor(Date.now() / 1000) + 30 * 86_400 })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

function lerToken(token, aud = 'rastreador') {
  const [payload, assinatura] = String(token ?? '').split('.');
  if (!payload || !assinatura) return null;
  const esperado = Buffer.from(assinar(payload));
  const recebido = Buffer.from(assinatura);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return dados.aud === aud && dados.exp > Date.now() / 1000 ? dados : null;
  } catch {
    return null;
  }
}

const PLATAFORMA = ['master', 'suporte'];

function autenticar(db) {
  const buscar = db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.empresa_id, u.ativo, u.acesso, u.senha_hash, e.nome AS empresa_nome, e.status AS empresa_status
    FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id WHERE u.id = ?`);
  return (req, _res, next) => {
    const c = req.get('authorization') || '';
    const dados = lerToken(c.startsWith('Bearer ') ? c.slice(7) : null);
    if (!dados) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const { senha_hash: hash, ...usuario } = buscar.get(dados.sub) ?? {};
    if (!usuario.id || !usuario.ativo) return next(new ErroNegocio('Usuário inativo.', 401));
    if (!senhaConfere(dados, hash)) return next(new ErroNegocio('A senha foi alterada. Entre de novo.', 401));
    if (usuario.empresa_id && usuario.empresa_status !== 'ativa') return next(new ErroNegocio('Empresa bloqueada. Fale com o suporte.', 401));
    req.usuario = usuario;
    next();
  };
}

/** App do motorista: o motorista ativo, de empresa ativa, com o app liberado (senha cadastrada). */
function autenticarMotorista(db) {
  const buscar = db.prepare(`SELECT m.*, e.nome AS empresa_nome, e.status AS empresa_status FROM motoristas m JOIN empresas e ON e.id = m.empresa_id WHERE m.id = ?`);
  return (req, _res, next) => {
    const c = req.get('authorization') || '';
    const dados = lerToken(c.startsWith('Bearer ') ? c.slice(7) : null, 'rastreador-motorista');
    if (!dados) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const m = buscar.get(dados.sub);
    if (!m || !m.ativo || !m.senha_hash || m.empresa_status !== 'ativa' || !senhaConfere(dados, m.senha_hash)) return next(new ErroNegocio('Acesso do motorista desativado.', 401));
    req.motorista = m;
    next();
  };
}

/** Token do app do cliente (usuário final): público "rastreador-usuario", 30 dias, com o id do usuário final. */
function emitirTokenUsuarioFinal(uf) {
  const payload = Buffer.from(JSON.stringify({ sub: uf.id, aud: 'rastreador-usuario', k: marcaSenha(uf.senha_hash), exp: Math.floor(Date.now() / 1000) + 30 * 86_400 })).toString('base64url');
  return `${payload}.${assinar(payload)}`;
}

/** App do cliente: o usuário final ativo, de empresa ativa, com senha cadastrada. */
function autenticarUsuarioFinal(db) {
  const buscar = db.prepare('SELECT uf.*, e.nome AS empresa_nome, e.status AS empresa_status FROM usuarios_finais uf JOIN empresas e ON e.id = uf.empresa_id WHERE uf.id = ?');
  return (req, _res, next) => {
    const c = req.get('authorization') || '';
    const dados = lerToken(c.startsWith('Bearer ') ? c.slice(7) : null, 'rastreador-usuario');
    if (!dados) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    const uf = buscar.get(dados.sub);
    if (!uf || !uf.ativo || !uf.senha_hash || uf.empresa_status !== 'ativa' || !senhaConfere(dados, uf.senha_hash)) return next(new ErroNegocio('Acesso do cliente desativado.', 401));
    req.usuarioFinal = uf;
    next();
  };
}

/** Restringe a rota aos perfis informados. */
const permitir = (...perfis) => (req, _res, next) =>
  perfis.includes(req.usuario?.perfil) ? next() : next(new ErroNegocio('Seu perfil não tem permissão para esta operação.', 403));

/**
 * Acesso ao painel de uma empresa (/empresas/:eid): a equipe da plataforma entra em qualquer empresa não excluída;
 * cliente e operador, só na própria. O operador consulta, trata os alertas e pergunta ao assistente, sem alterar cadastros nem enviar comandos.
 */
/** O que a empresa sem rastreamento usa fora do módulo (nada de mapa, posições, alertas, cercas, comandos ou roubo). */
const SEM_RASTREAMENTO = /^\/($|veiculos\/?$|veiculos\/\d+\/?$|veiculos\/\d+\/(qr|hodometro|anexos)\/?$|anexos\/\d+\/?$|motoristas(\/|$)|contratos(\/|$)|checklists(\/|$)|avarias(\/|$)|abastecimentos(\/|$)|fotos(\/|$)|multas(\/|$)|configuracoes\/?$|usuarios(\/|$)|contatos(\/|$)|notificacoes(\/|$))/;

function acessoEmpresa(db) {
  const buscar = db.prepare("SELECT * FROM empresas WHERE id = ? AND status <> 'excluida'");
  return (req, _res, next) => {
    const u = req.usuario;
    // Só o número puro ("1.0" ou "0x1" abririam a mesma empresa por um endereço que os limites de tentativas não reconhecem).
    const eid = /^\d+$/.test(String(req.params.eid)) ? Number(req.params.eid) : NaN;
    if (!PLATAFORMA.includes(u.perfil) && u.empresa_id !== eid) return next(new ErroNegocio('Empresa não encontrada.', 404));
    const empresa = Number.isInteger(eid) ? buscar.get(eid) : null;
    if (!empresa) return next(new ErroNegocio('Empresa não encontrada.', 404));
    // Operador: só consulta, trata alertas, usa o assistente e contrata os seguros que o administrador liberou para ele.
    if (u.perfil === 'operador' && req.method !== 'GET' && !/^\/(alertas|assistente|seguros\/contratar)(\/|$)/.test(req.path)) {
      return next(new ErroNegocio('O operador só consulta e trata alertas.', 403));
    }
    const noModulo = /\/gestao$/.test(req.baseUrl);
    // Acesso "Somente Gestão de Frota": nada do rastreamento. Só o módulo (quando contratado), as multas (que fazem parte dele)
    // e o nome da empresa.
    if (u.acesso === 'frota' && !PLATAFORMA.includes(u.perfil)) {
      if (!empresa.gestao_frota) return next(new ErroNegocio('A Gestão de Frota não está contratada para esta empresa. Fale com o suporte.', 403));
      if (!noModulo && !(req.method === 'GET' && req.path === '/') && !/^\/(multas(\/|$)|anexos\/\d+\/?$)/.test(req.path)) return next(new ErroNegocio('Seu acesso é somente à Gestão de Frota.', 403));
    }
    // Empresa que contratou só a Gestão de Frota (sem rastreamento): fora do módulo, só os cadastros que ele usa
    // (veículos, motoristas, o que vem do app do motorista), as multas, os usuários e as configurações.
    if (!empresa.rastreamento && !noModulo && !PLATAFORMA.includes(u.perfil) && !SEM_RASTREAMENTO.test(req.path)) {
      return next(new ErroNegocio('Esta função é do rastreamento, que não está contratado para esta empresa.', 403));
    }
    req.empresa = empresa;
    next();
  };
}

module.exports = { emitirToken, emitirTokenMotorista, emitirTokenUsuarioFinal, lerToken, autenticar, autenticarMotorista, autenticarUsuarioFinal, permitir, acessoEmpresa, PLATAFORMA };
