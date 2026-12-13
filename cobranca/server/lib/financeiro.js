'use strict';

const { transacao, lerConfig } = require('../db');
const { ErroNegocio, naoEncontrado } = require('./erros');
const { agora, hoje, diasEntre, somarMeses, somarDias, moeda } = require('./util');
const { ocorrencia } = require('./registro');

/** Valor do título com multa e juros de mora (pro rata) até a data. */
function atualizar(cfg, titulo, data = hoje()) {
  const atraso = Math.max(0, diasEntre(titulo.vencimento, data));
  if (!atraso || titulo.status !== 'aberto') return { atraso, multa: 0, juros: 0, total: titulo.valor_centavos };
  const multa = Math.round((titulo.valor_centavos * cfg.multa_bp) / 10000);
  const juros = Math.round((titulo.valor_centavos * cfg.juros_mes_bp * atraso) / (10000 * 30));
  return { atraso, multa, juros, total: titulo.valor_centavos + multa + juros };
}

/** Títulos em aberto do cliente com o valor atualizado. */
const empresaDoCliente = (db, clienteId) => db.prepare('SELECT empresa_id FROM clientes WHERE id = ?').get(clienteId)?.empresa_id;

function abertos(db, clienteId, cfg = lerConfig(db, empresaDoCliente(db, clienteId))) {
  return db.prepare("SELECT * FROM titulos WHERE cliente_id = ? AND status = 'aberto' ORDER BY vencimento").all(clienteId)
    .map((t) => ({ ...t, ...atualizar(cfg, t) }));
}

function resumoDivida(db, clienteId, cfg = lerConfig(db, empresaDoCliente(db, clienteId))) {
  const lista = abertos(db, clienteId, cfg);
  const vencidos = lista.filter((t) => t.atraso > 0);
  return {
    titulos: lista,
    qtd: lista.length,
    qtd_vencidos: vencidos.length,
    original: lista.reduce((s, t) => s + t.valor_centavos, 0),
    vencido: vencidos.reduce((s, t) => s + t.valor_centavos, 0),
    atualizado: lista.reduce((s, t) => s + t.total, 0),
    atualizado_vencido: vencidos.reduce((s, t) => s + t.total, 0),
    maior_atraso: vencidos.reduce((m, t) => Math.max(m, t.atraso), 0),
    vencimento_mais_antigo: lista[0]?.vencimento ?? null,
  };
}

function regraComissao(db, empresaId, dias) {
  return db.prepare('SELECT * FROM comissao_regras WHERE empresa_id = ? AND ativo = 1 AND dias_min <= ? AND (dias_max IS NULL OR dias_max >= ?) ORDER BY dias_min DESC LIMIT 1').get(empresaId, dias, dias);
}

/**
 * Baixa do título. Quem ganha a comissão: o cobrador da carteira do cliente, se o título estava vencido
 * (pagamento em dia não é recuperação). Parcelas de acordo contam o atraso do título original mais antigo.
 */
