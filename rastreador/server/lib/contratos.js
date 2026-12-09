'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

/**
 * Contratos: qual motorista ficou com qual veículo, desde quando e por quanto tempo (3 meses, 6 meses, 1 ano...).
 * É por eles que se sabe quem estava com o carro na data de uma multa, quais contratos estão vigentes, quais estão perto de
 * vencer e quais venceram e precisam ser renovados (ou o veículo, devolvido).
 *
 * Situações: `agendado` (ainda não começou), `vigente`, `vencendo` (vence em até 30 dias), `vencido` (passou do fim e não foi
 * renovado nem devolvido) e `encerrado` (veículo devolvido ou contrato renovado por outro).
 * Enquanto não for encerrado, o veículo continua com o motorista: um veículo só tem um contrato aberto por período.
 */
const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const { hoje, somarDias } = require('./datas');
const v = require('./validacao');

const PRAZOS = { 1: '1 mês', 3: '3 meses', 6: '6 meses', 12: '1 ano', 24: '2 anos' };
const PERIODOS = { semanal: 'por semana', quinzenal: 'por quinzena', mensal: 'por mês' };
const br = (d) => d.split('-').reverse().join('/');
const SITUACOES = { aguardando_aceite: 'Aguardando aceite', agendado: 'Agendado', vigente: 'Vigente', vencendo: 'Vence em breve', vencido: 'Vencido', encerrado: 'Encerrado' };
const AVISO_DIAS = 30;

/** Soma meses a uma data AAAA-MM-DD (dia 31 + 1 mês cai no último dia do mês seguinte). */
function somarMeses(dia, meses) {
  const [a, m, d] = dia.split('-').map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + meses, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  return `${alvo.getUTCFullYear()}-${String(alvo.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`;
}
const diasEntre = (de, ate) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000);

function situacao(c, dia = hoje()) {
  // Renovado antes do fim: segue valendo até o término dele (o novo contrato começa no dia seguinte).
  const renovadoEmCurso = c.motivo_fim === 'renovado' && c.encerrado_em >= dia;
  if (c.encerrado_em && !renovadoEmCurso) return 'encerrado';
  // Contrato novo só entra em vigor depois que o motorista aceita no app (até lá não gera aluguel).
  if (c.exige_aceite && !c.vigor_em) return 'aguardando_aceite';
  if (c.inicio > dia) return 'agendado';
  if (renovadoEmCurso) return 'vigente';
  if (c.fim < dia) return 'vencido';
  // Com renovação automática não há o que avisar: no fim ele se renova sozinho.
  return !c.renovar_auto && diasEntre(dia, c.fim) <= AVISO_DIAS ? 'vencendo' : 'vigente';
}
const completo = (c, dia = hoje()) => ({ ...c, renovado: c.motivo_fim === 'renovado', numero_texto: String(c.numero).padStart(4, '0'), situacao: situacao(c, dia), dias: diasEntre(dia, c.fim), nome_prazo: c.prazo_meses ? PRAZOS[c.prazo_meses] ?? `${c.prazo_meses} meses` : 'Prazo próprio' });

const SELECT = `SELECT c.*, ve.placa, ve.descricao AS veiculo, mo.nome AS motorista, mo.telefone AS motorista_telefone,
  (SELECT a.id FROM anexos a WHERE a.empresa_id = c.empresa_id AND a.dono = 'contrato' AND a.dono_id = c.id AND a.tipo = 'contrato') AS anexo_id,
  (SELECT l.status FROM fin_lancamentos l WHERE l.empresa_id = c.empresa_id AND l.origem = 'caucao' AND l.origem_id = c.id AND l.status <> 'cancelado') AS caucao_financeiro
  FROM contratos c JOIN veiculos ve ON ve.id = c.veiculo_id JOIN motoristas mo ON mo.id = c.motorista_id`;

function buscar(db, empresaId, id) {
  const c = Number.isInteger(Number(id)) ? db.prepare(`${SELECT} WHERE c.id = ? AND c.empresa_id = ?`).get(Number(id), empresaId) : null;
  if (!c) throw new ErroNegocio('Contrato não encontrado.', 404);
  const cau = caucaoDaCadeia(db, empresaId, c);
  return { ...completo(c), caucao_guardado: cau ? { valor_centavos: cau.status === 'pago' ? cau.valor_pago_centavos : cau.valor_centavos, status: cau.status } : null };
}
function listar(db, empresaId, { veiculoId, motoristaId, situacao: sit } = {}) {
  const onde = ['c.empresa_id = ?']; const p = [empresaId];
  if (veiculoId) { onde.push('c.veiculo_id = ?'); p.push(Number(veiculoId)); }
  if (motoristaId) { onde.push('c.motorista_id = ?'); p.push(Number(motoristaId)); }
  const l = db.prepare(`${SELECT} WHERE ${onde.join(' AND ')} ORDER BY (c.encerrado_em IS NOT NULL), c.fim, c.id DESC`).all(...p).map((c) => {
    // Renovação: o caução é o do contrato de origem, que acompanha a sequência.
    if (!c.caucao_centavos && c.renovacao_de && !c.encerrado_em) {
      const cau = caucaoDaCadeia(db, empresaId, c);
      if (cau) return completo({ ...c, caucao_centavos: cau.status === 'pago' ? cau.valor_pago_centavos : cau.valor_centavos, caucao_financeiro: cau.status, caucao_herdado: 1 });
    }
    return completo(c);
  });
  return sit ? l.filter((c) => c.situacao === v.opcao(sit, 'a situação', Object.keys(SITUACOES))) : l;
}
/** Os números do painel: vigentes, perto de vencer, vencidos (a renovar), agendados e os veículos sem contrato. */
function resumo(db, empresaId, lista = listar(db, empresaId)) {
  const n = (s) => lista.filter((c) => c.situacao === s).length;
  const abertos = lista.filter((c) => ['vigente', 'vencendo', 'vencido'].includes(c.situacao));
  const ocupando = lista.filter((c) => c.situacao === 'aguardando_aceite' && c.inicio <= hoje()); // o carro já está com o motorista
  const veiculos = db.prepare('SELECT COUNT(*) AS n FROM veiculos WHERE empresa_id = ? AND ativo = 1').get(empresaId).n;
  return { vigentes: n('vigente') + n('vencendo'), vencendo: n('vencendo'), vencidos: n('vencido'), agendados: n('agendado'), encerrados: n('encerrado'),
    veiculos, veiculos_livres: Math.max(0, veiculos - new Set([...abertos, ...ocupando].map((c) => c.veiculo_id)).size),
    // Contratos em andamento (ou agendados) que o motorista ainda não aceitou no app.
    aguardando_aceite: lista.filter((c) => c.situacao !== 'encerrado' && !c.renovado && !c.aceite_em).length,
    valor_mensal_centavos: abertos.reduce((s, c) => s + Math.round((c.valor_centavos ?? 0) * ({ semanal: 52 / 12, quinzenal: 26 / 12, mensal: 1 }[c.periodicidade] ?? 0)), 0),
    aviso_dias: AVISO_DIAS };
}

