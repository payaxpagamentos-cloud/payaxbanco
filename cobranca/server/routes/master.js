'use strict';

const { Router } = require('express');
const { permitir } = require('../auth');
const { transacao, prepararEmpresa, modulosDe, MODULOS, MODALIDADES } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { auditar } = require('../lib/registro');
const { hashSenha } = require('../lib/senha');
const { plataforma } = require('../lib/painel');
const { agora, digitos } = require('../lib/util');
const v = require('../lib/validacao');

/** Painel master: todas as empresas clientes, a modalidade, os módulos contratados e os números de cada uma. */
module.exports = (db) => {
  const r = Router();
  r.use(permitir('master', 'suporte'));
  const soMaster = permitir('master');

  r.get('/catalogo', (_req, res) => res.json({ modulos: MODULOS, modalidades: MODALIDADES }));
  r.get('/painel', (_req, res) => {
    const p = plataforma(db);
    p.empresas = p.empresas.map((e) => ({ ...e, modulos: modulosDe(e) }));
    res.json(p);
  });

  function lerEmpresa(b, atual = {}) {
    const modulos = { ...modulosDe(atual), ...(b.modulos && typeof b.modulos === 'object' ? Object.fromEntries(Object.keys(MODULOS).filter((k) => k in b.modulos).map((k) => [k, !!b.modulos[k]])) : {}) };
    return {
      nome: v.texto(b.nome ?? atual.nome, 'o nome', { max: 120 }),
      documento: b.documento !== undefined ? (digitos(b.documento) || null) : atual.documento ?? null,
      email: b.email !== undefined ? v.email(b.email) : atual.email ?? null,
      telefone: b.telefone !== undefined ? v.texto(b.telefone, 'telefone', { obrigatorio: false, max: 30 }) : atual.telefone ?? null,
      modalidade: v.opcao(b.modalidade ?? atual.modalidade ?? 'departamento', 'modalidade', Object.keys(MODALIDADES)),
      modulos: JSON.stringify(modulos),
      plano: v.texto(b.plano ?? atual.plano ?? 'Pro', 'o plano', { max: 40 }),
      mensalidade_centavos: v.centavos(b.mensalidade_centavos ?? atual.mensalidade_centavos ?? 0, 'mensalidade', { min: 0 }),
      limite_usuarios: v.inteiro(b.limite_usuarios ?? atual.limite_usuarios ?? 10, 'limite de usuários', { min: 1, max: 5000 }),
    };
  }

  r.post('/empresas', soMaster, (req, res) => {
    const e = lerEmpresa(req.body);
    const g = req.body.gestor ?? {};
    const gestor = { nome: v.texto(g.nome, 'o nome do gestor', { max: 120 }), email: v.email(g.email, 'o e-mail do gestor', { obrigatorio: true }), senha: v.senha(g.senha) };
    const id = transacao(db, () => {
      const nid = Number(db.prepare(`INSERT INTO empresas (nome, documento, email, telefone, modalidade, modulos, plano, mensalidade_centavos, limite_usuarios, criada_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(e.nome, e.documento, e.email, e.telefone, e.modalidade, e.modulos, e.plano, e.mensalidade_centavos, e.limite_usuarios, agora()).lastInsertRowid);
      db.prepare("INSERT INTO usuarios (empresa_id, nome, email, senha_hash, perfil, recebe_carteira, criado_em) VALUES (?, ?, ?, ?, 'gestor', 0, ?)")
        .run(nid, gestor.nome, gestor.email, hashSenha(gestor.senha), agora());
      prepararEmpresa(db, nid);
      return nid;
    });
    auditar(db, req, 'empresa_criada', { id, nome: e.nome, modalidade: e.modalidade }, id);
    res.status(201).json({ id });
  });

  r.patch('/empresas/:id', soMaster, (req, res) => {
    const atual = db.prepare("SELECT * FROM empresas WHERE id = ? AND status <> 'excluida'").get(req.params.id);
    if (!atual) throw naoEncontrado('Empresa');
    const e = lerEmpresa(req.body, atual);
    db.prepare('UPDATE empresas SET nome=?, documento=?, email=?, telefone=?, modalidade=?, modulos=?, plano=?, mensalidade_centavos=?, limite_usuarios=? WHERE id=?')
      .run(e.nome, e.documento, e.email, e.telefone, e.modalidade, e.modulos, e.plano, e.mensalidade_centavos, e.limite_usuarios, atual.id);
    auditar(db, req, 'empresa_alterada', { id: atual.id, modalidade: e.modalidade, modulos: JSON.parse(e.modulos) }, atual.id);
    res.status(204).end();
  });

  r.post('/empresas/:id/status', soMaster, (req, res) => {
    const st = v.opcao(req.body.status, 'status', ['ativa', 'bloqueada', 'excluida']);
    const atual = db.prepare("SELECT * FROM empresas WHERE id = ? AND status <> 'excluida'").get(req.params.id);
    if (!atual) throw naoEncontrado('Empresa');
    if (st === 'bloqueada' && !String(req.body.motivo ?? '').trim()) throw new ErroNegocio('Informe o motivo do bloqueio.', 422);
    if (st === 'excluida' && req.body.confirmar !== atual.nome) throw new ErroNegocio('Digite o nome da empresa para confirmar a exclusão.', 422);
    db.prepare('UPDATE empresas SET status = ?, motivo_bloqueio = ? WHERE id = ?').run(st, st === 'bloqueada' ? String(req.body.motivo).slice(0, 300) : null, atual.id);
    auditar(db, req, `empresa_${st}`, { id: atual.id }, atual.id);
    res.status(204).end();
  });

  r.get('/usuarios', (_req, res) => res.json(db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.ativo, u.ultimo_acesso, u.empresa_id, e.nome empresa
    FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id WHERE e.status IS NULL OR e.status <> 'excluida' ORDER BY e.nome IS NOT NULL, e.nome, u.nome`).all()));

  r.post('/usuarios', soMaster, (req, res) => {
    const perfil = v.opcao(req.body.perfil, 'perfil', ['master', 'suporte']);
    const id = Number(db.prepare('INSERT INTO usuarios (nome, email, senha_hash, perfil, recebe_carteira, criado_em) VALUES (?, ?, ?, ?, 0, ?)')
      .run(v.texto(req.body.nome, 'o nome'), v.email(req.body.email, 'o e-mail', { obrigatorio: true }), hashSenha(v.senha(req.body.senha)), perfil, agora()).lastInsertRowid);
    auditar(db, req, 'usuario_plataforma_criado', { id, perfil });
    res.status(201).json({ id });
  });

  r.post('/usuarios/:id/ativo', soMaster, (req, res) => {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.params.id);
    if (!u) throw naoEncontrado('Usuário');
    if (u.id === req.usuario.id) throw new ErroNegocio('Você não pode desativar a si mesmo.', 422);
    db.prepare('UPDATE usuarios SET ativo = ? WHERE id = ?').run(req.body.ativo ? 1 : 0, u.id);
    auditar(db, req, 'usuario_ativo', { id: u.id, ativo: !!req.body.ativo }, u.empresa_id);
    res.status(204).end();
  });

  r.post('/usuarios/:id/senha', soMaster, (req, res) => {
    const u = db.prepare('SELECT id, empresa_id FROM usuarios WHERE id = ?').get(req.params.id);
    if (!u) throw naoEncontrado('Usuário');
    db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(v.senha(req.body.senha)), u.id);
    auditar(db, req, 'senha_redefinida', { id: u.id }, u.empresa_id);
    res.status(204).end();
  });

  r.get('/auditoria', (req, res) => res.json(db.prepare(`SELECT a.*, u.nome usuario, e.nome empresa FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    LEFT JOIN empresas e ON e.id = a.empresa_id ${req.query.empresa ? 'WHERE a.empresa_id = ?' : ''} ORDER BY a.id DESC LIMIT 300`).all(...(req.query.empresa ? [Number(req.query.empresa)] : []))));

  r.put('/plataforma', soMaster, (req, res) => {
    db.prepare("INSERT INTO plataforma (chave, valor) VALUES ('nome', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run(v.texto(req.body.nome, 'o nome', { max: 80 }));
    res.status(204).end();
  });
  return r;
};
