'use strict';

const express = require('express');
const { permitir } = require('../auth');
const { transacao, auditar } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const b = require('../lib/beneficios');
const { local, somarDias } = require('../lib/datas');
const { FORMAS } = require('../lib/agenda');

const equipe = permitir('admin', 'recepcao');
const admin = permitir('admin');

module.exports = (db) => {
  const r = express.Router();
  r.use(['/fidelidade', '/planos', '/assinaturas', '/mensalidades'], equipe);
  const agora = () => new Date().toISOString();

  // ================================================================ Fidelidade
  r.get('/fidelidade/resumo', (_req, res) => {
    const t = db.prepare(`SELECT COALESCE(SUM(pontos) FILTER (WHERE tipo = 'ganho'), 0) AS emitidos,
      COALESCE(-SUM(pontos) FILTER (WHERE tipo = 'resgate'), 0) AS resgatados, COUNT(*) FILTER (WHERE tipo = 'resgate') AS resgates
      FROM fidelidade_movimentos`).get();
    const clientes = db.prepare(`SELECT c.id, c.nome, c.telefone, SUM(f.pontos) AS saldo, MAX(f.criado_em) AS ultimo
      FROM fidelidade_movimentos f JOIN clientes c ON c.id = f.cliente_id WHERE c.ativo = 1 GROUP BY c.id HAVING saldo <> 0 ORDER BY saldo DESC LIMIT 200`).all();
    const emCirculacao = clientes.reduce((s, c) => s + c.saldo, 0);
    res.json({ ...t, em_circulacao: emCirculacao, clientes });
  });

  r.get('/fidelidade/recompensas', (_req, res) => res.json(db.prepare(`SELECT r.*, s.nome AS servico_nome,
    (SELECT COUNT(*) FROM fidelidade_movimentos f WHERE f.recompensa_id = r.id AND f.tipo = 'resgate') AS resgates
    FROM recompensas r LEFT JOIN servicos s ON s.id = r.servico_id ORDER BY r.ativo DESC, r.pontos`).all()));

  function dadosRecompensa(x) {
    const tipo = x.tipo === 'servico' ? 'servico' : 'desconto';
    const d = {
      nome: v.texto(x.nome, 'o nome da recompensa', { max: 80 }),
      pontos: v.inteiro(x.pontos, 'os pontos', { min: 1, max: 1_000_000 }),
      tipo,
      valor_centavos: tipo === 'desconto' ? v.centavos(x.valor_centavos, 'o valor do desconto', { min: 1 }) : 0,
      servico_id: tipo === 'servico' ? v.inteiro(x.servico_id, 'o serviço', { min: 1 }) : null,
      ativo: v.booleano(x.ativo ?? 1),
    };
    if (d.servico_id && !db.prepare('SELECT 1 FROM servicos WHERE id = ?').get(d.servico_id)) throw new ErroNegocio('Serviço inválido.');
    return d;
  }
  r.post('/fidelidade/recompensas', admin, (req, res) => {
    const d = dadosRecompensa(req.body ?? {});
    const id = Number(db.prepare(`INSERT INTO recompensas (nome, pontos, tipo, valor_centavos, servico_id, ativo, criado_em)
      VALUES (:nome, :pontos, :tipo, :valor_centavos, :servico_id, :ativo, :criado_em)`).run({ ...d, criado_em: agora() }).lastInsertRowid);
    res.status(201).json({ id });
  });
  r.put('/fidelidade/recompensas/:id', admin, (req, res) => {
    const d = dadosRecompensa(req.body ?? {});
    if (!db.prepare(`UPDATE recompensas SET nome = :nome, pontos = :pontos, tipo = :tipo, valor_centavos = :valor_centavos, servico_id = :servico_id,
      ativo = :ativo WHERE id = :id`).run({ ...d, id: Number(req.params.id) }).changes) throw naoEncontrado('Recompensa');
    res.json({ ok: true });
  });

  r.get('/fidelidade/clientes/:id', (req, res) => {
    const id = Number(req.params.id);
    res.json({
      saldo: b.saldoPontos(db, id),
      extrato: db.prepare(`SELECT f.*, u.nome AS usuario_nome FROM fidelidade_movimentos f LEFT JOIN usuarios u ON u.id = f.usuario_id
        WHERE f.cliente_id = ? ORDER BY f.id DESC LIMIT 100`).all(id),
    });
  });
  r.post('/fidelidade/clientes/:id/ajuste', admin, (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(id)) throw naoEncontrado('Cliente');
    const pontos = v.inteiro(req.body?.pontos, 'os pontos', { min: -1_000_000, max: 1_000_000 });
    if (!pontos) throw new ErroNegocio('Informe uma quantidade diferente de zero.');
    if (b.saldoPontos(db, id) + pontos < 0) throw new ErroNegocio('O saldo de pontos não pode ficar negativo.');
    db.prepare(`INSERT INTO fidelidade_movimentos (cliente_id, tipo, pontos, descricao, usuario_id, criado_em) VALUES (?, 'ajuste', ?, ?, ?, ?)`)
      .run(id, pontos, v.texto(req.body?.descricao, 'o motivo', { max: 160 }), req.usuario.id, agora());
    auditar(db, req.usuario.id, 'fidelidade.ajuste', { cliente: id, pontos });
    res.status(201).json({ saldo: b.saldoPontos(db, id) });
  });

  // ================================================================ Planos
  const listarPlanos = (todos) => db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM assinaturas a WHERE a.plano_id = p.id AND a.status = 'ativa') AS assinantes
    FROM planos p ${todos ? '' : 'WHERE ativo = 1'} ORDER BY p.ativo DESC, p.preco_centavos`).all().map((p) => ({ ...b.planoCompleto(db, p.id), assinantes: p.assinantes }));
  r.get('/planos', (req, res) => res.json(listarPlanos(req.query.todos === '1')));

  function salvarPlano(id, x) {
    const d = {
      nome: v.texto(x.nome, 'o nome do plano', { max: 80 }),
      descricao: v.texto(x.descricao, 'a descrição', { max: 300, obrigatorio: false }),
      preco_centavos: v.centavos(x.preco_centavos, 'o preço mensal'),
      desconto_servicos_pct: v.percentual(x.desconto_servicos_pct ?? 0, 'o desconto em serviços'),
      desconto_produtos_pct: v.percentual(x.desconto_produtos_pct ?? 0, 'o desconto em produtos'),
      ativo: v.booleano(x.ativo ?? 1),
    };
    const servicos = (x.servicos ?? []).map((s) => [v.inteiro(s.servico_id, 'o serviço', { min: 1 }), v.inteiro(s.quantidade ?? 0, 'a quantidade', { min: 0, max: 999 })]);
    return transacao(db, () => {
      let pid = id;
      if (id) {
        if (!db.prepare(`UPDATE planos SET nome = :nome, descricao = :descricao, preco_centavos = :preco_centavos, desconto_servicos_pct = :desconto_servicos_pct,
          desconto_produtos_pct = :desconto_produtos_pct, ativo = :ativo WHERE id = :id`).run({ ...d, id }).changes) throw naoEncontrado('Plano');
      } else {
        pid = Number(db.prepare(`INSERT INTO planos (nome, descricao, preco_centavos, desconto_servicos_pct, desconto_produtos_pct, ativo, criado_em)
          VALUES (:nome, :descricao, :preco_centavos, :desconto_servicos_pct, :desconto_produtos_pct, :ativo, :criado_em)`).run({ ...d, criado_em: agora() }).lastInsertRowid);
      }
      if (Array.isArray(x.servicos)) {
        db.prepare('DELETE FROM plano_servicos WHERE plano_id = ?').run(pid);
        const ins = db.prepare('INSERT OR REPLACE INTO plano_servicos (plano_id, servico_id, quantidade) SELECT ?, id, ? FROM servicos WHERE id = ?');
        for (const [sid, q] of servicos) ins.run(pid, q, sid);
      }
      return pid;
    });
  }
  r.post('/planos', admin, (req, res) => res.status(201).json({ id: salvarPlano(null, req.body ?? {}) }));
  r.put('/planos/:id', admin, (req, res) => { salvarPlano(Number(req.params.id), req.body ?? {}); res.json({ ok: true }); });

  // ================================================================ Assinaturas
  r.get('/assinaturas', (req, res) => {
    const hoje = local().data;
    b.gerarMensalidades(db, hoje);
    const lista = db.prepare(`SELECT a.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, p.nome AS plano_nome,
      (SELECT MIN(vencimento) FROM mensalidades m WHERE m.assinatura_id = a.id AND m.status = 'pendente') AS proximo_vencimento,
      (SELECT COALESCE(SUM(valor_centavos), 0) FROM mensalidades m WHERE m.assinatura_id = a.id AND m.status = 'pendente' AND m.vencimento < ?) AS em_atraso_centavos
      FROM assinaturas a JOIN clientes c ON c.id = a.cliente_id JOIN planos p ON p.id = a.plano_id
      ORDER BY a.status = 'cancelada', c.nome`).all(hoje).map((a) => ({ ...a, situacao: b.situacao(db, a, hoje) }));
    const filtradas = req.query.status ? lista.filter((a) => a.situacao === req.query.status || a.status === req.query.status) : lista;
    const ativas = lista.filter((a) => a.status === 'ativa');
    const comp = hoje.slice(0, 7);
    const mes = db.prepare(`SELECT COALESCE(SUM(valor_centavos) FILTER (WHERE status = 'paga'), 0) AS recebido,
      COALESCE(SUM(valor_centavos) FILTER (WHERE status = 'pendente'), 0) AS a_receber FROM mensalidades WHERE competencia = ?`).get(comp);
    res.json({
      resumo: { ativas: ativas.length, recorrente_centavos: ativas.reduce((t, a) => t + a.preco_centavos, 0), atrasadas: ativas.filter((a) => a.situacao === 'atrasada').length, ...mes },
      assinaturas: filtradas,
    });
  });

  r.post('/assinaturas', (req, res) => {
    const x = req.body ?? {};
    const clienteId = v.inteiro(x.cliente_id, 'o cliente', { min: 1 });
    const plano = db.prepare('SELECT * FROM planos WHERE id = ? AND ativo = 1').get(Number(x.plano_id));
    if (!plano) throw new ErroNegocio('Plano inválido.');
    if (!db.prepare('SELECT 1 FROM clientes WHERE id = ? AND ativo = 1').get(clienteId)) throw new ErroNegocio('Cliente inválido.');
    if (db.prepare("SELECT 1 FROM assinaturas WHERE cliente_id = ? AND status <> 'cancelada'").get(clienteId)) throw new ErroNegocio('Este cliente já tem uma assinatura. Cancele a atual para trocar de plano.', 409);
    const inicio = v.data(x.inicio || local().data, 'o início');
    const dia = v.inteiro(x.dia_vencimento ?? Math.min(28, Number(inicio.slice(8, 10))), 'o dia de vencimento', { min: 1, max: 28 });
    const preco = x.preco_centavos !== undefined && x.preco_centavos !== '' ? v.centavos(x.preco_centavos, 'o valor mensal') : plano.preco_centavos;
    const id = transacao(db, () => {
      const novo = Number(db.prepare(`INSERT INTO assinaturas (cliente_id, plano_id, inicio, dia_vencimento, preco_centavos, observacoes, criado_por, criado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(clienteId, plano.id, inicio, dia, preco, v.texto(x.observacoes, 'as observações', { max: 300, obrigatorio: false }), req.usuario.id, agora()).lastInsertRowid);
      b.gerarMensalidades(db, local().data > inicio ? local().data : inicio);
      return novo;
    });
    auditar(db, req.usuario.id, 'assinatura.criar', { id, plano: plano.id });
    res.status(201).json({ id });
  });

  r.get('/assinaturas/:id', (req, res) => {
    const a = db.prepare(`SELECT a.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone FROM assinaturas a JOIN clientes c ON c.id = a.cliente_id WHERE a.id = ?`).get(Number(req.params.id));
    if (!a) throw naoEncontrado('Assinatura');
    b.gerarMensalidades(db);
    const comp = local().data.slice(0, 7);
    const usados = b.usosNoMes(db, a.id, comp);
    const plano = b.planoCompleto(db, a.plano_id);
    res.json({
      ...a, situacao: b.situacao(db, a), plano,
      uso_mes: plano.servicos.map((s) => ({ ...s, usados: usados.get(s.servico_id) ?? 0 })),
      mensalidades: db.prepare('SELECT * FROM mensalidades WHERE assinatura_id = ? ORDER BY competencia DESC').all(a.id),
      usos: db.prepare(`SELECT u.*, s.nome AS servico_nome, ag.data FROM assinatura_usos u JOIN servicos s ON s.id = u.servico_id JOIN agendamentos ag ON ag.id = u.agendamento_id
        WHERE u.assinatura_id = ? ORDER BY u.id DESC LIMIT 50`).all(a.id),
    });
  });

  r.post('/assinaturas/:id/status', (req, res) => {
    const status = String(req.body?.status ?? '');
    if (!['ativa', 'suspensa', 'cancelada'].includes(status)) throw new ErroNegocio('Situação inválida.');
    const a = db.prepare('SELECT * FROM assinaturas WHERE id = ?').get(Number(req.params.id));
    if (!a) throw naoEncontrado('Assinatura');
    if (a.status === 'cancelada') throw new ErroNegocio('Assinatura cancelada não pode ser reativada: crie uma nova.');
    transacao(db, () => {
      db.prepare('UPDATE assinaturas SET status = ?, cancelada_em = CASE WHEN ? = \'cancelada\' THEN ? ELSE NULL END WHERE id = ?').run(status, status, agora(), a.id);
      // Ao cancelar, as mensalidades futuras deixam de existir; as vencidas continuam a receber.
      if (status === 'cancelada') db.prepare("UPDATE mensalidades SET status = 'cancelada' WHERE assinatura_id = ? AND status = 'pendente' AND vencimento > ?").run(a.id, local().data);
    });
    auditar(db, req.usuario.id, 'assinatura.status', { id: a.id, status });
    res.json({ ok: true });
  });

  // ================================================================ Mensalidades
  r.get('/mensalidades', (req, res) => {
    b.gerarMensalidades(db);
    const hoje = local().data;
    const status = req.query.status || 'pendente';
    res.json(db.prepare(`SELECT m.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, p.nome AS plano_nome
      FROM mensalidades m JOIN assinaturas a ON a.id = m.assinatura_id JOIN clientes c ON c.id = a.cliente_id JOIN planos p ON p.id = a.plano_id
      WHERE m.status = ? AND (? <> 'pendente' OR m.vencimento <= ?) ORDER BY m.vencimento ${status === 'paga' ? 'DESC' : ''} LIMIT 300`)
      .all(status, status, somarDias(hoje, 10)));
  });

  r.post('/mensalidades/:id/pagar', (req, res) => {
    const forma = req.body?.forma;
    if (!FORMAS.includes(forma)) throw new ErroNegocio('Forma de pagamento inválida.');
    const m = db.prepare(`SELECT m.*, c.nome AS cliente_nome, p.nome AS plano_nome FROM mensalidades m JOIN assinaturas a ON a.id = m.assinatura_id
      JOIN clientes c ON c.id = a.cliente_id JOIN planos p ON p.id = a.plano_id WHERE m.id = ?`).get(Number(req.params.id));
    if (!m) throw naoEncontrado('Mensalidade');
    if (m.status !== 'pendente') throw new ErroNegocio('Esta mensalidade não está em aberto.');
    transacao(db, () => {
      db.prepare("UPDATE mensalidades SET status = 'paga', forma = ?, pago_em = ?, pago_por = ? WHERE id = ?").run(forma, agora(), req.usuario.id, m.id);
      if (m.valor_centavos > 0) {
        db.prepare(`INSERT INTO caixa (data, tipo, forma, valor_centavos, descricao, categoria, mensalidade_id, criado_por, criado_em)
          VALUES (?, 'entrada', ?, ?, ?, 'assinatura', ?, ?, ?)`).run(local().data, forma, m.valor_centavos, `Mensalidade ${m.competencia} — ${m.plano_nome} — ${m.cliente_nome}`, m.id, req.usuario.id, agora());
      }
    });
    auditar(db, req.usuario.id, 'mensalidade.pagar', { id: m.id });
    res.json({ ok: true });
  });

  r.post('/mensalidades/:id/estornar', admin, (req, res) => {
    const m = db.prepare('SELECT * FROM mensalidades WHERE id = ?').get(Number(req.params.id));
    if (!m) throw naoEncontrado('Mensalidade');
    if (m.status !== 'paga') throw new ErroNegocio('Esta mensalidade não está paga.');
    transacao(db, () => {
      db.prepare("UPDATE mensalidades SET status = 'pendente', forma = NULL, pago_em = NULL, pago_por = NULL WHERE id = ?").run(m.id);
      db.prepare('UPDATE caixa SET estornado = 1 WHERE mensalidade_id = ?').run(m.id);
    });
    auditar(db, req.usuario.id, 'mensalidade.estornar', { id: m.id });
    res.json({ ok: true });
  });

  /** Fidelidade e assinatura de um cliente (ficha do cliente). */
  r.get('/clientes/:id/beneficios', equipe, (req, res) => {
    const id = Number(req.params.id);
    const m = b.modulos(db);
    res.json({
      fidelidade: m.fidelidade ? { saldo: b.saldoPontos(db, id) } : null,
      assinatura: m.assinatura ? b.assinaturaDoCliente(db, id) : null,
    });
  });

  return r;
};