function registrarPagamento(db, { tituloId, valorCentavos, data = hoje(), forma = 'pix', usuarioId = null }) {
  return transacao(db, () => {
    const t = db.prepare('SELECT * FROM titulos WHERE id = ?').get(tituloId);
    if (!t) throw naoEncontrado('Título');
    if (t.status !== 'aberto') throw new ErroNegocio('Este título não está em aberto.', 409);
    const cli = db.prepare('SELECT * FROM clientes WHERE id = ?').get(t.cliente_id);
    const valor = valorCentavos ?? t.valor_centavos;
    if (!Number.isInteger(valor) || valor <= 0) throw new ErroNegocio('Valor do pagamento inválido.', 422);

    let atraso = Math.max(0, diasEntre(t.vencimento, data));
    if (t.acordo_id) {
      const orig = db.prepare('SELECT MIN(t.vencimento) v FROM acordo_titulos a JOIN titulos t ON t.id = a.titulo_id WHERE a.acordo_id = ?').get(t.acordo_id);
      const ac = db.prepare('SELECT criado_em FROM acordos WHERE id = ?').get(t.acordo_id);
      if (orig?.v) atraso = Math.max(1, diasEntre(orig.v, ac.criado_em.slice(0, 10)));
    }
    const recuperacao = atraso > 0;
    const regra = recuperacao ? regraComissao(db, t.empresa_id, atraso) : null;
    const acordoCobrador = t.acordo_id ? db.prepare('SELECT cobrador_id FROM acordos WHERE id = ?').get(t.acordo_id)?.cobrador_id : null;
    const cobrador = recuperacao ? (acordoCobrador ?? cli.cobrador_id ?? null) : null;
    const bp = cobrador && regra ? regra.percentual_bp : 0;
    const comissao = Math.round((valor * bp) / 10000);

    db.prepare(`INSERT INTO pagamentos (empresa_id, titulo_id, cliente_id, valor_centavos, data, forma, dias_atraso, cobrador_id, comissao_centavos, comissao_bp, credor_id, parceiro_id, usuario_id, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(t.empresa_id, t.id, t.cliente_id, valor, data, forma, atraso, cobrador, comissao, bp, cli.credor_id, cli.parceiro_id, usuarioId, agora());
    db.prepare("UPDATE titulos SET status = 'pago', pago_em = ?, valor_pago_centavos = ? WHERE id = ?").run(data, valor, t.id);
    ocorrencia(db, t.cliente_id, 'pagamento', `Pagamento de ${moeda(valor)} (${forma})${atraso ? ` com ${atraso} dias de atraso` : ''}${t.acordo_id ? ` - parcela ${t.parcela} do acordo #${t.acordo_id}` : ''}.`, { usuarioId, resultado: 'pago' });

    // Promessas do cliente com data até hoje viram cumpridas.
    db.prepare("UPDATE promessas SET status = 'cumprida' WHERE cliente_id = ? AND status = 'pendente'").run(t.cliente_id);

    // Acordo quitado quando não sobra parcela em aberto.
    if (t.acordo_id && !db.prepare("SELECT 1 FROM titulos WHERE acordo_id = ? AND status = 'aberto'").get(t.acordo_id)) {
      db.prepare("UPDATE acordos SET status = 'quitado', encerrado_em = ? WHERE id = ? AND status = 'ativo'").run(agora(), t.acordo_id);
      ocorrencia(db, t.cliente_id, 'acordo', `Acordo #${t.acordo_id} quitado. 🎉`, { resultado: 'quitado' });
    }
    pedirBaixasSeQuitado(db, t.cliente_id);
    // Terceirizada: carteira na parceira sem débito vencido conta como recuperada.
    if (cli.parceiro_id && !db.prepare("SELECT 1 FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ? AND acordo_id IS NULL").get(t.cliente_id, hoje())) {
      db.prepare("UPDATE parceiro_envios SET status = 'recuperado', encerrado_em = ? WHERE cliente_id = ? AND status = 'ativo'").run(agora(), t.cliente_id);
    }
    return { comissao, atraso, cobrador_id: cobrador };
  });
}

/** Sem débito vencido: negativações viram "baixa pendente" (o motor envia a baixa ao birô) e ofertas são retiradas. */
function pedirBaixasSeQuitado(db, clienteId) {
  const titulosNeg = db.prepare("SELECT n.id, n.titulo_id, t.status FROM negativacoes n JOIN titulos t ON t.id = n.titulo_id WHERE n.cliente_id = ? AND n.status IN ('aguardando_prazo','incluida')").all(clienteId);
  for (const n of titulosNeg) {
    if (n.status === 'aberto') continue;
    db.prepare("UPDATE negativacoes SET status = CASE status WHEN 'incluida' THEN 'baixa_pendente' ELSE 'cancelada' END, motivo_baixa = ? WHERE id = ?")
      .run(n.status === 'pago' ? 'Pagamento' : 'Negociação', n.id);
  }
  if (!db.prepare("SELECT 1 FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND acordo_id IS NULL AND vencimento < ?").get(clienteId, hoje())) {
    db.prepare("UPDATE ofertas SET status = CASE status WHEN 'acordo' THEN 'paga' ELSE 'retirada' END, atualizado_em = ? WHERE cliente_id = ? AND status IN ('publicada','acordo')").run(agora(), clienteId);
  }
}

