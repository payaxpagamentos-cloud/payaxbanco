'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { cifrar } = require('../lib/cripto');
const { GitHub } = require('../lib/github');
const v = require('../lib/validacao');

/** Repositório de código do cliente (GitHub), para a análise profunda confirmar a causa no código-fonte. */
module.exports = (db, extras = {}) => {
  const r = Router();
  const publico = (x) => { const { token_cifrado, ...resto } = x; return { ...resto, token_configurado: Boolean(token_cifrado) }; };

  r.get('/', exigir('alvos.ver'), (req, res) => {
    const f = ['r.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.cliente_id) { f.push('r.cliente_id = ?'); p.push(Number(req.query.cliente_id)); }
    res.json(db.prepare(`SELECT r.*, c.nome AS cliente_nome FROM repositorios r JOIN clientes c ON c.id = r.cliente_id WHERE ${f.join(' AND ')} ORDER BY r.id DESC`).all(...p).map(publico));
  });

  r.post('/', exigir('alvos.editar'), (req, res) => {
    const b = req.body ?? {};
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ? AND organizacao_id = ?').get(Number(b.cliente_id), req.org);
    if (!cliente) throw new ErroNegocio('Escolha o cliente.', 422);
    const dono = v.texto(b.dono, 'o dono (usuário/organização) do repositório', 100).replace(/[^\w.-]/g, '');
    const nome = v.texto(b.nome, 'o nome do repositório', 120).replace(/[^\w.-]/g, '');
    let alvoId = null;
    if (b.alvo_id) { const al = db.prepare('SELECT id FROM alvos WHERE id = ? AND organizacao_id = ? AND cliente_id = ?').get(Number(b.alvo_id), req.org, cliente.id); if (!al) throw new ErroNegocio('Alvo inválido.', 422); alvoId = al.id; }
    const id = Number(db.prepare(`INSERT INTO repositorios (organizacao_id, cliente_id, alvo_id, provedor, dono, nome, ref, token_cifrado, criado_por, criado_em)
      VALUES (?, ?, ?, 'github', ?, ?, ?, ?, ?, ?)`).run(req.org, cliente.id, alvoId, dono, nome, v.opcional(b.ref, 'a branch', 100), b.token ? cifrar(String(b.token)) : null, req.usuario.id, agora()).lastInsertRowid);
    registrar(db, req, 'repositorio_cadastrado', { recurso: 'repositorio', recursoId: id, depois: { dono, nome, com_token: Boolean(b.token) } });
    res.status(201).json(publico(db.prepare('SELECT * FROM repositorios WHERE id = ?').get(id)));
  });

  r.post('/:id/testar', exigir('alvos.editar'), async (req, res) => {
    const repo = db.prepare('SELECT * FROM repositorios WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
    if (!repo) throw naoEncontrado('Repositório');
    const { decifrar } = require('../lib/cripto');
    const gh = new GitHub({ dono: repo.dono, nome: repo.nome, ref: repo.ref, token: repo.token_cifrado ? decifrar(repo.token_cifrado) : null, fetchImpl: extras.githubFetch });
    const info = await gh.repo();
    res.json({ ok: true, repo: { nome_completo: info.full_name, privado: info.private, branch: gh.ref, atualizado_em: info.pushed_at } });
  });

  r.delete('/:id', exigir('alvos.editar'), (req, res) => {
    const repo = db.prepare('SELECT * FROM repositorios WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
    if (!repo) throw naoEncontrado('Repositório');
    db.prepare('DELETE FROM repositorios WHERE id = ?').run(repo.id);
    registrar(db, req, 'repositorio_removido', { recurso: 'repositorio', recursoId: repo.id });
    res.json({ ok: true });
  });

  return r;
};
