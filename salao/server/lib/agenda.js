'use strict';

const { transacao, lerConfig } = require('../db');
const { ErroNegocio, naoEncontrado } = require('./erros');
const { local, diaSemana, hhmm, somarDias } = require('./datas');

const ATIVOS = "('agendado','confirmado','em_atendimento','concluido')";
const FORMAS = ['dinheiro', 'pix', 'debito', 'credito', 'outro'];

/** Expediente do profissional no dia: { inicio, fim, pausa:[ini,fim]|null } ou null (folga). */
function expediente(db, profissionalId, data) {
  const e = db.prepare('SELECT * FROM expedientes WHERE profissional_id = ? AND dia_semana = ?').get(profissionalId, diaSemana(data));
  if (!e) return null;
  const pausa = e.pausa_inicio_min != null && e.pausa_fim_min > e.pausa_inicio_min ? [e.pausa_inicio_min, e.pausa_fim_min] : null;
  return { inicio: e.inicio_min, fim: e.fim_min, pausa };
}

/** Intervalos ocupados [ini, fim) do profissional no dia: agendamentos ativos, bloqueios e a pausa do expediente. */
function ocupados(db, profissionalId, data, ignorarId = 0) {
  const lista = db.prepare(`SELECT inicio_min AS ini, fim_min AS fim, 'agendamento' AS tipo, id FROM agendamentos
    WHERE profissional_id = ? AND data = ? AND status IN ${ATIVOS} AND id <> ?`).all(profissionalId, data, ignorarId);
  lista.push(...db.prepare(`SELECT inicio_min AS ini, fim_min AS fim, 'bloqueio' AS tipo, id, motivo FROM bloqueios
    WHERE data = ? AND (profissional_id IS NULL OR profissional_id = ?)`).all(data, profissionalId));
  const exp = expediente(db, profissionalId, data);
  if (exp?.pausa) lista.push({ ini: exp.pausa[0], fim: exp.pausa[1], tipo: 'pausa' });
  return lista;
}

const sobrepoe = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;

/** Motivo pelo qual o horário não está livre, ou null. */
function conflito(db, profissionalId, data, inicio, fim, ignorarId = 0) {
  const exp = expediente(db, profissionalId, data);
  if (!exp) return 'O profissional não atende neste dia.';
  if (inicio < exp.inicio || fim > exp.fim) return `Fora do expediente (${hhmm(exp.inicio)} às ${hhmm(exp.fim)}).`;
  const c = ocupados(db, profissionalId, data, ignorarId).find((o) => sobrepoe(inicio, fim, o.ini, o.fim));
  if (!c) return null;
  if (c.tipo === 'agendamento') return `Conflito com outro agendamento às ${hhmm(c.ini)}.`;
  if (c.tipo === 'pausa') return `Conflito com o intervalo do profissional (${hhmm(c.ini)} às ${hhmm(c.fim)}).`;
  return `Horário bloqueado${c.motivo ? ` (${c.motivo})` : ''}.`;
}

/**
 * Horários de início livres (minutos) para um serviço de `duracao` minutos.
 * No dia de hoje respeita a antecedência mínima; datas passadas não têm horários.
 */
function horariosLivres(db, profissionalId, data, duracao, { agora = local(), passo, antecedencia } = {}) {
  const cfg = lerConfig(db);
  const p = passo ?? (Number(cfg.intervalo_agenda_min) || 30);
  const ant = antecedencia ?? (Number(cfg.antecedencia_min) || 0);
  if (data < agora.data) return [];
  const exp = expediente(db, profissionalId, data);
  if (!exp) return [];
  const ocup = ocupados(db, profissionalId, data);
  const minimo = data === agora.data ? agora.minutos + ant : 0;
  const livres = [];
  for (let t = exp.inicio; t + duracao <= exp.fim; t += p) {
    if (t < minimo) continue;
    if (!ocup.some((o) => sobrepoe(t, t + duracao, o.ini, o.fim))) livres.push(t);
  }
  return livres;
}

/** Profissionais que fazem o serviço (ativos e, se pedido, com agenda online). */
function profissionaisDoServico(db, servicoId, { online = false } = {}) {
  return db.prepare(`SELECT p.* FROM profissionais p JOIN profissional_servicos ps ON ps.profissional_id = p.id
    WHERE ps.servico_id = ? AND p.ativo = 1 ${online ? 'AND p.agenda_online = 1' : ''} ORDER BY p.ordem, p.nome`).all(servicoId);
}

