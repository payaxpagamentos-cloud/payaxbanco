'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { emitirToken } = require('../auth');
const { hashSenha, verificarSenha } = require('../lib/senha');
const { ErroNegocio } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const v = require('../lib/validacao');

const publico = (u) => ({ id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, cliente_id: u.cliente_id, cliente_nome: u.cliente_nome ?? null });

/** Login e a própria conta. Não há cadastro aberto: os acessos são criados pela agência. */
module.exports = (db, autenticado) => {
  const r = Router();

  r.post('/login', (req, res) => {
    const u = db.prepare(`SELECT u.*, c.nome AS cliente_nome, c.ativo AS cliente_ativo FROM usuarios u LEFT JOIN clientes c ON c.id = u.cliente_id
      WHERE u.email = ?`).get(String(req.body?.email ?? '').trim());
    if (!u || !verificarSenha(String(req.body?.senha ?? ''), u.senha_hash)) {
      registrar(db, req, 'login_falhou', { email: String(req.body?.email ?? '').slice(0, 160) }, u?.cliente_id ?? null);
      throw new ErroNegocio('E-mail ou senha incorretos.', 401);
    }
    if (!u.ativo) throw new ErroNegocio('Usuário desativado. Fale com a agência.', 403);
    if (u.cliente_id && !u.cliente_ativo) throw new ErroNegocio('Acesso suspenso. Fale com a agência.', 403);
    db.prepare('UPDATE usuarios SET ultimo_acesso = ? WHERE id = ?').run(agora(), u.id);
    registrar(db, { usuario: u, ip: req.ip }, 'login', undefined, u.cliente_id);
    res.json({ token: emitirToken(u), usuario: publico(u) });
  });

  r.get('/me', autenticado, (req, res) => res.json({ usuario: publico(req.usuario) }));

  r.post('/senha', autenticado, (req, res) => {
    const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
    if (!verificarSenha(String(req.body?.atual ?? ''), u.senha_hash)) throw new ErroNegocio('Senha atual incorreta.', 422);
    db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(v.senha(req.body?.nova)), req.usuario.id);
    registrar(db, req, 'senha_alterada', undefined, req.usuario.cliente_id);
    res.status(204).end();
  });

  return r;
};
