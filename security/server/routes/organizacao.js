'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { hashSenha } = require('../lib/senha');
const { ErroNegocio } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { PERFIS } = require('../lib/permissoes');
const { listaPaginada } = require('../lib/http');
const v = require('../lib/validacao');

const FUSOS = ['America/Sao_Paulo', 'America/Manaus', 'America/Cuiaba', 'America/Rio_Branco', 'America/Noronha', 'America/Belem', 'America/Fortaleza',
  'America/Recife', 'America/Bahia', 'America/Porto_Velho', 'America/Boa_Vista', 'America/Campo_Grande'];

/** Dados da organização, usuários e histórico de auditoria. */
module.exports = (db) => {
  const r = Router();

  r.get('/', (req, res) => {
    res.json({ ...db.prepare('SELECT * FROM organizacoes WHERE id = ?').get(req.org), perfis: PERFIS, fusos: FUSOS });
  });

  r.patch('/', exigir('usuarios.gerenciar'), (req, res) => {
    const antes = db.prepare('SELECT * FROM organizacoes WHERE id = ?').get(req.org);
    const b = req.body ?? {};
    const d = {
      nome: b.nome !== undefined ? v.texto(b.nome, 'o nome', 120) : antes.nome,
      fuso: b.fuso !== undefined ? v.opcao(b.fuso, 'o fuso', FUSOS) : antes.fuso,
      scans_mes: b.scans_mes !== undefined ? v.inteiro(b.scans_mes, 'o limite de scans por mês', { max: 100000 }) : antes.scans_mes,
    };
    db.prepare('UPDATE organizacoes SET nome = ?, fuso = ?, scans_mes = ? WHERE id = ?').run(d.nome, d.fuso, d.scans_mes, req.org);
    registrar(db, req, 'organizacao_alterada', { recurso: 'organizacao', recursoId: req.org, antes, depois: d });
    res.json(db.prepare('SELECT * FROM organizacoes WHERE id = ?').get(req.org));
  });

  r.get('/usuarios', exigir('usuarios.gerenciar'), (req, res) => {
    res.json(db.prepare('SELECT id, nome, email, perfil, ativo, ultimo_acesso, criado_em FROM usuarios WHERE organizacao_id = ? ORDER BY nome').all(req.org));
  });

  r.post('/usuarios', exigir('usuarios.gerenciar'), (req, res) => {
    const b = req.body ?? {};
    const email = v.email(b.email);
    if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) throw new ErroNegocio('Já existe um usuário com este e-mail.', 409);
    const d = { nome: v.texto(b.nome, 'o nome', 120), email, perfil: v.opcao(b.perfil, 'o perfil', Object.keys(PERFIS)) };
    const id = Number(db.prepare('INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.org, d.nome, d.email, hashSenha(v.senha(b.senha)), d.perfil, agora()).lastInsertRowid);
    registrar(db, req, 'usuario_criado', { recurso: 'usuario', recursoId: id, depois: d });
    res.status(201).json({ id, ...d });
  });

  r.patch('/usuarios/:id', exigir('usuarios.gerenciar'), (req, res) => {
    const u = db.prepare('SELECT id, nome, perfil, ativo FROM usuarios WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
    if (!u) throw new ErroNegocio('Usuário não encontrado.', 404);
    const b = req.body ?? {};
    const d = {
      nome: b.nome !== undefined ? v.texto(b.nome, 'o nome', 120) : u.nome,
      perfil: b.perfil !== undefined ? v.opcao(b.perfil, 'o perfil', Object.keys(PERFIS)) : u.perfil,
      ativo: b.ativo !== undefined ? (v.booleano(b.ativo) ? 1 : 0) : u.ativo,
    };
    if (u.id === req.usuario.id && (d.perfil !== 'admin' || !d.ativo)) throw new ErroNegocio('Você não pode remover o próprio acesso de administrador.', 422);
    db.prepare('UPDATE usuarios SET nome = ?, perfil = ?, ativo = ? WHERE id = ?').run(d.nome, d.perfil, d.ativo, u.id);
    if (b.senha) db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(v.senha(b.senha)), u.id);
    registrar(db, req, 'usuario_alterado', { recurso: 'usuario', recursoId: u.id, antes: u, depois: { ...d, senha_redefinida: Boolean(b.senha) } });
    res.json({ id: u.id, ...d });
  });

  r.get('/auditoria', exigir('auditoria.ver'), (req, res) => {
    const f = ['a.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.recurso) { f.push('a.recurso = ?'); p.push(String(req.query.recurso)); }
    if (req.query.recurso_id) { f.push('a.recurso_id = ?'); p.push(Number(req.query.recurso_id)); }
    if (req.query.acao) { f.push('a.acao = ?'); p.push(String(req.query.acao)); }
    res.json(listaPaginada(db, `SELECT a.*, u.nome AS usuario_nome FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
      WHERE ${f.join(' AND ')} ORDER BY a.id DESC`, p, req.query));
  });

  return r;
};