function carregarServicos(db, ids, profissionalId, { exigirHabilitado = true } = {}) {
  if (!Array.isArray(ids) || !ids.length) throw new ErroNegocio('Escolha pelo menos um serviço.');
  const prof = db.prepare('SELECT * FROM profissionais WHERE id = ?').get(profissionalId);
  if (!prof || !prof.ativo) throw new ErroNegocio('Profissional inválido ou inativo.');
  return ids.map((id) => {
    const s = db.prepare('SELECT * FROM servicos WHERE id = ?').get(Number(id));
    if (!s || !s.ativo) throw new ErroNegocio('Serviço inválido ou inativo.');
    if (exigirHabilitado && !db.prepare('SELECT 1 FROM profissional_servicos WHERE profissional_id = ? AND servico_id = ?').get(prof.id, s.id)) {
      throw new ErroNegocio(`${prof.nome} não faz o serviço "${s.nome}".`);
    }
    return { s, prof };
  });
}

function recalcularTotais(db, id) {
  const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
  const sub = db.prepare('SELECT COALESCE(SUM(preco_centavos * quantidade), 0) AS v FROM agendamento_itens WHERE agendamento_id = ?').get(id).v;
  const total = Math.max(0, sub - ag.desconto_centavos + ag.acrescimo_centavos);
  db.prepare('UPDATE agendamentos SET subtotal_centavos = ?, total_centavos = ? WHERE id = ?').run(sub, total, id);
}

/**
 * Cria o agendamento com os serviços (na ordem, um após o outro). Confere expediente, bloqueios e conflitos,
 * a menos que `forcar` (encaixe feito pela equipe).
 */
