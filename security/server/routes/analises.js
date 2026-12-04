'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { exigirLiberacao } = require('../lib/autorizacao');
const { aprofundarAchado, aprofundavel } = require('../motor/aprofundar');
const { analisarAprofundamento } = require('../motor/ia');

const publica = (a) => ({ ...a, coleta: a.coleta ? JSON.parse(a.coleta) : null, laudo: a.laudo ? JSON.parse(a.laudo) : null });

/** Análise profunda: "entrar" num achado, examinar banco e código e gerar o laudo. */
function aprofundar(db, extras, req) {
  const achado = db.prepare(`SELECT x.*, a.url, a.hostname FROM achados x JOIN alvos a ON a.id = x.alvo_id WHERE x.id = ? AND x.organizacao_id = ?`).get(Number(req.params.id), req.org);
  if (!achado) throw naoEncontrado('Achado');
  if (!aprofundavel(achado.verificacao)) throw new ErroNegocio('Este tipo de achado não tem análise profunda automática.', 422);
  const alvo = db.prepare('SELECT * FROM alvos WHERE id = ?').get(achado.alvo_id);
  const org = db.prepare('SELECT fuso FROM organizacoes WHERE id = ?').get(req.org);
  // Examinar o banco/rotas é interação com o sistema: nível passivo (leitura) exige autorização; escrita de teste exige ativo.
  const nivel = req.body?.nivel === 'ativo' ? 'ativo' : 'passivo';
  const aut = exigirLiberacao(db, { alvo, nivel, fuso: org.fuso });
  if (db.prepare("SELECT 1 FROM analises WHERE achado_id = ? AND status = 'executando'").get(achado.id)) throw new ErroNegocio('Já há uma análise em andamento para este achado.', 409);
  const id = Number(db.prepare(`INSERT INTO analises (organizacao_id, achado_id, alvo_id, autorizacao_id, tipo, nivel, solicitado_por, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(req.org, achado.id, achado.alvo_id, aut.id, achado.verificacao, nivel, req.usuario.id, agora()).lastInsertRowid);
  registrar(db, req, 'analise_solicitada', { recurso: 'analise', recursoId: id, depois: { achado_id: achado.id, nivel, autorizacao_id: aut.id } });
  // Roda em segundo plano; o painel acompanha pelo status.
  const promessa = aprofundarAchado(db, id, extras).catch((err) => {
    console.error(`[Security] análise ${id}`, err);
    db.prepare("UPDATE analises SET status = 'falhou', erro = ?, concluido_em = ? WHERE id = ? AND status = 'executando'").run(err.message, agora(), id);
  });
  if (extras.aguardarAnalise) return promessa.then(() => id);
  return id;
}

module.exports = (db, extras = {}) => {
  const r = Router();

  r.get('/', exigir('achados.ver'), (req, res) => {
    const f = ['a.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.achado_id) { f.push('a.achado_id = ?'); p.push(Number(req.query.achado_id)); }
    res.json(db.prepare(`SELECT a.id, a.achado_id, a.tipo, a.nivel, a.status, a.ia_status, a.criado_em, a.concluido_em, x.titulo, x.severidade, al.url
      FROM analises a JOIN achados x ON x.id = a.achado_id JOIN alvos al ON al.id = a.alvo_id WHERE ${f.join(' AND ')} ORDER BY a.id DESC LIMIT 100`).all(...p));
  });

  r.get('/:id', exigir('achados.ver'), (req, res) => {
    const a = db.prepare(`SELECT a.*, x.titulo, x.severidade, x.verificacao, x.local, al.url, c.nome AS cliente_nome FROM analises a
      JOIN achados x ON x.id = a.achado_id JOIN alvos al ON al.id = a.alvo_id JOIN clientes c ON c.id = al.cliente_id WHERE a.id = ? AND a.organizacao_id = ?`).get(Number(req.params.id), req.org);
    if (!a) throw naoEncontrado('Análise');
    res.json(publica(a));
  });

  r.post('/:id/laudo', exigir('scans.executar'), async (req, res) => {
    const a = db.prepare('SELECT * FROM analises WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
    if (!a) throw naoEncontrado('Análise');
    const r2 = await analisarAprofundamento(db, a.id, { criar: extras.iaCriar });
    res.json(r2);
  });

  return r;
};

module.exports.aprofundar = aprofundar;
module.exports.publica = publica;
