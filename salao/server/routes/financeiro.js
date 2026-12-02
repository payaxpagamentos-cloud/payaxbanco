'use strict';

const express = require('express');
const { permitir } = require('../auth');
const { auditar } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { hoje, somarDias, local } = require('../lib/datas');
const { FORMAS, expediente } = require('../lib/agenda');

const equipe = permitir('admin', 'recepcao');

module.exports = (db) => {
  const r = express.Router();

  // ---------- Caixa do dia ----------
  r.get('/caixa', equipe, (req, res) => {
    const data = v.data(req.query.data || hoje());
    const movimentos = db.prepare(`SELECT c.*, u.nome AS usuario_nome FROM caixa c LEFT JOIN usuarios u ON u.id = c.criado_por
      WHERE c.data = ? ORDER BY c.id DESC`).all(data);
    const validos = movimentos.filter((m) => !m.estornado);
    const porForma = Object.fromEntries(FORMAS.map((f) => [f, { entradas: 0, saidas: 0 }]));
    for (const m of validos) porForma[m.forma][m.tipo === 'entrada' ? 'entradas' : 'saidas'] += m.valor_centavos;
    const entradas = validos.filter((m) => m.tipo === 'entrada').reduce((t, m) => t + m.valor_centavos, 0);
    const saidas = validos.filter((m) => m.tipo === 'saida').reduce((t, m) => t + m.valor_centavos, 0);
    // Atendimentos do dia que terminaram (ou estão em andamento) e ainda não tiveram baixa.
    const pendentes = db.prepare(`SELECT a.id, a.inicio_min, a.status, a.total_centavos, c.nome AS cliente_nome, p.nome AS profissional_nome
      FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id JOIN profissionais p ON p.id = a.profissional_id
      WHERE a.data = ? AND (a.status = 'em_atendimento' OR (a.status IN ('agendado','confirmado') AND a.fim_min <= ?))
      ORDER BY a.inicio_min`).all(data, data < local().data ? 1440 : data === local().data ? local().minutos : -1);
    res.json({ data, movimentos, por_forma: porForma, entradas, saidas, saldo: entradas - saidas, pendentes });
  });

  r.post('/caixa', equipe, (req, res) => {
    const b = req.body ?? {};
    const tipo = b.tipo === 'entrada' ? 'entrada' : 'saida';
    if (!FORMAS.includes(b.forma)) throw new ErroNegocio('Forma inválida.');
    const valor = v.centavos(b.valor_centavos, 'o valor', { min: 1 });
    const id = Number(db.prepare(`INSERT INTO caixa (data, tipo, forma, valor_centavos, descricao, categoria, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(v.data(b.data || hoje()), tipo, b.forma, valor, v.texto(b.descricao, 'a descrição', { max: 160 }),
      v.texto(b.categoria || (tipo === 'saida' ? 'despesa' : 'suprimento'), 'a categoria', { max: 40 }), req.usuario.id, new Date().toISOString()).lastInsertRowid);
    auditar(db, req.usuario.id, 'caixa.lancar', { id, tipo, valor });
    res.status(201).json({ id });
  });

  r.post('/caixa/:id/estornar', permitir('admin'), (req, res) => {
    const m = db.prepare('SELECT * FROM caixa WHERE id = ?').get(Number(req.params.id));
    if (!m) throw naoEncontrado('Lançamento');
    if (m.agendamento_id) throw new ErroNegocio('Este lançamento é de uma baixa: estorne pelo atendimento.');
    if (m.mensalidade_id) throw new ErroNegocio('Este lançamento é de uma mensalidade: estorne pela assinatura.');
    db.prepare('UPDATE caixa SET estornado = 1 WHERE id = ?').run(m.id);
    auditar(db, req.usuario.id, 'caixa.estornar', { id: m.id });
    res.json({ ok: true });
  });

  // ---------- Painel ----------
  r.get('/painel', equipe, (_req, res) => {
    const agora = local();
    const d = agora.data;
    const dia = db.prepare(`SELECT COUNT(*) FILTER (WHERE status NOT IN ('cancelado','faltou')) AS agendados,
      COUNT(*) FILTER (WHERE status = 'concluido') AS concluidos, COUNT(*) FILTER (WHERE status = 'em_atendimento') AS em_atendimento,
      COUNT(*) FILTER (WHERE status = 'faltou') AS faltas, COUNT(*) FILTER (WHERE origem = 'whatsapp' AND status NOT IN ('cancelado')) AS whatsapp,
      COALESCE(SUM(total_centavos) FILTER (WHERE status = 'concluido'), 0) AS faturado,
      COALESCE(SUM(total_centavos) FILTER (WHERE status NOT IN ('cancelado','faltou')), 0) AS previsto
      FROM agendamentos WHERE data = ?`).get(d);
    const inicioMes = `${d.slice(0, 7)}-01`;
    const mes = db.prepare(`SELECT COUNT(*) AS atendimentos, COALESCE(SUM(total_centavos), 0) AS faturado FROM agendamentos
      WHERE status = 'concluido' AND data BETWEEN ? AND ?`).get(inicioMes, d);
    const semana = [];
    for (let i = 6; i >= 0; i--) {
      const dd = somarDias(d, -i);
      semana.push({ data: dd, ...db.prepare("SELECT COUNT(*) AS atendimentos, COALESCE(SUM(total_centavos), 0) AS faturado FROM agendamentos WHERE status = 'concluido' AND data = ?").get(dd) });
    }
    const proximos = db.prepare(`SELECT a.id, a.data, a.inicio_min, a.fim_min, a.status, a.origem, c.nome AS cliente_nome, p.nome AS profissional_nome, p.cor AS profissional_cor,
      (SELECT group_concat(descricao, ' + ') FROM agendamento_itens WHERE agendamento_id = a.id AND tipo = 'servico') AS servicos
      FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id JOIN profissionais p ON p.id = a.profissional_id
      WHERE a.data = ? AND a.status IN ('agendado','confirmado','em_atendimento') AND a.fim_min > ? ORDER BY a.inicio_min LIMIT 8`).all(d, agora.minutos);
    const ocupacao = db.prepare(`SELECT p.id, p.nome, p.cor,
      (SELECT COUNT(*) FROM agendamentos a WHERE a.profissional_id = p.id AND a.data = ? AND a.status NOT IN ('cancelado','faltou')) AS atendimentos,
      (SELECT COALESCE(SUM(fim_min - inicio_min), 0) FROM agendamentos a WHERE a.profissional_id = p.id AND a.data = ? AND a.status NOT IN ('cancelado','faltou')) AS minutos
      FROM profissionais p WHERE p.ativo = 1 ORDER BY p.ordem, p.nome`).all(d, d);
    for (const o of ocupacao) {
      const e = expediente(db, o.id, d);
      const disponivel = e ? e.fim - e.inicio - (e.pausa ? e.pausa[1] - e.pausa[0] : 0) : 0;
      o.ocupacao_pct = disponivel ? Math.min(100, Math.round((o.minutos / disponivel) * 100)) : null;
    }
    const aniversariantes = db.prepare(`SELECT id, nome, telefone, nascimento FROM clientes WHERE ativo = 1 AND nascimento IS NOT NULL
      AND strftime('%m-%d', nascimento) BETWEEN ? AND ? ORDER BY strftime('%m-%d', nascimento) LIMIT 10`).all(d.slice(5), somarDias(d, 7).slice(5) < d.slice(5) ? '12-31' : somarDias(d, 7).slice(5));
    const estoqueBaixo = db.prepare('SELECT id, nome, estoque, estoque_minimo FROM produtos WHERE ativo = 1 AND estoque <= estoque_minimo ORDER BY estoque LIMIT 10').all();
    const conversas = db.prepare('SELECT COUNT(*) AS n FROM whatsapp_conversas WHERE nao_lidas > 0 OR humano = 1').get().n;
    res.json({ agora, dia, mes, semana, proximos, ocupacao, aniversariantes, estoque_baixo: estoqueBaixo, conversas_pendentes: conversas });
  });

  // ---------- Relatórios ----------
  const periodo = (q) => {
    const ate = v.data(q.ate || hoje());
    const de = v.data(q.de || `${ate.slice(0, 7)}-01`);
    if (de > ate) throw new ErroNegocio('Período inválido.');
    return [de, ate];
  };

  /** Comissões por profissional no período (sobre os itens de atendimentos com baixa) e o que já foi pago. */
  r.get('/relatorios/comissoes', (req, res) => {
    const [de, ate] = periodo(req.query);
    const somente = req.usuario.perfil === 'profissional' ? req.usuario.profissional_id : null;
    const linhas = db.prepare(`SELECT i.profissional_id AS id, COUNT(DISTINCT a.id) AS atendimentos,
        COALESCE(SUM(i.preco_centavos * i.quantidade) FILTER (WHERE i.tipo = 'servico'), 0) AS servicos_centavos,
        COALESCE(SUM(i.preco_centavos * i.quantidade) FILTER (WHERE i.tipo = 'produto'), 0) AS produtos_centavos,
        COALESCE(SUM(i.comissao_centavos), 0) AS comissao_centavos
      FROM agendamento_itens i JOIN agendamentos a ON a.id = i.agendamento_id
      WHERE a.status = 'concluido' AND a.data BETWEEN ? AND ? GROUP BY i.profissional_id`).all(de, ate);
    const mapa = new Map(linhas.map((l) => [l.id, l]));
    // Profissionais ativos aparecem mesmo zerados; inativos, só se tiveram movimento no período.
    const todos = db.prepare('SELECT id, nome, cor, ativo FROM profissionais WHERE (? IS NULL OR id = ?) ORDER BY ordem, nome').all(somente, somente)
      .filter((p) => p.ativo || mapa.has(p.id));
    const pagas = db.prepare('SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM comissoes_pagas WHERE profissional_id = ? AND de >= ? AND ate <= ?');
    const resultado = todos.map((p) => ({ atendimentos: 0, servicos_centavos: 0, produtos_centavos: 0, comissao_centavos: 0, ...p, ...mapa.get(p.id) }))
      .map((l) => ({ ...l, pago_centavos: pagas.get(l.id, de, ate).v }))
      .sort((a, b) => b.comissao_centavos - a.comissao_centavos);
    const detalhes = somente || req.query.profissional_id ? db.prepare(`SELECT a.id AS agendamento_id, a.data, c.nome AS cliente_nome, i.descricao, i.quantidade,
        i.preco_centavos, i.comissao_pct, i.comissao_centavos FROM agendamento_itens i JOIN agendamentos a ON a.id = i.agendamento_id
        JOIN clientes c ON c.id = a.cliente_id WHERE a.status = 'concluido' AND a.data BETWEEN ? AND ? AND i.profissional_id = ? ORDER BY a.data, a.inicio_min`)
      .all(de, ate, somente ?? Number(req.query.profissional_id)) : [];
    const historico = db.prepare(`SELECT cp.*, p.nome AS profissional_nome FROM comissoes_pagas cp JOIN profissionais p ON p.id = cp.profissional_id
      WHERE (? IS NULL OR cp.profissional_id = ?) ORDER BY cp.pago_em DESC LIMIT 30`).all(somente, somente);
    res.json({ de, ate, profissionais: resultado, detalhes, historico });
  });

  r.post('/relatorios/comissoes/pagar', permitir('admin'), (req, res) => {
    const b = req.body ?? {};
    const [de, ate] = periodo(b);
    const pid = v.inteiro(b.profissional_id, 'o profissional', { min: 1 });
    const valor = v.centavos(b.valor_centavos, 'o valor', { min: 1 });
    const prof = db.prepare('SELECT nome FROM profissionais WHERE id = ?').get(pid);
    if (!prof) throw naoEncontrado('Profissional');
    const agora = new Date().toISOString();
    db.prepare('INSERT INTO comissoes_pagas (profissional_id, de, ate, valor_centavos, observacao, pago_por, pago_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(pid, de, ate, valor, v.texto(b.observacao, 'a observação', { max: 200, obrigatorio: false }), req.usuario.id, agora);
    if (b.lancar_caixa !== false && FORMAS.includes(b.forma || 'pix')) {
      db.prepare(`INSERT INTO caixa (data, tipo, forma, valor_centavos, descricao, categoria, criado_por, criado_em) VALUES (?, 'saida', ?, ?, ?, 'comissao', ?, ?)`)
        .run(hoje(), b.forma || 'pix', valor, `Comissão ${prof.nome} (${de} a ${ate})`, req.usuario.id, agora);
    }
    auditar(db, req.usuario.id, 'comissao.pagar', { pid, de, ate, valor });
    res.status(201).json({ ok: true });
  });

  /** Faturamento por dia, por forma de pagamento, ranking de serviços e de clientes. */
  r.get('/relatorios/geral', equipe, (req, res) => {
    const [de, ate] = periodo(req.query);
    const resumo = db.prepare(`SELECT COUNT(*) FILTER (WHERE status = 'concluido') AS atendimentos,
      COALESCE(SUM(total_centavos) FILTER (WHERE status = 'concluido'), 0) AS faturado,
      COALESCE(SUM(desconto_centavos) FILTER (WHERE status = 'concluido'), 0) AS descontos,
      COUNT(*) FILTER (WHERE status = 'cancelado') AS cancelados, COUNT(*) FILTER (WHERE status = 'faltou') AS faltas,
      COUNT(*) FILTER (WHERE origem = 'whatsapp') AS pelo_whatsapp, COUNT(DISTINCT cliente_id) FILTER (WHERE status = 'concluido') AS clientes
      FROM agendamentos WHERE data BETWEEN ? AND ?`).get(de, ate);
    resumo.ticket_medio = resumo.atendimentos ? Math.round(resumo.faturado / resumo.atendimentos) : 0;
    resumo.comissoes = db.prepare(`SELECT COALESCE(SUM(i.comissao_centavos), 0) AS v FROM agendamento_itens i JOIN agendamentos a ON a.id = i.agendamento_id
      WHERE a.status = 'concluido' AND a.data BETWEEN ? AND ?`).get(de, ate).v;
    resumo.despesas = db.prepare("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM caixa WHERE tipo = 'saida' AND estornado = 0 AND data BETWEEN ? AND ?").get(de, ate).v;
    const porDia = db.prepare(`SELECT data, COUNT(*) AS atendimentos, SUM(total_centavos) AS faturado FROM agendamentos
      WHERE status = 'concluido' AND data BETWEEN ? AND ? GROUP BY data ORDER BY data`).all(de, ate);
    const porForma = db.prepare(`SELECT forma, SUM(valor_centavos) AS total FROM caixa WHERE tipo = 'entrada' AND estornado = 0 AND agendamento_id IS NOT NULL
      AND data BETWEEN ? AND ? GROUP BY forma ORDER BY total DESC`).all(de, ate);
    const servicos = db.prepare(`SELECT i.descricao, i.tipo, SUM(i.quantidade) AS quantidade, SUM(i.preco_centavos * i.quantidade) AS total
      FROM agendamento_itens i JOIN agendamentos a ON a.id = i.agendamento_id WHERE a.status = 'concluido' AND a.data BETWEEN ? AND ?
      GROUP BY i.tipo, COALESCE(i.servico_id, -i.produto_id) ORDER BY total DESC LIMIT 15`).all(de, ate);
    const clientes = db.prepare(`SELECT c.id, c.nome, COUNT(*) AS visitas, SUM(a.total_centavos) AS total FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id
      WHERE a.status = 'concluido' AND a.data BETWEEN ? AND ? GROUP BY c.id ORDER BY total DESC LIMIT 10`).all(de, ate);
    res.json({ de, ate, resumo, por_dia: porDia, por_forma: porForma, servicos, clientes });
  });

  return r;
};
