'use strict';

const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');

/**
 * Dinheiro do cliente em dois lugares:
 *  - carteira: soma do extrato (recargas confirmadas, menos o que foi para as campanhas, mais o que voltou, mais ajustes);
 *  - campanha: o que foi alocado nela, menos o gasto informado nas métricas (pode ficar negativo se a plataforma gastou além).
 */
const saldoCarteira = (db, clienteId) =>
  db.prepare('SELECT COALESCE(SUM(valor_centavos), 0) AS s FROM lancamentos WHERE cliente_id = ?').get(clienteId).s;

/** { campanha_id: { alocado, gasto, saldo } } de todas as campanhas do cliente. */
function saldosCampanhas(db, clienteId) {
  const linhas = db.prepare(`SELECT c.id,
      COALESCE((SELECT -SUM(l.valor_centavos) FROM lancamentos l WHERE l.campanha_id = c.id), 0) AS alocado,
      COALESCE((SELECT SUM(m.gasto_centavos) FROM metricas m WHERE m.campanha_id = c.id), 0) AS gasto
    FROM campanhas c WHERE c.cliente_id = ?`).all(clienteId);
  const out = {};
  for (const l of linhas) out[l.id] = { alocado: l.alocado, gasto: l.gasto, saldo: l.alocado - l.gasto };
  return out;
}

const saldoCampanha = (db, clienteId, campanhaId) => saldosCampanhas(db, clienteId)[campanhaId] ?? { alocado: 0, gasto: 0, saldo: 0 };

const lancar = (db, l) => db.prepare(`INSERT INTO lancamentos (cliente_id, campanha_id, tipo, valor_centavos, descricao, recarga_id, alocacao_id, usuario_id, criado_em)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(l.cliente_id, l.campanha_id ?? null, l.tipo, l.valor_centavos, l.descricao, l.recarga_id ?? null, l.alocacao_id ?? null, l.usuario_id ?? null, agora());

/** A agência confirma que o dinheiro da recarga entrou: vira saldo na carteira. */
function confirmarRecarga(db, usuario, recargaId, clienteId) {
  return transacao(db, () => {
    const r = db.prepare('SELECT * FROM recargas WHERE id = ? AND cliente_id = ?').get(recargaId, clienteId);
    if (!r) throw new ErroNegocio('Recarga não encontrada.', 404);
    if (r.status !== 'pendente') throw new ErroNegocio(`Esta recarga já está ${r.status}.`, 409);
    db.prepare("UPDATE recargas SET status = 'confirmada', decidida_por = ?, decidida_em = ? WHERE id = ?").run(usuario.id, agora(), r.id);
    lancar(db, { cliente_id: clienteId, tipo: 'recarga', valor_centavos: r.valor_centavos, descricao: `Recarga #${r.id} (${r.forma === 'pix' ? 'PIX' : 'transferência'})`, recarga_id: r.id, usuario_id: usuario.id });
    return db.prepare('SELECT * FROM recargas WHERE id = ?').get(r.id);
  });
}

/** Aprova um pedido de alocação/devolução, conferindo o saldo no momento da aprovação. */
function aprovarAlocacao(db, usuario, alocacaoId, clienteId) {
  return transacao(db, () => {
    const a = db.prepare('SELECT a.*, c.nome AS campanha_nome FROM alocacoes a JOIN campanhas c ON c.id = a.campanha_id WHERE a.id = ? AND a.cliente_id = ?').get(alocacaoId, clienteId);
    if (!a) throw new ErroNegocio('Pedido não encontrado.', 404);
    if (a.status !== 'pendente') throw new ErroNegocio(`Este pedido já está ${a.status}.`, 409);
    if (a.tipo === 'alocar') {
      const disponivel = saldoCarteira(db, clienteId);
      if (disponivel < a.valor_centavos) throw new ErroNegocio('Saldo da carteira insuficiente para esta alocação.', 422, { disponivel_centavos: disponivel });
      lancar(db, { cliente_id: clienteId, campanha_id: a.campanha_id, tipo: 'alocacao', valor_centavos: -a.valor_centavos, descricao: `Saldo para a campanha "${a.campanha_nome}"`, alocacao_id: a.id, usuario_id: usuario.id });
    } else {
      const { saldo } = saldoCampanha(db, clienteId, a.campanha_id);
      if (saldo < a.valor_centavos) throw new ErroNegocio('A campanha não tem esse saldo para devolver.', 422, { disponivel_centavos: Math.max(0, saldo) });
      lancar(db, { cliente_id: clienteId, campanha_id: a.campanha_id, tipo: 'devolucao', valor_centavos: a.valor_centavos, descricao: `Devolução da campanha "${a.campanha_nome}"`, alocacao_id: a.id, usuario_id: usuario.id });
    }
    db.prepare("UPDATE alocacoes SET status = 'aprovada', decidida_por = ?, decidida_em = ? WHERE id = ?").run(usuario.id, agora(), a.id);
    return db.prepare('SELECT * FROM alocacoes WHERE id = ?').get(a.id);
  });
}

module.exports = { saldoCarteira, saldosCampanhas, saldoCampanha, lancar, confirmarRecarga, aprovarAlocacao };