/** Simulação de acordo: valor atualizado dos títulos, desconto e parcelas. */
function simularAcordo(db, { clienteId, tituloIds, descontoBp = 0, parcelas = 1, entradaCentavos = 0, primeiroVencimento }) {
  const cfg = lerConfig(db, empresaDoCliente(db, clienteId));
  const todos = abertos(db, clienteId, cfg).filter((t) => !t.acordo_id);
  const sel = tituloIds?.length ? todos.filter((t) => tituloIds.includes(t.id)) : todos.filter((t) => t.atraso > 0);
  if (!sel.length) throw new ErroNegocio('Nenhum título em aberto para negociar.', 422);
  if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > cfg.parcelas_max) throw new ErroNegocio(`Parcelas: de 1 a ${cfg.parcelas_max}.`, 422);
  const atualizado = sel.reduce((s, t) => s + t.total, 0);
  const desconto = Math.round((atualizado * Math.max(0, descontoBp)) / 10000);
  const total = atualizado - desconto;
  const entrada = Math.max(0, Math.min(entradaCentavos || 0, total));
  const restante = total - entrada;
  const nParc = entrada ? parcelas - 1 : parcelas;
  if (entrada && parcelas < 2) throw new ErroNegocio('Com entrada, o acordo precisa de pelo menos 2 parcelas (entrada + 1).', 422);
  const valorParcela = nParc ? Math.floor(restante / nParc) : 0;
  if (nParc && valorParcela < cfg.parcela_minima_centavos) throw new ErroNegocio(`A parcela mínima é ${moeda(cfg.parcela_minima_centavos)}.`, 422);
  const inicio = primeiroVencimento || somarDias(hoje(), 2);
  const lista = [];
  if (entrada) lista.push({ parcela: 1, vencimento: inicio, valor_centavos: entrada });
  for (let i = 0; i < nParc; i++) {
    const ultimo = i === nParc - 1;
    lista.push({
      parcela: lista.length + 1,
      vencimento: somarMeses(inicio, entrada ? i + 1 : i),
      valor_centavos: ultimo ? restante - valorParcela * (nParc - 1) : valorParcela,
    });
  }
  return { titulos: sel, original: sel.reduce((s, t) => s + t.valor_centavos, 0), atualizado, desconto, total, entrada, parcelas: lista };
}

