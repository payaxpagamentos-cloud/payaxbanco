'use strict';

const express = require('express');
const { emitirToken, lerTokenBruto, tokenDaRequisicao } = require('../auth');
const { verificarSenha, hashSenha } = require('../lib/senha');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { local } = require('../lib/datas');
const { lerConfig, salvarConfig } = require('../db');
const { criarCliente } = require('../lib/evolution');
const whatsapp = require('../lib/whatsapp');
const { lerConfigMaster, salvarConfigMaster, auditarMaster } = require('./db');
const cobranca = require('./cobranca');
const planos = require('./planos');
const DEMO_ACESSO = { email: 'demo@ficoumarcado.com.br', senha: 'demo2026fm' };

/**
 * API do multi-clientes. Decide para onde vai cada chamada:
 *  - login: pelo e-mail, painel master ou o salão dono do e-mail;
 *  - webhook da Evolution: /whatsapp/webhook/<salão>~<token>;
 *  - demais: pelo token (audiência master, ou o salão gravado no token).
 */
function criarDespachante(ger) {
  const { master } = ger;
  const r = express.Router();
  const api = criarApiMaster(ger);
  r.use(require('./servidor').protecao(master)); // IP bloqueado e senhas erradas demais

  r.get('/saude', (_req, res) => { master.prepare('SELECT 1').get(); res.json({ ok: true }); });
  r.get('/publico', (_req, res) => {
    const c = lerConfigMaster(master);
    res.json({ multi: true, plataforma: c.plataforma_nome, salao_nome: null, suporte_contato: c.suporte_contato });
  });

  r.post('/auth/login', (req, res, next) => {
    const email = String(req.body?.email ?? '').trim();
    const m = master.prepare('SELECT * FROM master_usuarios WHERE email = ?').get(email);
    if (m) {
      if (!verificarSenha(req.body?.senha ?? '', m.senha_hash)) throw new ErroNegocio('E-mail ou senha incorretos.', 401);
      if (!m.ativo) throw new ErroNegocio('Usuário desativado.', 401);
      master.prepare('UPDATE master_usuarios SET ultimo_acesso = ? WHERE id = ?').run(new Date().toISOString(), m.id);
      return res.json({ token: emitirToken(m, {}, 'master'), usuario: { id: m.id, nome: m.nome, email: m.email, perfil: 'master', papel: m.papel } });
    }
    const t = ger.porEmail(email);
    if (!t) throw new ErroNegocio('E-mail ou senha incorretos.', 401);
    if (t.salao.status !== 'ativo') throw new ErroNegocio('O acesso deste salão está suspenso. Fale com o suporte do Ficou Marcado.', 403);
    master.prepare('UPDATE saloes SET ultimo_acesso = ? WHERE id = ?').run(new Date().toISOString(), t.salao.id);
    return t.api(req, res, next);
  });

  r.use('/whatsapp/webhook/:chave', (req, res, next) => {
    const [slug, token] = String(req.params.chave).split('~');
    const t = slug && token ? ger.porSlug(slug) : null;
    if (!t || t.salao.status === 'cancelado') return res.status(404).json({ erro: 'Não encontrado.' });
    req.url = `/whatsapp/webhook/${token}`;
    return t.api(req, res, next);
  });

  r.use((req, res, next) => {
    const dados = lerTokenBruto(tokenDaRequisicao(req));
    if (dados?.aud === 'master') return api(req, res, next);
    if (dados?.aud === 'salao' && dados.t) {
      const t = ger.porSlug(dados.t);
      if (!t) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
      // Salão suspenso: só o suporte (acesso aberto pelo master) continua entrando.
      if (t.salao.status !== 'ativo' && !dados.sup) return next(new ErroNegocio('O acesso deste salão está suspenso. Fale com o suporte do Ficou Marcado.', 401));
      return t.api(req, res, next);
    }
    return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
  });
  return r;
}

