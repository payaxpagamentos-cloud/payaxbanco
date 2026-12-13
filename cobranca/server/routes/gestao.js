'use strict';

const { Router } = require('express');
const config = require('../config');
const { permitir, modulo, GESTAO, SUPERVISAO } = require('../auth');
const { lerConfig, gravarConfig, configPublica, transacao, CONFIG_PADRAO, SEGREDOS } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { auditar } = require('../lib/registro');
const { hashSenha } = require('../lib/senha');
const { dashboard, rankingCobradores, periodo } = require('../lib/painel');
const { PROVEDORES_WA, enfileirar, processarFila } = require('../lib/canais');
const ixc = require('../lib/ixc');
const { criar: bureau } = require('../lib/bureaus');
const { agora, hoje, csv, moeda, dataBr, formatarDocumento, somarDias } = require('../lib/util');
const { carregarCliente } = require('./comum');
const v = require('../lib/validacao');

module.exports = (db) => {
  const r = Router();
  const gestao = permitir(...GESTAO);
  const supervisao = permitir(...SUPERVISAO);

  r.get('/dashboard', (req, res) => res.json(dashboard(db, req.empresa.id, req.query, req.usuario)));
  r.get('/ranking', (req, res) => {
    const { de, ate } = periodo(req.query);
    res.json({ de, ate, ranking: rankingCobradores(db, req.empresa.id, de, ate) });
  });

  /* -------------------------------- Comissões ------------------------------- */
  r.get('/comissoes', modulo('comissoes'), (req, res) => {
    const comp = /^\d{4}-\d{2}$/.test(req.query.competencia ?? '') ? req.query.competencia : hoje().slice(0, 7);
    const de = `${comp}-01`;
    const ate = new Date(Date.UTC(Number(comp.slice(0, 4)), Number(comp.slice(5)), 0)).toISOString().slice(0, 10);
    const cfg = lerConfig(db, req.empresa.id);
    const meu = req.usuario.perfil === 'cobrador' || req.usuario.perfil === 'advogado';
    const linhas = rankingCobradores(db, req.empresa.id, de, ate).filter((x) => !meu || x.id === req.usuario.id).map((x) => {
      const f = db.prepare('SELECT * FROM comissao_fechamentos WHERE competencia = ? AND usuario_id = ?').get(comp, x.id);
      const bonus = x.meta && x.recuperado >= x.meta ? Math.round((x.recuperado * cfg.bonus_meta_bp) / 10000) : 0;
      return { ...x, bonus, total: x.comissao + bonus, fechamento: f ?? null };
    });
    const pagamentos = db.prepare(`SELECT p.*, c.nome cliente, u.nome cobrador FROM pagamentos p JOIN clientes c ON c.id = p.cliente_id LEFT JOIN usuarios u ON u.id = p.cobrador_id
      WHERE p.empresa_id = ? AND p.data BETWEEN ? AND ? AND p.comissao_centavos > 0 ${meu ? `AND p.cobrador_id = ${req.usuario.id}` : ''} ORDER BY p.data DESC LIMIT 1000`).all(req.empresa.id, de, ate);
    res.json({ competencia: comp, de, ate, bonus_meta_bp: cfg.bonus_meta_bp, linhas, pagamentos, regras: db.prepare('SELECT * FROM comissao_regras WHERE empresa_id = ? ORDER BY dias_min').all(req.empresa.id) });
  });
  r.put('/comissoes/regras', modulo('comissoes'), gestao, (req, res) => {
    const regras = Array.isArray(req.body.regras) ? req.body.regras : [];
    if (!regras.length) throw new ErroNegocio('Informe pelo menos uma faixa.', 422);
    transacao(db, () => {
      db.prepare('DELETE FROM comissao_regras WHERE empresa_id = ?').run(req.empresa.id);
      for (const x of regras) {
        db.prepare('INSERT INTO comissao_regras (empresa_id, nome, dias_min, dias_max, percentual_bp) VALUES (?, ?, ?, ?, ?)').run(req.empresa.id,
          v.texto(x.nome, 'o nome da faixa', { max: 60 }), v.inteiro(x.dias_min, 'dias mínimos', { min: 0, max: 100000 }), v.inteiro(x.dias_max, 'dias máximos', { min: 0, max: 100000, obrigatorio: false }), v.inteiro(x.percentual_bp, 'percentual', { min: 0, max: 10000 }));
      }
      if (req.body.bonus_meta_bp !== undefined) gravarConfig(db, req.empresa.id, { bonus_meta_bp: v.inteiro(req.body.bonus_meta_bp, 'bônus', { min: 0, max: 5000 }) });
    });
    auditar(db, req, 'comissao_regras', regras);
    res.status(204).end();
  });
  r.post('/comissoes/fechar', modulo('comissoes'), gestao, (req, res) => {
    const comp = v.texto(req.body.competencia, 'a competência', { max: 7 });
    if (!/^\d{4}-\d{2}$/.test(comp) || comp >= hoje().slice(0, 7) && !req.body.forcar) throw new ErroNegocio('Feche apenas meses encerrados (ou confirme o fechamento antecipado).', 422);
    const cfg = lerConfig(db, req.empresa.id);
    const de = `${comp}-01`;
    const [a, m] = comp.split('-').map(Number);
    const ate = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
    let n = 0;
    transacao(db, () => {
      for (const x of rankingCobradores(db, req.empresa.id, de, ate)) {
        if (!x.recuperado && !x.comissao) continue;
        const bonus = x.meta && x.recuperado >= x.meta ? Math.round((x.recuperado * cfg.bonus_meta_bp) / 10000) : 0;
        db.prepare(`INSERT INTO comissao_fechamentos (empresa_id, competencia, usuario_id, recuperado_centavos, comissao_centavos, bonus_centavos, status, aprovado_por, criado_em)
          VALUES (?, ?, ?, ?, ?, ?, 'aprovada', ?, ?) ON CONFLICT(competencia, usuario_id) DO UPDATE SET recuperado_centavos = excluded.recuperado_centavos,
          comissao_centavos = excluded.comissao_centavos, bonus_centavos = excluded.bonus_centavos WHERE comissao_fechamentos.status = 'aprovada'`)
          .run(req.empresa.id, comp, x.id, x.recuperado, x.comissao, bonus, req.usuario.id, agora());
        n++;
      }
    });
    auditar(db, req, 'comissao_fechada', { competencia: comp, cobradores: n });
    res.json({ fechados: n });
  });
  r.post('/comissoes/:id/pagar', modulo('comissoes'), gestao, (req, res) => {
    const ok = db.prepare("UPDATE comissao_fechamentos SET status = 'paga', pago_em = ? WHERE id = ? AND empresa_id = ? AND status = 'aprovada'").run(agora(), req.params.id, req.empresa.id).changes;
    if (!ok) throw naoEncontrado('Fechamento aprovado');
    auditar(db, req, 'comissao_paga', { id: Number(req.params.id) });
    res.status(204).end();
  });

  /* --------------------------------- Equipe -------------------------------- */
  r.get('/equipe', supervisao, (req, res) => res.json(db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.telefone, u.oab, u.meta_mensal_centavos, u.recebe_carteira, u.ativo, u.ultimo_acesso,
      (SELECT COUNT(*) FROM clientes c WHERE c.cobrador_id = u.id) carteira
    FROM usuarios u WHERE u.empresa_id = ? ORDER BY u.ativo DESC, u.nome`).all(req.empresa.id)));
  const PERFIS = ['gestor', 'supervisor', 'cobrador', 'advogado'];
  r.post('/equipe', gestao, (req, res) => {
    const ativos = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE empresa_id = ? AND ativo = 1').get(req.empresa.id).n;
    if (ativos >= req.empresa.limite_usuarios) throw new ErroNegocio(`Limite de ${req.empresa.limite_usuarios} usuários do plano atingido.`, 422);
    const b = req.body;
    const id = Number(db.prepare(`INSERT INTO usuarios (empresa_id, nome, email, senha_hash, perfil, telefone, oab, meta_mensal_centavos, recebe_carteira, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.empresa.id, v.texto(b.nome, 'o nome', { max: 120 }), v.email(b.email, 'o e-mail', { obrigatorio: true }), hashSenha(v.senha(b.senha)), v.opcao(b.perfil, 'perfil', PERFIS),
        v.texto(b.telefone, 'telefone', { obrigatorio: false, max: 30 }), v.texto(b.oab, 'OAB', { obrigatorio: false, max: 30 }), v.centavos(b.meta ?? 0, 'meta', { min: 0 }), b.recebe_carteira === false ? 0 : 1, agora()).lastInsertRowid);
    auditar(db, req, 'usuario_criado', { id, perfil: b.perfil });
    res.status(201).json({ id });
  });
  r.patch('/equipe/:id', gestao, (req, res) => {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ? AND empresa_id = ?').get(req.params.id, req.empresa.id);
    if (!u) throw naoEncontrado('Usuário');
    const b = req.body;
    if (u.id === req.usuario.id && (b.ativo === false || (b.perfil && b.perfil !== u.perfil))) throw new ErroNegocio('Você não pode desativar nem trocar o próprio perfil.', 422);
    db.prepare('UPDATE usuarios SET nome=?, perfil=?, telefone=?, oab=?, meta_mensal_centavos=?, recebe_carteira=?, ativo=? WHERE id=?').run(
      v.texto(b.nome ?? u.nome, 'o nome', { max: 120 }), v.opcao(b.perfil ?? u.perfil, 'perfil', PERFIS), b.telefone !== undefined ? (b.telefone || null) : u.telefone, b.oab !== undefined ? (b.oab || null) : u.oab,
      b.meta !== undefined ? v.centavos(b.meta, 'meta', { min: 0 }) : u.meta_mensal_centavos, b.recebe_carteira !== undefined ? (b.recebe_carteira ? 1 : 0) : u.recebe_carteira, b.ativo !== undefined ? (b.ativo ? 1 : 0) : u.ativo, u.id);
    if (b.senha) db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(v.senha(b.senha)), u.id);
    if (b.ativo === false && b.transferir_para) db.prepare('UPDATE clientes SET cobrador_id = ? WHERE cobrador_id = ? AND empresa_id = ?').run(Number(b.transferir_para), u.id, req.empresa.id);
    auditar(db, req, 'usuario_alterado', { id: u.id });
    res.status(204).end();
  });

  /* ------------------------------ Configurações ----------------------------- */
  r.get('/config', gestao, (req, res) => {
    const base = `${config.urlPublica || `${req.protocol}://${req.get('host')}`}${config.basePath}/api`;
    const c = configPublica(db, req.empresa.id);
    res.json({
      config: c,
      webhooks: {
        whatsapp: `${base}/webhooks/whatsapp/${req.empresa.id}/${lerConfig(db, req.empresa.id).webhook_segredo}`,
        bureau: `${base}/webhooks/bureau/${req.empresa.id}/${lerConfig(db, req.empresa.id).webhook_segredo}`,
        verify_token: lerConfig(db, req.empresa.id).whatsapp.verify_token,
      },
      ixc_historico: db.prepare('SELECT * FROM sincronizacoes WHERE empresa_id = ? ORDER BY id DESC LIMIT 10').all(req.empresa.id),
      fila: db.prepare("SELECT status, COUNT(*) n FROM mensagens WHERE empresa_id = ? AND status IN ('fila','enviando','falha') AND criado_em >= ? GROUP BY status").all(req.empresa.id, somarDias(hoje(), -7)),
    });
  });
  // Grava as seções enviadas. Segredos mascarados ("••••1234") ou vazios não substituem o valor guardado.
  r.put('/config', gestao, (req, res) => {
    const atual = lerConfig(db, req.empresa.id);
    const novo = {};
    for (const [k, val] of Object.entries(req.body ?? {})) {
      if (!(k in CONFIG_PADRAO) || k === 'webhook_segredo') continue;
      const padrao = CONFIG_PADRAO[k];
      if (padrao && typeof padrao === 'object') {
        if (!val || typeof val !== 'object') continue;
        const o = { ...atual[k] };
        for (const [kk, vv] of Object.entries(val)) {
          if (!(kk in padrao)) continue;
          if (SEGREDOS.includes(kk) && (vv === '' || String(vv).startsWith('••••'))) continue;
          o[kk] = typeof padrao[kk] === 'number' ? Number(vv) : typeof padrao[kk] === 'boolean' ? !!vv : String(vv ?? '').trim().slice(0, 2000);
        }
        novo[k] = o;
      } else if (typeof padrao === 'number') {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0) throw new ErroNegocio(`Valor inválido em ${k}.`, 422);
        novo[k] = Math.round(n);
      } else if (typeof padrao === 'boolean') novo[k] = !!val;
      else novo[k] = String(val ?? '').trim().slice(0, 300);
    }
    if (novo.whatsapp && !['simulado', 'oficial', 'evolution', 'zapi'].includes(novo.whatsapp.provedor)) throw new ErroNegocio('Provedor de WhatsApp inválido.', 422);
    if (novo.distribuicao && !['manual', 'rodizio', 'menor_carteira'].includes(novo.distribuicao)) throw new ErroNegocio('Distribuição inválida.', 422);
    for (const b of ['spc', 'boavista', 'serasa']) if (novo[b] && !['simulado', 'producao'].includes(novo[b].modo)) throw new ErroNegocio('Modo do birô inválido.', 422);
    for (const h of ['horario_inicio', 'horario_fim']) if (novo[h] && !/^\d{2}:\d{2}$/.test(novo[h])) throw new ErroNegocio('Horário inválido (use HH:MM).', 422);
    gravarConfig(db, req.empresa.id, novo);
    auditar(db, req, 'config_alterada', Object.keys(novo));
    res.status(204).end();
  });

  /* ------------------------------- Integrações ------------------------------ */
  r.post('/integracoes/whatsapp/testar', gestao, async (req, res) => {
    const w = lerConfig(db, req.empresa.id).whatsapp;
    res.json({ mensagem: await (PROVEDORES_WA[w.provedor] ?? PROVEDORES_WA.simulado).testar(w) });
  });
  r.post('/integracoes/whatsapp/enviar-teste', gestao, async (req, res) => {
    const rr = enfileirar(db, { empresaId: req.empresa.id, canal: 'whatsapp', destino: req.body.telefone, conteudo: v.texto(req.body.texto ?? 'Teste do Manager Cob ✅', 'o texto'), usuarioId: req.usuario.id, waTemplate: req.body.wa_template || null, waParametros: [] });
    if (rr.erro) throw new ErroNegocio(rr.erro, 422);
    await processarFila(db, { segundos: 60 });
    const m = db.prepare('SELECT status, erro FROM mensagens WHERE id = ?').get(rr.id);
    res.json(m);
  });
  /** Importa os modelos aprovados na Meta (WhatsApp oficial) como modelos do sistema. */
  r.post('/integracoes/whatsapp/importar-modelos', gestao, async (req, res) => {
    const w = lerConfig(db, req.empresa.id).whatsapp;
    const lista = (await PROVEDORES_WA.oficial.modelos(w)).filter((t) => t.status === 'APPROVED');
    let n = 0;
    for (const t of lista) {
      const corpo = t.corpo.replace(/\{\{(\d+)\}\}/g, (_m, i) => `{{param${i}}}`);
      const params = Array.from({ length: t.variaveis }, (_x, i) => ['primeiro_nome', 'valor', 'vencimento', 'link', 'dias_atraso', 'valor_atualizado'][i] ?? 'nome');
      const existe = db.prepare('SELECT id FROM modelos WHERE empresa_id = ? AND wa_template = ? AND wa_idioma = ?').get(req.empresa.id, t.nome, t.idioma);
      if (existe) continue;
      db.prepare("INSERT INTO modelos (empresa_id, nome, canal, conteudo, wa_template, wa_idioma, wa_parametros, criado_em) VALUES (?, ?, 'whatsapp', ?, ?, ?, ?, ?)")
        .run(req.empresa.id, `Meta: ${t.nome}`, corpo.replace(/\{\{param(\d+)\}\}/g, (_m, i) => `{{${params[i - 1]}}}`), t.nome, t.idioma, JSON.stringify(params), agora());
      n++;
    }
    auditar(db, req, 'modelos_meta_importados', { n });
    res.json({ aprovados: lista.length, importados: n });
  });
  r.post('/integracoes/ixc/testar', gestao, modulo('ixc'), async (req, res) => res.json({ mensagem: await ixc.criarIxc(lerConfig(db, req.empresa.id).ixc).testar() }));
  r.post('/integracoes/ixc/sincronizar', gestao, modulo('ixc'), async (req, res) => {
    const out = await ixc.sincronizar(db, req.empresa.id);
    auditar(db, req, 'ixc_sincronizado', out);
    res.json(out);
  });
  r.post('/integracoes/bureau/:b/testar', gestao, async (req, res) => {
    v.opcao(req.params.b, 'birô', ['spc', 'boavista', 'serasa']);
    res.json({ mensagem: await bureau(req.params.b, lerConfig(db, req.empresa.id)).testar() });
  });
  r.post('/clientes/:id/ixc/:acao', modulo('ixc'), supervisao, async (req, res) => {
    const c = carregarCliente(db, req, req.params.id);
    const acao = v.opcao(req.params.acao, 'ação', ['bloquear', 'desbloquear']);
    const msg = acao === 'bloquear' ? await ixc.bloquear(db, c, req.usuario.id) : await ixc.desbloquear(db, c, req.usuario.id);
    auditar(db, req, `ixc_${acao}`, { cliente: c.id });
    res.json({ mensagem: msg });
  });

  /* ------------------------------- Relatórios ------------------------------- */
  r.get('/relatorios/:tipo', supervisao, (req, res) => {
    const { de, ate } = periodo(req.query);
    const e = req.empresa.id;
    const h = hoje();
    let linhas;
    switch (req.params.tipo) {
      case 'carteira':
        linhas = [['Cliente', 'CPF/CNPJ', 'WhatsApp', 'Cidade', 'Cobrador', 'Credor', 'Score', 'Títulos vencidos', 'Valor vencido', 'Maior atraso (dias)', 'Negativado', 'Acordo ativo']];
        for (const x of db.prepare(`SELECT c.nome, c.documento, c.whatsapp, c.cidade, u.nome cob, cr.nome credor, c.score, COUNT(t.id) n, SUM(t.valor_centavos) v, CAST(MAX(julianday(?) - julianday(t.vencimento)) AS INTEGER) atraso,
            EXISTS (SELECT 1 FROM negativacoes n WHERE n.cliente_id = c.id AND n.status = 'incluida') neg, EXISTS (SELECT 1 FROM acordos a WHERE a.cliente_id = c.id AND a.status = 'ativo') ac
          FROM clientes c JOIN titulos t ON t.cliente_id = c.id AND t.status = 'aberto' AND t.vencimento < ? LEFT JOIN usuarios u ON u.id = c.cobrador_id LEFT JOIN credores cr ON cr.id = c.credor_id
          WHERE c.empresa_id = ? GROUP BY c.id ORDER BY v DESC`).all(h, h, e)) linhas.push([x.nome, formatarDocumento(x.documento), x.whatsapp, x.cidade, x.cob, x.credor, x.score, x.n, moeda(x.v), x.atraso, x.neg ? 'Sim' : 'Não', x.ac ? 'Sim' : 'Não']);
        break;
      case 'pagamentos':
        linhas = [['Data', 'Cliente', 'CPF/CNPJ', 'Título', 'Valor', 'Forma', 'Dias de atraso', 'Cobrador', 'Comissão', 'Credor', 'Parceira']];
        for (const x of db.prepare(`SELECT p.*, c.nome, c.documento, t.descricao, u.nome cob, cr.nome credor, pa.nome parceiro FROM pagamentos p JOIN clientes c ON c.id = p.cliente_id JOIN titulos t ON t.id = p.titulo_id
          LEFT JOIN usuarios u ON u.id = p.cobrador_id LEFT JOIN credores cr ON cr.id = p.credor_id LEFT JOIN parceiros pa ON pa.id = p.parceiro_id WHERE p.empresa_id = ? AND p.data BETWEEN ? AND ? ORDER BY p.data`).all(e, de, ate)) {
          linhas.push([dataBr(x.data), x.nome, formatarDocumento(x.documento), x.descricao, moeda(x.valor_centavos), x.forma, x.dias_atraso, x.cob, moeda(x.comissao_centavos), x.credor, x.parceiro]);
        }
        break;
      case 'acordos':
        linhas = [['Nº', 'Data', 'Cliente', 'Cobrador', 'Origem', 'Original', 'Desconto', 'Total', 'Parcelas', 'Situação']];
        for (const x of db.prepare(`SELECT a.*, c.nome, u.nome cob FROM acordos a JOIN clientes c ON c.id = a.cliente_id LEFT JOIN usuarios u ON u.id = a.cobrador_id WHERE a.empresa_id = ? AND substr(a.criado_em,1,10) BETWEEN ? AND ? ORDER BY a.id`).all(e, de, ate)) {
          linhas.push([x.id, dataBr(x.criado_em), x.nome, x.cob, x.origem, moeda(x.valor_original_centavos), moeda(x.desconto_centavos), moeda(x.valor_total_centavos), x.parcelas, x.status]);
        }
        break;
      case 'negativacoes':
        linhas = [['Cliente', 'CPF/CNPJ', 'Birô', 'Situação', 'Valor', 'Notificado em', 'Incluir em', 'Incluído em', 'Baixado em', 'Protocolo', 'Motivo da baixa']];
        for (const x of db.prepare('SELECT n.*, c.nome, c.documento FROM negativacoes n JOIN clientes c ON c.id = n.cliente_id WHERE n.empresa_id = ? ORDER BY n.id').all(e)) {
          linhas.push([x.nome, formatarDocumento(x.documento), x.bureau, x.status, moeda(x.valor_centavos), dataBr(x.notificado_em), dataBr(x.incluir_em), dataBr(x.incluida_em), dataBr(x.baixada_em), x.protocolo, x.motivo_baixa]);
        }
        break;
      case 'mensagens':
        linhas = [['Data', 'Cliente', 'Canal', 'Direção', 'Destino', 'Situação', 'Campanha', 'Etapa', 'Usuário', 'Erro', 'Conteúdo']];
        for (const x of db.prepare(`SELECT m.*, c.nome, ca.nome camp, et.nome etapa, u.nome usu FROM mensagens m LEFT JOIN clientes c ON c.id = m.cliente_id LEFT JOIN campanhas ca ON ca.id = m.campanha_id
          LEFT JOIN regua_etapas et ON et.id = m.etapa_id LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.empresa_id = ? AND substr(m.criado_em,1,10) BETWEEN ? AND ? ORDER BY m.id LIMIT 100000`).all(e, de, ate)) {
          linhas.push([x.criado_em.replace('T', ' ').slice(0, 16), x.nome, x.canal, x.direcao, x.destino, x.status, x.camp, x.etapa, x.usu, x.erro, x.conteudo.slice(0, 300)]);
        }
        break;
      case 'notificacoes':
        linhas = [['Número', 'Data', 'Cliente', 'CPF/CNPJ', 'Valor', 'WhatsApp', 'E-mail', 'Lida em', 'Hash SHA-256']];
        for (const x of db.prepare('SELECT n.*, c.nome, c.documento FROM notificacoes n JOIN clientes c ON c.id = n.cliente_id WHERE n.empresa_id = ? ORDER BY n.id').all(e)) {
          linhas.push([x.numero, dataBr(x.criado_em), x.nome, formatarDocumento(x.documento), moeda(x.valor_centavos), dataBr(x.enviada_whatsapp_em), dataBr(x.enviada_email_em), x.lida_em ? x.lida_em.replace('T', ' ').slice(0, 16) : '', x.hash]);
        }
        break;
      default: throw naoEncontrado('Relatório');
    }
    res.set('Content-Disposition', `attachment; filename="${req.params.tipo}-${de}-a-${ate}.csv"`).type('text/csv; charset=utf-8').send(csv(linhas));
  });

  r.get('/auditoria', gestao, (req, res) => res.json(db.prepare('SELECT a.*, u.nome usuario FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id WHERE a.empresa_id = ? ORDER BY a.id DESC LIMIT 500').all(req.empresa.id)));

  return r;
};
