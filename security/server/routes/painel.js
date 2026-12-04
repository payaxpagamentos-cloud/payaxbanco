'use strict';

const { Router } = require('express');
const { agora } = require('../db');

module.exports = (db) => {
  const r = Router();
  r.get('/', (req, res) => {
    const o = req.org;
    const um = (sql, ...p) => db.prepare(sql).get(...p);
    const desde = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const severidades = Object.fromEntries(db.prepare("SELECT severidade, COUNT(*) AS n FROM achados WHERE organizacao_id = ? AND status = 'aberto' GROUP BY severidade").all(o)
      .map((x) => [x.severidade, x.n]));
    res.json({
      clientes: um('SELECT COUNT(*) AS n FROM clientes WHERE organizacao_id = ? AND ativo = 1', o).n,
      alvos: um('SELECT COUNT(*) AS n FROM alvos WHERE organizacao_id = ? AND ativo = 1', o).n,
      alvos_verificados: um('SELECT COUNT(*) AS n FROM alvos WHERE organizacao_id = ? AND ativo = 1 AND verificado_em IS NOT NULL', o).n,
      autorizacoes_vigentes: um('SELECT COUNT(*) AS n FROM autorizacoes WHERE organizacao_id = ? AND revogada_em IS NULL AND inicio <= ? AND fim > ?', o, agora(), agora()).n,
      scans_30d: um("SELECT COUNT(*) AS n FROM scans WHERE organizacao_id = ? AND status = 'concluido' AND concluido_em >= ?", o, desde).n,
      na_fila: um("SELECT COUNT(*) AS n FROM scans WHERE organizacao_id = ? AND status IN ('na_fila','executando')", o).n,
      corrigidos_30d: um("SELECT COUNT(*) AS n FROM achados WHERE organizacao_id = ? AND status = 'corrigido' AND status_em >= ?", o, desde).n,
      sites_protegidos: um("SELECT COUNT(*) AS n FROM escudo_sites WHERE organizacao_id = ? AND status = 'ativo'", o).n,
      abertos: { critica: 0, alta: 0, media: 0, baixa: 0, info: 0, ...severidades },
      ultimos_scans: db.prepare(`SELECT s.id, s.status, s.nivel, s.progresso, s.concluido_em, s.solicitado_em, s.resumo, a.url, c.nome AS cliente_nome
        FROM scans s JOIN alvos a ON a.id = s.alvo_id JOIN clientes c ON c.id = a.cliente_id WHERE s.organizacao_id = ? ORDER BY s.id DESC LIMIT 8`).all(o)
        .map((s) => ({ ...s, resumo: s.resumo ? JSON.parse(s.resumo) : null })),
      graves: db.prepare(`SELECT x.id, x.titulo, x.severidade, x.comprovado, x.local, a.url, c.nome AS cliente_nome FROM achados x JOIN alvos a ON a.id = x.alvo_id
        JOIN clientes c ON c.id = a.cliente_id WHERE x.organizacao_id = ? AND x.status = 'aberto' AND x.severidade IN ('critica','alta')
        ORDER BY x.severidade = 'critica' DESC, x.comprovado DESC, x.id DESC LIMIT 8`).all(o),
    });
  });
  return r;
};
