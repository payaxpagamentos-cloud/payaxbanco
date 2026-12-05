'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { Router } = express;
const config = require('../config');
const atualizador = require('../lib/atualizador');
const { agora, lerConfig } = require('../db');
const { permitir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { hashSenha, verificarSenha } = require('../lib/senha');
const { resumo } = require('../lib/painel');
const v = require('../lib/validacao');

const admin = permitir('admin');
const CONFIGS = ['nome_agencia', 'pix_chave', 'pix_recebedor', 'pix_cidade', 'recarga_minima_centavos', 'instrucoes_recarga'];

/** Área da agência (/agencia): carteira de clientes, pendências de aprovação, acessos e configurações. */
module.exports = (db) => {
  const r = Router();

  r.get('/resumo', (_req, res) => {
    const clientes = db.prepare('SELECT * FROM clientes ORDER BY ativo DESC, nome').all().map((c) => {
      const p = resumo(db, c, null, null);
      return {
        id: c.id, nome: c.nome, slug: c.slug, ativo: c.ativo,
        gasto_30d_centavos: p.indicadores.gasto_centavos, conversoes_30d: p.indicadores.conversoes, roas_30d: p.indicadores.roas,
        carteira_centavos: p.saldos.carteira_centavos, campanhas_centavos: p.saldos.campanhas_centavos,
        campanhas_ativas: p.campanhas.filter((x) => x.status === 'ativa').length,
        alertas: p.alertas, recargas_pendentes: p.saldos.recargas_pendentes, alocacoes_pendentes: p.saldos.alocacoes_pendentes, dados_ate: p.dados_ate,
      };
    });
    res.json({ clientes });
  });

  /** Tudo que espera a decisão da admin. */
  r.get('/pendencias', (_req, res) => {
    res.json({
      recargas: db.prepare(`SELECT r.*, c.nome AS cliente_nome, u.nome AS solicitada_por_nome FROM recargas r JOIN clientes c ON c.id = r.cliente_id
        LEFT JOIN usuarios u ON u.id = r.solicitada_por WHERE r.status = 'pendente' ORDER BY r.id`).all(),
      alocacoes: db.prepare(`SELECT a.*, c.nome AS cliente_nome, cp.nome AS campanha_nome, cp.plataforma, u.nome AS solicitada_por_nome FROM alocacoes a
        JOIN clientes c ON c.id = a.cliente_id JOIN campanhas cp ON cp.id = a.campanha_id LEFT JOIN usuarios u ON u.id = a.solicitada_por
        WHERE a.status = 'pendente' ORDER BY a.id`).all(),
    });
  });

  r.use('/sala', require('./sala')(db));
  r.use('/identidade', require('./identidade')(db));

  // ---------- Clientes ----------
  const dadosCliente = (b, atual = {}) => ({
    nome: b.nome !== undefined ? v.texto(b.nome, 'o nome', 120) : atual.nome,
    slug: b.slug !== undefined ? v.slug(b.slug) : atual.slug ?? (b.nome ? v.slug(b.nome) : undefined),
    documento: b.documento !== undefined ? v.opcional(b.documento, 'o documento', 30) : atual.documento ?? null,
    email: b.email !== undefined ? (b.email ? v.email(b.email) : null) : atual.email ?? null,
    telefone: b.telefone !== undefined ? v.opcional(b.telefone, 'o telefone', 30) : atual.telefone ?? null,
    alerta_dias: b.alerta_dias !== undefined ? v.inteiro(b.alerta_dias, 'o aviso de saldo', { max: 60 }) : atual.alerta_dias ?? 3,
    ativo: b.ativo !== undefined ? (b.ativo ? 1 : 0) : atual.ativo ?? 1,
  });

  r.get('/clientes', (_req, res) => res.json({ clientes: db.prepare('SELECT * FROM clientes ORDER BY nome').all() }));

  r.post('/clientes', (req, res) => {
    const d = dadosCliente(req.body ?? {});
    if (!d.nome) throw new ErroNegocio('Informe o nome.', 422);
    const info = db.prepare('INSERT INTO clientes (nome, slug, documento, email, telefone, alerta_dias, ativo, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(d.nome, d.slug, d.documento, d.email, d.telefone, d.alerta_dias, d.ativo, agora());
    registrar(db, req, 'cliente_criado', d, Number(info.lastInsertRowid));
    res.status(201).json({ cliente: db.prepare('SELECT * FROM clientes WHERE id = ?').get(info.lastInsertRowid) });
  });

  r.patch('/clientes/:id', (req, res) => {
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.params.id));
    if (!c) throw naoEncontrado('Cliente');
    const d = dadosCliente(req.body ?? {}, c);
    db.prepare('UPDATE clientes SET nome = ?, slug = ?, documento = ?, email = ?, telefone = ?, alerta_dias = ?, ativo = ? WHERE id = ?')
      .run(d.nome, d.slug, d.documento, d.email, d.telefone, d.alerta_dias, d.ativo, c.id);
    registrar(db, req, 'cliente_alterado', d, c.id);
    res.json({ cliente: db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id) });
  });

  // ---------- Usuários ----------
  const publico = 'u.id, u.nome, u.email, u.perfil, u.cliente_id, u.ativo, u.ultimo_acesso, u.criado_em, c.nome AS cliente_nome';
  r.get('/usuarios', (_req, res) => {
    res.json({ usuarios: db.prepare(`SELECT ${publico} FROM usuarios u LEFT JOIN clientes c ON c.id = u.cliente_id ORDER BY u.perfil, c.nome, u.nome`).all() });
  });

  r.post('/usuarios', (req, res) => {
    const b = req.body ?? {};
    const perfil = v.opcao(b.perfil ?? 'cliente', 'o perfil', ['admin', 'equipe', 'cliente']);
    if (perfil !== 'cliente' && req.usuario.perfil !== 'admin') throw new ErroNegocio('Só a administração cria acessos da agência.', 403);
    const clienteId = perfil === 'cliente' ? v.inteiro(b.cliente_id, 'o cliente', { min: 1 }) : null;
    if (clienteId && !db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(clienteId)) throw naoEncontrado('Cliente');
    const info = db.prepare('INSERT INTO usuarios (nome, email, senha_hash, perfil, cliente_id, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v.texto(b.nome, 'o nome', 120), v.email(b.email), hashSenha(v.senha(b.senha)), perfil, clienteId, agora());
    registrar(db, req, 'usuario_criado', { usuario_id: Number(info.lastInsertRowid), perfil }, clienteId);
    res.status(201).json({ usuario: db.prepare(`SELECT ${publico} FROM usuarios u LEFT JOIN clientes c ON c.id = u.cliente_id WHERE u.id = ?`).get(info.lastInsertRowid) });
  });

  r.patch('/usuarios/:id', (req, res) => {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(Number(req.params.id));
    if (!u) throw naoEncontrado('Usuário');
    if (u.perfil !== 'cliente' && req.usuario.perfil !== 'admin') throw new ErroNegocio('Só a administração altera acessos da agência.', 403);
    const b = req.body ?? {};
    const ativo = b.ativo !== undefined ? (b.ativo ? 1 : 0) : u.ativo;
    if (u.perfil === 'admin' && !ativo && db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE perfil = 'admin' AND ativo = 1").get().n <= 1) {
      throw new ErroNegocio('Precisa sobrar ao menos uma administração ativa.', 422);
    }
    db.prepare('UPDATE usuarios SET nome = ?, ativo = ?, senha_hash = ? WHERE id = ?')
      .run(b.nome !== undefined ? v.texto(b.nome, 'o nome', 120) : u.nome, ativo, b.senha ? hashSenha(v.senha(b.senha)) : u.senha_hash, u.id);
    registrar(db, req, 'usuario_alterado', { usuario_id: u.id, ativo, senha: Boolean(b.senha) }, u.cliente_id);
    res.json({ usuario: db.prepare(`SELECT ${publico} FROM usuarios u LEFT JOIN clientes c ON c.id = u.cliente_id WHERE u.id = ?`).get(u.id) });
  });

  // ---------- Configurações e auditoria (admin) ----------
  r.get('/configuracoes', admin, (_req, res) => res.json({ configuracoes: lerConfig(db) }));

  r.put('/configuracoes', admin, (req, res) => {
    const b = req.body ?? {};
    const salvar = db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor');
    for (const k of CONFIGS) {
      if (b[k] === undefined) continue;
      const valor = k === 'recarga_minima_centavos' ? String(v.inteiro(b[k], 'a recarga mínima')) : String(b[k] ?? '').trim().slice(0, 300);
      salvar.run(k, valor);
    }
    registrar(db, req, 'configuracoes_alteradas', Object.keys(b).filter((k) => CONFIGS.includes(k)));
    res.json({ configuracoes: lerConfig(db) });
  });

  // ---------- Atualizar o sistema pelo portal (também pelo celular) — só a administração ----------
  // Confere a senha de quem está atualizando (cabeçalho x-confirmacao, ou no corpo quando é JSON).
  const conferirSenha = (req) => {
    const senha = String(req.get('x-confirmacao') ?? (Buffer.isBuffer(req.body) ? '' : req.body?.senha) ?? '');
    const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
    // 403 (e não 401): senha de confirmação errada não pode derrubar a sessão.
    if (!u || !verificarSenha(senha, u.senha_hash)) throw new ErroNegocio('Senha incorreta. Confirme a sua senha para continuar.', 403);
  };
  // Cópia do banco antes de atualizar (a versão nova pode mudar tabelas): fica uma só, em data/atualizacoes/banco-antes.db.
  const copiarBancoAntes = () => {
    try {
      const arq = config.dbFile;
      if (!arq || arq === ':memory:' || fs.statSync(arq).size > 1024 ** 3) return;
      const destino = path.join(path.dirname(arq), 'atualizacoes', 'banco-antes.db');
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.rmSync(destino, { force: true });
      db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    } catch (err) {
      console.warn('[Agência] Não consegui copiar o banco antes da atualização:', err.message);
    }
  };
  // O PM2 (ou o Docker) sobe o portal de novo, já com o código novo.
  const reiniciarEmBreve = () => { if (process.env.NODE_ENV !== 'test') setTimeout(() => process.exit(0), 1200); };
  const historicoSistema = () => db.prepare(`SELECT a.acao, a.detalhes, a.criado_em, u.nome AS usuario
    FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    WHERE a.acao IN ('sistema_atualizado', 'sistema_revertido') ORDER BY a.id DESC LIMIT 10`).all()
    .map((h) => ({ acao: h.acao, usuario: h.usuario, criado_em: h.criado_em, detalhes: h.detalhes ? JSON.parse(h.detalhes) : {} }));

  r.get('/sistema', admin, (_req, res) => {
    let robos = null;
    try { robos = fs.readFileSync(path.join(path.dirname(config.expedienteCmd), 'VERSAO.txt'), 'utf8').trim(); } catch { /* robôs não instalados */ }
    res.json({ ...atualizador.estado(), robos, historico: historicoSistema() });
  });
  r.post('/sistema/atualizar', admin, express.raw({ type: () => true, limit: '60mb' }), (req, res) => {
    conferirSenha(req);
    copiarBancoAntes();
    const out = atualizador.aplicar(req.body);
    registrar(db, req, 'sistema_atualizado', { de: out.anterior, para: out.versao, tipo: out.tipo });
    res.json({ ok: true, tipo: out.tipo, versao: out.versao, anterior: out.anterior });
    if (out.tipo === 'portal') reiniciarEmBreve(); // robôs: não precisa reiniciar o portal
  });
  r.post('/sistema/reverter', admin, (req, res) => {
    conferirSenha(req);
    const out = atualizador.reverter();
    registrar(db, req, 'sistema_revertido', { de: out.de, para: out.versao });
    res.json({ ok: true, versao: out.versao });
    reiniciarEmBreve();
  });

  r.get('/auditoria', admin, (_req, res) => {
    res.json({ registros: db.prepare(`SELECT a.*, u.nome AS usuario_nome, c.nome AS cliente_nome FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
      LEFT JOIN clientes c ON c.id = a.cliente_id ORDER BY a.id DESC LIMIT 300`).all() });
  });

  return r;
};