/** Sem data informada: no ciclo semanal a fatura sai todo domingo (o primeiro domingo a partir da retirada); nos outros, no dia da retirada. */
function primeiroVencimentoPadrao(inicio, periodicidade) {
  if (periodicidade && periodicidade !== 'semanal') return inicio;
  return somarDias(inicio, (7 - new Date(`${inicio}T12:00:00Z`).getUTCDay()) % 7);
}
function dados(db, empresaId, d, atual) {
  const de = (k) => (d[k] !== undefined ? d[k] : atual?.[k]);
  const veiculoId = Number(de('veiculo_id')); const motoristaId = Number(de('motorista_id'));
  v.exigir(db.prepare('SELECT 1 FROM veiculos WHERE id = ? AND empresa_id = ?').get(veiculoId || 0, empresaId), 'Escolha o veículo.');
  v.exigir(db.prepare('SELECT 1 FROM motoristas WHERE id = ? AND empresa_id = ?').get(motoristaId || 0, empresaId), 'Escolha o motorista.');
  const inicio = v.data(String(de('inicio') ?? '').slice(0, 10), 'a data de retirada do veículo');
  const prazo = de('prazo_meses') === '' || de('prazo_meses') === null || de('prazo_meses') === undefined ? null : v.inteiro(de('prazo_meses'), 'o prazo', { min: 1, max: 120 });
  // Com prazo (3 meses, 6 meses, 1 ano...), o fim é calculado; sem prazo, o fim é a data informada.
  const fim = prazo && (d.prazo_meses !== undefined || d.inicio !== undefined || !atual) ? somarMeses(inicio, prazo) : v.data(String(de('fim') ?? '').slice(0, 10), 'a data de término');
  v.exigir(fim >= inicio, 'O término não pode ser antes da retirada.');
  const km = (k, nome) => (de(k) === '' || de(k) === null || de(k) === undefined ? null : v.inteiro(de(k), nome, { min: 0, max: 9_999_999 }));
  const valor = de('valor_centavos') === '' || de('valor_centavos') === null || de('valor_centavos') === undefined ? null : v.inteiro(de('valor_centavos'), 'o valor', { min: 0, max: 100_000_000 });
  const caucao = de('caucao_centavos') === '' || de('caucao_centavos') === null || de('caucao_centavos') === undefined ? null : v.inteiro(de('caucao_centavos'), 'o valor do caução', { min: 0, max: 100_000_000 });
  // Contrato novo sem primeiro vencimento: a primeira fatura vence na retirada. Num contrato que já existia, vazio = sem cobrança automática
  // (não nasce fatura retroativa de surpresa em contrato feito antes desta função).
  const cobrancaInicio = valor ? (de('cobranca_inicio') ? v.data(String(de('cobranca_inicio')).slice(0, 10), 'o primeiro vencimento do aluguel') : atual ? null : primeiroVencimentoPadrao(inicio, de('periodicidade'))) : null;
  return { cobranca_inicio: cobrancaInicio, renovar_auto: v.booleano(de('renovar_auto') ?? false) ? 1 : 0, caucao_centavos: caucao || null, caucao_data: caucao ? (de('caucao_data') ? v.data(String(de('caucao_data')).slice(0, 10), 'a data do caução') : inicio) : null,
    veiculo_id: veiculoId, motorista_id: motoristaId, inicio, prazo_meses: prazo, fim, km_retirada: km('km_retirada', 'o km na retirada'),
    valor_centavos: valor, periodicidade: valor ? v.opcao(de('periodicidade') || 'mensal', 'a periodicidade', Object.keys(PERIODOS)) : null,
    observacao: v.opcional(de('observacao'), 'a observação', 500) };
}
/** Número do contrato: sequência da empresa, que só cresce (um número excluído não volta a ser usado). */
function proximoNumero(db, empresaId) {
  db.prepare('UPDATE empresas SET contrato_seq = contrato_seq + 1 WHERE id = ?').run(empresaId);
  return db.prepare('SELECT contrato_seq AS n FROM empresas WHERE id = ?').get(empresaId).n;
}
const numeroTexto = (n) => String(n).padStart(4, '0');

