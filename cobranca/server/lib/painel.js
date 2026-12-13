'use strict';

const { hoje, somarDias } = require('./util');

/** Período: de/ate (AAAA-MM-DD). Padrão: mês atual até hoje. */
function periodo(q) {
  const h = hoje();
  const de = /^\d{4}-\d{2}-\d{2}$/.test(q?.de ?? '') ? q.de : `${h.slice(0, 7)}-01`;
  const ate = /^\d{4}-\d{2}-\d{2}$/.test(q?.ate ?? '') ? q.ate : h;
  return { de, ate };
}

/** Filtro opcional por cobrador (o cobrador só vê a própria carteira). */
function escopo(u, alias = 'c') {
  return u?.perfil === 'cobrador' ? { sql: ` AND ${alias}.cobrador_id = ${Number(u.id)}`, cobrador: u.id } : { sql: '', cobrador: null };
}

function dashboard(db, empresaId, q, usuario) {
  const { de, ate } = periodo(q);
  const h = hoje();
  const e = escopo(usuario);
  const ec = e.cobrador ? ` AND p.cobrador_id = ${Number(e.cobrador)}` : '';
  const um = (sql, ...a) => db.prepare(sql).get(...a);

  const carteira = um(`SELECT
      COALESCE(SUM(CASE WHEN t.vencimento < ? THEN t.valor_centavos END), 0) vencido,
      COALESCE(SUM(CASE WHEN t.vencimento >= ? THEN t.valor_centavos END), 0) a_vencer,
      COUNT(DISTINCT CASE WHEN t.vencimento < ? THEN t.cliente_id END) inadimplentes,
      COUNT(CASE WHEN t.vencimento < ? THEN 1 END) titulos_vencidos
    FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE t.empresa_id = ? AND t.status = 'aberto'${e.sql}`, h, h, h, h, empresaId);
  const base = um(`SELECT COUNT(*) n, COUNT(DISTINCT t.cliente_id) clientes, COALESCE(SUM(t.valor_centavos),0) emitido,
      COALESCE(SUM(CASE WHEN t.status = 'aberto' THEN t.valor_centavos END),0) aberto
    FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE t.empresa_id = ? AND t.acordo_id IS NULL AND t.vencimento BETWEEN ? AND ? AND t.vencimento < ?${e.sql}`, empresaId, de, ate, h);
  const rec = um(`SELECT COALESCE(SUM(p.valor_centavos),0) recuperado, COUNT(*) pagamentos, COALESCE(SUM(p.comissao_centavos),0) comissoes,
      COUNT(DISTINCT p.cliente_id) clientes
    FROM pagamentos p WHERE p.empresa_id = ? AND p.dias_atraso > 0 AND p.data BETWEEN ? AND ?${ec}`, empresaId, de, ate);
  const recebidoTotal = um(`SELECT COALESCE(SUM(p.valor_centavos),0) v FROM pagamentos p WHERE p.empresa_id = ? AND p.data BETWEEN ? AND ?${ec}`, empresaId, de, ate).v;
  const msg = db.prepare(`SELECT m.canal, m.status, COUNT(*) n FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id
    WHERE m.empresa_id = ? AND m.direcao = 'saida' AND m.criado_em >= ? AND m.criado_em < ?${e.sql} GROUP BY m.canal, m.status`).all(empresaId, de, somarDias(ate, 1));
  const respostas = um(`SELECT COUNT(*) n FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id WHERE m.empresa_id = ? AND m.direcao = 'entrada' AND m.criado_em >= ? AND m.criado_em < ?${e.sql}`, empresaId, de, somarDias(ate, 1)).n;
  const neg = db.prepare(`SELECT n.bureau, n.status, COUNT(*) n, COALESCE(SUM(n.valor_centavos),0) v FROM negativacoes n JOIN clientes c ON c.id = n.cliente_id WHERE n.empresa_id = ?${e.sql} GROUP BY n.bureau, n.status`).all(empresaId);
  const acordos = um(`SELECT COUNT(*) criados, COALESCE(SUM(a.valor_total_centavos),0) valor,
      SUM(a.origem = 'portal') portal, SUM(a.origem = 'bureau') bureau
    FROM acordos a JOIN clientes c ON c.id = a.cliente_id WHERE a.empresa_id = ? AND substr(a.criado_em,1,10) BETWEEN ? AND ?${e.sql}`, empresaId, de, ate);
  const acordosStatus = db.prepare(`SELECT a.status, COUNT(*) n, COALESCE(SUM(a.valor_total_centavos),0) v FROM acordos a JOIN clientes c ON c.id = a.cliente_id WHERE a.empresa_id = ?${e.sql} GROUP BY a.status`).all(empresaId);
  const promessas = um(`SELECT SUM(pr.status = 'pendente') pendentes, SUM(pr.status = 'cumprida') cumpridas, SUM(pr.status = 'quebrada') quebradas,
      COALESCE(SUM(CASE WHEN pr.status = 'pendente' THEN pr.valor_centavos END),0) valor_pendente
    FROM promessas pr JOIN clientes c ON c.id = pr.cliente_id WHERE pr.empresa_id = ? AND substr(pr.criado_em,1,10) BETWEEN ? AND ?${e.sql}`, empresaId, de, ate);
  const ofertas = db.prepare(`SELECT o.bureau, o.status, COUNT(*) n, COALESCE(SUM(o.valor_oferta_centavos),0) v FROM ofertas o JOIN clientes c ON c.id = o.cliente_id WHERE o.empresa_id = ?${e.sql} GROUP BY o.bureau, o.status`).all(empresaId);

  // Aging da carteira vencida.
  const faixas = [['A vencer', -99999, 0], ['1-15', 1, 15], ['16-30', 16, 30], ['31-60', 31, 60], ['61-90', 61, 90], ['91-180', 91, 180], ['181-365', 181, 365], ['365+', 366, 99999]];
  const aging = faixas.map(([nome, min, max]) => {
    const r = um(`SELECT COALESCE(SUM(t.valor_centavos),0) v, COUNT(*) n FROM titulos t JOIN clientes c ON c.id = t.cliente_id
      WHERE t.empresa_id = ? AND t.status = 'aberto' AND (julianday(?) - julianday(t.vencimento)) BETWEEN ? AND ?${e.sql}`, empresaId, h, min, max);
    return { faixa: nome, valor: r.v, qtd: r.n };
  });

  // Série diária: recuperado e mensagens enviadas.
  const dias = [];
  for (let d = de; d <= ate; d = somarDias(d, 1)) dias.push(d);
  const recDia = Object.fromEntries(db.prepare(`SELECT p.data d, SUM(p.valor_centavos) v FROM pagamentos p WHERE p.empresa_id = ? AND p.dias_atraso > 0 AND p.data BETWEEN ? AND ?${ec} GROUP BY p.data`).all(empresaId, de, ate).map((r) => [r.d, r.v]));
  const msgDia = Object.fromEntries(db.prepare(`SELECT substr(m.criado_em,1,10) d, COUNT(*) n FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id WHERE m.empresa_id = ? AND m.direcao = 'saida' AND m.criado_em >= ? AND m.criado_em < ?${e.sql} GROUP BY 1`).all(empresaId, de, somarDias(ate, 1)).map((r) => [r.d, r.n]));
  const serie = dias.map((d) => ({ data: d, recuperado: recDia[d] ?? 0, mensagens: msgDia[d] ?? 0 }));

  // Últimos 6 meses: recuperado por mês.
  const meses = db.prepare(`SELECT substr(p.data,1,7) mes, SUM(p.valor_centavos) v FROM pagamentos p WHERE p.empresa_id = ? AND p.dias_atraso > 0 AND p.data >= ?${ec} GROUP BY 1 ORDER BY 1`).all(empresaId, `${somarDias(h, -185).slice(0, 7)}-01`);

  // Recuperação por canal / origem (o último contato antes do pagamento é muito ruidoso; usamos a forma do acordo).
  const porForma = db.prepare(`SELECT p.forma, SUM(p.valor_centavos) v, COUNT(*) n FROM pagamentos p WHERE p.empresa_id = ? AND p.dias_atraso > 0 AND p.data BETWEEN ? AND ?${ec} GROUP BY p.forma ORDER BY v DESC`).all(empresaId, de, ate);

  const ranking = rankingCobradores(db, empresaId, de, ate);
  const regua = db.prepare(`SELECT e.id, e.nome, e.dias, e.acao, COUNT(x.id) executadas,
      SUM(CASE WHEN t.status IN ('pago','negociado') THEN 1 ELSE 0 END) convertidas
    FROM regua_etapas e LEFT JOIN regua_execucoes x ON x.etapa_id = e.id AND substr(x.executado_em,1,10) BETWEEN ? AND ?
    LEFT JOIN titulos t ON t.id = x.titulo_id
    WHERE e.empresa_id = ? GROUP BY e.id ORDER BY e.dias`).all(de, ate, empresaId);
  const topDevedores = db.prepare(`SELECT c.id, c.nome, c.score, c.cidade, SUM(t.valor_centavos) v, MAX(julianday(?) - julianday(t.vencimento)) atraso
    FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE t.empresa_id = ? AND t.status = 'aberto' AND t.vencimento < ?${e.sql}
    GROUP BY c.id ORDER BY v DESC LIMIT 8`).all(h, empresaId, h);
  const cidades = db.prepare(`SELECT COALESCE(c.cidade,'(sem cidade)') cidade, COUNT(DISTINCT c.id) clientes, SUM(t.valor_centavos) v
    FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE t.empresa_id = ? AND t.status = 'aberto' AND t.vencimento < ?${e.sql}
    GROUP BY 1 ORDER BY v DESC LIMIT 6`).all(empresaId, h);
  const feed = db.prepare(`SELECT o.id, o.tipo, o.resultado, o.descricao, o.criado_em, c.id cliente_id, c.nome, u.nome usuario
    FROM ocorrencias o JOIN clientes c ON c.id = o.cliente_id LEFT JOIN usuarios u ON u.id = o.usuario_id
    WHERE o.empresa_id = ? AND o.tipo IN ('pagamento','acordo','promessa','negativacao','oferta','notificacao','whatsapp')${e.sql} ORDER BY o.id DESC LIMIT 14`).all(empresaId);
  const tarefasHoje = db.prepare(`SELECT COUNT(*) n FROM tarefas WHERE empresa_id = ? AND concluida_em IS NULL AND vencimento <= ?${e.cobrador ? ` AND usuario_id = ${Number(e.cobrador)}` : ''}`).get(empresaId, h).n;
  const naoLidas = db.prepare(`SELECT COUNT(*) n FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id WHERE m.empresa_id = ? AND m.direcao = 'entrada' AND m.lida_em IS NULL${e.sql}`).get(empresaId).n;

  const enviados = msg.filter((m) => m.status !== 'falha' && m.status !== 'cancelada').reduce((s, m) => s + m.n, 0);
  const totalMsg = (st) => msg.filter((m) => st.includes(m.status)).reduce((s, m) => s + m.n, 0);
  return {
    periodo: { de, ate },
    kpis: {
      carteira_vencida: carteira.vencido,
      a_vencer: carteira.a_vencer,
      inadimplentes: carteira.inadimplentes,
      titulos_vencidos: carteira.titulos_vencidos,
      inadimplencia_bp: base.emitido ? Math.round((base.aberto * 10000) / base.emitido) : 0,
      emitido_periodo: base.emitido,
      recuperado: rec.recuperado,
      recebido_total: recebidoTotal,
      clientes_recuperados: rec.clientes,
      taxa_recuperacao_bp: rec.recuperado + carteira.vencido ? Math.round((rec.recuperado * 10000) / (rec.recuperado + carteira.vencido)) : 0,
      comissoes: rec.comissoes,
      cobrancas_enviadas: enviados,
      entregues: totalMsg(['entregue', 'lida']),
      lidas: totalMsg(['lida']),
      falhas: totalMsg(['falha']),
      fila: totalMsg(['fila', 'enviando']),
      respostas,
      negativados_clientes: db.prepare(`SELECT COUNT(DISTINCT n.cliente_id) n FROM negativacoes n JOIN clientes c ON c.id = n.cliente_id WHERE n.empresa_id = ? AND n.status = 'incluida'${e.sql}`).get(empresaId).n,
      negativado_valor: neg.filter((n) => n.status === 'incluida').reduce((s, n) => s + n.v, 0),
      aguardando_negativacao: neg.filter((n) => n.status === 'aguardando_prazo').reduce((s, n) => s + n.n, 0),
      acordos_criados: acordos.criados, acordos_valor: acordos.valor, acordos_portal: acordos.portal ?? 0, acordos_bureau: acordos.bureau ?? 0,
      promessas_pendentes: promessas.pendentes ?? 0, promessas_cumpridas: promessas.cumpridas ?? 0, promessas_quebradas: promessas.quebradas ?? 0, promessas_valor: promessas.valor_pendente,
      tarefas_hoje: tarefasHoje,
      nao_lidas: naoLidas,
    },
    mensagens: msg, negativacoes: neg, ofertas, acordos_status: acordosStatus,
    aging, serie, meses, por_forma: porForma, ranking, regua, top_devedores: topDevedores, cidades, feed,
  };
}