function criar(db, dados) {
  const { cliente_id: clienteId, profissional_id: profissionalId, data, inicio_min: inicio, servicos, observacoes = null,
    origem = 'sistema', usuarioId = null, forcar = false, status = 'agendado' } = dados;
  return transacao(db, () => {
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId);
    if (!cliente || !cliente.ativo) throw new ErroNegocio('Cliente inválido.');
    const itens = carregarServicos(db, servicos, profissionalId, { exigirHabilitado: !forcar });
    const duracao = itens.reduce((t, i) => t + i.s.duracao_min, 0);
    const fim = inicio + duracao;
    if (fim > 1440) throw new ErroNegocio('O atendimento passaria da meia-noite.');
    if (!forcar) {
      const motivo = conflito(db, profissionalId, data, inicio, fim);
      if (motivo) throw new ErroNegocio(motivo, 409);
    }
    const agora = new Date().toISOString();
    const r = db.prepare(`INSERT INTO agendamentos (cliente_id, profissional_id, data, inicio_min, fim_min, status, origem, observacoes,
      confirmado_em, iniciado_em, criado_por, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(clienteId, profissionalId, data, inicio, fim, status, origem, observacoes,
        status === 'confirmado' ? agora : null, status === 'em_atendimento' ? agora : null, usuarioId, agora);
    const id = Number(r.lastInsertRowid);
    for (const { s, prof } of itens) inserirItemServico(db, id, s, prof);
    recalcularTotais(db, id);
    return id;
  });
}

function inserirItemServico(db, agendamentoId, s, prof, preco = s.preco_centavos) {
  db.prepare(`INSERT INTO agendamento_itens (agendamento_id, tipo, servico_id, profissional_id, descricao, quantidade, duracao_min, preco_centavos, comissao_pct)
    VALUES (?, 'servico', ?, ?, ?, 1, ?, ?, ?)`).run(agendamentoId, s.id, prof.id, s.nome, s.duracao_min, preco, s.comissao_pct ?? prof.comissao_pct);
}

const EDITAVEIS = ['agendado', 'confirmado'];

/** Remarca (data, hora, profissional) e/ou troca os serviços de um agendamento ainda não iniciado. */
function remarcar(db, id, dados) {
  return transacao(db, () => {
    const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (!EDITAVEIS.includes(ag.status)) throw new ErroNegocio('Só é possível remarcar agendamentos que ainda não começaram.');
    const profissionalId = dados.profissional_id ?? ag.profissional_id;
    const data = dados.data ?? ag.data;
    const inicio = dados.inicio_min ?? ag.inicio_min;
    let duracao = ag.fim_min - ag.inicio_min;
    let itensNovos = null;
    const servicosAtuais = db.prepare("SELECT servico_id FROM agendamento_itens WHERE agendamento_id = ? AND tipo = 'servico' ORDER BY id").all(id).map((x) => x.servico_id);
    const ids = dados.servicos ?? servicosAtuais;
    if (dados.servicos || profissionalId !== ag.profissional_id) {
      itensNovos = carregarServicos(db, ids, profissionalId, { exigirHabilitado: !dados.forcar });
      duracao = itensNovos.reduce((t, i) => t + i.s.duracao_min, 0);
    }
    const fim = inicio + duracao;
    if (fim > 1440) throw new ErroNegocio('O atendimento passaria da meia-noite.');
    if (!dados.forcar) {
      const motivo = conflito(db, profissionalId, data, inicio, fim, id);
      if (motivo) throw new ErroNegocio(motivo, 409);
    }
    const mudouHorario = data !== ag.data || inicio !== ag.inicio_min;
    db.prepare(`UPDATE agendamentos SET profissional_id = ?, data = ?, inicio_min = ?, fim_min = ?, observacoes = ?,
      lembrete_em = CASE WHEN ? THEN NULL ELSE lembrete_em END WHERE id = ?`)
      .run(profissionalId, data, inicio, fim, dados.observacoes !== undefined ? dados.observacoes : ag.observacoes, mudouHorario ? 1 : 0, id);
    if (itensNovos) {
      db.prepare("DELETE FROM agendamento_itens WHERE agendamento_id = ? AND tipo = 'servico'").run(id);
      for (const { s, prof } of itensNovos) inserirItemServico(db, id, s, prof);
      recalcularTotais(db, id);
    }
    return { mudouHorario };
  });
}

const TRANSICOES = {
  agendado: ['confirmado', 'em_atendimento', 'cancelado', 'faltou'],
  confirmado: ['agendado', 'em_atendimento', 'cancelado', 'faltou'],
  em_atendimento: ['confirmado', 'cancelado'],
  cancelado: ['agendado'],
  faltou: ['agendado'],
  concluido: [],
};

function mudarStatus(db, id, status, { motivo = null } = {}) {
  return transacao(db, () => {
    const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (ag.status === status) return ag;
    if (status === 'concluido') throw new ErroNegocio('Para concluir, dê baixa no atendimento.');
    if (!TRANSICOES[ag.status]?.includes(status)) throw new ErroNegocio(`Não é possível passar de "${ag.status}" para "${status}".`);
    if (status === 'agendado' && ['cancelado', 'faltou'].includes(ag.status)) {
      const motivoConflito = conflito(db, ag.profissional_id, ag.data, ag.inicio_min, ag.fim_min, id);
      if (motivoConflito) throw new ErroNegocio(`Não dá para reabrir: ${motivoConflito}`, 409);
    }
    const agora = new Date().toISOString();
    db.prepare(`UPDATE agendamentos SET status = ?,
      confirmado_em = CASE WHEN ? = 'confirmado' THEN ? ELSE confirmado_em END,
      iniciado_em = CASE WHEN ? = 'em_atendimento' THEN ? ELSE iniciado_em END,
      cancelado_em = CASE WHEN ? IN ('cancelado','faltou') THEN ? ELSE NULL END,
      motivo_cancelamento = CASE WHEN ? IN ('cancelado','faltou') THEN ? ELSE NULL END
      WHERE id = ?`).run(status, status, agora, status, agora, status, agora, status, motivo, id);
    return db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
  });
}

/** Inclui um serviço ou produto na comanda (atendimentos ainda não concluídos). */
function adicionarItem(db, id, dados) {
  return transacao(db, () => {
    const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (['concluido', 'cancelado', 'faltou'].includes(ag.status)) throw new ErroNegocio('A comanda deste atendimento está fechada.');
    const prof = db.prepare('SELECT * FROM profissionais WHERE id = ?').get(dados.profissional_id ?? ag.profissional_id);
    if (!prof) throw new ErroNegocio('Profissional inválido.');
    const qtd = dados.quantidade ?? 1;
    if (dados.tipo === 'produto') {
      const p = db.prepare('SELECT * FROM produtos WHERE id = ? AND ativo = 1').get(dados.produto_id);
      if (!p) throw new ErroNegocio('Produto inválido.');
      db.prepare(`INSERT INTO agendamento_itens (agendamento_id, tipo, produto_id, profissional_id, descricao, quantidade, preco_centavos, comissao_pct)
        VALUES (?, 'produto', ?, ?, ?, ?, ?, ?)`).run(id, p.id, prof.id, p.nome, qtd, dados.preco_centavos ?? p.preco_centavos, p.comissao_pct);
    } else {
      const s = db.prepare('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(dados.servico_id);
      if (!s) throw new ErroNegocio('Serviço inválido.');
      inserirItemServico(db, id, s, prof, dados.preco_centavos ?? s.preco_centavos);
    }
    recalcularTotais(db, id);
  });
}

function removerItem(db, id, itemId) {
  return transacao(db, () => {
    const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (['concluido', 'cancelado', 'faltou'].includes(ag.status)) throw new ErroNegocio('A comanda deste atendimento está fechada.');
    const n = db.prepare('SELECT COUNT(*) AS n FROM agendamento_itens WHERE agendamento_id = ?').get(id).n;
    if (n <= 1) throw new ErroNegocio('A comanda precisa de pelo menos um item.');
    if (!db.prepare('DELETE FROM agendamento_itens WHERE id = ? AND agendamento_id = ?').run(itemId, id).changes) throw naoEncontrado('Item');
    recalcularTotais(db, id);
  });
}

/**
 * Baixa do atendimento: fecha a comanda e lança no caixa.
 * Ordem dos abatimentos: plano de assinatura (por item) → recompensa de fidelidade → desconto manual; depois o acréscimo.
 * Os pagamentos devem somar o total (total zero dispensa pagamento). A comissão de cada item sai sobre o valor cobrado dele;
 * serviço coberto pelo plano paga comissão sobre o preço de tabela ou nenhuma (configuração assinatura_comissao).
 * Com a fidelidade ligada, o cliente ganha pontos sobre o total pago.
 */
function darBaixa(db, id, { desconto_centavos: desconto = 0, acrescimo_centavos: acrescimo = 0, pagamentos = [], recompensa_id: recompensaId = null,
  usar_assinatura: usarAssinatura = true, usuarioId = null, data = local().data }) {
  const beneficios = require('./beneficios');
  return transacao(db, () => {
    const ag = db.prepare('SELECT a.*, c.nome AS cliente_nome FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id WHERE a.id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (ag.status === 'concluido') throw new ErroNegocio('Este atendimento já teve baixa.');
    if (['cancelado', 'faltou'].includes(ag.status)) throw new ErroNegocio('Reabra o agendamento antes de dar baixa.');
    const m = beneficios.modulos(db);
    const itens = db.prepare('SELECT * FROM agendamento_itens WHERE agendamento_id = ?').all(id);
    const subtotal = itens.reduce((t, i) => t + i.preco_centavos * i.quantidade, 0);

    const assinatura = usarAssinatura ? beneficios.calcularAssinatura(db, ag, itens) : null;
    const descAss = new Map((assinatura?.itens ?? []).map((x) => [x.item_id, x]));
    const totalAss = assinatura?.total ?? 0;
    let restante = subtotal - totalAss;

    let recompensa = null;
    let descFid = 0;
    if (recompensaId) {
      if (!m.fidelidade) throw new ErroNegocio('O módulo de fidelidade está desligado.');
      recompensa = beneficios.validarRecompensa(db, recompensaId, ag.cliente_id);
      const v = beneficios.valorRecompensa(recompensa, itens, new Map([...descAss].map(([k, x]) => [k, x.desconto])), restante);
      if (!v.valor) throw new ErroNegocio(v.motivo || 'Esta recompensa não se aplica a esta comanda.');
      descFid = v.valor;
      restante -= descFid;
    }
    if (desconto > restante + acrescimo) throw new ErroNegocio('O desconto é maior que o valor da comanda.');
    const total = restante - desconto + acrescimo;

    const pags = (pagamentos ?? []).filter((p) => p && Number(p.valor_centavos) > 0);
    for (const p of pags) {
      if (!FORMAS.includes(p.forma)) throw new ErroNegocio('Forma de pagamento inválida.');
      if (!Number.isInteger(p.valor_centavos)) throw new ErroNegocio('Valor de pagamento inválido.');
    }
    const pago = pags.reduce((t, p) => t + p.valor_centavos, 0);
    if (pago !== total) throw new ErroNegocio(`Os pagamentos somam ${(pago / 100).toFixed(2)} e o total é ${(total / 100).toFixed(2)}.`);

    // Comissão: o que não é coberto pelo plano recebe, proporcionalmente, a recompensa, o desconto e o acréscimo.
    const baseCobravel = subtotal - totalAss;
    const fator = baseCobravel > 0 ? total / baseCobravel : 0;
    const comissaoTabela = m.cfg.assinatura_comissao !== 'nenhuma';
    const upd = db.prepare('UPDATE agendamento_itens SET comissao_centavos = ?, desconto_assinatura_centavos = ?, coberto_assinatura = ? WHERE id = ?');
    for (const i of itens) {
      const da = descAss.get(i.id);
      const valor = i.preco_centavos * i.quantidade;
      const base = da?.coberto ? (comissaoTabela ? valor : 0) : (valor - (da?.desconto ?? 0)) * fator;
      upd.run(Math.round(base * i.comissao_pct / 100), da?.desconto ?? 0, da?.coberto ? 1 : 0, i.id);
    }
    for (const i of itens.filter((x) => x.tipo === 'produto')) {
      db.prepare('UPDATE produtos SET estoque = estoque - ? WHERE id = ?').run(i.quantidade, i.produto_id);
    }
    const agora = new Date().toISOString();
    if (assinatura && totalAss) {
      const insUso = db.prepare('INSERT INTO assinatura_usos (assinatura_id, agendamento_id, item_id, servico_id, competencia, criado_em) VALUES (?, ?, ?, ?, ?, ?)');
      for (const x of assinatura.itens.filter((y) => y.coberto)) insUso.run(assinatura.assinatura_id, id, x.item_id, x.servico_id, assinatura.competencia, agora);
    }
    const insPontos = db.prepare(`INSERT INTO fidelidade_movimentos (cliente_id, tipo, pontos, descricao, agendamento_id, recompensa_id, usuario_id, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    if (recompensa) insPontos.run(ag.cliente_id, 'resgate', -recompensa.pontos, `Resgate: ${recompensa.nome}`, id, recompensa.id, usuarioId, agora);
    let pontosGanhos = 0;
    if (m.fidelidade && total > 0) {
      pontosGanhos = beneficios.pontosPorValor(db, total);
      if (pontosGanhos) insPontos.run(ag.cliente_id, 'ganho', pontosGanhos, `Atendimento #${id}`, id, null, usuarioId, agora);
    }
    const insCaixa = db.prepare(`INSERT INTO caixa (data, tipo, forma, valor_centavos, descricao, categoria, agendamento_id, criado_por, criado_em)
      VALUES (?, 'entrada', ?, ?, ?, 'atendimento', ?, ?, ?)`);
    for (const p of pags) insCaixa.run(data, p.forma, p.valor_centavos, `Atendimento #${id} — ${ag.cliente_nome}`, id, usuarioId, agora);
    db.prepare(`UPDATE agendamentos SET status = 'concluido', subtotal_centavos = ?, desconto_centavos = ?, acrescimo_centavos = ?, total_centavos = ?,
      desconto_assinatura_centavos = ?, desconto_fidelidade_centavos = ?, assinatura_id = ?, recompensa_id = ?,
      concluido_em = ?, concluido_por = ?, iniciado_em = COALESCE(iniciado_em, ?) WHERE id = ?`)
      .run(subtotal, desconto, acrescimo, total, totalAss, descFid, totalAss ? assinatura.assinatura_id : null, recompensa?.id ?? null, agora, usuarioId, agora, id);
    return { total, pontos_ganhos: pontosGanhos };
  });
}

/** Desfaz a baixa: estorna caixa, estoque, comissões, usos do plano e pontos. O atendimento volta para "em atendimento". */
function estornarBaixa(db, id, usuarioId = null) {
  const beneficios = require('./beneficios');
  return transacao(db, () => {
    const ag = db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(id);
    if (!ag) throw naoEncontrado('Agendamento');
    if (ag.status !== 'concluido') throw new ErroNegocio('Este atendimento não teve baixa.');
    db.prepare('UPDATE caixa SET estornado = 1 WHERE agendamento_id = ?').run(id);
    for (const i of db.prepare("SELECT * FROM agendamento_itens WHERE agendamento_id = ? AND tipo = 'produto'").all(id)) {
      db.prepare('UPDATE produtos SET estoque = estoque + ? WHERE id = ?').run(i.quantidade, i.produto_id);
    }
    db.prepare('DELETE FROM assinatura_usos WHERE agendamento_id = ?').run(id);
    beneficios.estornarPontos(db, id, usuarioId);
    db.prepare('UPDATE agendamento_itens SET comissao_centavos = 0, desconto_assinatura_centavos = 0, coberto_assinatura = 0 WHERE agendamento_id = ?').run(id);
    db.prepare(`UPDATE agendamentos SET status = 'em_atendimento', concluido_em = NULL, concluido_por = NULL, desconto_assinatura_centavos = 0,
      desconto_fidelidade_centavos = 0, assinatura_id = NULL, recompensa_id = NULL, desconto_centavos = 0, acrescimo_centavos = 0 WHERE id = ?`).run(id);
    recalcularTotais(db, id);
  });
}

const SQL_DETALHE = `SELECT a.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, p.nome AS profissional_nome, p.cor AS profissional_cor,
  (SELECT group_concat(descricao, ' + ') FROM agendamento_itens WHERE agendamento_id = a.id AND tipo = 'servico') AS servicos
  FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id JOIN profissionais p ON p.id = a.profissional_id`;

function detalhe(db, id) {
  const ag = db.prepare(`${SQL_DETALHE} WHERE a.id = ?`).get(id);
  if (!ag) throw naoEncontrado('Agendamento');
  ag.itens = db.prepare(`SELECT i.*, p.nome AS profissional_nome FROM agendamento_itens i JOIN profissionais p ON p.id = i.profissional_id
    WHERE agendamento_id = ? ORDER BY i.id`).all(id);
  ag.pagamentos = db.prepare('SELECT forma, valor_centavos, estornado, criado_em FROM caixa WHERE agendamento_id = ? ORDER BY id').all(id);
  ag.pontos_ganhos = db.prepare("SELECT COALESCE(SUM(pontos), 0) AS p FROM fidelidade_movimentos WHERE agendamento_id = ? AND tipo = 'ganho'").get(id).p;
  ag.recompensa_nome = ag.recompensa_id ? db.prepare('SELECT nome FROM recompensas WHERE id = ?').get(ag.recompensa_id)?.nome : null;
  ag.plano_nome = ag.assinatura_id ? db.prepare('SELECT p.nome FROM assinaturas a JOIN planos p ON p.id = a.plano_id WHERE a.id = ?').get(ag.assinatura_id)?.nome : null;
  return ag;
}

/** Minutos de agora até o início do agendamento (negativo se já passou). */
function minutosAte(data, inicio, agora = local()) {
  const dias = Math.round((Date.parse(`${data}T00:00:00Z`) - Date.parse(`${agora.data}T00:00:00Z`)) / 86_400_000);
  return dias * 1440 + inicio - agora.minutos;
}

/** Próximos dias (a partir de hoje) em que o profissional tem horário para a duração pedida. */
function diasComHorario(db, profissionalIds, duracao, { dias = 14, limite = 7, agora = local() } = {}) {
  const lista = [];
  for (let i = 0; i <= dias && lista.length < limite; i++) {
    const d = somarDias(agora.data, i);
    if (profissionalIds.some((pid) => horariosLivres(db, pid, d, duracao, { agora }).length)) lista.push(d);
  }
  return lista;
}

module.exports = {
  ATIVOS, FORMAS, SQL_DETALHE, expediente, ocupados, conflito, horariosLivres, profissionaisDoServico, criar, remarcar, mudarStatus,
  adicionarItem, removerItem, darBaixa, estornarBaixa, detalhe, minutosAte, diasComHorario, recalcularTotais,
};