/** Um veículo não fica com dois motoristas no mesmo período: contrato aberto vale até ser encerrado. */
function conferirPeriodo(db, empresaId, x, ignorarId = null) {
  const outros = db.prepare('SELECT c.id, c.inicio, c.fim, c.encerrado_em, mo.nome FROM contratos c JOIN motoristas mo ON mo.id = c.motorista_id WHERE c.empresa_id = ? AND c.veiculo_id = ? AND c.id <> ?')
    .all(empresaId, x.veiculo_id, ignorarId ?? 0);
  const dia = hoje();
  const ate = (c) => c.encerrado_em ?? (c.fim < dia ? dia : c.fim); // vencido e não devolvido: o carro ainda está com o motorista
  const choque = outros.find((c) => x.inicio <= ate(c) && c.inicio <= (x.encerrado_em ?? x.fim));
  if (choque) {
    const br = (s) => s.split('-').reverse().join('/');
    throw new ErroNegocio(`Este veículo já tem contrato com ${choque.nome} de ${br(choque.inicio)} a ${br(choque.encerrado_em ?? choque.fim)}${choque.encerrado_em || choque.fim >= dia ? '' : ' (vencido, sem devolução)'}. Encerre ou renove esse contrato antes.`, 409);
  }
}
/**
 * Caução do contrato no Financeiro (quando a Gestão de Frota está contratada): vira uma conta a receber do motorista, na categoria
 * "Caução de motoristas", com vencimento na data do caução. A baixa (em qual caixa ou banco entrou) é dada no Financeiro.
 * Mudou o valor ou a data: a conta em aberto acompanha. Tirou o caução ou excluiu o contrato: a conta em aberto sai.
 * Conta já recebida não é mexida. O valor também fica no cadastro do motorista.
 */
function sincronizarCaucao(db, empresaId, contratoId, usuarioId, { remover = false } = {}) {
  const c = remover ? null : db.prepare(`SELECT c.*, ve.placa, mo.nome FROM contratos c JOIN veiculos ve ON ve.id = c.veiculo_id JOIN motoristas mo ON mo.id = c.motorista_id WHERE c.id = ?`).get(contratoId);
  if (c?.caucao_centavos) db.prepare('UPDATE motoristas SET caucao_centavos = ?, caucao_data = ? WHERE id = ?').run(c.caucao_centavos, c.caucao_data, c.motorista_id);
  if (!db.prepare('SELECT gestao_frota FROM empresas WHERE id = ?').get(empresaId)?.gestao_frota) return;
  const l = db.prepare("SELECT id, status FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'caucao' AND origem_id = ? AND status <> 'cancelado'").get(empresaId, contratoId);
  if (!c?.caucao_centavos) {
    if (l?.status === 'aberto') db.prepare('DELETE FROM fin_lancamentos WHERE id = ?').run(l.id);
    if (remover) db.prepare("DELETE FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'caucao_devolucao' AND origem_id = ? AND status = 'aberto'").run(empresaId, contratoId);
    return;
  }
  if (l?.status === 'pago') return;
  const cat = categoriaDoFinanceiro(db, empresaId, 'Caução de motoristas', 'receita');
  const descricao = `Caução referente ao contrato nº ${numeroTexto(c.numero)} · ${c.placa} · ${c.nome}`.slice(0, 160);
  if (l) {
    db.prepare('UPDATE fin_lancamentos SET descricao = ?, documento = ?, pessoa = ?, veiculo_id = ?, valor_centavos = ?, vencimento = ? WHERE id = ?').run(descricao, `Contrato ${numeroTexto(c.numero)}`, c.nome, c.veiculo_id, c.caucao_centavos, c.caucao_data, l.id);
  } else {
    db.prepare(`INSERT INTO fin_lancamentos (empresa_id, tipo, descricao, pessoa, veiculo_id, categoria_id, documento, valor_centavos, vencimento, observacao, origem, origem_id, criado_por, criado_em)
      VALUES (?, 'receber', ?, ?, ?, ?, ?, ?, ?, ?, 'caucao', ?, ?, ?)`).run(empresaId, descricao, c.nome, c.veiculo_id, cat, `Contrato ${numeroTexto(c.numero)}`, c.caucao_centavos, c.caucao_data,
      'Lançado automaticamente pelo contrato do motorista.', contratoId, usuarioId ?? null, agora());
  }
}

/** O caução deste contrato no Financeiro: o dele ou, se ele é uma renovação, o do contrato de origem (o caução acompanha as renovações). */
function caucaoDaCadeia(db, empresaId, c) {
  let atual = c;
  for (let i = 0; atual && i < 200; i++) {
    const l = db.prepare("SELECT * FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'caucao' AND origem_id = ? AND status <> 'cancelado'").get(empresaId, atual.id);
    if (l) return l;
    atual = atual.renovacao_de ? db.prepare('SELECT id, renovacao_de FROM contratos WHERE id = ?').get(atual.renovacao_de) : null;
  }
  return null;
}
function categoriaDoFinanceiro(db, empresaId, nome, tipo) {
  require('./financeiro').preparar(db, empresaId);
  return db.prepare('SELECT id FROM fin_categorias WHERE empresa_id = ? AND nome = ? AND tipo = ?').get(empresaId, nome, tipo)?.id
    ?? Number(db.prepare('INSERT INTO fin_categorias (empresa_id, nome, tipo) VALUES (?, ?, ?)').run(empresaId, nome, tipo).lastInsertRowid);
}
/**
 * Saldo de caução: o dinheiro dos motoristas que está com a empresa. Sobe quando um caução é recebido; desce quando o veículo é
 * devolvido e o caução é pago de volta (ou retido), e quando o contrato é excluído.
 */
