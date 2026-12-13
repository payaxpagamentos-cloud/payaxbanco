'use strict';

const { Router } = require('express');
const { permitir, SUPERVISAO } = require('../auth');
const { lerConfig, transacao, novoToken, MODULOS, MODALIDADES } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { ocorrencia, auditar } = require('../lib/registro');
const { resumoDivida, registrarPagamento, simularAcordo, criarAcordo, quebrarAcordo, abertos } = require('../lib/financeiro');
const { enfileirar } = require('../lib/canais');
const { variaveis, renderizar, linkPortal } = require('../lib/textos');
const { escolherCobrador } = require('../lib/ixc');
const { brCode } = require('../lib/pix');
const { agora, hoje, somarDias, digitos, lerCsv, centavos, dataValida, moeda } = require('../lib/util');
const { carregarCliente, filtroCarteira, sqlLike } = require('./comum');
const v = require('../lib/validacao');

const CAMPOS_CLIENTE = ['nome', 'email', 'telefone', 'whatsapp', 'cep', 'endereco', 'numero', 'bairro', 'cidade', 'uf', 'contrato', 'plano', 'tags', 'observacoes'];

module.exports = (db) => {
  const r = Router();
  const supervisao = permitir(...SUPERVISAO);

  /* -------------------------------- Contexto -------------------------------- */
  r.get('/contexto', (req, res) => {
    const cfg = lerConfig(db, req.empresa.id);
    const f = filtroCarteira(req);
    const naoLidas = db.prepare(`SELECT COUNT(*) n FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id WHERE m.empresa_id = ? AND m.direcao = 'entrada' AND m.lida_em IS NULL${f}`).get(req.empresa.id).n;
    const tarefas = db.prepare(`SELECT COUNT(*) n FROM tarefas WHERE empresa_id = ? AND concluida_em IS NULL AND vencimento <= ?${req.usuario.perfil === 'cobrador' ? ` AND usuario_id = ${req.usuario.id}` : ''}`).get(req.empresa.id, hoje()).n;
    res.json({
      empresa: { id: req.empresa.id, nome: req.empresa.nome, modalidade: req.empresa.modalidade, modalidade_nome: MODALIDADES[req.empresa.modalidade].nome, plano: req.empresa.plano },
      modulos: req.modulos, catalogo: MODULOS,
      usuario: req.usuario,
      config: { desconto_max_bp: cfg.desconto_max_bp[req.usuario.perfil] ?? 10000, parcelas_max: cfg.parcelas_max, whatsapp: cfg.whatsapp.provedor, pix: !!cfg.pix_chave },
      badges: { conversas: naoLidas, tarefas },
      cobradores: db.prepare("SELECT id, nome, perfil FROM usuarios WHERE empresa_id = ? AND ativo = 1 AND perfil IN ('cobrador','supervisor','advogado','gestor') ORDER BY nome").all(req.empresa.id),
      credores: db.prepare('SELECT id, nome FROM credores WHERE empresa_id = ? AND ativo = 1 ORDER BY nome').all(req.empresa.id),
      parceiros: db.prepare('SELECT id, nome FROM parceiros WHERE empresa_id = ? AND ativo = 1 ORDER BY nome').all(req.empresa.id),
    });
  });

  r.get('/busca', (req, res) => {
    const q = String(req.query.q ?? '').trim();
    if (q.length < 2) return res.json([]);
    const d = digitos(q);
    res.json(db.prepare(`SELECT c.id, c.nome, c.documento, c.cidade, (SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') aberto
      FROM clientes c WHERE c.empresa_id = ?${filtroCarteira(req)} AND (c.nome LIKE ? ESCAPE '\\' ${d.length >= 3 ? 'OR c.documento LIKE ? OR c.whatsapp LIKE ? OR c.telefone LIKE ?' : ''} OR c.contrato = ?)
      ORDER BY c.nome LIMIT 12`).all(req.empresa.id, sqlLike(q), ...(d.length >= 3 ? [`${d}%`, `%${d}%`, `%${d}%`] : []), q));
  });

  /* -------------------------------- Clientes -------------------------------- */
  function filtroClientes(req, q) {
    const w = ['c.empresa_id = ?'];
    const p = [req.empresa.id];
    const h = hoje();
    if (req.usuario.perfil === 'cobrador') { w.push('c.cobrador_id = ?'); p.push(req.usuario.id); }
    if (q.busca) {
      const d = digitos(q.busca);
      w.push(`(c.nome LIKE ? ESCAPE '\\' OR c.contrato = ?${d.length >= 3 ? ' OR c.documento LIKE ? OR c.whatsapp LIKE ?' : ''})`);
      p.push(sqlLike(q.busca), q.busca, ...(d.length >= 3 ? [`${d}%`, `%${d}%`] : []));
    }
    if (q.cobrador === 'sem') w.push('c.cobrador_id IS NULL');
    else if (q.cobrador) { w.push('c.cobrador_id = ?'); p.push(Number(q.cobrador)); }
    if (q.credor) { w.push('c.credor_id = ?'); p.push(Number(q.credor)); }
    if (q.parceiro === 'sim') w.push('c.parceiro_id IS NOT NULL');
    else if (q.parceiro) { w.push('c.parceiro_id = ?'); p.push(Number(q.parceiro)); }
    if (q.cidade) { w.push("c.cidade LIKE ? ESCAPE '\\'"); p.push(sqlLike(q.cidade)); }
    if (q.score_max) { w.push('c.score <= ?'); p.push(Number(q.score_max)); }
    if (q.score_min) { w.push('c.score >= ?'); p.push(Number(q.score_min)); }
    if (q.tag) { w.push("(',' || c.tags || ',') LIKE ?"); p.push(`%,${q.tag},%`); }
    const atrasoMin = Number(q.atraso_min) || 0;
    const atrasoMax = Number(q.atraso_max) || 0;
    if (q.situacao === 'inadimplente' || atrasoMin || atrasoMax) {
      w.push(`EXISTS (SELECT 1 FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < ?
        ${atrasoMin ? 'AND julianday(?) - julianday(t.vencimento) >= ?' : ''} ${atrasoMax ? 'AND julianday(?) - julianday(t.vencimento) <= ?' : ''})`);
      p.push(h, ...(atrasoMin ? [h, atrasoMin] : []), ...(atrasoMax ? [h, atrasoMax] : []));
    }
    if (q.situacao === 'em_dia') w.push(`NOT EXISTS (SELECT 1 FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < '${h}')`);
    if (q.situacao === 'acordo') w.push("EXISTS (SELECT 1 FROM acordos a WHERE a.cliente_id = c.id AND a.status = 'ativo')");
    if (q.situacao === 'negativado') w.push("EXISTS (SELECT 1 FROM negativacoes n WHERE n.cliente_id = c.id AND n.status = 'incluida')");
    if (q.situacao === 'promessa') w.push("EXISTS (SELECT 1 FROM promessas pr WHERE pr.cliente_id = c.id AND pr.status = 'pendente')");
    if (q.situacao === 'sem_contato') w.push('(c.ultimo_contato_em IS NULL OR c.ultimo_contato_em < ?)'), p.push(somarDias(h, -7));
    if (q.situacao === 'opt_out') w.push('c.opt_out = 1');
    if (q.valor_min) { w.push("(SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') >= ?"); p.push(centavos(q.valor_min) || 0); }
    return { where: w.join(' AND '), params: p };
  }

  const SELECT_CLIENTES = (h) => `SELECT c.id, c.nome, c.documento, c.whatsapp, c.cidade, c.uf, c.score, c.tags, c.opt_out, c.cobrador_id, c.credor_id, c.parceiro_id, c.status_acesso, c.ultimo_contato_em,
      u.nome cobrador, cr.nome credor, pa.nome parceiro,
      (SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < '${h}') vencido,
      (SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto') aberto,
      (SELECT CAST(MAX(julianday('${h}') - julianday(vencimento)) AS INTEGER) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < '${h}') atraso,
      EXISTS (SELECT 1 FROM negativacoes n WHERE n.cliente_id = c.id AND n.status = 'incluida') negativado,
      EXISTS (SELECT 1 FROM acordos a WHERE a.cliente_id = c.id AND a.status = 'ativo') em_acordo,
      EXISTS (SELECT 1 FROM promessas pr WHERE pr.cliente_id = c.id AND pr.status = 'pendente') promessa
    FROM clientes c LEFT JOIN usuarios u ON u.id = c.cobrador_id LEFT JOIN credores cr ON cr.id = c.credor_id LEFT JOIN parceiros pa ON pa.id = c.parceiro_id`;

  const ORDENS = { valor: 'aberto DESC', atraso: 'atraso DESC', score: 'c.score ASC', score_alto: 'c.score DESC', nome: 'c.nome', contato: 'c.ultimo_contato_em IS NOT NULL, c.ultimo_contato_em', recente: 'c.id DESC' };

  r.get('/clientes', (req, res) => {
    const { where, params } = filtroClientes(req, req.query);
    const pagina = Math.max(1, Number(req.query.pagina) || 1);
    const ordem = ORDENS[req.query.ordem] ?? 'vencido DESC';
    const total = db.prepare(`SELECT COUNT(*) n FROM clientes c WHERE ${where}`).get(...params).n;
    const itens = db.prepare(`${SELECT_CLIENTES(hoje())} WHERE ${where} ORDER BY ${ordem} LIMIT 50 OFFSET ?`).all(...params, (pagina - 1) * 50);
    const soma = db.prepare(`SELECT COALESCE(SUM(t.valor_centavos),0) v FROM titulos t JOIN clientes c ON c.id = t.cliente_id WHERE ${where} AND t.status = 'aberto' AND t.vencimento < ?`).get(...params, hoje()).v;
    res.json({ total, pagina, paginas: Math.ceil(total / 50), itens, vencido_total: soma });
  });

  /** IDs que atendem o filtro (seleção de "todos os resultados" nas ações em massa). */
  r.post('/clientes/ids', (req, res) => {
    const { where, params } = filtroClientes(req, req.body.filtro ?? {});
    res.json(db.prepare(`SELECT c.id FROM clientes c WHERE ${where} LIMIT 20000`).all(...params).map((x) => x.id));
  });

  function lerCliente(b, atual = {}) {
    const o = {};
    for (const k of CAMPOS_CLIENTE) o[k] = b[k] !== undefined ? (String(b[k] ?? '').trim().slice(0, k === 'observacoes' ? 2000 : 200) || null) : (atual[k] ?? null);
    o.nome = v.texto(o.nome, 'o nome', { max: 160 });
    o.email = o.email ? v.email(o.email) : null;
    o.tags = String(o.tags ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).join(',');
    return o;
  }

  r.post('/clientes', (req, res) => {
    const cfg = lerConfig(db, req.empresa.id);
    const o = lerCliente(req.body);
    const doc = v.documento(req.body.documento, { exigirValido: req.body.validar_documento !== false });
    const credor = req.body.credor_id ? db.prepare('SELECT id FROM credores WHERE id = ? AND empresa_id = ?').get(req.body.credor_id, req.empresa.id)?.id : null;
    const cob = req.usuario.perfil === 'cobrador' ? req.usuario.id : (req.body.cobrador_id ? Number(req.body.cobrador_id) : escolherCobrador(db, req.empresa.id, cfg.distribuicao));
    const id = Number(db.prepare(`INSERT INTO clientes (empresa_id, credor_id, nome, documento, email, telefone, whatsapp, cep, endereco, numero, bairro, cidade, uf, contrato, plano, tags, observacoes, cobrador_id, portal_token, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.empresa.id, credor, o.nome, doc, o.email, o.telefone, o.whatsapp, o.cep, o.endereco, o.numero, o.bairro, o.cidade, o.uf,
      o.contrato, o.plano, o.tags, o.observacoes, cob, novoToken(), agora(), agora()).lastInsertRowid);
    auditar(db, req, 'cliente_criado', { id });
    res.status(201).json({ id });
  });

  r.get('/clientes/:id', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const cfg = lerConfig(db, req.empresa.id);
    const resumo = resumoDivida(db, c.id, cfg);
    res.json({
      cliente: { ...c, cobrador: c.cobrador_id ? db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(c.cobrador_id)?.nome : null,
        credor: c.credor_id ? db.prepare('SELECT nome FROM credores WHERE id = ?').get(c.credor_id)?.nome : null,
        parceiro: c.parceiro_id ? db.prepare('SELECT nome FROM parceiros WHERE id = ?').get(c.parceiro_id)?.nome : null,
        link_portal: linkPortal(c) },
      resumo,
      titulos: db.prepare('SELECT * FROM titulos WHERE cliente_id = ? ORDER BY status = \'aberto\' DESC, vencimento DESC LIMIT 200').all(c.id).map((t) => ({ ...t, atualizado: resumo.titulos.find((x) => x.id === t.id)?.total ?? null })),
      ocorrencias: db.prepare('SELECT o.*, u.nome usuario FROM ocorrencias o LEFT JOIN usuarios u ON u.id = o.usuario_id WHERE o.cliente_id = ? ORDER BY o.id DESC LIMIT 200').all(c.id),
      mensagens: db.prepare('SELECT m.*, u.nome usuario FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.cliente_id = ? ORDER BY m.id DESC LIMIT 100').all(c.id).reverse(),
      acordos: db.prepare('SELECT * FROM acordos WHERE cliente_id = ? ORDER BY id DESC').all(c.id),
      promessas: db.prepare('SELECT p.*, u.nome usuario FROM promessas p LEFT JOIN usuarios u ON u.id = p.usuario_id WHERE p.cliente_id = ? ORDER BY p.id DESC').all(c.id),
      negativacoes: db.prepare('SELECT * FROM negativacoes WHERE cliente_id = ? ORDER BY id DESC').all(c.id),
      ofertas: db.prepare('SELECT * FROM ofertas WHERE cliente_id = ? ORDER BY id DESC').all(c.id),
      notificacoes: db.prepare('SELECT id, numero, titulo, valor_centavos, enviada_whatsapp_em, enviada_email_em, lida_em, criado_em, token FROM notificacoes WHERE cliente_id = ? ORDER BY id DESC').all(c.id),
      tarefas: db.prepare('SELECT * FROM tarefas WHERE cliente_id = ? AND concluida_em IS NULL ORDER BY vencimento').all(c.id),
      processos: db.prepare('SELECT * FROM processos WHERE cliente_id = ? ORDER BY id DESC').all(c.id),
    });
  });

  r.patch('/clientes/:id', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const o = lerCliente(req.body, c);
    db.prepare(`UPDATE clientes SET ${CAMPOS_CLIENTE.map((k) => `${k} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`).run(...CAMPOS_CLIENTE.map((k) => o[k]), agora(), c.id);
    if (req.body.opt_out !== undefined) db.prepare('UPDATE clientes SET opt_out = ? WHERE id = ?').run(req.body.opt_out ? 1 : 0, c.id);
    if (req.body.pausado_ate !== undefined) db.prepare('UPDATE clientes SET pausado_ate = ? WHERE id = ?').run(v.data(req.body.pausado_ate, 'pausa', { obrigatorio: false }), c.id);
    if (req.body.cobrador_id !== undefined && req.usuario.perfil !== 'cobrador') db.prepare('UPDATE clientes SET cobrador_id = ? WHERE id = ?').run(req.body.cobrador_id || null, c.id);
    auditar(db, req, 'cliente_alterado', { id: c.id });
    res.status(204).end();
  });

  /** Ações em massa: atribuir, pausar/retomar régua, mensagem por modelo, tag. (Negativação e ofertas: rotas de automação.) */
  r.post('/clientes/massa', (req, res) => {
    const ids = v.ids(req.body.ids);
    if (!ids.length) throw new ErroNegocio('Selecione pelo menos um cliente.', 422);
    const acao = v.opcao(req.body.acao, 'ação', ['atribuir', 'pausar', 'retomar', 'mensagem', 'tag', 'distribuir']);
    if (['atribuir', 'distribuir'].includes(acao) && !SUPERVISAO.includes(req.usuario.perfil)) throw new ErroNegocio('Só gestor e supervisor redistribuem a carteira.', 403);
    const lista = ids.map((id) => { try { return carregarCliente(db, req, id); } catch { return null; } }).filter(Boolean);
    let n = 0;
    transacao(db, () => {
      if (acao === 'distribuir') {
        const cobs = db.prepare("SELECT id FROM usuarios WHERE empresa_id = ? AND perfil = 'cobrador' AND ativo = 1 AND recebe_carteira = 1 ORDER BY id").all(req.empresa.id).map((x) => x.id);
        if (!cobs.length) throw new ErroNegocio('Nenhum cobrador ativo recebendo carteira.', 422);
        lista.forEach((c, i) => { db.prepare('UPDATE clientes SET cobrador_id = ? WHERE id = ?').run(cobs[i % cobs.length], c.id); n++; });
      }
      for (const c of lista) {
        if (acao === 'atribuir') {
          const cob = req.body.cobrador_id ? db.prepare('SELECT id FROM usuarios WHERE id = ? AND empresa_id = ?').get(req.body.cobrador_id, req.empresa.id)?.id : null;
          db.prepare('UPDATE clientes SET cobrador_id = ? WHERE id = ?').run(cob ?? null, c.id); n++;
        } else if (acao === 'pausar') { db.prepare('UPDATE clientes SET pausado_ate = ? WHERE id = ?').run(v.data(req.body.ate, 'data', { obrigatorio: false }) ?? somarDias(hoje(), 7), c.id); n++; }
        else if (acao === 'retomar') { db.prepare('UPDATE clientes SET pausado_ate = NULL WHERE id = ?').run(c.id); n++; }
        else if (acao === 'tag') {
          const tag = v.texto(req.body.tag, 'a etiqueta', { max: 30 }).toLowerCase().replace(/,/g, '');
          const tags = new Set(String(c.tags || '').split(',').filter(Boolean)); tags.add(tag);
          db.prepare('UPDATE clientes SET tags = ? WHERE id = ?').run([...tags].join(','), c.id); n++;
        } else if (acao === 'mensagem') {
          const m = db.prepare('SELECT * FROM modelos WHERE id = ? AND empresa_id = ?').get(req.body.modelo_id, req.empresa.id);
          if (!m || m.canal === 'notificacao') throw new ErroNegocio('Escolha um modelo de mensagem.', 422);
          const vars = variaveis(db, c);
          const cfg = lerConfig(db, req.empresa.id);
          const oficial = m.canal === 'whatsapp' && cfg.whatsapp.provedor === 'oficial' && m.wa_template;
          const rr = enfileirar(db, { empresaId: req.empresa.id, clienteId: c.id, canal: m.canal, destino: m.canal === 'email' ? c.email : (c.whatsapp || c.telefone), assunto: renderizar(m.assunto, vars), conteudo: renderizar(m.conteudo, vars), modeloId: m.id, waTemplate: oficial ? m.wa_template : null, waParametros: oficial ? JSON.parse(m.wa_parametros).map((k) => vars[k] ?? '') : null, usuarioId: req.usuario.id });
          if (!rr.erro) n++;
        }
      }
    });
    auditar(db, req, `massa_${acao}`, { qtd: n });
    res.json({ afetados: n, selecionados: ids.length });
  });

  /** Importação CSV: documento;nome;whatsapp;email;cidade;uf;descricao;valor;vencimento (cabeçalho com esses nomes, em qualquer ordem). */
  r.post('/clientes/importar', supervisao, (req, res) => {
    const linhas = lerCsv(req.body.csv);
    if (linhas.length < 2) throw new ErroNegocio('O arquivo precisa do cabeçalho e de pelo menos uma linha.', 422);
    const cab = linhas[0].map((x) => x.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
    const col = (nomes) => cab.findIndex((c) => nomes.includes(c));
    const ix = {
      documento: col(['documento', 'cpf', 'cnpj', 'cpf/cnpj', 'cpf_cnpj']), nome: col(['nome', 'cliente', 'razao social']), whatsapp: col(['whatsapp', 'celular', 'telefone', 'fone']),
      email: col(['email', 'e-mail']), cidade: col(['cidade']), uf: col(['uf', 'estado']), descricao: col(['descricao', 'titulo', 'fatura', 'documento_titulo']),
      valor: col(['valor', 'valor_centavos', 'saldo']), vencimento: col(['vencimento', 'data_vencimento', 'venc']), contrato: col(['contrato']), credor: col(['credor']),
    };
    if (ix.documento < 0 || ix.nome < 0) throw new ErroNegocio('O cabeçalho precisa das colunas documento e nome.', 422);
    const cfg = lerConfig(db, req.empresa.id);
    const credorFixo = req.body.credor_id ? db.prepare('SELECT id FROM credores WHERE id = ? AND empresa_id = ?').get(req.body.credor_id, req.empresa.id)?.id ?? null : null;
    const out = { clientes: 0, titulos: 0, erros: [] };
    transacao(db, () => {
      linhas.slice(1).forEach((l, i) => {
        const get = (k) => (ix[k] >= 0 ? String(l[ix[k]] ?? '').trim() : '');
        const doc = digitos(get('documento'));
        if (!doc || !get('nome')) { out.erros.push(`Linha ${i + 2}: sem documento ou nome.`); return; }
        let credorId = credorFixo;
        if (!credorId && get('credor')) credorId = db.prepare('SELECT id FROM credores WHERE empresa_id = ? AND nome = ? COLLATE NOCASE').get(req.empresa.id, get('credor'))?.id ?? null;
        let c = db.prepare('SELECT id FROM clientes WHERE empresa_id = ? AND documento = ? AND IFNULL(credor_id,0) = ?').get(req.empresa.id, doc, credorId ?? 0);
        if (!c) {
          const id = Number(db.prepare(`INSERT INTO clientes (empresa_id, credor_id, nome, documento, whatsapp, email, cidade, uf, contrato, cobrador_id, portal_token, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(req.empresa.id, credorId, get('nome').slice(0, 160), doc, get('whatsapp') || null, get('email') || null, get('cidade') || null, get('uf') || null, get('contrato') || null, escolherCobrador(db, req.empresa.id, cfg.distribuicao), novoToken(), agora(), agora()).lastInsertRowid);
          c = { id };
          out.clientes++;
        }
        if (get('valor') && get('vencimento')) {
          let venc = get('vencimento');
          if (/^\d{2}\/\d{2}\/\d{4}$/.test(venc)) venc = venc.split('/').reverse().join('-');
          const valor = ix.valor >= 0 && cab[ix.valor] === 'valor_centavos' ? Number(get('valor')) : centavos(get('valor'));
          if (!dataValida(venc) || !Number.isInteger(valor) || valor <= 0) { out.erros.push(`Linha ${i + 2}: valor ou vencimento inválido.`); return; }
          db.prepare("INSERT INTO titulos (empresa_id, cliente_id, descricao, valor_centavos, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, 'importacao', ?)").run(req.empresa.id, c.id, get('descricao') || null, valor, venc, agora());
          out.titulos++;
        }
      });
    });
    auditar(db, req, 'importacao_csv', { clientes: out.clientes, titulos: out.titulos });
    res.json({ ...out, erros: out.erros.slice(0, 50) });
  });

  /* --------------------------------- Títulos -------------------------------- */
  r.post('/clientes/:id/titulos', supervisao, (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const id = Number(db.prepare("INSERT INTO titulos (empresa_id, cliente_id, descricao, valor_centavos, vencimento, linha_digitavel, link_boleto, origem, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)")
      .run(req.empresa.id, c.id, v.texto(req.body.descricao, 'descrição', { obrigatorio: false, max: 200 }), v.centavos(req.body.valor, 'valor'), v.data(req.body.vencimento, 'vencimento'),
        v.texto(req.body.linha_digitavel, 'linha digitável', { obrigatorio: false, max: 60 }), v.texto(req.body.link_boleto, 'link', { obrigatorio: false, max: 500 }), agora()).lastInsertRowid);
    auditar(db, req, 'titulo_criado', { id, cliente: c.id });
    res.status(201).json({ id });
  });

  function carregarTitulo(req) {
    const t = db.prepare('SELECT * FROM titulos WHERE id = ? AND empresa_id = ?').get(Number(req.params.id), req.empresa.id);
    if (!t) throw naoEncontrado('Título');
    carregarCliente(db, req, t.cliente_id);
    return t;
  }

  r.post('/titulos/:id/pagamento', (req, res) => {
    const t = carregarTitulo(req);
    const out = registrarPagamento(db, {
      tituloId: t.id, valorCentavos: v.centavos(req.body.valor ?? t.valor_centavos, 'valor'), data: v.data(req.body.data ?? hoje(), 'data'),
      forma: v.opcao(req.body.forma ?? 'pix', 'forma', ['pix', 'boleto', 'cartao', 'dinheiro', 'transferencia', 'judicial']), usuarioId: req.usuario.id,
    });
    auditar(db, req, 'pagamento', { titulo: t.id });
    res.json(out);
  });

  r.post('/titulos/:id/cancelar', supervisao, (req, res) => {
    const t = carregarTitulo(req);
    if (t.status !== 'aberto') throw new ErroNegocio('Só títulos em aberto podem ser cancelados.', 409);
    db.prepare("UPDATE titulos SET status = 'cancelado' WHERE id = ?").run(t.id);
    ocorrencia(db, t.cliente_id, 'sistema', `Título #${t.id} cancelado: ${v.texto(req.body.motivo, 'o motivo')}.`, { usuarioId: req.usuario.id });
    auditar(db, req, 'titulo_cancelado', { id: t.id });
    res.status(204).end();
  });

  r.get('/titulos/:id/pix', (req, res) => {
    const t = carregarTitulo(req);
    const cfg = lerConfig(db, req.empresa.id);
    const atual = abertos(db, t.cliente_id, cfg).find((x) => x.id === t.id);
    if (!atual) throw new ErroNegocio('Título não está em aberto.', 409);
    if (!cfg.pix_chave) throw new ErroNegocio('Configure a chave PIX em Configurações.', 422);
    res.json({ codigo: brCode({ chave: cfg.pix_chave, nome: cfg.pix_nome, cidade: cfg.pix_cidade, valorCentavos: atual.total, txid: `COB${t.id}` }), valor: atual.total });
  });

  /* ----------------------- Contatos, mensagens, conversas ------------------- */
  r.post('/clientes/:id/ocorrencias', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const tipo = v.opcao(req.body.tipo, 'tipo', ['ligacao', 'whatsapp', 'email', 'visita', 'nota', 'sms']);
    const resultado = v.opcao(req.body.resultado ?? 'contato', 'resultado', ['contato', 'sem_resposta', 'numero_errado', 'recusa', 'promessa', 'acordo', 'retornar', 'falecido', 'desconhece']);
    ocorrencia(db, c.id, tipo, v.texto(req.body.descricao, 'a descrição', { max: 2000 }), { usuarioId: req.usuario.id, resultado });
    if (tipo !== 'nota') db.prepare('UPDATE clientes SET ultimo_contato_em = ? WHERE id = ?').run(agora(), c.id);
    if (resultado === 'numero_errado') db.prepare("UPDATE clientes SET tags = TRIM(tags || ',numero_errado', ',') WHERE id = ? AND (',' || tags || ',') NOT LIKE '%,numero_errado,%'").run(c.id);
    if (req.body.retornar_em) {
      db.prepare("INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, criado_em) VALUES (?, ?, ?, ?, ?, ?)")
        .run(req.empresa.id, c.id, req.usuario.id, `Retornar para ${c.nome}`, v.data(req.body.retornar_em, 'retorno'), agora());
    }
    res.status(201).end();
  });

  r.post('/clientes/:id/mensagens', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const canal = v.opcao(req.body.canal ?? 'whatsapp', 'canal', ['whatsapp', 'email', 'sms']);
    const vars = variaveis(db, c);
    let conteudo = req.body.texto;
    let assunto = req.body.assunto ?? null;
    let modelo = null;
    if (req.body.modelo_id) {
      modelo = db.prepare('SELECT * FROM modelos WHERE id = ? AND empresa_id = ?').get(req.body.modelo_id, req.empresa.id);
      if (!modelo) throw naoEncontrado('Modelo');
      conteudo = modelo.conteudo;
      assunto = modelo.assunto;
    }
    conteudo = renderizar(v.texto(conteudo, 'a mensagem', { max: 4000 }), vars);
    const cfg = lerConfig(db, req.empresa.id);
    const oficial = canal === 'whatsapp' && cfg.whatsapp.provedor === 'oficial' && modelo?.wa_template;
    const rr = enfileirar(db, { empresaId: req.empresa.id, clienteId: c.id, canal, destino: canal === 'email' ? c.email : (req.body.destino || c.whatsapp || c.telefone), assunto: renderizar(assunto, vars), conteudo, modeloId: modelo?.id ?? null, waTemplate: oficial ? modelo.wa_template : null, waParametros: oficial ? JSON.parse(modelo.wa_parametros).map((k) => vars[k] ?? '') : null, usuarioId: req.usuario.id });
    if (rr.erro) throw new ErroNegocio(rr.erro, 422);
    db.prepare("UPDATE mensagens SET lida_em = ? WHERE cliente_id = ? AND direcao = 'entrada' AND lida_em IS NULL").run(agora(), c.id);
    res.status(201).json({ id: rr.id });
  });

  r.get('/conversas', (req, res) => {
    const f = filtroCarteira(req);
    res.json(db.prepare(`SELECT c.id, c.nome, c.whatsapp, c.score, u.nome cobrador, m.conteudo ultima, m.direcao, m.status, m.criado_em,
        (SELECT COUNT(*) FROM mensagens x WHERE x.cliente_id = c.id AND x.direcao = 'entrada' AND x.lida_em IS NULL) nao_lidas,
        (SELECT COALESCE(SUM(valor_centavos),0) FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < date('now')) vencido
      FROM clientes c JOIN mensagens m ON m.id = (SELECT MAX(id) FROM mensagens WHERE cliente_id = c.id AND canal = 'whatsapp')
      LEFT JOIN usuarios u ON u.id = c.cobrador_id
      WHERE c.empresa_id = ?${f} ${req.query.filtro === 'nao_lidas' ? 'AND EXISTS (SELECT 1 FROM mensagens x WHERE x.cliente_id = c.id AND x.direcao = \'entrada\' AND x.lida_em IS NULL)' : ''}
        ${req.query.filtro === 'respondidas' ? 'AND EXISTS (SELECT 1 FROM mensagens x WHERE x.cliente_id = c.id AND x.direcao = \'entrada\')' : ''}
      ORDER BY nao_lidas > 0 DESC, m.id DESC LIMIT 200`).all(req.empresa.id));
  });

  r.get('/conversas/:id', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    db.prepare("UPDATE mensagens SET lida_em = ? WHERE cliente_id = ? AND direcao = 'entrada' AND lida_em IS NULL").run(agora(), c.id);
    const cfg = lerConfig(db, req.empresa.id);
    const janela = db.prepare("SELECT MAX(criado_em) d FROM mensagens WHERE cliente_id = ? AND direcao = 'entrada'").get(c.id).d;
    res.json({
      cliente: { id: c.id, nome: c.nome, whatsapp: c.whatsapp, score: c.score, opt_out: c.opt_out, link_portal: linkPortal(c) },
      resumo: resumoDivida(db, c.id, cfg),
      janela_aberta: cfg.whatsapp.provedor !== 'oficial' || (janela && Date.now() - Date.parse(janela) < 24 * 3600_000),
      provedor: cfg.whatsapp.provedor,
      mensagens: db.prepare("SELECT m.id, m.direcao, m.conteudo, m.status, m.erro, m.criado_em, m.enviada_em, m.wa_template, u.nome usuario FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.cliente_id = ? AND m.canal = 'whatsapp' ORDER BY m.id DESC LIMIT 300").all(c.id).reverse(),
    });
  });

  /* ------------------------------ Promessas -------------------------------- */
  r.post('/clientes/:id/promessas', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const data = v.data(req.body.data, 'a data');
    if (data < hoje()) throw new ErroNegocio('A data da promessa não pode ser no passado.', 422);
    const valor = v.centavos(req.body.valor, 'valor');
    db.prepare("UPDATE promessas SET status = 'cancelada' WHERE cliente_id = ? AND status = 'pendente'").run(c.id);
    db.prepare('INSERT INTO promessas (empresa_id, cliente_id, usuario_id, valor_centavos, data_prometida, observacoes, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.empresa.id, c.id, req.usuario.id, valor, data, v.texto(req.body.observacoes, 'observações', { obrigatorio: false, max: 500 }), agora());
    db.prepare('UPDATE clientes SET pausado_ate = ? WHERE id = ?').run(data, c.id);
    ocorrencia(db, c.id, 'promessa', `Promessa de pagamento de ${moeda(valor)} para ${data.split('-').reverse().join('/')}. Régua pausada até a data.`, { usuarioId: req.usuario.id, resultado: 'promessa' });
    res.status(201).end();
  });

  r.get('/promessas', (req, res) => {
    res.json(db.prepare(`SELECT p.*, c.nome cliente, u.nome usuario FROM promessas p JOIN clientes c ON c.id = p.cliente_id LEFT JOIN usuarios u ON u.id = p.usuario_id
      WHERE p.empresa_id = ?${filtroCarteira(req)} ${req.query.status ? 'AND p.status = ?' : ''} ORDER BY p.status = 'pendente' DESC, p.data_prometida LIMIT 500`).all(req.empresa.id, ...(req.query.status ? [req.query.status] : [])));
  });

  /* ------------------------------- Acordos --------------------------------- */
  const corpoAcordo = (req, c) => ({
    clienteId: c.id, tituloIds: v.ids(req.body.titulo_ids), descontoBp: v.inteiro(req.body.desconto_bp ?? 0, 'desconto', { min: 0, max: 10000 }),
    parcelas: v.inteiro(req.body.parcelas ?? 1, 'parcelas', { min: 1, max: 120 }), entradaCentavos: v.centavos(req.body.entrada ?? 0, 'entrada', { min: 0 }),
    primeiroVencimento: v.data(req.body.primeiro_vencimento, 'primeiro vencimento', { obrigatorio: false }),
  });
  r.post('/clientes/:id/acordos/simular', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    res.json(simularAcordo(db, corpoAcordo(req, c)));
  });
  r.post('/clientes/:id/acordos', (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const a = criarAcordo(db, { ...corpoAcordo(req, c), usuario: req.usuario, observacoes: v.texto(req.body.observacoes, 'observações', { obrigatorio: false, max: 500 }), processoId: req.body.processo_id ? Number(req.body.processo_id) : null, origem: req.body.processo_id ? 'judicial' : 'cobrador' });
    auditar(db, req, 'acordo_criado', { id: a.id, cliente: c.id });
    if (req.body.enviar_whatsapp !== false && (c.whatsapp || c.telefone)) {
      const linhas = a.parcelas.map((p) => `${p.parcela}ª ${p.vencimento.split('-').reverse().join('/')} - ${moeda(p.valor_centavos)}`).join('\n');
      enfileirar(db, { empresaId: req.empresa.id, clienteId: c.id, canal: 'whatsapp', destino: c.whatsapp || c.telefone, conteudo: `✅ Acordo #${a.id} confirmado, ${c.nome.split(' ')[0]}!\nTotal: ${moeda(a.total)}\n${linhas}\nPague pelo PIX no link: ${linkPortal(c)}`, usuarioId: req.usuario.id });
    }
    res.status(201).json(a);
  });
  r.get('/acordos', (req, res) => {
    const st = req.query.status;
    res.json(db.prepare(`SELECT a.*, c.nome cliente, u.nome cobrador,
        (SELECT COUNT(*) FROM titulos t WHERE t.acordo_id = a.id AND t.status = 'pago') pagas,
        (SELECT COALESCE(SUM(valor_pago_centavos),0) FROM titulos t WHERE t.acordo_id = a.id AND t.status = 'pago') valor_pago,
        (SELECT MIN(vencimento) FROM titulos t WHERE t.acordo_id = a.id AND t.status = 'aberto') proxima
      FROM acordos a JOIN clientes c ON c.id = a.cliente_id LEFT JOIN usuarios u ON u.id = a.cobrador_id
      WHERE a.empresa_id = ?${filtroCarteira(req)} ${st ? 'AND a.status = ?' : ''} ORDER BY a.id DESC LIMIT 500`).all(req.empresa.id, ...(st ? [st] : [])));
  });
  r.get('/acordos/:id', (req, res) => {
    const a = db.prepare('SELECT * FROM acordos WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!a) throw naoEncontrado('Acordo');
    carregarCliente(db, req, a.cliente_id);
    res.json({ ...a, parcelas_lista: db.prepare('SELECT * FROM titulos WHERE acordo_id = ? ORDER BY parcela').all(a.id),
      originais: db.prepare('SELECT t.* FROM acordo_titulos x JOIN titulos t ON t.id = x.titulo_id WHERE x.acordo_id = ?').all(a.id) });
  });
  r.post('/acordos/:id/cancelar', supervisao, (req, res) => {
    const a = db.prepare("SELECT * FROM acordos WHERE id = ? AND empresa_id = ? AND status = 'ativo'").get(req.params.id, req.empresa.id);
    if (!a) throw naoEncontrado('Acordo ativo');
    quebrarAcordo(db, a.id, v.texto(req.body.motivo, 'o motivo'), 'cancelado');
    auditar(db, req, 'acordo_cancelado', { id: a.id });
    res.status(204).end();
  });

  /* ------------------------------- Tarefas --------------------------------- */
  r.get('/tarefas', (req, res) => {
    const meu = req.usuario.perfil === 'cobrador' || req.query.minhas === '1';
    res.json(db.prepare(`SELECT t.*, c.nome cliente, u.nome usuario FROM tarefas t LEFT JOIN clientes c ON c.id = t.cliente_id LEFT JOIN usuarios u ON u.id = t.usuario_id
      WHERE t.empresa_id = ? ${meu ? `AND t.usuario_id = ${req.usuario.id}` : ''} AND ${req.query.concluidas === '1' ? 't.concluida_em IS NOT NULL' : 't.concluida_em IS NULL'}
      ORDER BY t.vencimento, t.id LIMIT 500`).all(req.empresa.id));
  });
  r.post('/tarefas', (req, res) => {
    const cid = req.body.cliente_id ? carregarCliente(db, req, req.body.cliente_id).id : null;
    const uid = req.usuario.perfil === 'cobrador' ? req.usuario.id : (Number(req.body.usuario_id) || req.usuario.id);
    db.prepare('INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.empresa.id, cid, uid, v.texto(req.body.titulo, 'o título', { max: 200 }), v.data(req.body.vencimento ?? hoje(), 'a data'), agora());
    res.status(201).end();
  });
  r.post('/tarefas/:id/concluir', (req, res) => {
    const t = db.prepare('SELECT * FROM tarefas WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!t) throw naoEncontrado('Tarefa');
    if (req.usuario.perfil === 'cobrador' && t.usuario_id !== req.usuario.id) throw new ErroNegocio('Tarefa de outro usuário.', 403);
    db.prepare('UPDATE tarefas SET concluida_em = ? WHERE id = ?').run(req.body.reabrir ? null : agora(), t.id);
    res.status(204).end();
  });

  /** Fila de trabalho do cobrador: quem cobrar agora, por prioridade (valor × probabilidade, promessas do dia, retornos). */
  r.get('/fila-trabalho', (req, res) => {
    const h = hoje();
    const uid = req.usuario.perfil === 'cobrador' ? req.usuario.id : (Number(req.query.cobrador) || null);
    res.json(db.prepare(`${SELECT_CLIENTES(h)}
      WHERE c.empresa_id = ? ${uid ? `AND c.cobrador_id = ${uid}` : ''} AND c.parceiro_id IS NULL
        AND EXISTS (SELECT 1 FROM titulos t WHERE t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < ?)
        AND (c.pausado_ate IS NULL OR c.pausado_ate < ?)
      ORDER BY (vencido * (c.score + 200) / 1000.0) * (CASE WHEN c.ultimo_contato_em IS NULL OR c.ultimo_contato_em < ? THEN 1.5 ELSE 1 END) DESC
      LIMIT 60`).all(req.empresa.id, h, h, somarDias(h, -3)));
  });

  return r;
};
