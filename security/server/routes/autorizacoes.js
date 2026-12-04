'use strict';

const { Router } = require('express');
const { agora, transacao } = require('../db');
const { exigir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const v = require('../lib/validacao');

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Contratos de autorização: a prova de que o cliente permitiu o teste (quem, quais alvos, quando e com que intensidade). */
module.exports = (db) => {
  const r = Router();
  const alvosDe = db.prepare('SELECT a.id, a.url, a.hostname FROM autorizacao_alvos x JOIN alvos a ON a.id = x.alvo_id WHERE x.autorizacao_id = ? ORDER BY a.url');
  const comAlvos = (z) => ({ ...z, alvos: alvosDe.all(z.id), vigente: !z.revogada_em && z.inicio <= agora() && z.fim > agora() });

  r.get('/', exigir('autorizacoes.ver'), (req, res) => {
    const f = ['z.organizacao_id = ?'];
    const p = [req.org];
    if (req.query.cliente_id) { f.push('z.cliente_id = ?'); p.push(Number(req.query.cliente_id)); }
    const lista = db.prepare(`SELECT z.*, c.nome AS cliente_nome, u.nome AS registrado_por_nome FROM autorizacoes z JOIN clientes c ON c.id = z.cliente_id
      LEFT JOIN usuarios u ON u.id = z.registrado_por WHERE ${f.join(' AND ')} ORDER BY z.id DESC`).all(...p);
    res.json(lista.map(comAlvos));
  });

  r.get('/:id', exigir('autorizacoes.ver'), (req, res) => {
    const z = db.prepare('SELECT z.*, c.nome AS cliente_nome FROM autorizacoes z JOIN clientes c ON c.id = z.cliente_id WHERE z.id = ? AND z.organizacao_id = ?')
      .get(Number(req.params.id), req.org);
    if (!z) throw naoEncontrado('Autorização');
    const scans = db.prepare('SELECT id, alvo_id, nivel, status, solicitado_em, concluido_em FROM scans WHERE autorizacao_id = ? ORDER BY id DESC LIMIT 100').all(z.id);
    res.json({ ...comAlvos(z), scans });
  });

  r.post('/', exigir('autorizacoes.registrar'), (req, res) => {
    const b = req.body ?? {};
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ? AND organizacao_id = ?').get(Number(b.cliente_id), req.org);
    if (!cliente) throw new ErroNegocio('Escolha o cliente.', 422);
    const ids = [...new Set((Array.isArray(b.alvos) ? b.alvos : []).map(Number))];
    if (!ids.length) throw new ErroNegocio('Escolha pelo menos um alvo coberto pela autorização.', 422);
    const alvos = ids.map((id) => db.prepare('SELECT id FROM alvos WHERE id = ? AND organizacao_id = ? AND cliente_id = ?').get(id, req.org, cliente.id));
    if (alvos.some((a) => !a)) throw new ErroNegocio('Todos os alvos precisam ser deste cliente.', 422);
    const d = {
      tipo: v.opcao(b.tipo, 'o tipo', ['contrato', 'aceite_eletronico']),
      nivel: v.opcao(b.nivel, 'o nível', ['passivo', 'ativo']),
      signatario_nome: v.texto(b.signatario_nome, 'o nome de quem assinou', 160),
      signatario_documento: v.opcional(b.signatario_documento, 'o documento de quem assinou', 20),
      signatario_cargo: v.opcional(b.signatario_cargo, 'o cargo', 80),
      signatario_email: b.signatario_email ? v.email(b.signatario_email) : null,
      assinado_em: v.instante(b.assinado_em, 'a data da assinatura'),
      inicio: v.instante(b.inicio, 'o início da vigência'),
      fim: v.instante(b.fim, 'o fim da vigência'),
      janela_inicio: b.janela_inicio ? String(b.janela_inicio) : null,
      janela_fim: b.janela_fim ? String(b.janela_fim) : null,
      intensidade: v.opcao(b.intensidade ?? 'baixa', 'a intensidade', ['baixa', 'media', 'alta']),
      documento_referencia: v.opcional(b.documento_referencia, 'a referência do documento', 300),
      documento_sha256: b.documento_sha256 ? String(b.documento_sha256).toLowerCase() : null,
      observacoes: v.opcional(b.observacoes, 'as observações', 2000),
    };
    if (d.fim <= d.inicio) throw new ErroNegocio('O fim da vigência deve ser depois do início.', 422);
    if ((d.janela_inicio || d.janela_fim) && !(HORA.test(d.janela_inicio ?? '') && HORA.test(d.janela_fim ?? ''))) throw new ErroNegocio('Janela horária inválida (use HH:MM nos dois campos).', 422);
    if (d.documento_sha256 && !/^[0-9a-f]{64}$/.test(d.documento_sha256)) throw new ErroNegocio('SHA-256 do documento inválido.', 422);
    if (d.tipo === 'contrato' && !d.documento_referencia && !d.documento_sha256) throw new ErroNegocio('Informe onde está o contrato assinado (referência) ou o SHA-256 do arquivo.', 422);
    if (d.nivel === 'ativo' && d.tipo !== 'contrato') throw new ErroNegocio('Teste ativo exige contrato assinado.', 422);
    const id = transacao(db, () => {
      const novo = Number(db.prepare(`INSERT INTO autorizacoes (organizacao_id, cliente_id, tipo, nivel, signatario_nome, signatario_documento, signatario_cargo,
        signatario_email, assinado_em, inicio, fim, janela_inicio, janela_fim, intensidade, documento_referencia, documento_sha256, observacoes, registrado_por, criado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.org, cliente.id, d.tipo, d.nivel, d.signatario_nome, d.signatario_documento,
        d.signatario_cargo, d.signatario_email, d.assinado_em, d.inicio, d.fim, d.janela_inicio, d.janela_fim, d.intensidade, d.documento_referencia,
        d.documento_sha256, d.observacoes, req.usuario.id, agora()).lastInsertRowid);
      const ligar = db.prepare('INSERT INTO autorizacao_alvos (autorizacao_id, alvo_id) VALUES (?, ?)');
      for (const a of ids) ligar.run(novo, a);
      registrar(db, req, 'autorizacao_registrada', { recurso: 'autorizacao', recursoId: novo, depois: { ...d, cliente_id: cliente.id, alvos: ids } });
      return novo;
    });
    res.status(201).json(comAlvos(db.prepare('SELECT * FROM autorizacoes WHERE id = ?').get(id)));
  });

  r.post('/:id/revogar', exigir('autorizacoes.registrar'), (req, res) => {
    const z = db.prepare('SELECT * FROM autorizacoes WHERE id = ? AND organizacao_id = ?').get(Number(req.params.id), req.org);
    if (!z) throw naoEncontrado('Autorização');
    if (z.revogada_em) throw new ErroNegocio('Esta autorização já foi revogada.', 409);
    const motivo = v.texto(req.body?.motivo, 'o motivo', 500);
    db.prepare('UPDATE autorizacoes SET revogada_em = ?, revogada_por = ?, motivo_revogacao = ? WHERE id = ?').run(agora(), req.usuario.id, motivo, z.id);
    // Scans que ainda esperavam na fila com esta autorização não rodam (a fila confere de novo antes de iniciar).
    registrar(db, req, 'autorizacao_revogada', { recurso: 'autorizacao', recursoId: z.id, depois: { motivo } });
    res.json(comAlvos(db.prepare('SELECT * FROM autorizacoes WHERE id = ?').get(z.id)));
  });

  return r;
};