function saldoCaucao(db, empresaId) {
  const r = { saldo_centavos: 0, a_receber_centavos: 0, a_devolver_centavos: 0, contratos: 0 };
  const lancs = db.prepare(`SELECT l.status, l.valor_centavos, l.valor_pago_centavos, c.id AS contrato_id FROM fin_lancamentos l JOIN contratos c ON c.id = l.origem_id AND c.empresa_id = l.empresa_id
    WHERE l.empresa_id = ? AND l.origem = 'caucao' AND l.status <> 'cancelado'`).all(empresaId);
  for (const l of lancs) {
    if (l.status === 'aberto') { r.a_receber_centavos += l.valor_centavos; continue; }
    // o último contrato da sequência de renovações diz se o veículo já foi devolvido
    let fim = db.prepare('SELECT id, motivo_fim FROM contratos WHERE id = ?').get(l.contrato_id);
    for (let i = 0; i < 200; i++) {
      const prox = db.prepare('SELECT id, motivo_fim FROM contratos WHERE renovacao_de = ? ORDER BY id DESC LIMIT 1').get(fim.id);
      if (!prox) break;
      fim = prox;
    }
    if (fim.motivo_fim !== 'devolvido') { r.saldo_centavos += l.valor_pago_centavos; r.contratos++; continue; }
    const dev = db.prepare("SELECT status, valor_centavos FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'caucao_devolucao' AND origem_id = ? AND status = 'aberto'").get(empresaId, l.contrato_id);
    if (dev) { r.saldo_centavos += dev.valor_centavos; r.a_devolver_centavos += dev.valor_centavos; }
  }
  return r;
}

/** Contrato em andamento: o motorista dele passa a ser o motorista do veículo no cadastro. */
function refletirNoVeiculo(db, c) {
  const dia = hoje();
  if (!c.encerrado_em && c.inicio <= dia) db.prepare('UPDATE veiculos SET motorista_id = ? WHERE id = ?').run(c.motorista_id, c.veiculo_id);
}