/** Ranking de cobradores no período: recuperado, comissão, acordos, contatos, conversão e meta. */
function rankingCobradores(db, empresaId, de, ate) {
  const ateFim = somarDias(ate, 1);
  return db.prepare(`SELECT u.id, u.nome, u.perfil, u.meta_mensal_centavos meta,
      (SELECT COALESCE(SUM(valor_centavos),0) FROM pagamentos p WHERE p.cobrador_id = u.id AND p.data BETWEEN ? AND ? AND p.dias_atraso > 0) recuperado,
      (SELECT COALESCE(SUM(comissao_centavos),0) FROM pagamentos p WHERE p.cobrador_id = u.id AND p.data BETWEEN ? AND ?) comissao,
      (SELECT COUNT(*) FROM acordos a WHERE a.cobrador_id = u.id AND substr(a.criado_em,1,10) BETWEEN ? AND ?) acordos,
      (SELECT COUNT(*) FROM ocorrencias o WHERE o.usuario_id = u.id AND o.criado_em >= ? AND o.criado_em < ?) + (SELECT COUNT(*) FROM mensagens m WHERE m.usuario_id = u.id AND m.criado_em >= ? AND m.criado_em < ?) contatos,
      (SELECT COUNT(*) FROM promessas pr WHERE pr.usuario_id = u.id AND substr(pr.criado_em,1,10) BETWEEN ? AND ?) promessas,
      (SELECT COUNT(DISTINCT c.id) FROM clientes c JOIN titulos t ON t.cliente_id = c.id WHERE c.cobrador_id = u.id AND t.status = 'aberto' AND t.vencimento < date('now')) carteira_clientes,
      (SELECT COALESCE(SUM(t.valor_centavos),0) FROM clientes c JOIN titulos t ON t.cliente_id = c.id WHERE c.cobrador_id = u.id AND t.status = 'aberto' AND t.vencimento < date('now')) carteira_valor,
      (SELECT COUNT(DISTINCT p.cliente_id) FROM pagamentos p WHERE p.cobrador_id = u.id AND p.data BETWEEN ? AND ? AND p.dias_atraso > 0) clientes_recuperados
    FROM usuarios u WHERE u.empresa_id = ? AND u.perfil IN ('cobrador','advogado','supervisor') AND u.ativo = 1
    ORDER BY recuperado DESC`).all(de, ate, de, ate, de, ate, de, ateFim, de, ateFim, de, ate, de, ate, empresaId)
    .map((r, i) => ({ ...r, posicao: i + 1, meta_bp: r.meta ? Math.round((r.recuperado * 10000) / r.meta) : null, conversao_bp: r.carteira_clientes + r.clientes_recuperados ? Math.round((r.clientes_recuperados * 10000) / (r.carteira_clientes + r.clientes_recuperados)) : 0 }));
}