function criarAcordo(db, { clienteId, tituloIds, descontoBp = 0, parcelas = 1, entradaCentavos = 0, primeiroVencimento, usuario = null, origem = 'cobrador', observacoes = null, processoId = null }) {
  const empresaId = empresaDoCliente(db, clienteId);
  const cfg = lerConfig(db, empresaId);
  if (usuario) {
    let max = cfg.desconto_max_bp[usuario.perfil] ?? (['master', 'suporte'].includes(usuario.perfil) ? 10000 : 0);
    const credor = db.prepare('SELECT cr.desconto_max_bp FROM clientes c JOIN credores cr ON cr.id = c.credor_id WHERE c.id = ?').get(clienteId);
    if (credor) max = Math.min(max, credor.desconto_max_bp);
    if (descontoBp > max) throw new ErroNegocio(`Desconto máximo permitido: ${(max / 100).toLocaleString('pt-BR')}%. Peça ao supervisor.`, 403);
  }
  return transacao(db, () => {
    const s = simularAcordo(db, { clienteId, tituloIds, descontoBp, parcelas, entradaCentavos, primeiroVencimento });
    const cli = db.prepare('SELECT cobrador_id FROM clientes WHERE id = ?').get(clienteId);
    const cobrador = ['cobrador', 'advogado'].includes(usuario?.perfil) ? usuario.id : cli.cobrador_id;
    const id = Number(db.prepare(`INSERT INTO acordos (empresa_id, cliente_id, cobrador_id, processo_id, valor_original_centavos, desconto_centavos, valor_total_centavos, entrada_centavos, parcelas, primeiro_vencimento, origem, observacoes, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(empresaId, clienteId, cobrador ?? null, processoId, s.atualizado, s.desconto, s.total, s.entrada, s.parcelas.length, s.parcelas[0].vencimento, origem, observacoes, agora()).lastInsertRowid);
    const lig = db.prepare('INSERT INTO acordo_titulos (acordo_id, titulo_id) VALUES (?, ?)');
    for (const t of s.titulos) {
      lig.run(id, t.id);
      db.prepare("UPDATE titulos SET status = 'negociado' WHERE id = ?").run(t.id);
    }
    const ins = db.prepare("INSERT INTO titulos (empresa_id, cliente_id, descricao, valor_centavos, vencimento, origem, acordo_id, parcela, criado_em) VALUES (?, ?, ?, ?, ?, 'acordo', ?, ?, ?)");
    for (const p of s.parcelas) ins.run(empresaId, clienteId, `Acordo #${id} - parcela ${p.parcela}/${s.parcelas.length}`, p.valor_centavos, p.vencimento, id, p.parcela, agora());
    db.prepare("UPDATE promessas SET status = 'cancelada' WHERE cliente_id = ? AND status = 'pendente'").run(clienteId);
    ocorrencia(db, clienteId, 'acordo', `Acordo #${id} (${{ portal: 'autonegociação', bureau: 'birô', judicial: 'judicial', cobrador: 'cobrador' }[origem]}): ${moeda(s.total)} em ${s.parcelas.length}x${s.desconto ? `, desconto de ${moeda(s.desconto)}` : ''}.`, { usuarioId: usuario?.id ?? null, resultado: 'acordo' });
    pedirBaixasSeQuitado(db, clienteId);
    return { id, ...s };
  });
}

/** Acordo quebrado: parcela vencida há mais que o limite. Parcelas abertas são canceladas e os títulos originais voltam para a cobrança. */
function quebrarAcordo(db, acordoId, motivo = 'Parcela em atraso', status = 'quebrado') {
  return transacao(db, () => {
    const a = db.prepare("SELECT * FROM acordos WHERE id = ? AND status = 'ativo'").get(acordoId);
    if (!a) return false;
    db.prepare("UPDATE titulos SET status = 'cancelado' WHERE acordo_id = ? AND status = 'aberto'").run(acordoId);
    const pagoParcelas = db.prepare("SELECT COALESCE(SUM(valor_pago_centavos),0) s FROM titulos WHERE acordo_id = ? AND status = 'pago'").get(acordoId).s;
    if (pagoParcelas) {
      // O que já foi pago abate dos títulos originais, do mais antigo ao mais novo.
      let resta = pagoParcelas;
      for (const t of db.prepare('SELECT t.* FROM acordo_titulos x JOIN titulos t ON t.id = x.titulo_id WHERE x.acordo_id = ? ORDER BY t.vencimento').all(acordoId)) {
        if (resta <= 0) db.prepare("UPDATE titulos SET status = 'aberto' WHERE id = ?").run(t.id);
        else if (resta >= t.valor_centavos) { db.prepare("UPDATE titulos SET status = 'pago', pago_em = ?, valor_pago_centavos = valor_centavos WHERE id = ?").run(hoje(), t.id); resta -= t.valor_centavos; }
        else { db.prepare("UPDATE titulos SET status = 'aberto', valor_centavos = valor_centavos - ? WHERE id = ?").run(resta, t.id); resta = 0; }
      }
    } else {
      db.prepare("UPDATE titulos SET status = 'aberto' WHERE id IN (SELECT titulo_id FROM acordo_titulos WHERE acordo_id = ?)").run(acordoId);
    }
    db.prepare('UPDATE acordos SET status = ?, encerrado_em = ? WHERE id = ?').run(status, agora(), acordoId);
    ocorrencia(db, a.cliente_id, 'acordo', `Acordo #${acordoId} ${status}: ${motivo}. Os títulos originais voltaram para a cobrança.`, { resultado: 'quebrado' });
    return true;
  });
}

module.exports = { empresaDoCliente, atualizar, abertos, resumoDivida, registrarPagamento, simularAcordo, criarAcordo, quebrarAcordo, regraComissao, pedirBaixasSeQuitado };