/** Rotas do painel master (token de audiência 'master'). */
function criarApiMaster(ger) {
  const { master } = ger;
  const r = express.Router();
  r.use((req, _res, next) => {
    const dados = lerTokenBruto(tokenDaRequisicao(req));
    const u = dados?.aud === 'master' && master.prepare('SELECT id, nome, email, ativo, papel FROM master_usuarios WHERE id = ?').get(dados.sub);
    if (!u || !u.ativo) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    req.master = u;
    next();
  });

  r.get('/auth/eu', (req, res) => res.json({ ...req.master, perfil: 'master', plataforma: lerConfigMaster(master).plataforma_nome }));
  /** Só o master (o administrador da plataforma vê tudo, menos a Configuração). */
  const soMaster = (req, _res, next) => (req.master.papel === 'master' ? next() : next(new ErroNegocio('Só o master pode fazer isto.', 403)));
  r.use(require('./financeiro')(master));
  r.use(planos(master, soMaster));
  r.use(require('./atualizar')(master, soMaster));
  r.use(require('./servidor')(ger, soMaster));
  r.use(['/master/configuracoes', '/master/usuarios', '/master/auditoria'], soMaster);
  r.post('/auth/senha', (req, res) => {
    const u = master.prepare('SELECT * FROM master_usuarios WHERE id = ?').get(req.master.id);
    if (!verificarSenha(req.body?.atual ?? '', u.senha_hash)) throw new ErroNegocio('Senha atual incorreta.');
    const nova = String(req.body?.nova ?? '');
    if (nova.length < 10) throw new ErroNegocio('A nova senha do master deve ter pelo menos 10 caracteres.');
    master.prepare('UPDATE master_usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(nova), u.id);
    res.json({ ok: true });
  });

  /** Números de um salão (abre o banco dele). */
  function numeros(t) {
    const { db } = t;
    const hoje = local().data;
    const mes = `${hoje.slice(0, 7)}-01`;
    const q = (sql, ...p) => db.prepare(sql).get(...p);
    const cfg = lerConfig(db);
    return {
      profissionais: q('SELECT COUNT(*) AS n FROM profissionais WHERE ativo = 1').n,
      clientes: q('SELECT COUNT(*) AS n FROM clientes WHERE ativo = 1').n,
      usuarios: q('SELECT COUNT(*) AS n FROM usuarios WHERE ativo = 1').n,
      agendamentos_hoje: q("SELECT COUNT(*) AS n FROM agendamentos WHERE data = ? AND status NOT IN ('cancelado','faltou')", hoje).n,
      atendimentos_mes: q("SELECT COUNT(*) AS n FROM agendamentos WHERE status = 'concluido' AND data BETWEEN ? AND ?", mes, hoje).n,
      faturado_mes: q("SELECT COALESCE(SUM(total_centavos), 0) AS v FROM agendamentos WHERE status = 'concluido' AND data BETWEEN ? AND ?", mes, hoje).v,
      whatsapp_mes: q("SELECT COUNT(*) AS n FROM agendamentos WHERE origem = 'whatsapp' AND data BETWEEN ? AND ?", mes, hoje).n,
      ultimo_acesso: q('SELECT MAX(ultimo_acesso) AS u FROM usuarios').u,
      whatsapp_estado: whatsapp.memoria(db).estado ?? null,
      modulos: { fidelidade: cfg.modulo_fidelidade === '1', assinatura: cfg.modulo_assinatura === '1' },
    };
  }

  r.get('/master/painel', (_req, res) => {
    cobranca.gerarFaturas(master);
    cobranca.aplicarSuspensoes(master);
    const saloes = master.prepare("SELECT * FROM saloes ORDER BY status = 'cancelado', status = 'suspenso', nome").all().map((s) => {
      const financeiro = cobranca.situacao(master, s.id);
      if (s.status === 'cancelado') return { ...s, numeros: null, financeiro };
      try { return { ...s, numeros: numeros(ger.obter(s.id)), financeiro }; } catch (err) { return { ...s, numeros: null, financeiro, erro: err.message }; }
    });
    const ativos = saloes.filter((s) => s.status === 'ativo');
    const soma = (k) => ativos.reduce((t, s) => t + (s.numeros?.[k] ?? 0), 0);
    res.json({
      resumo: {
        ativos: ativos.length, suspensos: saloes.filter((s) => s.status === 'suspenso').length, cancelados: saloes.filter((s) => s.status === 'cancelado').length,
        receita_mensal: ativos.reduce((t, s) => t + s.mensalidade_centavos, 0),
        em_atraso: saloes.filter((s) => s.status !== 'cancelado' && !s.financeiro.em_dia).length,
        em_atraso_centavos: saloes.reduce((t, s) => t + (s.status !== 'cancelado' ? s.financeiro.em_atraso_centavos : 0), 0),
        agendamentos_hoje: soma('agendamentos_hoje'), atendimentos_mes: soma('atendimentos_mes'), faturado_mes: soma('faturado_mes'), whatsapp_mes: soma('whatsapp_mes'),
        profissionais: soma('profissionais'), clientes: soma('clientes'),
      },
      saloes,
    });
  });

  function dadosSalao(b, parcial = false) {
    const d = {
      nome: v.texto(b.nome, 'o nome do salão', { max: 80 }),
      responsavel: v.texto(b.responsavel, 'o responsável', { max: 80, obrigatorio: false }),
      email: v.email(b.email),
      telefone: v.texto(b.telefone, 'o telefone', { max: 30, obrigatorio: false }),
      documento: v.texto(b.documento, 'o CPF/CNPJ', { max: 20, obrigatorio: false }),
      cidade: v.texto(b.cidade, 'a cidade', { max: 60, obrigatorio: false }),
      plano: v.texto(b.plano || 'Essencial', 'o plano', { max: 60 }),
      mensalidade_centavos: v.centavos(b.mensalidade_centavos ?? 0, 'a mensalidade'),
      plano_id: null, adicionais: '[]',
      vencimento_dia: v.inteiro(b.vencimento_dia ?? 10, 'o dia de vencimento', { min: 1, max: 28 }),
      observacoes: v.texto(b.observacoes, 'as observações', { max: 500, obrigatorio: false }),
      inicio_cobranca: v.data(b.inicio_cobranca, 'o início da cobrança', { obrigatorio: false }),
    };
    if (b.plano_id !== undefined || b.adicionais !== undefined) {
      const p = planos.resolver(master, b);
      Object.assign(d, { plano_id: p.plano_id, adicionais: p.adicionais, plano: p.plano_nome ?? d.plano });
      // Sem valor combinado, a mensalidade é a soma do plano com os adicionais.
      if (b.mensalidade_centavos === undefined || b.mensalidade_centavos === null || b.mensalidade_centavos === '') d.mensalidade_centavos = p.soma;
    }
    if (!parcial) Object.assign(d, { admin_nome: b.admin_nome, admin_email: b.admin_email, admin_senha: b.admin_senha });
    return d;
  }

  /** Salão de demonstração com equipe, serviços, clientes e agenda prontos (sem mensalidade). */
  r.post('/master/saloes/demo', (req, res) => {
    const existe = master.prepare("SELECT id FROM saloes WHERE slug = 'salao-demo' OR nome = 'Salão Demo'").get();
    if (existe) return res.json({ id: existe.id, ja_existia: true, ...DEMO_ACESSO });
    const id = ger.criar({ nome: 'Salão Demo', responsavel: 'Demonstração', cidade: 'São Paulo/SP', plano: 'Demonstração', mensalidade_centavos: 0,
      observacoes: 'Salão de demonstração: dados fictícios para apresentar o sistema.', admin_nome: 'Administrador Demo', admin_email: DEMO_ACESSO.email, admin_senha: DEMO_ACESSO.senha },
    { usuarioMaster: req.master.id });
    const t = ger.obter(id);
    const contexto = t.db.contexto;
    t.db.contexto = null; // os e-mails de exemplo do seed são trocados abaixo antes de entrar no índice de login
    try { require('../seed').semear(t.db); } finally { t.db.contexto = contexto; }
    // Usuários de exemplo (recepção e profissionais) com e-mails próprios da demonstração.
    for (const u of t.db.prepare("SELECT id, email FROM usuarios WHERE email LIKE '%@salao.com.br'").all()) {
      const email = u.email.replace('@salao.com.br', '.demo@ficoumarcado.com.br');
      t.db.prepare('UPDATE usuarios SET email = ?, senha_hash = ? WHERE id = ?').run(email, hashSenha(DEMO_ACESSO.senha), u.id);
      t.db.contexto.registrarEmail(email);
    }
    res.status(201).json({ id, ja_existia: false, ...DEMO_ACESSO });
  });

  r.post('/master/saloes', (req, res) => {
    const id = ger.criar(dadosSalao(req.body ?? {}), { usuarioMaster: req.master.id });
    res.status(201).json({ id });
  });

  r.get('/master/saloes/:id', (req, res) => {
    const t = ger.obter(req.params.id);
    const s = master.prepare('SELECT * FROM saloes WHERE id = ?').get(t.salao.id);
    cobranca.gerarFaturas(master);
    res.json({
      ...s, numeros: numeros(t), financeiro: cobranca.situacao(master, s.id),
      faturas: master.prepare('SELECT * FROM faturas WHERE salao_id = ? ORDER BY vencimento DESC, id DESC LIMIT 24').all(s.id),
      usuarios: t.db.prepare('SELECT id, nome, email, perfil, ativo, ultimo_acesso FROM usuarios ORDER BY perfil, nome').all(),
      historico: master.prepare(`SELECT a.*, u.nome AS usuario_nome FROM master_auditoria a LEFT JOIN master_usuarios u ON u.id = a.usuario_id
        WHERE a.salao_id = ? ORDER BY a.id DESC LIMIT 30`).all(s.id),
    });
  });

  r.put('/master/saloes/:id', (req, res) => {
    const t = ger.obter(req.params.id);
    const d = dadosSalao(req.body ?? {}, true);
    master.prepare(`UPDATE saloes SET nome = :nome, responsavel = :responsavel, email = :email, telefone = :telefone, documento = :documento, cidade = :cidade,
      plano = :plano, mensalidade_centavos = :mensalidade_centavos, plano_id = :plano_id, adicionais = :adicionais, vencimento_dia = :vencimento_dia, observacoes = :observacoes,
      inicio_cobranca = COALESCE(:inicio_cobranca, inicio_cobranca) WHERE id = :id`).run({ ...d, id: t.salao.id });
    salvarConfig(t.db, 'salao_nome', d.nome);
    t.salao.nome = d.nome;
    auditarMaster(master, req.master.id, 'salao.editar', null, t.salao.id);
    res.json({ ok: true });
  });

  r.post('/master/saloes/:id/status', (req, res) => {
    const t = ger.obter(req.params.id);
    const status = String(req.body?.status ?? '');
    if (!['ativo', 'suspenso', 'cancelado'].includes(status)) throw new ErroNegocio('Situação inválida.');
    const motivo = v.texto(req.body?.motivo, 'o motivo', { max: 200, obrigatorio: status !== 'ativo' });
    master.prepare('UPDATE saloes SET status = ?, motivo_status = ?, suspenso_auto = 0 WHERE id = ?').run(status, status === 'ativo' ? null : motivo, t.salao.id);
    t.salao.status = status;
    auditarMaster(master, req.master.id, `salao.${status}`, { motivo }, t.salao.id);
    res.json({ ok: true });
  });

  /** Suporte: entra no salão como o administrador dele (fica registrado). */
  r.post('/master/saloes/:id/acessar', (req, res) => {
    const t = ger.obter(req.params.id);
    if (t.salao.status === 'cancelado') throw new ErroNegocio('Salão cancelado.');
    const admin = t.db.prepare("SELECT * FROM usuarios WHERE perfil = 'admin' AND ativo = 1 ORDER BY id LIMIT 1").get();
    if (!admin) throw new ErroNegocio('Este salão não tem administrador ativo.');
    auditarMaster(master, req.master.id, 'salao.acessar', { como: admin.email }, t.salao.id);
    res.json({ token: emitirToken(admin, { t: t.salao.slug, sup: { id: req.master.id, nome: req.master.nome } }), salao: t.salao.nome });
  });

  /** Nova senha para um usuário do salão (ex.: o dono esqueceu). */
  r.post('/master/saloes/:id/usuarios/:uid/senha', (req, res) => {
    const t = ger.obter(req.params.id);
    const senha = String(req.body?.senha ?? '');
    if (senha.length < 8) throw new ErroNegocio('A senha deve ter pelo menos 8 caracteres.');
    if (!t.db.prepare('UPDATE usuarios SET senha_hash = ?, ativo = 1 WHERE id = ?').run(hashSenha(senha), Number(req.params.uid)).changes) throw naoEncontrado('Usuário');
    auditarMaster(master, req.master.id, 'salao.senha', { usuario: Number(req.params.uid) }, t.salao.id);
    res.json({ ok: true });
  });

  /** Situação do WhatsApp de todos os salões, numa chamada só à Evolution. */
  r.get('/master/whatsapp', async (_req, res) => {
    const c = lerConfigMaster(master);
    const evo = criarCliente({ url: c.evolution_url, apikey: c.evolution_apikey, instancia: 'x' });
    if (!evo.configurado) return res.json({ configurado: false, instancias: {} });
    try {
      res.json({ configurado: true, instancias: await evo.listarInstancias() });
    } catch (err) {
      res.json({ configurado: true, erro: err.message, instancias: {} });
    }
  });

  // ---------------------------------------------------------------- Mensalidades dos salões
  const FORMAS = ['pix', 'boleto', 'cartao', 'transferencia', 'dinheiro', 'outro'];

  r.get('/master/faturas', (req, res) => {
    cobranca.gerarFaturas(master);
    cobranca.aplicarSuspensoes(master);
    const hoje = local().data;
    const comp = /^\d{4}-\d{2}$/.test(String(req.query.competencia ?? '')) ? req.query.competencia : hoje.slice(0, 7);
    const status = ['pendente', 'paga', 'cancelada', 'atrasada', 'todas'].includes(req.query.status) ? req.query.status : 'pendente';
    const filtros = [];
    const params = [];
    if (status === 'atrasada') { filtros.push("f.status = 'pendente' AND f.vencimento < ?"); params.push(hoje); } else if (status !== 'todas') { filtros.push('f.status = ?'); params.push(status); }
    if (status === 'paga' || status === 'cancelada' || status === 'todas') { filtros.push('(f.competencia = ? OR (f.competencia IS NULL AND substr(f.vencimento, 1, 7) = ?))'); params.push(comp, comp); }
    if (req.query.salao_id) { filtros.push('f.salao_id = ?'); params.push(Number(req.query.salao_id)); }
    const lista = master.prepare(`SELECT f.*, s.nome AS salao_nome, s.status AS salao_status, s.telefone AS salao_telefone, u.nome AS pago_por_nome
      FROM faturas f JOIN saloes s ON s.id = f.salao_id LEFT JOIN master_usuarios u ON u.id = f.pago_por
      ${filtros.length ? `WHERE ${filtros.join(' AND ')}` : ''} ORDER BY f.vencimento ${status === 'paga' ? 'DESC' : ''}, s.nome LIMIT 500`).all(...params)
      .map((f) => ({ ...f, dias_atraso: f.status === 'pendente' && f.vencimento < hoje ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${f.vencimento}T12:00:00Z`)) / 86_400_000) : 0 }));
    const r2 = (sql, ...p) => master.prepare(sql).get(...p).v;
    res.json({
      competencia: comp,
      resumo: {
        previsto: r2("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM faturas WHERE status <> 'cancelada' AND substr(vencimento, 1, 7) = ?", comp),
        recebido: r2("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM faturas WHERE status = 'paga' AND substr(vencimento, 1, 7) = ?", comp),
        a_receber: r2("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM faturas WHERE status = 'pendente' AND substr(vencimento, 1, 7) = ? AND vencimento >= ?", comp, hoje),
        em_atraso: r2("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM faturas WHERE status = 'pendente' AND vencimento < ?", hoje),
        saloes_em_atraso: r2("SELECT COUNT(DISTINCT salao_id) AS v FROM faturas WHERE status = 'pendente' AND vencimento < ?", hoje),
        recebido_hoje: r2("SELECT COALESCE(SUM(valor_centavos), 0) AS v FROM faturas WHERE status = 'paga' AND substr(pago_em, 1, 10) = ?", hoje),
      },
      faturas: lista,
    });
  });

  /** Cobrança avulsa (ex.: implantação, treinamento). */
  r.post('/master/faturas', (req, res) => {
    const b = req.body ?? {};
    const t = ger.obter(b.salao_id);
    const id = Number(master.prepare(`INSERT INTO faturas (salao_id, competencia, descricao, vencimento, valor_centavos, observacao, criado_em) VALUES (?, NULL, ?, ?, ?, ?, ?)`)
      .run(t.salao.id, v.texto(b.descricao, 'a descrição', { max: 120 }), v.data(b.vencimento, 'o vencimento'), v.centavos(b.valor_centavos, 'o valor', { min: 1 }),
        v.texto(b.observacao, 'a observação', { max: 300, obrigatorio: false }), new Date().toISOString()).lastInsertRowid);
    auditarMaster(master, req.master.id, 'fatura.avulsa', { id }, t.salao.id);
    res.status(201).json({ id });
  });

  const fatura = (id) => {
    const f = master.prepare('SELECT * FROM faturas WHERE id = ?').get(Number(id));
    if (!f) throw naoEncontrado('Mensalidade');
    return f;
  };

  r.post('/master/faturas/:id/pagar', (req, res) => {
    const f = fatura(req.params.id);
    if (f.status !== 'pendente') throw new ErroNegocio('Esta cobrança não está em aberto.');
    const forma = req.body?.forma;
    if (!FORMAS.includes(forma)) throw new ErroNegocio('Forma de pagamento inválida.');
    const data = v.data(req.body?.data || local().data, 'a data do pagamento');
    master.prepare("UPDATE faturas SET status = 'paga', forma = ?, pago_em = ?, pago_por = ?, observacao = COALESCE(?, observacao) WHERE id = ?")
      .run(forma, `${data}T12:00:00.000Z`, req.master.id, v.texto(req.body?.observacao, 'a observação', { max: 300, obrigatorio: false }), f.id);
    const reativado = cobranca.reativarSeQuitado(master, f.salao_id);
    auditarMaster(master, req.master.id, 'fatura.paga', { id: f.id, forma }, f.salao_id);
    res.json({ ok: true, reativado });
  });

  r.post('/master/faturas/:id/estornar', (req, res) => {
    const f = fatura(req.params.id);
    if (f.status !== 'paga') throw new ErroNegocio('Esta cobrança não está paga.');
    master.prepare("UPDATE faturas SET status = 'pendente', forma = NULL, pago_em = NULL, pago_por = NULL WHERE id = ?").run(f.id);
    auditarMaster(master, req.master.id, 'fatura.estorno', { id: f.id }, f.salao_id);
    res.json({ ok: true });
  });

  /** Isentar (ex.: cortesia, acordo): a cobrança deixa de existir, com o motivo registrado. */
  r.post('/master/faturas/:id/cancelar', (req, res) => {
    const f = fatura(req.params.id);
    if (f.status !== 'pendente') throw new ErroNegocio('Só cobranças em aberto podem ser isentadas.');
    master.prepare("UPDATE faturas SET status = 'cancelada', observacao = ? WHERE id = ?").run(v.texto(req.body?.motivo, 'o motivo', { max: 300 }), f.id);
    const reativado = cobranca.reativarSeQuitado(master, f.salao_id);
    auditarMaster(master, req.master.id, 'fatura.isentar', { id: f.id }, f.salao_id);
    res.json({ ok: true, reativado });
  });

  r.get('/master/configuracoes', (_req, res) => {
    const c = lerConfigMaster(master);
    res.json({ plataforma_nome: c.plataforma_nome, suporte_contato: c.suporte_contato, evolution_url: c.evolution_url,
      evolution_apikey_definida: Boolean(c.evolution_apikey), publico_url: c.publico_url,
      cobranca_tolerancia_dias: c.cobranca_tolerancia_dias, cobranca_suspender: c.cobranca_suspender, cobranca_aviso_dias: c.cobranca_aviso_dias,
      cobranca_instrucoes: c.cobranca_instrucoes });
  });
  r.put('/master/configuracoes', (req, res) => {
    const b = req.body ?? {};
    const url = v.texto(b.evolution_url, 'o endereço da Evolution API', { max: 300, obrigatorio: false });
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new ErroNegocio('Endereço da Evolution API inválido (use http:// ou https://).');
    const publico = v.texto(b.publico_url, 'o endereço público', { max: 300, obrigatorio: false });
    if (publico && !/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(publico)) throw new ErroNegocio('Endereço público inválido.');
    salvarConfigMaster(master, 'plataforma_nome', v.texto(b.plataforma_nome || 'Ficou Marcado', 'o nome da plataforma', { max: 60 }));
    salvarConfigMaster(master, 'suporte_contato', v.texto(b.suporte_contato, 'o contato do suporte', { max: 120, obrigatorio: false }) ?? '');
    salvarConfigMaster(master, 'evolution_url', (url ?? '').replace(/\/+$/, ''));
    salvarConfigMaster(master, 'publico_url', (publico ?? '').replace(/\/+$/, ''));
    if (b.evolution_apikey) salvarConfigMaster(master, 'evolution_apikey', String(b.evolution_apikey).trim());
    if (b.cobranca_tolerancia_dias !== undefined) salvarConfigMaster(master, 'cobranca_tolerancia_dias', v.inteiro(b.cobranca_tolerancia_dias, 'a tolerância', { min: 0, max: 90 }));
    if (b.cobranca_aviso_dias !== undefined) salvarConfigMaster(master, 'cobranca_aviso_dias', v.inteiro(b.cobranca_aviso_dias, 'os dias de aviso', { min: 0, max: 30 }));
    if (b.cobranca_suspender !== undefined) salvarConfigMaster(master, 'cobranca_suspender', v.booleano(b.cobranca_suspender));
    if (b.cobranca_instrucoes !== undefined) salvarConfigMaster(master, 'cobranca_instrucoes', v.texto(b.cobranca_instrucoes, 'as instruções de pagamento', { max: 500, obrigatorio: false }) ?? '');
    auditarMaster(master, req.master.id, 'configuracoes.salvar', { evolution_url: url });
    res.json({ ok: true });
  });

  r.get('/master/usuarios', (_req, res) => res.json(master.prepare('SELECT id, nome, email, ativo, papel, ultimo_acesso FROM master_usuarios ORDER BY ativo DESC, nome').all()));
  const papelDe = (p) => (p === 'administrador' ? 'administrador' : 'master');
  r.post('/master/usuarios', (req, res) => {
    const nome = v.texto(req.body?.nome, 'o nome', { max: 80 });
    const email = v.email(req.body?.email, { obrigatorio: true });
    const senha = String(req.body?.senha ?? '');
    if (senha.length < 10) throw new ErroNegocio('A senha do master deve ter pelo menos 10 caracteres.');
    if (master.prepare('SELECT 1 FROM acessos WHERE email = ?').get(email)) throw new ErroNegocio('Este e-mail já é usado num salão.', 409);
    const id = Number(master.prepare('INSERT INTO master_usuarios (nome, email, senha_hash, papel, criado_em) VALUES (?, ?, ?, ?, ?)').run(nome, email, hashSenha(senha), papelDe(req.body?.papel), new Date().toISOString()).lastInsertRowid);
    auditarMaster(master, req.master.id, 'master.usuario', { id });
    res.status(201).json({ id });
  });
  r.put('/master/usuarios/:id', (req, res) => {
    const id = Number(req.params.id);
    const ativo = v.booleano(req.body?.ativo ?? 1);
    if (id === req.master.id && !ativo) throw new ErroNegocio('Você não pode desativar a si mesmo.');
    const papel = req.body?.papel === undefined ? master.prepare('SELECT papel FROM master_usuarios WHERE id = ?').get(id)?.papel : papelDe(req.body.papel);
    if (id === req.master.id && papel !== 'master') throw new ErroNegocio('Você não pode tirar o seu próprio acesso de master.');
    master.prepare('UPDATE master_usuarios SET nome = ?, ativo = ?, papel = ? WHERE id = ?').run(v.texto(req.body?.nome, 'o nome', { max: 80 }), ativo, papel, id);
    if (req.body?.senha) {
      if (String(req.body.senha).length < 10) throw new ErroNegocio('A senha do master deve ter pelo menos 10 caracteres.');
      master.prepare('UPDATE master_usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(req.body.senha), id);
    }
    res.json({ ok: true });
  });

  r.get('/master/auditoria', (_req, res) => res.json(master.prepare(`SELECT a.*, u.nome AS usuario_nome, s.nome AS salao_nome FROM master_auditoria a
    LEFT JOIN master_usuarios u ON u.id = a.usuario_id LEFT JOIN saloes s ON s.id = a.salao_id ORDER BY a.id DESC LIMIT 200`).all()));

  r.use((_req, _res, next) => next(new ErroNegocio('Rota não encontrada.', 404)));
  return r;
}

module.exports = { criarDespachante };