/** Visão da plataforma (master): números de cada empresa. */
function plataforma(db) {
  const h = hoje();
  const mes = `${h.slice(0, 7)}-01`;
  const empresas = db.prepare(`SELECT e.*,
      (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id AND u.ativo = 1) usuarios,
      (SELECT COUNT(*) FROM clientes c WHERE c.empresa_id = e.id) clientes,
      (SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.empresa_id = e.id AND t.status = 'aberto' AND t.vencimento < ?) carteira_vencida,
      (SELECT COALESCE(SUM(valor_centavos),0) FROM pagamentos p WHERE p.empresa_id = e.id AND p.dias_atraso > 0 AND p.data >= ?) recuperado_mes,
      (SELECT COUNT(*) FROM mensagens m WHERE m.empresa_id = e.id AND m.direcao = 'saida' AND m.criado_em >= ?) mensagens_mes,
      (SELECT COUNT(*) FROM negativacoes n WHERE n.empresa_id = e.id AND n.status = 'incluida') negativados,
      (SELECT MAX(u.ultimo_acesso) FROM usuarios u WHERE u.empresa_id = e.id) ultimo_acesso
    FROM empresas e WHERE e.status <> 'excluida' ORDER BY e.nome`).all(h, mes, mes);
  const total = (k) => empresas.reduce((s, e) => s + (e[k] ?? 0), 0);
  const recDia = db.prepare(`SELECT data d, SUM(valor_centavos) v FROM pagamentos WHERE dias_atraso > 0 AND data >= ? GROUP BY data ORDER BY data`).all(somarDias(h, -29));
  return {
    empresas,
    totais: {
      empresas: empresas.length, ativas: empresas.filter((e) => e.status === 'ativa').length,
      mrr: empresas.filter((e) => e.status === 'ativa').reduce((s, e) => s + e.mensalidade_centavos, 0),
      clientes: total('clientes'), carteira_vencida: total('carteira_vencida'), recuperado_mes: total('recuperado_mes'),
      mensagens_mes: total('mensagens_mes'), negativados: total('negativados'), usuarios: total('usuarios'),
    },
    por_modalidade: ['departamento', 'assessoria', 'juridico', 'terceirizada'].map((m) => ({ modalidade: m, n: empresas.filter((e) => e.modalidade === m).length })),
    serie: recDia,
  };
}

module.exports = { dashboard, rankingCobradores, plataforma, periodo };
