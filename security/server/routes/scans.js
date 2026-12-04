'use strict';

const { Router } = require('express');
const { agora } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { listaPaginada } = require('../lib/http');
const { avaliarLiberacao } = require('../lib/autorizacao');
const { relatorioHtml } = require('../lib/relatorio');
const { analisarScan } = require('../motor/ia');
const { CATALOGO, PESO } = require('../motor/catalogo');

/** Coloca um scan na fila depois de conferir a verificação do domínio, a autorização e o limite do plano.
 * Se houver janela horária e estivermos fora dela, o scan fica agendado (aguardando_janela = 1) e dispara sozinho
 * quando a janela abrir. Devolve o id; o chamador lê a linha do scan para saber se ficou agendado. */
function enfileirar(db, req, { alvo, nivel, motivo = 'manual' }, fila, relogio = () => new Date()) {
  const org = db.prepare('SELECT * FROM organizacoes WHERE id = ?').get(req.org);
  const quando = relogio();
  const { autorizacao: aut, naJanela, janela } = avaliarLiberacao(db, { alvo, nivel, fuso: org.fuso, quando });
  if (org.scans_mes > 0) {
    const inicioMes = `${agora().slice(0, 7)}-01T00:00:00.000Z`;
    const feitos = db.prepare("SELECT COUNT(*) AS n FROM scans WHERE organizacao_id = ? AND solicitado_em >= ? AND status <> 'cancelado'").get(req.org, inicioMes).n;
    if (feitos >= org.scans_mes) throw new ErroNegocio(`Limite do plano atingido: ${org.scans_mes} scans por mês.`, 429);
  }
  if (db.prepare("SELECT 1 FROM scans WHERE alvo_id = ? AND status IN ('na_fila','executando')").get(alvo.id)) throw new ErroNegocio('Já há um scan deste alvo na fila ou em execução.', 409);
  const aguardando = naJanela ? 0 : 1;
  const id = Number(db.prepare(`INSERT INTO scans (organizacao_id, alvo_id, autorizacao_id, nivel, motivo, aguardando_janela, janela_inicio, janela_fim, solicitado_por, solicitado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.org, alvo.id, aut.id, nivel, motivo, aguardando, janela?.inicio ?? null, janela?.fim ?? null, req.usuario.id, agora()).lastInsertRowid);
  registrar(db, req, 'scan_solicitado', { recurso: 'scan', recursoId: id, depois: { alvo: alvo.url, nivel, motivo, autorizacao_id: aut.id, agendado: Boolean(aguardando), janela } });
  // Só dispara já se está dentro da janela; agendado espera o ciclo da fila (setInterval) abrir a janela.
  if (fila && naJanela) setImmediate(() => fila.processar());
  return id;
}

/** Achado com a explicação e a correção finais: IA quando houver, senão a do motor, senão a do catálogo. */
function comTextos(a) {
  const cat = CATALOGO[a.verificacao] ?? {};
  return {
    ...a,
    evidencia: a.evidencia ? JSON.parse(a.evidencia) : null,
    explicacao: a.ia_explicacao ?? a.explicacao_motor ?? cat.explicacao ?? null,
    risco: a.ia_risco ?? cat.risco ?? null,
    correcao: a.ia_correcao ?? a.correcao_motor ?? cat.correcao ?? null,
    texto_da_ia: Boolean(a.ia_explicacao),
  };
}

function detalheScan(db, s) {
  const achados = db.prepare(`SELECT a.*, x.situacao, x.evidencia AS evidencia_scan FROM scan_achados x JOIN achados a ON a.id = x.achado_id WHERE x.scan_id = ?`).all(s.id)
    .map((a) => comTextos({ ...a, evidencia: a.evidencia_scan ?? a.evidencia }))
    .sort((x, y) => PESO[x.severidade] - PESO[y.severidade] || Number(y.comprovado) - Number(x.comprovado));
  const corrigidos = db.prepare('SELECT id, titulo, severidade, local FROM achados WHERE corrigido_scan_id = ?').all(s.id);
  // Laudo da análise profunda mais recente de cada achado (para o relatório do cliente).
  const laudos = db.prepare(`SELECT achado_id, laudo FROM analises WHERE alvo_id = ? AND ia_status = 'concluida' AND laudo IS NOT NULL GROUP BY achado_id HAVING MAX(id)`).all(s.alvo_id);
  const porAchado = new Map(laudos.map((l) => [l.achado_id, JSON.parse(l.laudo)]));
  for (const a of achados) if (porAchado.has(a.id)) a.laudo = porAchado.get(a.id);
  return { ...s, resumo: s.resumo ? JSON.parse(s.resumo) : null, achados, corrigidos };
}

module.exports = (db, extras = {}) => {
  const r = Router();
  const buscar = (req) => db.prepare(`SELECT s.*, a.url, a.hostname, a.nome AS alvo_nome, c.nome AS cliente_nome, c.id AS cliente_id, u.nome AS solicitado_por_nome,
      z.signatario_nome, z.tipo AS autorizacao_tipo, z.nivel AS autorizacao_nivel, z.inicio AS autorizacao_inicio, z.fim AS autorizacao_fim
    FROM scans s JOIN alvos a ON a.id = s.alvo_id JOIN clientes c ON c.id = a.cliente_id LEFT JOIN usuarios u ON u.id = s.solicitado_por
    JOIN autorizacoes z ON z.id = s.autorizacao_id WHERE s.id = ? AND s.organizacao_id = ?`).get(Number(req.params.id), req.org);

  r.get('/', exigir('scans.ver'), (req, res) => {
    const f = ['s.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.alvo_id) { f.push('s.alvo_id = ?'); p.push(Number(req.query.alvo_id)); }
    if (req.query.status) { f.push('s.status = ?'); p.push(String(req.query.status)); }
    const lista = listaPaginada(db, `SELECT s.id, s.alvo_id, s.nivel, s.motivo, s.status, s.progresso, s.aguardando_janela, s.janela_inicio, s.janela_fim, s.solicitado_em, s.iniciado_em, s.concluido_em, s.resumo, s.erro, s.ia_status,
        a.url, c.nome AS cliente_nome FROM scans s JOIN alvos a ON a.id = s.alvo_id JOIN clientes c ON c.id = a.cliente_id
      WHERE ${f.join(' AND ')} ORDER BY s.id DESC`, p, req.query);
    lista.itens = lista.itens.map((s) => ({ ...s, resumo: s.resumo ? JSON.parse(s.resumo) : null }));
    res.json(lista);
  });

  r.post('/', exigir('scans.executar'), (req, res) => {
    const alvo = db.prepare('SELECT * FROM alvos WHERE id = ? AND organizacao_id = ?').get(Number(req.body?.alvo_id), req.org);
    if (!alvo) throw naoEncontrado('Alvo');
    const nivel = req.body?.nivel === 'ativo' ? 'ativo' : 'passivo';
    const id = enfileirar(db, req, { alvo, nivel }, extras.fila, extras.relogio);
    res.status(201).json(db.prepare('SELECT * FROM scans WHERE id = ?').get(id));
  });

  r.get('/:id', exigir('scans.ver'), (req, res) => {
    const s = buscar(req);
    if (!s) throw naoEncontrado('Scan');
    res.json(detalheScan(db, s));
  });

  r.post('/:id/cancelar', exigir('scans.executar'), (req, res) => {
    const s = buscar(req);
    if (!s) throw naoEncontrado('Scan');
    if (s.status !== 'na_fila') throw new ErroNegocio('Só dá para cancelar scans que ainda estão na fila.', 409);
    db.prepare("UPDATE scans SET status = 'cancelado', concluido_em = ?, erro = 'Cancelado pelo usuário', ia_status = 'nao_aplicavel' WHERE id = ?").run(agora(), s.id);
    registrar(db, req, 'scan_cancelado', { recurso: 'scan', recursoId: s.id });
    res.json({ ok: true });
  });

  /** Refaz a análise da IA (ex.: depois de configurar a chave). */
  r.post('/:id/ia', exigir('scans.executar'), async (req, res) => {
    const s = buscar(req);
    if (!s) throw naoEncontrado('Scan');
    if (s.status !== 'concluido') throw new ErroNegocio('O scan ainda não terminou.', 409);
    const r2 = await analisarScan(db, s.id, { criar: extras.iaCriar });
    res.json(r2);
  });

  /** Relatório em HTML com a identidade do Manager Security (imprima ou salve como PDF pelo navegador). */
  r.get('/:id/relatorio', exigir('scans.ver'), (req, res) => {
    const s = buscar(req);
    if (!s) throw naoEncontrado('Scan');
    if (s.status !== 'concluido') throw new ErroNegocio('O relatório fica pronto quando o scan termina.', 409);
    const org = db.prepare('SELECT nome, fuso FROM organizacoes WHERE id = ?').get(req.org);
    registrar(db, req, 'relatorio_gerado', { recurso: 'scan', recursoId: s.id });
    res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'private, no-store')
      .send(relatorioHtml({ scan: detalheScan(db, s), org }));
  });

  return r;
};

module.exports.enfileirar = enfileirar;
module.exports.comTextos = comTextos;
