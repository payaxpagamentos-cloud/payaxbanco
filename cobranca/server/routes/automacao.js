'use strict';

const { Router } = require('express');
const { permitir, modulo, GESTAO, SUPERVISAO } = require('../auth');
const { lerConfig, transacao } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { auditar } = require('../lib/registro');
const { enfileirar } = require('../lib/canais');
const { variaveis, renderizar, VARIAVEIS } = require('../lib/textos');
const neg = require('../lib/negativacao');
const { emitir, enviarNotificacao } = require('../lib/notificacoes');
const { rodar } = require('../lib/motor');
const { agora, hoje, somarDias, centavos } = require('../lib/util');
const { carregarCliente, filtroCarteira } = require('./comum');
const v = require('../lib/validacao');

const ACOES = ['whatsapp', 'email', 'sms', 'tarefa', 'notificacao', 'negativar', 'oferta', 'bloqueio_ixc', 'parceiro', 'juridico'];

module.exports = (db) => {
  const r = Router();
  const gestao = permitir(...GESTAO);
  const supervisao = permitir(...SUPERVISAO);

  /* -------------------------------- Modelos -------------------------------- */
  r.get('/modelos', (req, res) => res.json(db.prepare('SELECT * FROM modelos WHERE empresa_id = ? ORDER BY canal, nome').all(req.empresa.id)));
  r.get('/modelos/variaveis', (_req, res) => res.json(VARIAVEIS));
  const lerModelo = (b) => ({
    nome: v.texto(b.nome, 'o nome', { max: 100 }),
    canal: v.opcao(b.canal, 'canal', ['whatsapp', 'email', 'sms', 'notificacao']),
    assunto: v.texto(b.assunto, 'assunto', { obrigatorio: false, max: 200 }),
    conteudo: v.texto(b.conteudo, 'o conteúdo', { max: 20000 }),
    wa_template: v.texto(b.wa_template, 'modelo da Meta', { obrigatorio: false, max: 120 }),
    wa_idioma: v.texto(b.wa_idioma ?? 'pt_BR', 'idioma', { max: 10 }),
    wa_parametros: JSON.stringify(Array.isArray(b.wa_parametros) ? b.wa_parametros.map(String).slice(0, 20) : String(b.wa_parametros ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
  });
  r.post('/modelos', supervisao, (req, res) => {
    const m = lerModelo(req.body);
    const id = Number(db.prepare('INSERT INTO modelos (empresa_id, nome, canal, assunto, conteudo, wa_template, wa_idioma, wa_parametros, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(req.empresa.id, m.nome, m.canal, m.assunto, m.conteudo, m.wa_template, m.wa_idioma, m.wa_parametros, agora()).lastInsertRowid);
    auditar(db, req, 'modelo_criado', { id });
    res.status(201).json({ id });
  });
  r.put('/modelos/:id', supervisao, (req, res) => {
    const m = lerModelo(req.body);
    const ok = db.prepare('UPDATE modelos SET nome=?, canal=?, assunto=?, conteudo=?, wa_template=?, wa_idioma=?, wa_parametros=? WHERE id = ? AND empresa_id = ?')
      .run(m.nome, m.canal, m.assunto, m.conteudo, m.wa_template, m.wa_idioma, m.wa_parametros, req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Modelo');
    res.status(204).end();
  });
  r.delete('/modelos/:id', supervisao, (req, res) => {
    if (db.prepare('SELECT 1 FROM regua_etapas WHERE modelo_id = ?').get(req.params.id)) throw new ErroNegocio('O modelo está em uma etapa da régua.', 409);
    if (db.prepare('SELECT 1 FROM campanhas WHERE modelo_id = ?').get(req.params.id) || db.prepare('SELECT 1 FROM mensagens WHERE modelo_id = ?').get(req.params.id) || db.prepare('SELECT 1 FROM notificacoes WHERE modelo_id = ?').get(req.params.id)) {
      throw new ErroNegocio('O modelo já foi usado em envios; edite em vez de excluir.', 409);
    }
    db.prepare('DELETE FROM modelos WHERE id = ? AND empresa_id = ?').run(req.params.id, req.empresa.id);
    res.status(204).end();
  });
  r.post('/modelos/previa', (req, res) => {
    const c = req.body.cliente_id ? carregarCliente(db, req, req.body.cliente_id)
      : db.prepare("SELECT c.* FROM clientes c WHERE c.empresa_id = ? AND EXISTS (SELECT 1 FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') ORDER BY c.id LIMIT 1").get(req.empresa.id);
    if (!c) return res.json({ texto: req.body.conteudo, assunto: req.body.assunto });
    const vars = variaveis(db, c, { numero_notificacao: `${hoje().slice(0, 4)}/00000` });
    res.json({ cliente: c.nome, texto: renderizar(req.body.conteudo, vars), assunto: renderizar(req.body.assunto, vars) });
  });

  /* ---------------------------------- Régua -------------------------------- */
  r.get('/regua', (req, res) => res.json(db.prepare(`SELECT e.*, m.nome modelo, m.canal modelo_canal,
      (SELECT COUNT(*) FROM regua_execucoes x WHERE x.etapa_id = e.id AND x.executado_em >= ?) execucoes_30d,
      (SELECT COUNT(*) FROM regua_execucoes x JOIN titulos t ON t.id = x.titulo_id WHERE x.etapa_id = e.id AND x.executado_em >= ? AND t.status IN ('pago','negociado')) convertidas_30d,
      (SELECT COUNT(*) FROM regua_execucoes x WHERE x.etapa_id = e.id AND x.status = 'falha' AND x.executado_em >= ?) falhas_30d
    FROM regua_etapas e LEFT JOIN modelos m ON m.id = e.modelo_id WHERE e.empresa_id = ? ORDER BY e.dias, e.id`).all(...Array(3).fill(somarDias(hoje(), -30)), req.empresa.id)));
  const lerEtapa = (req) => {
    const b = req.body;
    const acao = v.opcao(b.acao, 'ação', ACOES);
    const modelo = b.modelo_id ? db.prepare('SELECT * FROM modelos WHERE id = ? AND empresa_id = ?').get(b.modelo_id, req.empresa.id) : null;
    if (['whatsapp', 'email', 'sms', 'notificacao'].includes(acao) && (!modelo || modelo.canal !== acao)) throw new ErroNegocio(`Escolha um modelo de ${acao}.`, 422);
    return {
      nome: v.texto(b.nome, 'o nome', { max: 100 }), dias: v.inteiro(b.dias, 'dias', { min: -60, max: 720 }), acao, modelo_id: modelo?.id ?? null,
      bureau: ['negativar', 'oferta'].includes(acao) ? v.opcao(b.bureau, 'birô', ['spc', 'boavista', 'serasa']) : null,
      valor_minimo_centavos: v.centavos(b.valor_minimo ?? 0, 'valor mínimo', { min: 0 }), ativo: b.ativo === false ? 0 : 1,
    };
  };
  r.post('/regua', gestao, (req, res) => {
    const e = lerEtapa(req);
    const id = Number(db.prepare('INSERT INTO regua_etapas (empresa_id, nome, dias, acao, modelo_id, bureau, valor_minimo_centavos, ativo, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(req.empresa.id, e.nome, e.dias, e.acao, e.modelo_id, e.bureau, e.valor_minimo_centavos, e.ativo, agora()).lastInsertRowid);
    auditar(db, req, 'regua_etapa_criada', { id, ...e });
    res.status(201).json({ id });
  });
  r.put('/regua/:id', gestao, (req, res) => {
    const e = lerEtapa(req);
    const ok = db.prepare('UPDATE regua_etapas SET nome=?, dias=?, acao=?, modelo_id=?, bureau=?, valor_minimo_centavos=?, ativo=? WHERE id = ? AND empresa_id = ?')
      .run(e.nome, e.dias, e.acao, e.modelo_id, e.bureau, e.valor_minimo_centavos, e.ativo, req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Etapa');
    auditar(db, req, 'regua_etapa_alterada', { id: Number(req.params.id), ...e });
    res.status(204).end();
  });
  r.post('/regua/:id/ativo', gestao, (req, res) => {
    db.prepare('UPDATE regua_etapas SET ativo = ? WHERE id = ? AND empresa_id = ?').run(req.body.ativo ? 1 : 0, req.params.id, req.empresa.id);
    res.status(204).end();
  });
  r.delete('/regua/:id', gestao, (req, res) => {
    transacao(db, () => {
      db.prepare('DELETE FROM regua_execucoes WHERE etapa_id = ? AND empresa_id = ?').run(req.params.id, req.empresa.id);
      db.prepare('DELETE FROM regua_etapas WHERE id = ? AND empresa_id = ?').run(req.params.id, req.empresa.id);
    });
    auditar(db, req, 'regua_etapa_excluida', { id: Number(req.params.id) });
    res.status(204).end();
  });
  r.post('/regua/executar', gestao, async (req, res) => {
    const out = await rodar(db, req.empresa.id);
    if (!out) throw new ErroNegocio('O motor já está rodando. Tente em alguns segundos.', 409);
    auditar(db, req, 'regua_executada', out[req.empresa.id]);
    res.json(out[req.empresa.id] ?? {});
  });
  r.get('/regua/execucoes', (req, res) => res.json(db.prepare(`SELECT x.*, e.nome etapa, e.acao, c.nome cliente FROM regua_execucoes x JOIN regua_etapas e ON e.id = x.etapa_id JOIN clientes c ON c.id = x.cliente_id
    WHERE x.empresa_id = ?${filtroCarteira(req)} ${req.query.status ? 'AND x.status = ?' : ''} ORDER BY x.id DESC LIMIT 300`).all(req.empresa.id, ...(req.query.status ? [req.query.status] : []))));

  /* ------------------------------ Disparos em massa ------------------------ */
  function publicoCampanha(req, f) {
    const h = hoje();
    const w = ['c.empresa_id = ?', 'c.opt_out = 0', 'c.parceiro_id IS NULL'];
    const p = [req.empresa.id];
    const min = Number(f.atraso_min ?? 1);
    const max = Number(f.atraso_max) || null;
    const sub = [`t.cliente_id = c.id`, `t.status = 'aberto'`];
    if (f.tipo === 'a_vencer') { sub.push('t.vencimento BETWEEN ? AND ?'); p.push(h, somarDias(h, Number(f.dias_a_vencer) || 5)); }
    else {
      sub.push('julianday(?) - julianday(t.vencimento) >= ?'); p.push(h, Math.max(1, min));
      if (max) { sub.push('julianday(?) - julianday(t.vencimento) <= ?'); p.push(h, max); }
    }
    w.push(`EXISTS (SELECT 1 FROM titulos t WHERE ${sub.join(' AND ')})`);
    if (f.valor_min) { w.push("(SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') >= ?"); p.push(centavos(f.valor_min) || 0); }
    if (f.valor_max) { w.push("(SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') <= ?"); p.push(centavos(f.valor_max) || 0); }
    if (f.cobrador) { w.push('c.cobrador_id = ?'); p.push(Number(f.cobrador)); }
    if (f.credor) { w.push('c.credor_id = ?'); p.push(Number(f.credor)); }
    if (f.cidade) { w.push('c.cidade = ? COLLATE NOCASE'); p.push(String(f.cidade)); }
    if (f.score_min) { w.push('c.score >= ?'); p.push(Number(f.score_min)); }
    if (f.score_max) { w.push('c.score <= ?'); p.push(Number(f.score_max)); }
    if (f.sem_acordo !== false) w.push("NOT EXISTS (SELECT 1 FROM acordos a WHERE a.cliente_id = c.id AND a.status = 'ativo')");
    if (f.sem_promessa !== false) w.push("NOT EXISTS (SELECT 1 FROM promessas pr WHERE pr.cliente_id = c.id AND pr.status = 'pendente')");
    if (f.tag) { w.push("(',' || c.tags || ',') LIKE ?"); p.push(`%,${f.tag},%`); }
    if (req.usuario.perfil === 'cobrador') { w.push('c.cobrador_id = ?'); p.push(req.usuario.id); }
    return db.prepare(`SELECT c.* FROM clientes c WHERE ${w.join(' AND ')} ORDER BY c.id LIMIT 50000`).all(...p);
  }

  r.get('/campanhas', modulo('disparos'), (req, res) => res.json(db.prepare(`SELECT ca.*, m.nome modelo, m.canal, u.nome usuario,
      (SELECT COUNT(*) FROM mensagens x WHERE x.campanha_id = ca.id AND x.status IN ('enviada','entregue','lida')) enviadas,
      (SELECT COUNT(*) FROM mensagens x WHERE x.campanha_id = ca.id AND x.status IN ('entregue','lida')) entregues,
      (SELECT COUNT(*) FROM mensagens x WHERE x.campanha_id = ca.id AND x.status = 'lida') lidas,
      (SELECT COUNT(*) FROM mensagens x WHERE x.campanha_id = ca.id AND x.status = 'falha') falhas,
      (SELECT COUNT(*) FROM mensagens x WHERE x.campanha_id = ca.id AND x.status IN ('fila','enviando')) na_fila,
      (SELECT COUNT(DISTINCT e.cliente_id) FROM mensagens e JOIN mensagens s ON s.cliente_id = e.cliente_id AND s.campanha_id = ca.id WHERE e.direcao = 'entrada' AND e.criado_em >= s.criado_em) respostas,
      (SELECT COALESCE(SUM(p.valor_centavos),0) FROM pagamentos p WHERE p.cliente_id IN (SELECT cliente_id FROM mensagens WHERE campanha_id = ca.id) AND p.data >= substr(COALESCE(ca.iniciada_em, ca.criado_em),1,10) AND p.data <= date(COALESCE(ca.iniciada_em, ca.criado_em), '+7 days')) recuperado_7d
    FROM campanhas ca JOIN modelos m ON m.id = ca.modelo_id LEFT JOIN usuarios u ON u.id = ca.usuario_id WHERE ca.empresa_id = ? ORDER BY ca.id DESC LIMIT 100`).all(req.empresa.id)));

  r.post('/campanhas/previa', modulo('disparos'), (req, res) => {
    const lista = publicoCampanha(req, req.body.filtro ?? {});
    const m = req.body.modelo_id ? db.prepare('SELECT * FROM modelos WHERE id = ? AND empresa_id = ?').get(req.body.modelo_id, req.empresa.id) : null;
    const semContato = lista.filter((c) => (m?.canal === 'email' ? !c.email : !(c.whatsapp || c.telefone))).length;
    const exemplo = lista[0] && m ? renderizar(m.conteudo, variaveis(db, lista[0])) : null;
    const valor = lista.length ? db.prepare(`SELECT COALESCE(SUM(valor_centavos),0) v FROM titulos WHERE status = 'aberto' AND cliente_id IN (SELECT value FROM json_each(?))`).get(JSON.stringify(lista.map((c) => c.id))).v : 0;
    const cfg = lerConfig(db, req.empresa.id);
    res.json({ total: lista.length, sem_contato: semContato, valor, exemplo, exemplo_cliente: lista[0]?.nome ?? null, minutos: Math.ceil((lista.length - semContato) / Math.max(1, cfg.envios_por_minuto)) });
  });

  r.post('/campanhas', modulo('disparos'), supervisao, (req, res) => {
    const m = db.prepare("SELECT * FROM modelos WHERE id = ? AND empresa_id = ? AND canal <> 'notificacao'").get(req.body.modelo_id, req.empresa.id);
    if (!m) throw new ErroNegocio('Escolha um modelo de mensagem.', 422);
    const filtro = req.body.filtro ?? {};
    const id = Number(db.prepare('INSERT INTO campanhas (empresa_id, nome, modelo_id, filtro, usuario_id, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.empresa.id, v.texto(req.body.nome, 'o nome', { max: 120 }), m.id, JSON.stringify(filtro), req.usuario.id, agora()).lastInsertRowid);
    if (req.body.iniciar) iniciarCampanha(req, id, v.data(req.body.agendar_data, 'data', { obrigatorio: false }), req.body.agendar_hora);
    auditar(db, req, 'campanha_criada', { id });
    res.status(201).json({ id });
  });

  function iniciarCampanha(req, id, data, hora) {
    const ca = db.prepare('SELECT * FROM campanhas WHERE id = ? AND empresa_id = ?').get(id, req.empresa.id);
    if (!ca) throw naoEncontrado('Campanha');
    if (ca.status === 'pausada') { db.prepare("UPDATE campanhas SET status = 'enviando' WHERE id = ?").run(id); return 0; }
    if (ca.status !== 'rascunho') throw new ErroNegocio('Campanha já iniciada.', 409);
    const m = db.prepare('SELECT * FROM modelos WHERE id = ?').get(ca.modelo_id);
    const cfg = lerConfig(db, req.empresa.id);
    const oficial = m.canal === 'whatsapp' && cfg.whatsapp.provedor === 'oficial' && m.wa_template;
    const quando = data ? new Date(`${data}T${/^\d{2}:\d{2}$/.test(hora ?? '') ? hora : '09:00'}:00-03:00`).toISOString() : agora();
    const lista = publicoCampanha(req, JSON.parse(ca.filtro));
    transacao(db, () => {
      for (const c of lista) {
        const vars = variaveis(db, c);
        enfileirar(db, { empresaId: req.empresa.id, clienteId: c.id, canal: m.canal, destino: m.canal === 'email' ? c.email : (c.whatsapp || c.telefone), assunto: renderizar(m.assunto, vars), conteudo: renderizar(m.conteudo, vars), modeloId: m.id, waTemplate: oficial ? m.wa_template : null, waParametros: oficial ? JSON.parse(m.wa_parametros).map((k) => vars[k] ?? '') : null, campanhaId: id, agendadaPara: quando });
      }
      db.prepare("UPDATE campanhas SET status = 'enviando', total = ?, iniciada_em = ? WHERE id = ?").run(lista.length, quando, id);
    });
    return lista.length;
  }
  r.post('/campanhas/:id/iniciar', modulo('disparos'), supervisao, (req, res) => {
    const n = iniciarCampanha(req, Number(req.params.id), v.data(req.body.agendar_data, 'data', { obrigatorio: false }), req.body.agendar_hora);
    auditar(db, req, 'campanha_iniciada', { id: Number(req.params.id), total: n });
    res.json({ total: n });
  });
  r.post('/campanhas/:id/:acao', modulo('disparos'), supervisao, (req, res) => {
    v.opcao(req.params.acao, 'ação', ['pausar', 'cancelar']);
    const ca = db.prepare("SELECT * FROM campanhas WHERE id = ? AND empresa_id = ? AND status IN ('enviando','pausada','rascunho')").get(req.params.id, req.empresa.id);
    if (!ca) throw naoEncontrado('Campanha ativa');
    if (req.params.acao === 'pausar') db.prepare("UPDATE campanhas SET status = 'pausada' WHERE id = ?").run(ca.id);
    else transacao(db, () => {
      db.prepare("UPDATE mensagens SET status = 'cancelada' WHERE campanha_id = ? AND status = 'fila'").run(ca.id);
      db.prepare("UPDATE campanhas SET status = 'cancelada', concluida_em = ? WHERE id = ?").run(agora(), ca.id);
    });
    auditar(db, req, `campanha_${req.params.acao}`, { id: ca.id });
    res.status(204).end();
  });

  /* ------------------------------- Negativação ------------------------------ */
  r.get('/negativacoes', modulo('negativacao'), (req, res) => {
    const w = ['n.empresa_id = ?'];
    const p = [req.empresa.id];
    if (req.query.status) { w.push('n.status = ?'); p.push(req.query.status); }
    if (req.query.bureau) { w.push('n.bureau = ?'); p.push(req.query.bureau); }
    res.json(db.prepare(`SELECT n.*, c.nome cliente, c.documento, t.descricao titulo, t.vencimento, t.status titulo_status FROM negativacoes n
      JOIN clientes c ON c.id = n.cliente_id JOIN titulos t ON t.id = n.titulo_id WHERE ${w.join(' AND ')}${filtroCarteira(req)} ORDER BY n.id DESC LIMIT 1000`).all(...p));
  });
  r.post('/clientes/:id/negativar', modulo('negativacao'), supervisao, (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const bureaus = [].concat(req.body.bureau ?? 'spc');
    const out = bureaus.map((b) => ({ bureau: b, ...neg.solicitar(db, c, b, { usuarioId: req.usuario.id, tituloIds: req.body.titulo_ids ? v.ids(req.body.titulo_ids) : null }) }));
    auditar(db, req, 'negativacao_solicitada', { cliente: c.id, bureaus });
    res.status(201).json(out);
  });
  r.post('/negativacoes/massa', modulo('negativacao'), supervisao, (req, res) => {
    const bureau = v.opcao(req.body.bureau, 'birô', ['spc', 'boavista', 'serasa']);
    let ok = 0; const erros = [];
    for (const id of v.ids(req.body.ids)) {
      try { neg.solicitar(db, carregarCliente(db, req, id), bureau, { usuarioId: req.usuario.id }); ok++; } catch (e) { erros.push(e.message); }
    }
    auditar(db, req, 'negativacao_massa', { bureau, ok });
    res.json({ ok, ignorados: erros.length });
  });
  r.post('/negativacoes/:id/baixa', modulo('negativacao'), supervisao, (req, res) => {
    const n = db.prepare('SELECT * FROM negativacoes WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!n) throw naoEncontrado('Negativação');
    neg.pedirBaixa(db, n, v.texto(req.body.motivo, 'o motivo', { max: 200 }), req.usuario.id);
    auditar(db, req, 'negativacao_baixa', { id: n.id });
    res.status(204).end();
  });
  r.post('/negativacoes/processar', modulo('negativacao'), gestao, async (req, res) => res.json(await neg.processar(db, req.empresa.id)));

  /* ----------------------- Ofertas nos birôs (Recupera) ---------------------- */
  r.get('/ofertas', modulo('ofertas'), (req, res) => res.json(db.prepare(`SELECT o.*, c.nome cliente, c.documento FROM ofertas o JOIN clientes c ON c.id = o.cliente_id
    WHERE o.empresa_id = ?${filtroCarteira(req)} ${req.query.status ? 'AND o.status = ?' : ''} ${req.query.bureau ? 'AND o.bureau = ?' : ''} ORDER BY o.id DESC LIMIT 1000`)
    .all(req.empresa.id, ...[req.query.status, req.query.bureau].filter(Boolean))));
  const corpoOferta = (b) => ({
    descontoBp: b.desconto_bp !== undefined ? v.inteiro(b.desconto_bp, 'desconto', { min: 0, max: 9000 }) : undefined,
    parcelasMax: b.parcelas_max !== undefined ? v.inteiro(b.parcelas_max, 'parcelas', { min: 1, max: 48 }) : undefined,
    validadeDias: b.validade_dias !== undefined ? v.inteiro(b.validade_dias, 'validade', { min: 1, max: 365 }) : undefined,
  });
  r.post('/clientes/:id/ofertas', modulo('ofertas'), supervisao, async (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const out = [];
    for (const b of [].concat(req.body.bureau ?? 'serasa')) out.push({ bureau: b, ...(await neg.publicarOferta(db, c, b, { ...corpoOferta(req.body), usuarioId: req.usuario.id })) });
    auditar(db, req, 'oferta_publicada', { cliente: c.id });
    res.status(201).json(out);
  });
  r.post('/ofertas/massa', modulo('ofertas'), supervisao, async (req, res) => {
    const bureau = v.opcao(req.body.bureau, 'birô', ['spc', 'boavista', 'serasa']);
    let ok = 0; let ig = 0;
    for (const id of v.ids(req.body.ids)) {
      try { await neg.publicarOferta(db, carregarCliente(db, req, id), bureau, { ...corpoOferta(req.body), usuarioId: req.usuario.id }); ok++; } catch { ig++; }
    }
    auditar(db, req, 'oferta_massa', { bureau, ok });
    res.json({ ok, ignorados: ig });
  });
  r.post('/ofertas/:id/retirar', modulo('ofertas'), supervisao, async (req, res) => {
    const o = db.prepare("SELECT * FROM ofertas WHERE id = ? AND empresa_id = ? AND status = 'publicada'").get(req.params.id, req.empresa.id);
    if (!o) throw naoEncontrado('Oferta publicada');
    await neg.retirarOferta(db, o, req.usuario.id);
    res.status(204).end();
  });

  /* -------------------------- Notificações extrajudiciais ------------------- */
  r.get('/notificacoes', modulo('notificacoes'), (req, res) => res.json(db.prepare(`SELECT n.id, n.numero, n.titulo, n.valor_centavos, n.hash, n.token, n.enviada_whatsapp_em, n.enviada_email_em, n.lida_em, n.criado_em, c.nome cliente, c.documento, u.nome usuario
    FROM notificacoes n JOIN clientes c ON c.id = n.cliente_id LEFT JOIN usuarios u ON u.id = n.usuario_id WHERE n.empresa_id = ?${filtroCarteira(req)} ORDER BY n.id DESC LIMIT 1000`).all(req.empresa.id)));
  r.get('/notificacoes/:id', modulo('notificacoes'), (req, res) => {
    const n = db.prepare('SELECT * FROM notificacoes WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!n) throw naoEncontrado('Notificação');
    carregarCliente(db, req, n.cliente_id);
    res.json(n);
  });
  r.post('/clientes/:id/notificacoes', modulo('notificacoes'), (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const n = emitir(db, c, Number(req.body.modelo_id), { usuarioId: req.usuario.id, enviar: req.body.enviar !== false });
    auditar(db, req, 'notificacao_emitida', { numero: n.numero, cliente: c.id });
    res.status(201).json({ id: n.id, numero: n.numero, token: n.token });
  });
  r.post('/notificacoes/massa', modulo('notificacoes'), supervisao, (req, res) => {
    let ok = 0; let ig = 0;
    for (const id of v.ids(req.body.ids)) {
      try { emitir(db, carregarCliente(db, req, id), Number(req.body.modelo_id), { usuarioId: req.usuario.id }); ok++; } catch { ig++; }
    }
    auditar(db, req, 'notificacao_massa', { ok });
    res.json({ ok, ignorados: ig });
  });
  r.post('/notificacoes/:id/reenviar', modulo('notificacoes'), (req, res) => {
    const n = db.prepare('SELECT * FROM notificacoes WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!n) throw naoEncontrado('Notificação');
    carregarCliente(db, req, n.cliente_id);
    res.json({ canais: enviarNotificacao(db, n.id, req.usuario.id) });
  });

  return r;
};
