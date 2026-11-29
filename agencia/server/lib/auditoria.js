'use strict';

const { agora } = require('../db');

function registrar(db, req, acao, detalhes, clienteId = null) {
  db.prepare('INSERT INTO auditoria (usuario_id, cliente_id, acao, detalhes, ip, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.usuario?.id ?? null, clienteId, acao, detalhes === undefined ? null : JSON.stringify(detalhes), req.ip ?? null, agora());
}

module.exports = { registrar };
