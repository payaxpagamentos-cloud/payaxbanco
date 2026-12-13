'use strict';

/** Funções próprias de cada modalidade: credores e prestação de contas (assessoria e jurídico),
 * processos e prazos (jurídico) e assessorias parceiras (cobrança terceirizada). */
const { Router } = require('express');
const { permitir, modalidade, GESTAO, SUPERVISAO } = require('../auth');
const { transacao } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { auditar, ocorrencia } = require('../lib/registro');
const { enviarParaParceiro } = require('../lib/motor');
const { resumoDivida } = require('../lib/financeiro');
const { agora, hoje, somarDias, csv, moeda, dataBr, digitos, formatarDocumento } = require('../lib/util');
const { carregarCliente } = require('./comum');
const v = require('../lib/validacao');

const fimDoMes = (comp) => new Date(Date.UTC(Number(comp.slice(0, 4)), Number(comp.slice(5)), 0)).toISOString().slice(0, 10);

module.exports = (db) => {
  const r = Router();
  const gestao = permitir(...GESTAO);
  const supervisao = permitir(...SUPERVISAO);
  const comCredores = modalidade('assessoria', 'juridico');
  const juridico = modalidade('juridico');
  const terceirizada = modalidade('terceirizada');

  /* -------------------------------- Credores -------------------------------- */
  r.get('/credores', comCredores, (req, res) => {
    const h = hoje();
    const mes = `${h.slice(0, 7)}-01`;
    res.json(db.prepare(`SELECT cr.*,
        (SELECT COUNT(*) FROM clientes c WHERE c.credor_id = cr.id) devedores,
        (SELECT COALESCE(SUM(t.valor_centavos),0) FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE c.credor_id = cr.id AND t.status = 'aberto' AND t.vencimento < ?) carteira,
        (SELECT COALESCE(SUM(p.valor_centavos),0) FROM pagamentos p WHERE p.credor_id = cr.id AND p.data >= ?) recuperado_mes,
        (SELECT COALESCE(SUM(p.valor_centavos),0) FROM pagamentos p WHERE p.credor_id = cr.id) recuperado_total
      FROM credores cr WHERE cr.empresa_id = ? ORDER BY cr.ativo DESC, cr.nome`).all(h, mes, req.empresa.id));
  });
  const lerCredor = (b) => ({
    nome: v.texto(b.nome, 'o nome', { max: 160 }), documento: digitos(b.documento) || null, contato: v.texto(b.contato, 'contato', { obrigatorio: false, max: 120 }),
    email: v.email(b.email), telefone: v.texto(b.telefone, 'telefone', { obrigatorio: false, max: 30 }),
    taxa_exito_bp: v.inteiro(b.taxa_exito_bp ?? 2000, 'taxa de êxito', { min: 0, max: 10000 }), honorarios_bp: v.inteiro(b.honorarios_bp ?? 1000, 'honorários', { min: 0, max: 10000 }),
    desconto_max_bp: v.inteiro(b.desconto_max_bp ?? 3000, 'desconto máximo', { min: 0, max: 10000 }), dados_bancarios: v.texto(b.dados_bancarios, 'dados bancários', { obrigatorio: false, max: 300 }),
    ativo: b.ativo === false ? 0 : 1,
  });
  r.post('/credores', comCredores, gestao, (req, res) => {
    const c = lerCredor(req.body);
    const id = Number(db.prepare(`INSERT INTO credores (empresa_id, nome, documento, contato, email, telefone, taxa_exito_bp, honorarios_bp, desconto_max_bp, dados_bancarios, ativo, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.empresa.id, c.nome, c.documento, c.contato, c.email, c.telefone, c.taxa_exito_bp, c.honorarios_bp, c.desconto_max_bp, c.dados_bancarios, c.ativo, agora()).lastInsertRowid);
    auditar(db, req, 'credor_criado', { id });
    res.status(201).json({ id });
  });
  r.put('/credores/:id', comCredores, gestao, (req, res) => {
    const c = lerCredor(req.body);
    const ok = db.prepare('UPDATE credores SET nome=?, documento=?, contato=?, email=?, telefone=?, taxa_exito_bp=?, honorarios_bp=?, desconto_max_bp=?, dados_bancarios=?, ativo=? WHERE id=? AND empresa_id=?')
      .run(c.nome, c.documento, c.contato, c.email, c.telefone, c.taxa_exito_bp, c.honorarios_bp, c.desconto_max_bp, c.dados_bancarios, c.ativo, req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Credor');
    res.status(204).end();
  });

  /* ------------------------- Prestação de contas (repasses) ------------------ */
  function calcularRepasses(empresa, comp) {
    const de = `${comp}-01`;
    const ate = fimDoMes(comp);
    return db.prepare(`SELECT cr.id credor_id, cr.nome, cr.taxa_exito_bp, cr.honorarios_bp, COALESCE(SUM(p.valor_centavos),0) recebido, COUNT(p.id) pagamentos
      FROM credores cr LEFT JOIN pagamentos p ON p.credor_id = cr.id AND p.data BETWEEN ? AND ?
      WHERE cr.empresa_id = ? GROUP BY cr.id ORDER BY recebido DESC`).all(de, ate, empresa.id).map((x) => {
      const bp = empresa.modalidade === 'juridico' ? x.honorarios_bp : x.taxa_exito_bp;
      const rem = Math.round((x.recebido * bp) / 10000);
      return { ...x, percentual_bp: bp, remuneracao: rem, repasse: x.recebido - rem };
    });
  }
  r.get('/repasses', comCredores, supervisao, (req, res) => {
    const comp = /^\d{4}-\d{2}$/.test(req.query.competencia ?? '') ? req.query.competencia : hoje().slice(0, 7);
    const calc = calcularRepasses(req.empresa, comp).map((x) => ({ ...x, registro: db.prepare('SELECT * FROM repasses WHERE credor_id = ? AND competencia = ?').get(x.credor_id, comp) ?? null }));
    res.json({ competencia: comp, linhas: calc, historico: db.prepare('SELECT r.*, c.nome credor FROM repasses r JOIN credores c ON c.id = r.credor_id WHERE r.empresa_id = ? ORDER BY r.competencia DESC, c.nome LIMIT 200').all(req.empresa.id) });
  });
  r.post('/repasses/gerar', comCredores, gestao, (req, res) => {
    const comp = v.texto(req.body.competencia, 'a competência', { max: 7 });
    if (!/^\d{4}-\d{2}$/.test(comp)) throw new ErroNegocio('Competência inválida (AAAA-MM).', 422);
    let n = 0;
    transacao(db, () => {
      for (const x of calcularRepasses(req.empresa, comp)) {
        if (!x.recebido) continue;
        db.prepare(`INSERT INTO repasses (empresa_id, credor_id, competencia, recebido_centavos, remuneracao_centavos, repasse_centavos, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(credor_id, competencia) DO UPDATE SET recebido_centavos = excluded.recebido_centavos, remuneracao_centavos = excluded.remuneracao_centavos, repasse_centavos = excluded.repasse_centavos
          WHERE repasses.status = 'pendente'`).run(req.empresa.id, x.credor_id, comp, x.recebido, x.remuneracao, x.repasse, agora());
        n++;
      }
    });
    auditar(db, req, 'repasses_gerados', { competencia: comp, n });
    res.json({ gerados: n });
  });
  r.post('/repasses/:id/pagar', comCredores, gestao, (req, res) => {
    const ok = db.prepare("UPDATE repasses SET status = 'pago', pago_em = ?, comprovante = ? WHERE id = ? AND empresa_id = ? AND status = 'pendente'")
      .run(agora(), v.texto(req.body.comprovante, 'comprovante', { obrigatorio: false, max: 300 }), req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Repasse pendente');
    auditar(db, req, 'repasse_pago', { id: Number(req.params.id) });
    res.status(204).end();
  });
  r.get('/repasses/extrato', comCredores, supervisao, (req, res) => {
    const comp = /^\d{4}-\d{2}$/.test(req.query.competencia ?? '') ? req.query.competencia : hoje().slice(0, 7);
    const credor = db.prepare('SELECT * FROM credores WHERE id = ? AND empresa_id = ?').get(req.query.credor, req.empresa.id);
    if (!credor) throw naoEncontrado('Credor');
    const bp = req.empresa.modalidade === 'juridico' ? credor.honorarios_bp : credor.taxa_exito_bp;
    const linhas = [[`Prestação de contas - ${credor.nome} - ${comp}`], [], ['Data', 'Devedor', 'CPF/CNPJ', 'Título', 'Vencimento', 'Recebido', 'Forma', `Remuneração (${bp / 100}%)`, 'Repasse']];
    let tot = 0; let rem = 0;
    for (const p of db.prepare(`SELECT p.*, c.nome, c.documento, t.descricao, t.vencimento FROM pagamentos p JOIN clientes c ON c.id = p.cliente_id JOIN titulos t ON t.id = p.titulo_id
      WHERE p.credor_id = ? AND p.data BETWEEN ? AND ? ORDER BY p.data`).all(credor.id, `${comp}-01`, fimDoMes(comp))) {
      const rr = Math.round((p.valor_centavos * bp) / 10000);
      tot += p.valor_centavos; rem += rr;
      linhas.push([dataBr(p.data), p.nome, formatarDocumento(p.documento), p.descricao, dataBr(p.vencimento), moeda(p.valor_centavos), p.forma, moeda(rr), moeda(p.valor_centavos - rr)]);
    }
    linhas.push([], ['', '', '', '', 'TOTAL', moeda(tot), '', moeda(rem), moeda(tot - rem)]);
    res.set('Content-Disposition', `attachment; filename="prestacao-contas-${credor.id}-${comp}.csv"`).type('text/csv; charset=utf-8').send(csv(linhas));
  });

  /* -------------------------- Assessorias parceiras ------------------------- */
  r.get('/parceiros', terceirizada, (req, res) => {
    res.json(db.prepare(`SELECT p.*,
        (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'ativo') ativos,
        (SELECT COALESCE(SUM(e.valor_centavos),0) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'ativo') carteira,
        (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id) enviados,
        (SELECT COALESCE(SUM(e.valor_centavos),0) FROM parceiro_envios e WHERE e.parceiro_id = p.id) valor_enviado,
        (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'recuperado') recuperados,
        (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'devolvido') devolvidos,
        (SELECT COALESCE(SUM(x.valor_centavos),0) FROM pagamentos x WHERE x.parceiro_id = p.id) recuperado,
        (SELECT COALESCE(SUM(x.valor_centavos),0) FROM pagamentos x WHERE x.parceiro_id = p.id AND x.data >= ?) recuperado_mes,
        (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'ativo' AND e.devolver_em <= ?) a_devolver
      FROM parceiros p WHERE p.empresa_id = ? ORDER BY p.ativo DESC, p.nome`).all(`${hoje().slice(0, 7)}-01`, somarDias(hoje(), 7), req.empresa.id)
      .map((p) => ({ ...p, taxa_bp: p.valor_enviado ? Math.round((p.recuperado * 10000) / p.valor_enviado) : 0, remuneracao: Math.round((p.recuperado * p.remuneracao_bp) / 10000) })));
  });
  const lerParceiro = (b) => ({
    nome: v.texto(b.nome, 'o nome', { max: 160 }), documento: digitos(b.documento) || null, contato: v.texto(b.contato, 'contato', { obrigatorio: false, max: 120 }),
    email: v.email(b.email), telefone: v.texto(b.telefone, 'telefone', { obrigatorio: false, max: 30 }),
    remuneracao_bp: v.inteiro(b.remuneracao_bp ?? 1500, 'remuneração', { min: 0, max: 10000 }), prazo_dias: v.inteiro(b.prazo_dias ?? 90, 'prazo', { min: 1, max: 720 }),
    atraso_min_dias: v.inteiro(b.atraso_min_dias ?? 60, 'atraso mínimo', { min: 0, max: 100000 }), atraso_max_dias: v.inteiro(b.atraso_max_dias, 'atraso máximo', { min: 0, max: 100000, obrigatorio: false }),
    peso: v.inteiro(b.peso ?? 1, 'peso', { min: 1, max: 100 }), ativo: b.ativo === false ? 0 : 1,
  });
  r.post('/parceiros', terceirizada, gestao, (req, res) => {
    const p = lerParceiro(req.body);
    const id = Number(db.prepare(`INSERT INTO parceiros (empresa_id, nome, documento, contato, email, telefone, remuneracao_bp, prazo_dias, atraso_min_dias, atraso_max_dias, peso, ativo, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.empresa.id, p.nome, p.documento, p.contato, p.email, p.telefone, p.remuneracao_bp, p.prazo_dias, p.atraso_min_dias, p.atraso_max_dias, p.peso, p.ativo, agora()).lastInsertRowid);
    auditar(db, req, 'parceiro_criado', { id });
    res.status(201).json({ id });
  });
  r.put('/parceiros/:id', terceirizada, gestao, (req, res) => {
    const p = lerParceiro(req.body);
    const ok = db.prepare('UPDATE parceiros SET nome=?, documento=?, contato=?, email=?, telefone=?, remuneracao_bp=?, prazo_dias=?, atraso_min_dias=?, atraso_max_dias=?, peso=?, ativo=? WHERE id=? AND empresa_id=?')
      .run(p.nome, p.documento, p.contato, p.email, p.telefone, p.remuneracao_bp, p.prazo_dias, p.atraso_min_dias, p.atraso_max_dias, p.peso, p.ativo, req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Parceiro');
    res.status(204).end();
  });
  r.post('/parceiros/:id/enviar', terceirizada, supervisao, (req, res) => {
    const p = db.prepare('SELECT * FROM parceiros WHERE id = ? AND empresa_id = ? AND ativo = 1').get(req.params.id, req.empresa.id);
    if (!p) throw naoEncontrado('Parceiro ativo');
    let n = 0;
    for (const id of v.ids(req.body.ids)) {
      const c = carregarCliente(db, req, id);
      const r2 = resumoDivida(db, c.id);
      if (!r2.vencido) continue;
      enviarParaParceiro(db, c, p, r2.vencido);
      n++;
    }
    auditar(db, req, 'carteira_enviada_parceiro', { parceiro: p.id, n });
    res.json({ enviados: n });
  });
  r.get('/parceiros/:id/envios', terceirizada, supervisao, (req, res) => res.json(db.prepare(`SELECT e.*, c.nome cliente, c.documento,
      (SELECT COALESCE(SUM(x.valor_centavos),0) FROM pagamentos x WHERE x.cliente_id = e.cliente_id AND x.parceiro_id = e.parceiro_id) recuperado
    FROM parceiro_envios e JOIN clientes c ON c.id = e.cliente_id WHERE e.parceiro_id = ? AND e.empresa_id = ? ORDER BY e.status = 'ativo' DESC, e.id DESC LIMIT 1000`).all(req.params.id, req.empresa.id)));
  r.post('/parceiros/envios/:id/devolver', terceirizada, supervisao, (req, res) => {
    const e = db.prepare("SELECT * FROM parceiro_envios WHERE id = ? AND empresa_id = ? AND status = 'ativo'").get(req.params.id, req.empresa.id);
    if (!e) throw naoEncontrado('Envio ativo');
    db.prepare("UPDATE parceiro_envios SET status = 'devolvido', encerrado_em = ? WHERE id = ?").run(agora(), e.id);
    db.prepare('UPDATE clientes SET parceiro_id = NULL WHERE id = ?').run(e.cliente_id);
    ocorrencia(db, e.cliente_id, 'parceiro', 'Carteira recolhida da assessoria parceira.', { usuarioId: req.usuario.id });
    res.status(204).end();
  });

  /* -------------------------------- Processos ------------------------------- */
  const FASES = ['pre_ajuizamento', 'notificado', 'ajuizado', 'citacao', 'audiencia', 'sentenca', 'execucao', 'penhora', 'acordo', 'encerrado'];
  r.get('/processos', juridico, (req, res) => {
    const w = ['p.empresa_id = ?'];
    const a = [req.empresa.id];
    if (req.query.fase) { w.push('p.fase = ?'); a.push(req.query.fase); }
    if (req.usuario.perfil === 'advogado' && req.query.todos !== '1') { w.push('p.advogado_id = ?'); a.push(req.usuario.id); }
    res.json(db.prepare(`SELECT p.*, c.nome cliente, c.documento, cr.nome credor, u.nome advogado,
        (SELECT COALESCE(SUM(t.valor_centavos),0) FROM titulos t WHERE t.cliente_id = p.cliente_id AND t.status = 'aberto') aberto
      FROM processos p JOIN clientes c ON c.id = p.cliente_id LEFT JOIN credores cr ON cr.id = p.credor_id LEFT JOIN usuarios u ON u.id = p.advogado_id
      WHERE ${w.join(' AND ')} ORDER BY p.proximo_prazo IS NULL, p.proximo_prazo, p.id DESC LIMIT 1000`).all(...a));
  });
  r.get('/processos/prazos', juridico, (req, res) => res.json(db.prepare(`SELECT p.id, p.numero, p.fase, p.proximo_prazo, p.proximo_prazo_desc, c.nome cliente, u.nome advogado FROM processos p
    JOIN clientes c ON c.id = p.cliente_id LEFT JOIN usuarios u ON u.id = p.advogado_id WHERE p.empresa_id = ? AND p.fase <> 'encerrado' AND p.proximo_prazo IS NOT NULL AND p.proximo_prazo <= ?
    ORDER BY p.proximo_prazo`).all(req.empresa.id, somarDias(hoje(), 30))));
  const lerProcesso = (b, atual = {}) => ({
    numero: b.numero !== undefined ? v.texto(b.numero, 'número', { obrigatorio: false, max: 30 }) : atual.numero ?? null,
    tipo: v.opcao(b.tipo ?? atual.tipo ?? 'cobranca', 'tipo', ['cobranca', 'monitoria', 'execucao', 'cumprimento', 'juizado']),
    fase: v.opcao(b.fase ?? atual.fase ?? 'pre_ajuizamento', 'fase', FASES),
    vara: b.vara !== undefined ? v.texto(b.vara, 'vara', { obrigatorio: false, max: 120 }) : atual.vara ?? null,
    comarca: b.comarca !== undefined ? v.texto(b.comarca, 'comarca', { obrigatorio: false, max: 120 }) : atual.comarca ?? null,
    advogado_id: b.advogado_id !== undefined ? (Number(b.advogado_id) || null) : atual.advogado_id ?? null,
    valor_causa_centavos: b.valor_causa !== undefined ? v.centavos(b.valor_causa, 'valor da causa', { min: 0 }) : atual.valor_causa_centavos ?? 0,
    custas_centavos: b.custas !== undefined ? v.centavos(b.custas, 'custas', { min: 0 }) : atual.custas_centavos ?? 0,
    honorarios_bp: b.honorarios_bp !== undefined ? v.inteiro(b.honorarios_bp, 'honorários', { min: 0, max: 10000 }) : atual.honorarios_bp ?? 2000,
    distribuido_em: b.distribuido_em !== undefined ? v.data(b.distribuido_em, 'distribuição', { obrigatorio: false }) : atual.distribuido_em ?? null,
    proximo_prazo: b.proximo_prazo !== undefined ? v.data(b.proximo_prazo, 'prazo', { obrigatorio: false }) : atual.proximo_prazo ?? null,
    proximo_prazo_desc: b.proximo_prazo_desc !== undefined ? v.texto(b.proximo_prazo_desc, 'descrição do prazo', { obrigatorio: false, max: 200 }) : atual.proximo_prazo_desc ?? null,
    resultado: b.resultado !== undefined ? v.texto(b.resultado, 'resultado', { obrigatorio: false, max: 500 }) : atual.resultado ?? null,
  });
  r.post('/processos', juridico, (req, res) => {
    const c = carregarCliente(db, req, req.body.cliente_id);
    const p = lerProcesso(req.body);
    if (!p.valor_causa_centavos) p.valor_causa_centavos = resumoDivida(db, c.id).atualizado;
    const id = Number(db.prepare(`INSERT INTO processos (empresa_id, cliente_id, credor_id, advogado_id, numero, tipo, fase, vara, comarca, valor_causa_centavos, custas_centavos, honorarios_bp, distribuido_em, proximo_prazo, proximo_prazo_desc, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.empresa.id, c.id, c.credor_id, p.advogado_id ?? (req.usuario.perfil === 'advogado' ? req.usuario.id : null), p.numero, p.tipo, p.fase, p.vara, p.comarca,
      p.valor_causa_centavos, p.custas_centavos, p.honorarios_bp, p.distribuido_em, p.proximo_prazo, p.proximo_prazo_desc, agora(), agora()).lastInsertRowid);
    ocorrencia(db, c.id, 'juridico', `Processo aberto (${p.tipo}, fase ${p.fase.replace('_', ' ')}).`, { usuarioId: req.usuario.id });
    auditar(db, req, 'processo_criado', { id });
    res.status(201).json({ id });
  });
  r.get('/processos/:id', juridico, (req, res) => {
    const p = db.prepare('SELECT p.*, c.nome cliente, c.documento, u.nome advogado, cr.nome credor FROM processos p JOIN clientes c ON c.id = p.cliente_id LEFT JOIN usuarios u ON u.id = p.advogado_id LEFT JOIN credores cr ON cr.id = p.credor_id WHERE p.id = ? AND p.empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!p) throw naoEncontrado('Processo');
    res.json({ ...p, andamentos: db.prepare('SELECT a.*, u.nome usuario FROM andamentos a LEFT JOIN usuarios u ON u.id = a.usuario_id WHERE a.processo_id = ? ORDER BY a.data DESC, a.id DESC').all(p.id),
      acordos: db.prepare('SELECT * FROM acordos WHERE processo_id = ? ORDER BY id DESC').all(p.id),
      honorarios_recebidos: Math.round((db.prepare('SELECT COALESCE(SUM(valor_centavos),0) v FROM pagamentos WHERE cliente_id = ? AND data >= substr(?,1,10)').get(p.cliente_id, p.criado_em).v * p.honorarios_bp) / 10000) });
  });
  r.patch('/processos/:id', juridico, (req, res) => {
    const atual = db.prepare('SELECT * FROM processos WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!atual) throw naoEncontrado('Processo');
    const p = lerProcesso(req.body, atual);
    db.prepare(`UPDATE processos SET numero=?, tipo=?, fase=?, vara=?, comarca=?, advogado_id=?, valor_causa_centavos=?, custas_centavos=?, honorarios_bp=?, distribuido_em=?, proximo_prazo=?, proximo_prazo_desc=?, resultado=?, atualizado_em=? WHERE id=?`)
      .run(p.numero, p.tipo, p.fase, p.vara, p.comarca, p.advogado_id, p.valor_causa_centavos, p.custas_centavos, p.honorarios_bp, p.distribuido_em, p.proximo_prazo, p.proximo_prazo_desc, p.resultado, agora(), atual.id);
    if (p.fase !== atual.fase) {
      db.prepare('INSERT INTO andamentos (processo_id, usuario_id, data, descricao, criado_em) VALUES (?, ?, ?, ?, ?)').run(atual.id, req.usuario.id, hoje(), `Fase alterada: ${atual.fase} → ${p.fase}`, agora());
      ocorrencia(db, atual.cliente_id, 'juridico', `Processo ${p.numero || `#${atual.id}`}: fase ${p.fase.replace('_', ' ')}.`, { usuarioId: req.usuario.id });
    }
    res.status(204).end();
  });
  r.post('/processos/:id/andamentos', juridico, (req, res) => {
    const p = db.prepare('SELECT * FROM processos WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!p) throw naoEncontrado('Processo');
    const prazo = v.data(req.body.prazo, 'prazo', { obrigatorio: false });
    db.prepare('INSERT INTO andamentos (processo_id, usuario_id, data, descricao, prazo, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(p.id, req.usuario.id, v.data(req.body.data ?? hoje(), 'data'), v.texto(req.body.descricao, 'a descrição', { max: 2000 }), prazo, agora());
    if (prazo) {
      db.prepare('UPDATE processos SET proximo_prazo = ?, proximo_prazo_desc = ?, atualizado_em = ? WHERE id = ?').run(prazo, String(req.body.descricao).slice(0, 200), agora(), p.id);
      db.prepare("INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, 'juridico', ?)")
        .run(req.empresa.id, p.cliente_id, p.advogado_id ?? req.usuario.id, `Prazo processual: ${String(req.body.descricao).slice(0, 120)}`, somarDias(prazo, -2) < hoje() ? hoje() : somarDias(prazo, -2), agora());
    }
    res.status(201).end();
  });

  return r;
};
