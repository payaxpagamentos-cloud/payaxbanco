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
      return res.json({ token: emitirToken(m, {}, 'master'), usuario: { id: m.id, nome: m.nome, email: m.email, perfil: 'master' } });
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
    const u = dados?.aud === 'master' && master.prepare('SELECT id, nome, email, ativo FROM master_usuarios WHERE id = ?').get(dados.sub);
    if (!u || !u.ativo) return next(new ErroNegocio('Sessão inválida ou expirada.', 401));
    req.master = u;
    next();
  });

  r.get('/auth/eu', (req, res) => res.json({ ...req.master, perfil: 'master', plataforma: lerConfigMaster(master).plataforma_nome }));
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
    const saloes = master.prepare("SELECT * FROM saloes ORDER BY status = 'cancelado', status = 'suspenso', nome").all().map((s) => {
      if (s.status === 'cancelado') return { ...s, numeros: null };
      try { return { ...s, numeros: numeros(ger.obter(s.id)) }; } catch (err) { return { ...s, numeros: null, erro: err.message }; }
    });
    const ativos = saloes.filter((s) => s.status === 'ativo');
    const soma = (k) => ativos.reduce((t, s) => t + (s.numeros?.[k] ?? 0), 0);
    res.json({
      resumo: {
        ativos: ativos.length, suspensos: saloes.filter((s) => s.status === 'suspenso').length, cancelados: saloes.filter((s) => s.status === 'cancelado').length,
        receita_mensal: ativos.reduce((t, s) => t + s.mensalidade_centavos, 0),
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
      plano: v.texto(b.plano || 'Essencial', 'o plano', { max: 40 }),
      mensalidade_centavos: v.centavos(b.mensalidade_centavos ?? 0, 'a mensalidade'),
      vencimento_dia: v.inteiro(b.vencimento_dia ?? 10, 'o dia de vencimento', { min: 1, max: 28 }),
      observacoes: v.texto(b.observacoes, 'as observações', { max: 500, obrigatorio: false }),
    };
    if (!parcial) Object.assign(d, { admin_nome: b.admin_nome, admin_email: b.admin_email, admin_senha: b.admin_senha });
    return d;
  }

  r.post('/master/saloes', (req, res) => {
    const id = ger.criar(dadosSalao(req.body ?? {}), { usuarioMaster: req.master.id });
    res.status(201).json({ id });
  });

  r.get('/master/saloes/:id', (req, res) => {
    const t = ger.obter(req.params.id);
    const s = master.prepare('SELECT * FROM saloes WHERE id = ?').get(t.salao.id);
    res.json({
      ...s, numeros: numeros(t),
      usuarios: t.db.prepare('SELECT id, nome, email, perfil, ativo, ultimo_acesso FROM usuarios ORDER BY perfil, nome').all(),
      historico: master.prepare(`SELECT a.*, u.nome AS usuario_nome FROM master_auditoria a LEFT JOIN master_usuarios u ON u.id = a.usuario_id
        WHERE a.salao_id = ? ORDER BY a.id DESC LIMIT 30`).all(s.id),
    });
  });

  r.put('/master/saloes/:id', (req, res) => {
    const t = ger.obter(req.params.id);
    const d = dadosSalao(req.body ?? {}, true);
    master.prepare(`UPDATE saloes SET nome = :nome, responsavel = :responsavel, email = :email, telefone = :telefone, documento = :documento, cidade = :cidade,
      plano = :plano, mensalidade_centavos = :mensalidade_centavos, vencimento_dia = :vencimento_dia, observacoes = :observacoes WHERE id = :id`).run({ ...d, id: t.salao.id });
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
    master.prepare('UPDATE saloes SET status = ?, motivo_status = ? WHERE id = ?').run(status, status === 'ativo' ? null : motivo, t.salao.id);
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

  r.get('/master/configuracoes', (_req, res) => {
    const c = lerConfigMaster(master);
    res.json({ plataforma_nome: c.plataforma_nome, suporte_contato: c.suporte_contato, evolution_url: c.evolution_url,
      evolution_apikey_definida: Boolean(c.evolution_apikey), publico_url: c.publico_url });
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
    auditarMaster(master, req.master.id, 'configuracoes.salvar', { evolution_url: url });
    res.json({ ok: true });
  });

  r.get('/master/usuarios', (_req, res) => res.json(master.prepare('SELECT id, nome, email, ativo, ultimo_acesso FROM master_usuarios ORDER BY ativo DESC, nome').all()));
  r.post('/master/usuarios', (req, res) => {
    const nome = v.texto(req.body?.nome, 'o nome', { max: 80 });
    const email = v.email(req.body?.email, { obrigatorio: true });
    const senha = String(req.body?.senha ?? '');
    if (senha.length < 10) throw new ErroNegocio('A senha do master deve ter pelo menos 10 caracteres.');
    if (master.prepare('SELECT 1 FROM acessos WHERE email = ?').get(email)) throw new ErroNegocio('Este e-mail já é usado num salão.', 409);
    const id = Number(master.prepare('INSERT INTO master_usuarios (nome, email, senha_hash, criado_em) VALUES (?, ?, ?, ?)').run(nome, email, hashSenha(senha), new Date().toISOString()).lastInsertRowid);
    auditarMaster(master, req.master.id, 'master.usuario', { id });
    res.status(201).json({ id });
  });
  r.put('/master/usuarios/:id', (req, res) => {
    const id = Number(req.params.id);
    const ativo = v.booleano(req.body?.ativo ?? 1);
    if (id === req.master.id && !ativo) throw new ErroNegocio('Você não pode desativar a si mesmo.');
    master.prepare('UPDATE master_usuarios SET nome = ?, ativo = ? WHERE id = ?').run(v.texto(req.body?.nome, 'o nome', { max: 80 }), ativo, id);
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
