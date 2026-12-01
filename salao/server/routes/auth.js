'use strict';

const express = require('express');
const { emitirToken } = require('../auth');
const { verificarSenha, hashSenha } = require('../lib/senha');
const { ErroNegocio } = require('../lib/erros');

module.exports = (db, autenticado) => {
  const r = express.Router();

  r.post('/login', (req, res) => {
    const email = String(req.body?.email ?? '').trim();
    const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(email);
    if (!u || !verificarSenha(req.body?.senha ?? '', u.senha_hash)) throw new ErroNegocio('E-mail ou senha incorretos.', 401);
    if (!u.ativo) throw new ErroNegocio('Usuário desativado. Fale com o administrador.', 401);
    db.prepare('UPDATE usuarios SET ultimo_acesso = ? WHERE id = ?').run(new Date().toISOString(), u.id);
    res.json({ token: emitirToken(u, db.contexto ? { t: db.contexto.salao.slug } : {}), usuario: { id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, profissional_id: u.profissional_id } });
  });

  r.get('/eu', autenticado, (req, res) => res.json({
    ...req.usuario, suporte: req.suporte, salao: db.contexto ? { id: db.contexto.salao.id, nome: db.contexto.salao.nome } : null,
    // Multi-clientes: aviso da mensalidade do Ficou Marcado, só para o administrador do salão.
    aviso_cobranca: req.usuario.perfil === 'admin' && db.contexto?.cobranca ? db.contexto.cobranca() : null,
  }));

  r.post('/senha', autenticado, (req, res) => {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.usuario.id);
    if (!verificarSenha(req.body?.atual ?? '', u.senha_hash)) throw new ErroNegocio('Senha atual incorreta.');
    const nova = String(req.body?.nova ?? '');
    if (nova.length < 8) throw new ErroNegocio('A nova senha deve ter pelo menos 8 caracteres.');
    db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(nova), u.id);
    res.json({ ok: true });
  });
  return r;
};