function criar(db, empresaId, d, usuarioId) {
  const x = dados(db, empresaId, d);
  return transacao(db, () => {
    conferirPeriodo(db, empresaId, x);
    const id = Number(db.prepare(`INSERT INTO contratos (empresa_id, veiculo_id, motorista_id, numero, inicio, prazo_meses, fim, km_retirada, valor_centavos, periodicidade, caucao_centavos, caucao_data, renovar_auto, cobranca_inicio, observacao, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(empresaId, x.veiculo_id, x.motorista_id, proximoNumero(db, empresaId), x.inicio, x.prazo_meses, x.fim, x.km_retirada, x.valor_centavos, x.periodicidade, x.caucao_centavos, x.caucao_data, x.renovar_auto, x.cobranca_inicio, x.observacao, usuarioId ?? null, agora()).lastInsertRowid);
    refletirNoVeiculo(db, x);
    db.prepare('UPDATE contratos SET exige_aceite = 1 WHERE id = ?').run(id); // entra em vigor no aceite do motorista
    sincronizarCaucao(db, empresaId, id, usuarioId);
    gerarCobrancas(db, empresaId);
    return id;
  });
}
function atualizar(db, empresaId, id, d, usuarioId) {
  const atual = buscar(db, empresaId, id);
  if (atual.encerrado_em) throw new ErroNegocio('Contrato encerrado não pode ser alterado.', 409);
  const x = dados(db, empresaId, d, atual);
  transacao(db, () => {
    conferirPeriodo(db, empresaId, x, atual.id);
    db.prepare('UPDATE contratos SET veiculo_id = ?, motorista_id = ?, inicio = ?, prazo_meses = ?, fim = ?, km_retirada = ?, valor_centavos = ?, periodicidade = ?, caucao_centavos = ?, caucao_data = ?, renovar_auto = ?, cobranca_inicio = ?, observacao = ? WHERE id = ?')
      .run(x.veiculo_id, x.motorista_id, x.inicio, x.prazo_meses, x.fim, x.km_retirada, x.valor_centavos, x.periodicidade, x.caucao_centavos, x.caucao_data, x.renovar_auto, x.cobranca_inicio, x.observacao, atual.id);
    refletirNoVeiculo(db, x);
    sincronizarCaucao(db, empresaId, atual.id, usuarioId);
    // Mudou o que o motorista aceitou (veículo, motorista, datas, aluguel, ciclo, caução ou renovação): ele precisa aceitar de novo.
    if (atual.aceite_em && ['veiculo_id', 'motorista_id', 'inicio', 'fim', 'valor_centavos', 'periodicidade', 'caucao_centavos', 'renovar_auto'].some((k) => (x[k] ?? null) !== (atual[k] ?? null))) {
      db.prepare('UPDATE contratos SET aceite_em = NULL, aceite_ip = NULL, aceite_dispositivo = NULL WHERE id = ?').run(atual.id);
    }
    // Mudou o valor, o ciclo ou o primeiro vencimento: as cobranças ainda em aberto são refeitas com a regra nova (as já recebidas ficam).
    if (x.valor_centavos !== atual.valor_centavos || x.periodicidade !== atual.periodicidade || x.cobranca_inicio !== atual.cobranca_inicio) {
      const abertas = db.prepare(`SELECT l.id, l.origem_id FROM fin_lancamentos l WHERE l.empresa_id = ? AND l.origem = 'aluguel' AND l.status = 'aberto'
        AND l.origem_id IN (SELECT id FROM contrato_cobrancas WHERE contrato_id = ?)`).all(empresaId, atual.id);
      for (const a of abertas) { db.prepare('DELETE FROM fin_lancamentos WHERE id = ?').run(a.id); db.prepare('DELETE FROM contrato_cobrancas WHERE id = ?').run(a.origem_id); }
    }
    gerarCobrancas(db, empresaId);
  });
}
/** Devolução do veículo: encerra o contrato na data informada e tira o motorista do cadastro do veículo. */
function encerrar(db, empresaId, id, d = {}) {
  const c = buscar(db, empresaId, id);
  // Contrato já renovado que ainda está em curso pode ser encerrado antes (devolução): a renovação que nem começou sai junto.
  const renovadoEmCurso = c.renovado && c.situacao !== 'encerrado';
  if (c.encerrado_em && !renovadoEmCurso) throw new ErroNegocio('Este contrato já foi encerrado.', 409);
  const dia = d.data ? v.data(String(d.data).slice(0, 10), 'a data da devolução') : hoje();
  v.exigir(dia >= c.inicio, 'A devolução não pode ser antes da retirada.');
  v.exigir(dia <= hoje(), 'A devolução não pode ser em data futura.');
  const km = d.km_devolucao === '' || d.km_devolucao === null || d.km_devolucao === undefined ? null : v.inteiro(d.km_devolucao, 'o km na devolução', { min: 0, max: 9_999_999 });
  transacao(db, () => {
    if (renovadoEmCurso) {
      for (const n of db.prepare('SELECT id FROM contratos WHERE renovacao_de = ? AND inicio > ? AND encerrado_em IS NULL').all(c.id, dia)) excluir(db, empresaId, n.id);
    }
    db.prepare("UPDATE contratos SET encerrado_em = ?, motivo_fim = 'devolvido', km_devolucao = ? WHERE id = ?").run(dia, km, c.id);
    db.prepare('UPDATE veiculos SET motorista_id = NULL WHERE id = ? AND motorista_id = ?').run(c.veiculo_id, c.motorista_id);
    // Aluguel: a cobrança em aberto de um ciclo que começa depois da devolução deixa de existir.
    db.prepare(`DELETE FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'aluguel' AND status = 'aberto'
      AND origem_id IN (SELECT id FROM contrato_cobrancas WHERE contrato_id = ? AND periodo_de > ?)`).run(empresaId, c.id, dia);
    // Caução: se nem chegou a ser recebido, a conta a receber sai; se foi recebido, a devolução entra no contas a pagar
    // (o valor pode ser menor que o recebido, quando parte fica retida por multa ou dano).
    const cau = caucaoDaCadeia(db, empresaId, c);
    if (cau?.status === 'aberto') db.prepare('DELETE FROM fin_lancamentos WHERE id = ?').run(cau.id);
    if (cau?.status === 'pago') {
      const semValor = d.devolver_caucao_centavos === undefined || d.devolver_caucao_centavos === null || d.devolver_caucao_centavos === '';
      const valor = semValor ? cau.valor_pago_centavos : v.inteiro(d.devolver_caucao_centavos, 'o valor do caução a devolver', { min: 0, max: cau.valor_pago_centavos });
      const ja = db.prepare("SELECT 1 FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'caucao_devolucao' AND origem_id = ? AND status <> 'cancelado'").get(empresaId, cau.origem_id);
      if (valor > 0 && !ja) {
        db.prepare(`INSERT INTO fin_lancamentos (empresa_id, tipo, descricao, pessoa, veiculo_id, categoria_id, documento, valor_centavos, vencimento, observacao, origem, origem_id, criado_por, criado_em)
          VALUES (?, 'pagar', ?, ?, ?, ?, ?, ?, ?, ?, 'caucao_devolucao', ?, ?, ?)`).run(empresaId, `Devolução do caução referente ao contrato nº ${numeroTexto(c.numero)} · ${c.placa} · ${c.motorista}`.slice(0, 160),
          c.motorista, c.veiculo_id, categoriaDoFinanceiro(db, empresaId, 'Devolução de caução', 'despesa'), `Contrato ${numeroTexto(c.numero)}`, valor, dia,
          valor < cau.valor_pago_centavos ? `Recebido ${(cau.valor_pago_centavos / 100).toFixed(2).replace('.', ',')}; retido ${((cau.valor_pago_centavos - valor) / 100).toFixed(2).replace('.', ',')}.` : 'Lançado automaticamente na devolução do veículo.',
          cau.origem_id, d.usuario_id ?? null, agora());
      }
    }
  });
}
/** Renovação: o contrato atual é encerrado no fim dele e nasce outro, do dia seguinte, com o novo prazo (mesmo veículo e motorista). */
function renovar(db, empresaId, id, d = {}, usuarioId, { automatica = false } = {}) {
  const c = buscar(db, empresaId, id);
  if (c.encerrado_em) throw new ErroNegocio('Este contrato já foi encerrado.', 409);
  const inicio = somarDias(c.fim, 1);
  return transacao(db, () => {
    db.prepare("UPDATE contratos SET encerrado_em = fim, motivo_fim = 'renovado' WHERE id = ?").run(c.id);
    const x = dados(db, empresaId, { veiculo_id: c.veiculo_id, motorista_id: c.motorista_id, inicio, prazo_meses: d.prazo_meses ?? c.prazo_meses ?? '',
      // prazo próprio (por data) sem data nova: o mesmo número de dias do contrato anterior
      fim: d.fim ?? somarDias(inicio, diasEntre(c.inicio, c.fim)), renovar_auto: d.renovar_auto ?? c.renovar_auto,
      // o aluguel segue no mesmo ritmo: o primeiro vencimento do novo contrato é o ciclo seguinte ao fim do anterior
      cobranca_inicio: proximoVencimento(c, c.fim),
      valor_centavos: d.valor_centavos !== undefined ? d.valor_centavos : c.valor_centavos, periodicidade: d.periodicidade ?? c.periodicidade, observacao: d.observacao ?? null });
    conferirPeriodo(db, empresaId, x);
    const novo = Number(db.prepare(`INSERT INTO contratos (empresa_id, veiculo_id, motorista_id, numero, inicio, prazo_meses, fim, valor_centavos, periodicidade, renovar_auto, cobranca_inicio, observacao, renovacao_de, criado_por, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(empresaId, x.veiculo_id, x.motorista_id, proximoNumero(db, empresaId), x.inicio, x.prazo_meses, x.fim, x.valor_centavos, x.periodicidade, x.renovar_auto, x.cobranca_inicio, x.observacao, c.id, usuarioId ?? null, agora()).lastInsertRowid);
    refletirNoVeiculo(db, x);
    // Renovação pelo gestor: condições novas, o motorista aceita de novo (até lá fica aguardando aceite). A automática repete as
    // mesmas condições já aceitas: segue em vigor e leva o aceite do contrato anterior.
    if (automatica) db.prepare('UPDATE contratos SET exige_aceite = ?, vigor_em = ?, aceite_em = ?, aceite_ip = ?, aceite_dispositivo = ? WHERE id = ?')
      .run(c.exige_aceite ?? 0, c.vigor_em ? agora() : null, c.aceite_em ?? null, c.aceite_ip ?? null, c.aceite_dispositivo ?? null, novo);
    else db.prepare('UPDATE contratos SET exige_aceite = 1 WHERE id = ?').run(novo);
    // Aluguel já lançado para depois do término do contrato antigo (ele estava vencido e o carro seguia com o motorista) passa para o
    // contrato novo: o que está em aberto é refeito com o número e o valor novos; o que já foi recebido fica e não é cobrado de novo.
    for (const cb of db.prepare(`SELECT cb.id, l.id AS lanc, l.status FROM contrato_cobrancas cb LEFT JOIN fin_lancamentos l ON l.origem = 'aluguel' AND l.origem_id = cb.id AND l.empresa_id = cb.empresa_id
      WHERE cb.contrato_id = ? AND cb.vencimento > ?`).all(c.id, c.fim)) {
      if (cb.status === 'aberto') { db.prepare('DELETE FROM fin_lancamentos WHERE id = ?').run(cb.lanc); db.prepare('DELETE FROM contrato_cobrancas WHERE id = ?').run(cb.id); }
      else db.prepare('UPDATE contrato_cobrancas SET contrato_id = ? WHERE id = ?').run(novo, cb.id);
    }
    gerarCobrancas(db, empresaId);
    return novo;
  });
}
// ---------- Aluguel: uma cobrança por ciclo (semanal, quinzenal ou mensal) ----------
/** O vencimento de número k (0 = o primeiro) do aluguel do contrato. */
function vencimentoDoCiclo(c, k) {
  if (c.periodicidade === 'mensal') return somarMeses(c.cobranca_inicio, k);
  return somarDias(c.cobranca_inicio, k * (c.periodicidade === 'quinzenal' ? 14 : 7));
}
/** O primeiro vencimento do ritmo do contrato que cai depois do dia informado. */
function proximoVencimento(c, dia) {
  if (!c.valor_centavos || !c.cobranca_inicio) return undefined;
  for (let k = 0; k < 1000; k++) { const d = vencimentoDoCiclo(c, k); if (d > dia) return d; }
  return undefined;
}
/**
 * Gera as cobranças do aluguel que faltam: todas as vencidas até hoje e a próxima (para o motorista já ver a fatura que vem).
 * Cada ciclo vira uma conta a receber no Financeiro, uma vez só (se o gestor excluir a conta, ela não volta). Para quando o
 * contrato é encerrado; na renovação, o contrato novo continua no mesmo ritmo. Só para empresa com a Gestão de Frota (Financeiro).
 */
function gerarCobrancas(db, empresaId = null) {
  const dia = hoje();
  const lista = db.prepare(`SELECT c.*, ve.placa, mo.nome FROM contratos c JOIN veiculos ve ON ve.id = c.veiculo_id JOIN motoristas mo ON mo.id = c.motorista_id
    JOIN empresas e ON e.id = c.empresa_id WHERE e.gestao_frota = 1 AND e.status <> 'excluida' AND c.valor_centavos > 0 AND c.cobranca_inicio IS NOT NULL AND c.periodicidade IS NOT NULL
      AND (c.exige_aceite = 0 OR c.vigor_em IS NOT NULL)
      AND (c.encerrado_em IS NULL OR c.encerrado_em >= c.cobranca_inicio)${empresaId ? ' AND c.empresa_id = ?' : ''}`).all(...(empresaId ? [empresaId] : []));
  let criadas = 0;
  transacao(db, () => {
    for (const c of lista) {
      // um ciclo já cobrado (mesmo que o ritmo tenha mudado depois) não é cobrado de novo
      const feitas = db.prepare('SELECT periodo_de, periodo_ate FROM contrato_cobrancas WHERE contrato_id = ?').all(c.id);
      const ja = { has: (d) => feitas.some((x) => d >= x.periodo_de && d <= x.periodo_ate) };
      let cat = null;
      for (let k = 0; k < 1000; k++) {
        const venc = vencimentoDoCiclo(c, k);
        if (venc > dia || (c.encerrado_em && venc > c.encerrado_em)) break; // a fatura nasce no dia do vencimento (ex.: todo domingo), nunca adiantada
        const ate = somarDias(vencimentoDoCiclo(c, k + 1), -1);
        if (!ja.has(venc)) {
          cat ??= categoriaDoFinanceiro(db, c.empresa_id, 'Locação de veículos', 'receita');
          const cob = Number(db.prepare('INSERT INTO contrato_cobrancas (empresa_id, contrato_id, vencimento, periodo_de, periodo_ate, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(c.empresa_id, c.id, venc, venc, ate, agora()).lastInsertRowid);
          db.prepare(`INSERT INTO fin_lancamentos (empresa_id, tipo, descricao, pessoa, veiculo_id, categoria_id, documento, valor_centavos, vencimento, observacao, origem, origem_id, criado_em)
            VALUES (?, 'receber', ?, ?, ?, ?, ?, ?, ?, ?, 'aluguel', ?, ?)`).run(c.empresa_id, `Aluguel referente ao contrato nº ${numeroTexto(c.numero)} · ${br(venc)} a ${br(ate)} · ${c.placa} · ${c.nome}`.slice(0, 160),
            c.nome, c.veiculo_id, cat, `Contrato ${numeroTexto(c.numero)}`, c.valor_centavos, venc, 'Lançado automaticamente pelo contrato do motorista.', cob, agora());
          criadas++;
        }
      }
    }
  });
  return criadas;
}
/** O financeiro do motorista no app: as faturas do aluguel e o caução dos contratos dele. */
function financeiroDoMotorista(db, motorista) {
  const dia = hoje();
  const faturas = db.prepare(`SELECT l.id, l.origem, l.descricao, l.valor_centavos, l.valor_pago_centavos, l.vencimento, l.status, l.pago_em, c.numero, ve.placa, cb.periodo_de, cb.periodo_ate
    FROM fin_lancamentos l LEFT JOIN contrato_cobrancas cb ON l.origem = 'aluguel' AND cb.id = l.origem_id
    JOIN contratos c ON c.id = CASE WHEN l.origem = 'aluguel' THEN cb.contrato_id ELSE l.origem_id END
    JOIN veiculos ve ON ve.id = c.veiculo_id
    WHERE l.empresa_id = ? AND l.origem IN ('aluguel', 'caucao') AND l.status <> 'cancelado' AND c.motorista_id = ? ORDER BY (l.status = 'pago'), l.vencimento DESC LIMIT 200`).all(motorista.empresa_id, motorista.id)
    .map((f) => ({ id: f.id, tipo: f.origem, contrato: numeroTexto(f.numero), placa: f.placa, valor_centavos: f.status === 'pago' ? f.valor_pago_centavos : f.valor_centavos, vencimento: f.vencimento,
      periodo_de: f.periodo_de, periodo_ate: f.periodo_ate, pago_em: f.pago_em, situacao: f.status === 'pago' ? 'paga' : f.vencimento < dia ? 'vencida' : f.vencimento === dia ? 'hoje' : 'aberta' }));
  const abertas = faturas.filter((f) => f.situacao !== 'paga');
  // Para o motorista aparece só a fatura da semana (a mais recente do aluguel) e o caução enquanto não foi pago; o atrasado vai somado no resumo.
  const atual = faturas.filter((f) => f.tipo === 'aluguel').sort((a, b) => b.vencimento.localeCompare(a.vencimento))[0];
  const visiveis = [atual, ...abertas.filter((f) => f.tipo === 'caucao')].filter(Boolean);
  const atrasadas = abertas.filter((f) => f.situacao === 'vencida' && !visiveis.includes(f));
  const contratos = listar(db, motorista.empresa_id, { motoristaId: motorista.id }).filter((c) => c.situacao !== 'encerrado')
    .map((c) => ({ numero: c.numero_texto, placa: c.placa, inicio: c.inicio, fim: c.fim, valor_centavos: c.valor_centavos, periodicidade: c.periodicidade, situacao: c.situacao }));
  return { faturas: visiveis, contratos, resumo: { aberto_centavos: abertas.reduce((t, f) => t + f.valor_centavos, 0), abertas: abertas.length,
    atrasado_centavos: atrasadas.reduce((t, f) => t + f.valor_centavos, 0), atrasadas: atrasadas.length } };
}

// ---------- O contrato no app do motorista: as condições e o aceite ----------
/** Os contratos do motorista que ainda valem (em andamento, a vencer, vencidos e agendados), com o que ele precisa saber. */
function doMotorista(db, motorista) {
  return listar(db, motorista.empresa_id, { motoristaId: motorista.id }).filter((c) => c.situacao !== 'encerrado' && !c.renovado)
    .map((c) => ({ id: c.id, numero: c.numero_texto, situacao: c.situacao, placa: c.placa, veiculo: c.veiculo, inicio: c.inicio, fim: c.fim, prazo: c.nome_prazo,
      valor_centavos: c.valor_centavos, periodicidade: c.periodicidade, caucao_centavos: c.caucao_centavos, renovar_auto: Boolean(c.renovar_auto),
      km_retirada: c.km_retirada, observacao: c.observacao, arquivo: Boolean(c.anexo_id), aceite_em: c.aceite_em }));
}
/** O motorista leu e aceitou o contrato: grava quando, de que endereço e de que aparelho, e avisa a empresa. */
function aceitar(db, motorista, id, { ip = null, dispositivo = null } = {}) {
  const c = buscar(db, motorista.empresa_id, id);
  if (c.motorista_id !== motorista.id) throw new ErroNegocio('Contrato não encontrado.', 404);
  if (c.situacao === 'encerrado' || c.renovado) throw new ErroNegocio('Este contrato já foi encerrado.', 409);
  if (c.aceite_em) return { aceite_em: c.aceite_em };
  const quando = agora();
  // O primeiro aceite põe o contrato em vigor (e começa o aluguel); um aceite novo, depois de mudar as condições, só renova o "de acordo".
  db.prepare('UPDATE contratos SET aceite_em = ?, vigor_em = COALESCE(vigor_em, ?), aceite_ip = ?, aceite_dispositivo = ? WHERE id = ?')
    .run(quando, quando, ip ? String(ip).slice(0, 64) : null, dispositivo ? String(dispositivo).slice(0, 200) : null, c.id);
  require('./notificacoes').avisar(db, c.empresa_id, 'app_motorista', { titulo: `Contrato aceito · ${c.placa}`,
    texto: `${c.motorista} aceitou o contrato nº ${c.numero_texto} pelo app.${c.vigor_em ? '' : ' Ele entrou em vigor.'}`, caminho: `/empresa/${c.empresa_id}/contratos` });
  if (!c.vigor_em) gerarCobrancas(db, c.empresa_id);
  return { aceite_em: quando };
}
/** O arquivo do contrato assinado, para o próprio motorista abrir no app. */
function arquivoDoMotorista(db, motorista, id) {
  const c = buscar(db, motorista.empresa_id, id);
  if (c.motorista_id !== motorista.id || !c.anexo_id) return null;
  return require('./anexos').arquivo(db, motorista.empresa_id, c.anexo_id);
}

/** Liga ou desliga a renovação automática de um contrato em aberto. */
function definirRenovacao(db, empresaId, id, ligar) {
  const c = buscar(db, empresaId, id);
  if (c.encerrado_em) throw new ErroNegocio('Este contrato já foi encerrado ou renovado.', 409);
  const novo = v.booleano(ligar) ? 1 : 0;
  // A renovação faz parte do que o motorista aceitou: mudou, ele aceita de novo.
  if (novo !== c.renovar_auto) db.prepare('UPDATE contratos SET renovar_auto = ?, aceite_em = NULL, aceite_ip = NULL, aceite_dispositivo = NULL WHERE id = ?').run(novo, c.id);
}
/**
 * Renovação automática: contrato marcado para renovar sozinho que chegou ao fim ganha outro, com o mesmo prazo e número novo,
 * a partir do dia seguinte (repete até o contrato em curso alcançar hoje). Roda na rotina do servidor e ao abrir os contratos.
 */
function renovarAutomaticos(db, empresaId = null) {
  const dia = hoje();
  let feitos = 0;
  for (let volta = 0; volta < 60; volta++) {
    const vencidos = db.prepare(`SELECT id, empresa_id FROM contratos WHERE renovar_auto = 1 AND encerrado_em IS NULL AND (exige_aceite = 0 OR vigor_em IS NOT NULL) AND fim < ?${empresaId ? ' AND empresa_id = ?' : ''}`).all(...(empresaId ? [dia, empresaId] : [dia]));
    if (!vencidos.length) break;
    for (const c of vencidos) {
      try { renovar(db, c.empresa_id, c.id, {}, null, { automatica: true }); feitos++; } catch { db.prepare('UPDATE contratos SET renovar_auto = 0 WHERE id = ?').run(c.id); } // não deu (ex.: outro contrato no período): fica para o gestor
    }
  }
  gerarCobrancas(db, empresaId);
  return feitos;
}
function excluir(db, empresaId, id) {
  const c = buscar(db, empresaId, id);
  transacao(db, () => {
    db.prepare('UPDATE contratos SET renovacao_de = NULL WHERE renovacao_de = ?').run(c.id);
    sincronizarCaucao(db, empresaId, c.id, null, { remover: true });
    db.prepare("DELETE FROM fin_lancamentos WHERE empresa_id = ? AND origem = 'aluguel' AND status = 'aberto' AND origem_id IN (SELECT id FROM contrato_cobrancas WHERE contrato_id = ?)").run(empresaId, c.id);
    db.prepare('DELETE FROM contrato_cobrancas WHERE contrato_id = ? AND id NOT IN (SELECT origem_id FROM fin_lancamentos WHERE empresa_id = ? AND origem = \'aluguel\')').run(c.id, empresaId);
    db.prepare('DELETE FROM contratos WHERE id = ?').run(c.id);
  });
  require('./anexos').excluirDoDono(db, empresaId, 'contrato', c.id);
  return c;
}
/** Ao excluir o veículo ou o motorista, os contratos dele saem junto (com o arquivo do contrato). */
function excluirDe(db, empresaId, coluna, id) {
  v.exigir(['veiculo_id', 'motorista_id'].includes(coluna), 'Cadastro inválido.');
  for (const c of db.prepare(`SELECT id FROM contratos WHERE empresa_id = ? AND ${coluna} = ?`).all(empresaId, Number(id))) excluir(db, empresaId, c.id);
}

/** Quem estava com o veículo no dia (AAAA-MM-DD), pelo contrato: usado para indicar o condutor de uma multa. */
function motoristaNoDia(db, veiculoId, dia) {
  return db.prepare(`SELECT c.id AS contrato_id, c.motorista_id, mo.nome, c.inicio, c.fim, c.encerrado_em FROM contratos c JOIN motoristas mo ON mo.id = c.motorista_id
    WHERE c.veiculo_id = ? AND c.inicio <= ? AND (c.encerrado_em IS NULL OR c.encerrado_em >= ?) ORDER BY c.inicio DESC LIMIT 1`).get(veiculoId, dia, dia) ?? null;
}

module.exports = { PRAZOS, PERIODOS, SITUACOES, AVISO_DIAS, somarMeses, situacao, listar, buscar, resumo, criar, atualizar, encerrar, saldoCaucao, gerarCobrancas, financeiroDoMotorista, doMotorista, aceitar, arquivoDoMotorista, renovar, definirRenovacao, renovarAutomaticos, excluir, excluirDe, motoristaNoDia };
