'use strict';

const { agora } = require('./util');

/** Linha do tempo do cliente. */
function ocorrencia(db, clienteId, tipo, descricao, { usuarioId = null, resultado = null } = {}) {
  db.prepare(`INSERT INTO ocorrencias (empresa_id, cliente_id, usuario_id, tipo, resultado, descricao, criado_em)
    SELECT empresa_id, id, ?, ?, ?, ?, ? FROM clientes WHERE id = ?`).run(usuarioId, tipo, resultado, String(descricao).slice(0, 2000), agora(), clienteId);
}

/** Auditoria das ações da equipe. */
function auditar(db, req, acao, detalhe, empresaId = req?.empresa?.id ?? req?.usuario?.empresa_id ?? null) {
  db.prepare('INSERT INTO auditoria (empresa_id, usuario_id, acao, detalhe, ip, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
    .run(empresaId, req?.usuario?.id ?? null, acao, detalhe === undefined ? null : JSON.stringify(detalhe).slice(0, 4000), req?.ip ?? null, agora());
}

module.exports = { ocorrencia, auditar };
