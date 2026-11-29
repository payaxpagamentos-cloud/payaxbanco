'use strict';

const crypto = require('node:crypto');
const { Router } = require('express');
const QRCode = require('qrcode');
const { agora, lerConfig } = require('../db');
const { permitir, AGENCIA } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { resumo, indicadores, periodo, SOMAS } = require('../lib/painel');
const { saldoCarteira, saldoCampanha, lancar, confirmarRecarga, aprovarAlocacao } = require('../lib/carteira');
const { copiaECola } = require('../lib/pix');
const metricas = require('../lib/metricas');
const v = require('../lib/validacao');

const PLATAFORMAS = ['meta', 'google', 'tiktok', 'pinterest', 'linkedin', 'outra'];
const STATUS = ['rascunho', 'ativa', 'pausada', 'encerrada'];

const equipe = permitir(...AGENCIA);
const admin = permitir('admin');

async function comPix(recarga) {
  if (!recarga.copia_e_cola) return recarga;
  return { ...recarga, qr_svg: await QRCode.toString(recarga.copia_e_cola, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}

/** Painel de um cliente (/clientes/:cid): o próprio cliente vê e pede; a agência opera; só a admin mexe no dinheiro. */
module.exports = (db) => {
  const r = Router({ mergeParams: true });
  const cid = (req) => req.cliente.id;
  const campanha = (req, id) => {
    const c = db.prepare('SELECT * FROM campanhas WHERE id = ? AND cliente_id = ?').get(Number(id), cid(req));
    if (!c) throw naoEncontrado('Campanha');
    return c;
  };

  // ---------- Estatísticas ----------
  r.get('/painel', (req, res) => {
    const de = req.query.de ? v.data(req.query.de, 'a data inicial') : null;
    const ate = req.query.ate ? v.data(req.query.ate, 'a data final') : null;
    res.json(resumo(db, req.cliente, de, ate));
  });

  r.get('/campanhas', (req, res) => {
    const { campanhas } = resumo(db, req.cliente, req.query.de && v.data(req.query.de, 'a data inicial'), req.query.ate && v.data(req.query.ate, 'a data final'));
    res.json({ campanhas });
  });

  r.get('/campanhas/:id', (req, res) => {
    const c = campanha(req, req.params.id);
    const { de, ate } = periodo(req.query.de && v.data(req.query.de, 'a data inicial'), req.query.ate && v.data(req.query.ate, 'a data final'));
    const dias = db.prepare('SELECT * FROM metricas WHERE campanha_id = ? AND data BETWEEN ? AND ? ORDER BY data').all(c.id, de, ate)
      .map((m) => ({ ...m, ...indicadores(m) }));
    const total = indicadores(db.prepare(`SELECT ${SOMAS} FROM metricas m WHERE m.campanha_id = ? AND m.data BETWEEN ? AND ?`).get(c.id, de, ate));
    const movimentos = db.prepare("SELECT id, tipo, -valor_centavos AS valor_centavos, descricao, criado_em FROM lancamentos WHERE campanha_id = ? ORDER BY id DESC").all(c.id);
    const linha = resumo(db, req.cliente, de, ate).campanhas.find((x) => x.id === c.id);
    res.json({ campanha: { ...c, saldo: linha.saldo }, periodo: { de, ate }, total, dias, movimentos });
  });

  r.get('/metricas.csv', (req, res) => {
    const { de, ate } = periodo(req.query.de && v.data(req.query.de, 'a data inicial'), req.query.ate && v.data(req.query.ate, 'a data final'));
    const linhas = db.prepare(`SELECT c.nome, c.plataforma, m.* FROM metricas m JOIN campanhas c ON c.id = m.campanha_id
      WHERE c.cliente_id = ? AND m.data BETWEEN ? AND ? ORDER BY m.data, c.nome`).all(cid(req), de, ate);
    const reais = (c) => (c / 100).toFixed(2).replace('.', ',');
    const esc = (t) => (/[;"\n]/.test(t) ? `"${String(t).replace(/"/g, '""')}"` : t);
    const csv = ['data;campanha;plataforma;impressoes;alcance;cliques;conversoes;gasto;receita',
      ...linhas.map((l) => [l.data, esc(l.nome), l.plataforma, l.impressoes, l.alcance, l.cliques, l.conversoes, reais(l.gasto_centavos), reais(l.receita_centavos)].join(';'))].join('\r\n');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="metricas-${req.cliente.slug}-${de}-a-${ate}.csv"` });
    res.send(`﻿${csv}`);
  });

  // ---------- Carteira e extrato ----------
  r.get('/extrato', (req, res) => {
    const lancamentos = db.prepare(`SELECT l.*, c.nome AS campanha_nome FROM lancamentos l LEFT JOIN campanhas c ON c.id = l.campanha_id
      WHERE l.cliente_id = ? ORDER BY l.id DESC LIMIT 500`).all(cid(req));
    res.json({ saldo_centavos: saldoCarteira(db, cid(req)), lancamentos });
  });

  // ---------- Recargas ----------
  r.get('/recargas', (req, res) => {
    const cfg = lerConfig(db);
    const recargas = db.prepare(`SELECT r.*, u.nome AS solicitada_por_nome FROM recargas r LEFT JOIN usuarios u ON u.id = r.solicitada_por
      WHERE r.cliente_id = ? ORDER BY r.id DESC LIMIT 200`).all(cid(req));
    res.json({
      recargas,
      regras: { minima_centavos: Number(cfg.recarga_minima_centavos) || 0, pix_configurado: Boolean(cfg.pix_chave), instrucoes: cfg.instrucoes_recarga, recebedor: cfg.pix_recebedor || cfg.nome_agencia },
    });
  });

  r.get('/recargas/:id', async (req, res) => {
    const rec = db.prepare('SELECT * FROM recargas WHERE id = ? AND cliente_id = ?').get(Number(req.params.id), cid(req));
    if (!rec) throw naoEncontrado('Recarga');
    res.json({ recarga: rec.status === 'pendente' ? await comPix(rec) : rec });
  });

  r.post('/recargas', async (req, res) => {
    const cfg = lerConfig(db);
    const minima = Number(cfg.recarga_minima_centavos) || 0;
    const valor = v.centavos(req.body?.valor, 'o valor', { min: 1 });
    if (valor < minima) throw new ErroNegocio(`A recarga mínima é de R$ ${(minima / 100).toFixed(2).replace('.', ',')}.`, 422);
    const forma = v.opcao(req.body?.forma ?? 'pix', 'a forma de pagamento', ['pix', 'transferencia']);
    if (forma === 'pix' && !cfg.pix_chave) throw new ErroNegocio('O PIX da agência ainda não foi configurado. Fale com a agência.', 422);
    if (db.prepare("SELECT COUNT(*) AS n FROM recargas WHERE cliente_id = ? AND status = 'pendente'").get(cid(req)).n >= 5) {
      throw new ErroNegocio('Já existem 5 recargas aguardando confirmação. Aguarde ou cancele uma delas.', 422);
    }
    const txid = `REC${req.cliente.id}${crypto.randomBytes(6).toString('hex').toUpperCase()}`.slice(0, 25);
    const pix = forma === 'pix'
      ? copiaECola({ chave: cfg.pix_chave, recebedor: cfg.pix_recebedor || cfg.nome_agencia, cidade: cfg.pix_cidade, valorCentavos: valor, txid, descricao: `Recarga ${req.cliente.nome}` })
      : null;
    const info = db.prepare(`INSERT INTO recargas (cliente_id, valor_centavos, forma, txid, copia_e_cola, observacao, solicitada_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(cid(req), valor, forma, txid, pix, v.opcional(req.body?.observacao, 'a observação', 300), req.usuario.id, agora());
    registrar(db, req, 'recarga_solicitada', { recarga_id: Number(info.lastInsertRowid), valor_centavos: valor, forma }, cid(req));
    const rec = db.prepare('SELECT * FROM recargas WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ recarga: await comPix(rec) });
  });

  r.post('/recargas/:id/cancelar', (req, res) => {
    const rec = db.prepare('SELECT * FROM recargas WHERE id = ? AND cliente_id = ?').get(Number(req.params.id), cid(req));
    if (!rec) throw naoEncontrado('Recarga');
    if (rec.status !== 'pendente') throw new ErroNegocio(`Esta recarga já está ${rec.status}.`, 409);
    db.prepare("UPDATE recargas SET status = 'cancelada', decidida_por = ?, decidida_em = ?, observacao = COALESCE(?, observacao) WHERE id = ?")
      .run(req.usuario.id, agora(), v.opcional(req.body?.motivo, 'o motivo', 300), rec.id);
    registrar(db, req, 'recarga_cancelada', { recarga_id: rec.id }, cid(req));
    res.json({ recarga: db.prepare('SELECT * FROM recargas WHERE id = ?').get(rec.id) });
  });

  r.post('/recargas/:id/confirmar', admin, (req, res) => {
    const rec = confirmarRecarga(db, req.usuario, Number(req.params.id), cid(req));
    registrar(db, req, 'recarga_confirmada', { recarga_id: rec.id, valor_centavos: rec.valor_centavos }, cid(req));
    res.json({ recarga: rec, saldo_centavos: saldoCarteira(db, cid(req)) });
  });

  // ---------- Saldo das campanhas (alocar / devolver) ----------
  r.get('/alocacoes', (req, res) => {
    res.json({
      alocacoes: db.prepare(`SELECT a.*, c.nome AS campanha_nome, c.plataforma, u.nome AS solicitada_por_nome FROM alocacoes a
        JOIN campanhas c ON c.id = a.campanha_id LEFT JOIN usuarios u ON u.id = a.solicitada_por
        WHERE a.cliente_id = ? ORDER BY a.id DESC LIMIT 200`).all(cid(req)),
    });
  });

  /** Pedido para mover saldo. Pedido do cliente ou da equipe fica pendente; o da admin já é a aprovação. */
  r.post('/alocacoes', (req, res) => {
    const c = campanha(req, req.body?.campanha_id);
    if (c.status === 'encerrada' && req.body?.tipo !== 'devolver') throw new ErroNegocio('Campanha encerrada não recebe saldo.', 422);
    const tipo = v.opcao(req.body?.tipo ?? 'alocar', 'o tipo', ['alocar', 'devolver']);
    const valor = v.centavos(req.body?.valor, 'o valor', { min: 1 });
    if (tipo === 'alocar' && valor > saldoCarteira(db, cid(req))) throw new ErroNegocio('O valor é maior que o saldo disponível na carteira. Faça uma recarga primeiro.', 422);
    if (tipo === 'devolver' && valor > saldoCampanha(db, cid(req), c.id).saldo) throw new ErroNegocio('O valor é maior que o saldo da campanha.', 422);
    const info = db.prepare(`INSERT INTO alocacoes (cliente_id, campanha_id, tipo, valor_centavos, observacao, solicitada_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(cid(req), c.id, tipo, valor, v.opcional(req.body?.observacao, 'a observação', 300), req.usuario.id, agora());
    const id = Number(info.lastInsertRowid);
    registrar(db, req, 'alocacao_solicitada', { alocacao_id: id, campanha_id: c.id, tipo, valor_centavos: valor }, cid(req));
    let alocacao = db.prepare('SELECT * FROM alocacoes WHERE id = ?').get(id);
    if (req.usuario.perfil === 'admin') {
      alocacao = aprovarAlocacao(db, req.usuario, id, cid(req));
      registrar(db, req, 'alocacao_aprovada', { alocacao_id: id }, cid(req));
    }
    res.status(201).json({ alocacao });
  });

  r.post('/alocacoes/:id/cancelar', (req, res) => {
    const a = db.prepare('SELECT * FROM alocacoes WHERE id = ? AND cliente_id = ?').get(Number(req.params.id), cid(req));
    if (!a) throw naoEncontrado('Pedido');
    if (a.status !== 'pendente') throw new ErroNegocio(`Este pedido já está ${a.status}.`, 409);
    db.prepare("UPDATE alocacoes SET status = 'cancelada', decidida_por = ?, decidida_em = ? WHERE id = ?").run(req.usuario.id, agora(), a.id);
    registrar(db, req, 'alocacao_cancelada', { alocacao_id: a.id }, cid(req));
    res.json({ alocacao: db.prepare('SELECT * FROM alocacoes WHERE id = ?').get(a.id) });
  });

  r.post('/alocacoes/:id/aprovar', admin, (req, res) => {
    const a = aprovarAlocacao(db, req.usuario, Number(req.params.id), cid(req));
    registrar(db, req, 'alocacao_aprovada', { alocacao_id: a.id }, cid(req));
    res.json({ alocacao: a });
  });

  r.post('/alocacoes/:id/recusar', admin, (req, res) => {
    const a = db.prepare('SELECT * FROM alocacoes WHERE id = ? AND cliente_id = ?').get(Number(req.params.id), cid(req));
    if (!a) throw naoEncontrado('Pedido');
    if (a.status !== 'pendente') throw new ErroNegocio(`Este pedido já está ${a.status}.`, 409);
    db.prepare("UPDATE alocacoes SET status = 'recusada', motivo = ?, decidida_por = ?, decidida_em = ? WHERE id = ?")
      .run(v.opcional(req.body?.motivo, 'o motivo', 300), req.usuario.id, agora(), a.id);
    registrar(db, req, 'alocacao_recusada', { alocacao_id: a.id }, cid(req));
    res.json({ alocacao: db.prepare('SELECT * FROM alocacoes WHERE id = ?').get(a.id) });
  });

  /** Ajuste manual na carteira (estorno, bônus, correção). Só a admin. */
  r.post('/ajustes', admin, (req, res) => {
    const valor = v.centavos(req.body?.valor, 'o valor', { min: -100_000_000_00 });
    if (!valor) throw new ErroNegocio('Informe um valor diferente de zero.', 422);
    const descricao = v.texto(req.body?.descricao, 'a descrição', 200);
    if (valor < 0 && saldoCarteira(db, cid(req)) + valor < 0) throw new ErroNegocio('O ajuste deixaria a carteira negativa.', 422);
    lancar(db, { cliente_id: cid(req), tipo: 'ajuste', valor_centavos: valor, descricao: `Ajuste: ${descricao}`, usuario_id: req.usuario.id });
    registrar(db, req, 'ajuste', { valor_centavos: valor, descricao }, cid(req));
    res.status(201).json({ saldo_centavos: saldoCarteira(db, cid(req)) });
  });

  // ---------- Campanhas e métricas (agência) ----------
  const dadosCampanha = (b, atual = {}) => ({
    nome: b.nome !== undefined ? v.texto(b.nome, 'o nome da campanha', 120) : atual.nome,
    plataforma: b.plataforma !== undefined ? v.opcao(b.plataforma, 'a plataforma', PLATAFORMAS) : atual.plataforma,
    objetivo: b.objetivo !== undefined ? v.opcional(b.objetivo, 'o objetivo', 120) : atual.objetivo ?? null,
    status: b.status !== undefined ? v.opcao(b.status, 'o status', STATUS) : atual.status ?? 'rascunho',
    orcamento_diario_centavos: b.orcamento_diario !== undefined ? v.centavos(b.orcamento_diario, 'o orçamento diário') : atual.orcamento_diario_centavos ?? 0,
    inicio: b.inicio !== undefined ? v.dataOpcional(b.inicio, 'a data de início') : atual.inicio ?? null,
    fim: b.fim !== undefined ? v.dataOpcional(b.fim, 'a data de fim') : atual.fim ?? null,
    id_externo: b.id_externo !== undefined ? v.opcional(b.id_externo, 'o id na plataforma', 80) : atual.id_externo ?? null,
  });

  r.post('/campanhas', equipe, (req, res) => {
    const d = dadosCampanha(req.body ?? {});
    if (!d.nome) throw new ErroNegocio('Informe o nome da campanha.', 422);
    if (!d.plataforma) throw new ErroNegocio('Informe a plataforma.', 422);
    const info = db.prepare(`INSERT INTO campanhas (cliente_id, nome, plataforma, objetivo, status, orcamento_diario_centavos, inicio, fim, id_externo, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(cid(req), d.nome, d.plataforma, d.objetivo, d.status, d.orcamento_diario_centavos, d.inicio, d.fim, d.id_externo, agora());
    registrar(db, req, 'campanha_criada', { campanha_id: Number(info.lastInsertRowid), ...d }, cid(req));
    res.status(201).json({ campanha: db.prepare('SELECT * FROM campanhas WHERE id = ?').get(info.lastInsertRowid) });
  });

  r.patch('/campanhas/:id', equipe, (req, res) => {
    const c = campanha(req, req.params.id);
    const d = dadosCampanha(req.body ?? {}, c);
    db.prepare(`UPDATE campanhas SET nome = ?, plataforma = ?, objetivo = ?, status = ?, orcamento_diario_centavos = ?, inicio = ?, fim = ?, id_externo = ? WHERE id = ?`)
      .run(d.nome, d.plataforma, d.objetivo, d.status, d.orcamento_diario_centavos, d.inicio, d.fim, d.id_externo, c.id);
    registrar(db, req, 'campanha_alterada', { campanha_id: c.id, ...d }, cid(req));
    res.json({ campanha: db.prepare('SELECT * FROM campanhas WHERE id = ?').get(c.id) });
  });

  r.put('/campanhas/:id/metricas', equipe, (req, res) => {
    const c = campanha(req, req.params.id);
    const linhas = Array.isArray(req.body?.linhas) ? req.body.linhas : [req.body ?? {}];
    if (linhas.length > 1000) throw new ErroNegocio('Envie até 1.000 dias por vez.', 413);
    const itens = linhas.map((l, i) => ({ campanha_id: c.id, ...metricas.linha(l, linhas.length > 1 ? i + 1 : null) }));
    const n = metricas.gravar(db, itens, 'manual');
    registrar(db, req, 'metricas_gravadas', { campanha_id: c.id, linhas: n }, cid(req));
    res.json({ gravadas: n });
  });

  r.post('/metricas/importar', equipe, (req, res) => {
    const { itens, erros } = metricas.lerCsv(db, cid(req), req.body?.csv);
    if (erros.length && !req.body?.ignorar_erros) throw new ErroNegocio(`Nada foi importado: ${erros.length} linha(s) com problema.`, 422, { erros: erros.slice(0, 50) });
    const n = metricas.gravar(db, itens, 'csv');
    registrar(db, req, 'metricas_importadas', { linhas: n, erros: erros.length }, cid(req));
    res.json({ gravadas: n, erros: erros.slice(0, 50) });
  });

  return r;
};
