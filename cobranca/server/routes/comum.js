'use strict';

const { ErroNegocio, naoEncontrado } = require('../lib/erros');

/** Cliente da empresa da rota; o cobrador só acessa a própria carteira. */
function carregarCliente(db, req, id) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ? AND empresa_id = ?').get(Number(id), req.empresa.id);
  if (!c) throw naoEncontrado('Cliente');
  if (req.usuario.perfil === 'cobrador' && c.cobrador_id !== req.usuario.id) throw new ErroNegocio('Este cliente é da carteira de outro cobrador.', 403);
  return c;
}

/** Restrição SQL da carteira do cobrador (alias do cliente). */
const filtroCarteira = (req, alias = 'c') => (req.usuario.perfil === 'cobrador' ? ` AND ${alias}.cobrador_id = ${Number(req.usuario.id)}` : '');

const sqlLike = (s) => `%${String(s).replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

module.exports = { carregarCliente, filtroCarteira, sqlLike };
