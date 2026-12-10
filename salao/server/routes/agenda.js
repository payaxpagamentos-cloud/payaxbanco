'use strict';

const express = require('express');
const { permitir } = require('../auth');
const { auditar } = require('../db');
const agenda = require('../lib/agenda');
const whatsapp = require('../lib/whatsapp');
const encaixes = require('../lib/encaixes');
const { lerConfig } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { local, hoje, somarDias, diaSemana } = require('../lib/datas');
const { normalizar } = require('../lib/telefone');
const { beneficios } = require('../lib/beneficios');

const equipe = permitir('admin', 'recepcao');

module.exports = (db) => {
  const r = express.Router();

  /** Profissional só enxerga a própria agenda. */
  const proprio = (req, profissionalId) => {
    if (req.usuario.perfil === 'profissional' && Number(profissionalId) !== req.usuario.profissional_id) {
      throw new ErroNegocio('Você só tem acesso à sua própria agenda.', 403);
    }
  };
  const carregar = (req) => {
    const ag = agenda.detalhe(db, Number(req.params.id));
    proprio(req, ag.profissional_id);
    return ag;
  };

  const listar = (where, ...params) => db.prepare(`${agenda.SQL_DETALHE} WHERE ${where} ORDER BY a.data, a.inicio_min`).all(...params);

  /** Agenda geral do dia: colunas por profissional, com expediente, agendamentos e bloqueios. */
  r.get('/agenda/dia', (req, res) => {
    const data = v.data(req.query.data || hoje());
    let profs = db.prepare('SELECT id, nome, especialidade, cor FROM profissionais WHERE ativo = 1 ORDER BY ordem, nome').all();
    if (req.usuario.perfil === 'profissional') profs = profs.filter((p) => p.id === req.usuario.profissional_id);
    const ids = new Set(profs.map((p) => p.id));
    const profissionais = profs.map((p) => ({ ...p, expediente: agenda.expediente(db, p.id, data) }));
    const agendamentos = listar('a.data = ?', data).filter((a) => ids.has(a.profissional_id));
    const bloqueios = db.prepare('SELECT * FROM bloqueios WHERE data = ? ORDER BY inicio_min').all(data)
      .filter((b) => b.profissional_id === null || ids.has(b.profissional_id));
    const ativos = agendamentos.filter((a) => !['cancelado', 'faltou'].includes(a.status));
    res.json({
      data, dia_semana: diaSemana(data), agora: local(), profissionais, agendamentos, bloqueios,
      resumo: {
        total: ativos.length,
        concluidos: ativos.filter((a) => a.status === 'concluido').length,
        em_atendimento: ativos.filter((a) => a.status === 'em_atendimento').length,
        previsto_centavos: ativos.reduce((t, a) => t + a.total_centavos, 0),
        faturado_centavos: ativos.filter((a) => a.status === 'concluido').reduce((t, a) => t + a.total_centavos, 0),
      },
    });
  });

  /**
   * Tela de Atendimento (balcão): o que cada profissional está fazendo agora, vagas de hoje,
   * fila do dia, atendimentos para dar baixa e os agendamentos mais recentes (inclusive pelo WhatsApp).
   */
  r.get('/recepcao', equipe, (_req, res) => {
    const agora = local();
    const hoje = agora.data;
    const min = agora.minutos;
    const doDia = listar('a.data = ?', hoje);
    const ativos = doDia.filter((a) => !['cancelado', 'faltou'].includes(a.status));
    const profs = db.prepare('SELECT id, nome, especialidade, cor FROM profissionais WHERE ativo = 1 ORDER BY ordem, nome').all();
    const passo = Number(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'intervalo_agenda_min'").get()?.valor) || 30;
    const profissionais = profs.map((p) => {
      const exp = agenda.expediente(db, p.id, hoje);
      const meus = ativos.filter((a) => a.profissional_id === p.id);
      const atual = meus.find((a) => a.status === 'em_atendimento') ?? null;
      const proximo = meus.find((a) => ['agendado', 'confirmado'].includes(a.status) && a.fim_min > min && a !== atual) ?? null;
      const ocup = agenda.ocupados(db, p.id, hoje);
      const bloqueioAgora = ocup.find((o) => o.tipo === 'bloqueio' && o.ini <= min && min < o.fim);
      let status;
      if (atual) status = 'atendendo';
      else if (!exp) status = 'folga';
      else if (min < exp.inicio) status = 'chega';
      else if (min >= exp.fim) status = 'encerrou';
      else if (exp.pausa && min >= exp.pausa[0] && min < exp.pausa[1]) status = 'intervalo';
      else if (bloqueioAgora) status = 'bloqueado';
      else if (proximo && proximo.inicio_min <= min) status = 'aguardando';
      else status = 'livre';
      // Livre até: o próximo compromisso (agendamento, pausa ou bloqueio) ou o fim do expediente.
      const proximosOcupados = ocup.filter((o) => o.ini > min).map((o) => o.ini);
      const livreAte = status === 'livre' ? Math.min(exp.fim, ...proximosOcupados) : null;
      const vagas = agenda.horariosLivres(db, p.id, hoje, passo, { agora, antecedencia: 0 }).slice(0, 10);
      return { ...p, status, expediente: exp, atual, proximo, livre_ate: livreAte, vagas, atendimentos_hoje: meus.length,
        concluidos: meus.filter((a) => a.status === 'concluido').length };
    });
    const fila = ativos.filter((a) => ['agendado', 'confirmado'].includes(a.status))
      .map((a) => ({ ...a, atraso_min: a.inicio_min < min ? min - a.inicio_min : 0 }));
    const emAtendimento = ativos.filter((a) => a.status === 'em_atendimento')
      .map((a) => ({ ...a, passou_do_horario: a.fim_min <= min }));
    const recentes = db.prepare(`${agenda.SQL_DETALHE.replace('FROM agendamentos a', ', u.nome AS criado_por_nome FROM agendamentos a')}
      LEFT JOIN usuarios u ON u.id = a.criado_por WHERE a.criado_em >= ? ORDER BY a.criado_em DESC, a.id DESC LIMIT 15`)
      .all(new Date(Date.now() - 7 * 86_400_000).toISOString());
    const cfg = lerConfig(db);
    // Saíram da fila hoje: cancelados (pelo cliente ou pela recepção) e faltas, os mais recentes primeiro.
    const saidas = db.prepare(`${agenda.SQL_DETALHE} WHERE a.data = ? AND a.status IN ('cancelado','faltou') ORDER BY a.cancelado_em DESC LIMIT 8`).all(hoje);
    res.json({
      agora,
      encaixes: cfg.encaixe_whatsapp === '1' ? encaixes.listar(db, { agora }) : [],
      saidas,
      tolerancia_falta: cfg.falta_automatica === '1' ? Number(cfg.falta_tolerancia_min) || 10 : null,
      resumo: {
        agendamentos: ativos.length,
        em_atendimento: emAtendimento.length,
        concluidos: ativos.filter((a) => a.status === 'concluido').length,
        na_fila: fila.length,
        faturado_centavos: ativos.filter((a) => a.status === 'concluido').reduce((t, a) => t + a.total_centavos, 0),
        // Marcados pelo robô desde a meia-noite (no fuso do salão), para qualquer data.
        whatsapp_hoje: db.prepare("SELECT COUNT(*) AS n FROM agendamentos WHERE origem = 'whatsapp' AND criado_em >= ?").get(new Date(Date.now() - (min + 1) * 60_000).toISOString()).n,
        conversas_pendentes: db.prepare('SELECT COUNT(*) AS n FROM whatsapp_conversas WHERE nao_lidas > 0 OR humano = 1').get().n,
      },
      profissionais, fila, em_atendimento: emAtendimento, recentes,
    });
  });

  /** Pedidos de encaixe feitos pelo WhatsApp. */
  r.get('/encaixes', equipe, (_req, res) => res.json(encaixes.listar(db)));
  r.post('/encaixes/:id/aprovar', equipe, (req, res) => {
    const b = req.body ?? {};
    const ag = encaixes.aprovar(db, Number(req.params.id), {
      profissionalId: v.inteiro(b.profissional_id, 'o profissional', { min: 1 }),
      inicio: b.inicio_min !== undefined || b.hora ? v.horario(b.inicio_min ?? b.hora) : undefined,
      usuarioId: req.usuario.id,
    });
    auditar(db, req.usuario.id, 'encaixe.aprovar', { pedido: Number(req.params.id), agendamento: ag.id });
    res.json(ag);
  });
  r.post('/encaixes/:id/recusar', equipe, (req, res) => {
    const p = encaixes.recusar(db, Number(req.params.id));
    auditar(db, req.usuario.id, 'encaixe.recusar', { pedido: p.id });
    res.json(p);
  });
  /** Confere agora as faltas (o sistema também confere sozinho a cada minuto). */
  r.post('/faltas/verificar', equipe, (_req, res) => res.json({ marcados: encaixes.marcarFaltas(db) }));

  /** Agenda de um profissional na semana (7 dias a partir de `inicio`). */
  r.get('/agenda/profissional/:id', (req, res) => {
    const pid = Number(req.params.id);
    proprio(req, pid);
    const prof = db.prepare('SELECT id, nome, especialidade, cor, comissao_pct FROM profissionais WHERE id = ?').get(pid);
    if (!prof) throw naoEncontrado('Profissional');
    const inicio = v.data(req.query.inicio || hoje());
    const dias = Array.from({ length: 7 }, (_, i) => somarDias(inicio, i));
    res.json({
      profissional: prof,
      dias: dias.map((d) => ({ data: d, expediente: agenda.expediente(db, pid, d) })),
      agendamentos: listar('a.profissional_id = ? AND a.data BETWEEN ? AND ?', pid, dias[0], dias[6]),
      bloqueios: db.prepare('SELECT * FROM bloqueios WHERE data BETWEEN ? AND ? AND (profissional_id IS NULL OR profissional_id = ?) ORDER BY data, inicio_min').all(dias[0], dias[6], pid),
    });
  });

  /** Horários livres para encaixar serviços (soma das durações). */
  r.get('/agenda/livres', equipe, (req, res) => {
    const pid = v.inteiro(req.query.profissional_id, 'o profissional', { min: 1 });
    const data = v.data(req.query.data);
    const ids = String(req.query.servicos ?? '').split(',').map(Number).filter(Boolean);
    const duracao = ids.length
      ? ids.reduce((t, id) => t + (db.prepare('SELECT duracao_min FROM servicos WHERE id = ?').get(id)?.duracao_min ?? 0), 0)
      : v.inteiro(req.query.duracao ?? 30, 'a duração', { min: 5, max: 900 });
    res.json({ duracao, horarios: agenda.horariosLivres(db, pid, data, duracao, { antecedencia: 0 }) });
  });

  /** Lista de agendamentos (filtros por período, profissional, cliente e status). */
  r.get('/agendamentos', (req, res) => {
    const de = v.data(req.query.de || hoje());
    const ate = v.data(req.query.ate || de);
    const filtros = ['a.data BETWEEN ? AND ?'];
    const params = [de, ate];
    const pid = req.usuario.perfil === 'profissional' ? req.usuario.profissional_id : Number(req.query.profissional_id) || null;
    if (pid) { filtros.push('a.profissional_id = ?'); params.push(pid); }
    if (req.query.status) { filtros.push('a.status = ?'); params.push(String(req.query.status)); }
    if (req.query.cliente_id) { filtros.push('a.cliente_id = ?'); params.push(Number(req.query.cliente_id)); }
    res.json(listar(filtros.join(' AND '), ...params));
  });

  r.get('/agendamentos/:id', (req, res) => res.json(carregar(req)));

  /** Cliente existente (cliente_id) ou novo (cliente: { nome, telefone }); se o telefone já existe, usa o cadastro. */
  function resolverCliente(b) {
    if (b.cliente_id) return v.inteiro(b.cliente_id, 'o cliente', { min: 1 });
    const nome = v.texto(b.cliente?.nome, 'o nome do cliente', { max: 100 });
    const telefone = b.cliente?.telefone ? normalizar(b.cliente.telefone) : null;
    if (b.cliente?.telefone && !telefone) throw new ErroNegocio('Telefone inválido. Use DDD + número.');
    const existente = telefone && db.prepare('SELECT id FROM clientes WHERE telefone = ? AND ativo = 1').get(telefone);
    if (existente) return existente.id;
    return Number(db.prepare('INSERT INTO clientes (nome, telefone, criado_em) VALUES (?, ?, ?)').run(nome, telefone, new Date().toISOString()).lastInsertRowid);
  }

  r.post('/agendamentos', equipe, (req, res) => {
    const b = req.body ?? {};
    const encaixe = b.encaixe === true; // cliente chegou sem horário: começa agora, já em atendimento
    const agora = local();
    const dados = {
      cliente_id: resolverCliente(b),
      profissional_id: v.inteiro(b.profissional_id, 'o profissional', { min: 1 }),
      data: encaixe ? agora.data : v.data(b.data),
      inicio_min: encaixe ? Math.min(agora.minutos, 1435) : v.horario(b.inicio_min ?? b.hora),
      servicos: (b.servicos ?? []).map(Number),
      observacoes: v.texto(b.observacoes, 'as observações', { max: 500, obrigatorio: false }),
      origem: encaixe ? 'encaixe' : 'sistema',
      status: encaixe ? 'em_atendimento' : b.confirmado ? 'confirmado' : 'agendado',
      usuarioId: req.usuario.id,
      forcar: encaixe || b.forcar === true,
    };
    const id = agenda.criar(db, dados);
    auditar(db, req.usuario.id, 'agendamento.criar', { id, forcar: dados.forcar });
    if (!encaixe && b.avisar !== false) whatsapp.avisar(db, 'confirmacao', id);
    res.status(201).json(agenda.detalhe(db, id));
  });

  r.put('/agendamentos/:id', equipe, (req, res) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    const { mudouHorario } = agenda.remarcar(db, id, {
      profissional_id: b.profissional_id ? Number(b.profissional_id) : undefined,
      data: b.data ? v.data(b.data) : undefined,
      inicio_min: b.inicio_min !== undefined || b.hora ? v.horario(b.inicio_min ?? b.hora) : undefined,
      servicos: Array.isArray(b.servicos) ? b.servicos.map(Number) : undefined,
      observacoes: b.observacoes !== undefined ? v.texto(b.observacoes, 'as observações', { max: 500, obrigatorio: false }) : undefined,
      forcar: b.forcar === true,
    });
    auditar(db, req.usuario.id, 'agendamento.remarcar', { id });
    if (mudouHorario && b.avisar !== false) whatsapp.avisar(db, 'confirmacao', id);
    res.json(agenda.detalhe(db, id));
  });

  r.post('/agendamentos/:id/status', (req, res) => {
    const ag = carregar(req);
    const status = String(req.body?.status ?? '');
    // O profissional pode iniciar o próprio atendimento; o resto é com a recepção.
    if (req.usuario.perfil === 'profissional' && status !== 'em_atendimento') throw new ErroNegocio('Seu perfil só pode iniciar atendimentos.', 403);
    const motivo = v.texto(req.body?.motivo, 'o motivo', { max: 200, obrigatorio: false });
    agenda.mudarStatus(db, ag.id, status, { motivo });
    auditar(db, req.usuario.id, 'agendamento.status', { id: ag.id, de: ag.status, para: status });
    if (status === 'cancelado' && req.body?.avisar !== false) whatsapp.avisar(db, 'cancelamento', ag.id);
    res.json(agenda.detalhe(db, ag.id));
  });

  r.post('/agendamentos/:id/itens', equipe, (req, res) => {
    const b = req.body ?? {};
    agenda.adicionarItem(db, Number(req.params.id), {
      tipo: b.tipo === 'produto' ? 'produto' : 'servico',
      servico_id: Number(b.servico_id) || null,
      produto_id: Number(b.produto_id) || null,
      profissional_id: b.profissional_id ? Number(b.profissional_id) : undefined,
      quantidade: v.inteiro(b.quantidade ?? 1, 'a quantidade', { min: 1, max: 999 }),
      preco_centavos: b.preco_centavos !== undefined && b.preco_centavos !== null && b.preco_centavos !== '' ? v.centavos(b.preco_centavos, 'o preço') : undefined,
    });
    res.status(201).json(agenda.detalhe(db, Number(req.params.id)));
  });

  r.delete('/agendamentos/:id/itens/:item', equipe, (req, res) => {
    agenda.removerItem(db, Number(req.params.id), Number(req.params.item));
    res.json(agenda.detalhe(db, Number(req.params.id)));
  });

  /** Baixa do serviço (fecha a comanda e lança no caixa). */
  r.post('/agendamentos/:id/baixa', equipe, (req, res) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    agenda.darBaixa(db, id, {
      desconto_centavos: v.centavos(b.desconto_centavos ?? 0, 'o desconto'),
      acrescimo_centavos: v.centavos(b.acrescimo_centavos ?? 0, 'o acréscimo'),
      pagamentos: (b.pagamentos ?? []).map((p) => ({ forma: p.forma, valor_centavos: Number(p.valor_centavos) })),
      recompensa_id: b.recompensa_id ? Number(b.recompensa_id) : null,
      usar_assinatura: b.usar_assinatura !== false,
      usuarioId: req.usuario.id,
    });
    auditar(db, req.usuario.id, 'agendamento.baixa', { id, recompensa: b.recompensa_id ?? null });
    whatsapp.avisar(db, 'pos', id);
    whatsapp.avisar(db, 'pontos', id);
    res.json(agenda.detalhe(db, id));
  });

  /** Plano de assinatura e pontos que podem ser usados na baixa. */
  r.get('/agendamentos/:id/beneficios', equipe, (req, res) => res.json(beneficios(db, Number(req.params.id))));

  r.post('/agendamentos/:id/estorno', permitir('admin'), (req, res) => {
    const id = Number(req.params.id);
    agenda.estornarBaixa(db, id, req.usuario.id);
    auditar(db, req.usuario.id, 'agendamento.estorno', { id, motivo: req.body?.motivo ?? null });
    res.json(agenda.detalhe(db, id));
  });

  // ---------- Bloqueios (folgas, férias, feriados) ----------
  r.get('/bloqueios', (req, res) => {
    const de = v.data(req.query.de || hoje());
    const ate = v.data(req.query.ate || somarDias(de, 60));
    res.json(db.prepare(`SELECT b.*, p.nome AS profissional_nome FROM bloqueios b LEFT JOIN profissionais p ON p.id = b.profissional_id
      WHERE b.data BETWEEN ? AND ? ORDER BY b.data, b.inicio_min`).all(de, ate));
  });
  r.post('/bloqueios', equipe, (req, res) => {
    const b = req.body ?? {};
    const de = v.data(b.data ?? b.de);
    const ate = v.data(b.ate || de);
    if (ate < de) throw new ErroNegocio('A data final deve ser depois da inicial.');
    if (somarDias(de, 92) < ate) throw new ErroNegocio('Bloqueie no máximo 3 meses por vez.');
    const ini = b.dia_inteiro ? 0 : v.horario(b.inicio_min ?? b.inicio ?? 0);
    const fim = b.dia_inteiro ? 1440 : v.horario(b.fim_min ?? b.fim ?? 1440);
    if (fim <= ini) throw new ErroNegocio('O fim deve ser depois do início.');
    const pid = b.profissional_id ? Number(b.profissional_id) : null;
    const ins = db.prepare('INSERT INTO bloqueios (profissional_id, data, inicio_min, fim_min, motivo, criado_em) VALUES (?, ?, ?, ?, ?, ?)');
    let n = 0;
    for (let d = de; d <= ate; d = somarDias(d, 1)) { ins.run(pid, d, ini, fim, v.texto(b.motivo, 'o motivo', { max: 120, obrigatorio: false }), new Date().toISOString()); n++; }
    res.status(201).json({ criados: n });
  });
  r.delete('/bloqueios/:id', equipe, (req, res) => {
    if (!db.prepare('DELETE FROM bloqueios WHERE id = ?').run(Number(req.params.id)).changes) throw naoEncontrado('Bloqueio');
    res.json({ ok: true });
  });

  return r;
};
