'use strict';

const path = require('node:path');
const config = require('../config');
const { abrir, salvarConfig, transacao } = require('../db');
const { criarApi } = require('../api');
const { hashSenha } = require('../lib/senha');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { lerConfigMaster } = require('./db');

/** 'Studio Glamour & Cia' -> 'studio-glamour-cia' */
const slugDe = (nome) => String(nome).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'salao';

/**
 * Gerenciador dos salões (multi-clientes): cada salão tem o próprio banco SQLite e a própria API,
 * abertos sob demanda e mantidos em memória. Os dados de um salão nunca passam pelo banco de outro.
 * opcoes.arquivo(salao) define onde fica o banco (padrão: <SALAO_SALOES_DIR>/<id>.db; nos testes, ':memory:').
 */
function criarGerenciador(master, { arquivo = (s) => path.join(config.saloesDir, `${s.id}.db`) } = {}) {
  const abertos = new Map();

  /** Ganchos que ligam o banco do salão ao master (e-mails únicos, Evolution central, nome). */
  function contexto(salao) {
    return {
      salao,
      evolution: () => { const c = lerConfigMaster(master); return { url: c.evolution_url, apikey: c.evolution_apikey, instancia: `fm-${salao.slug}` }; },
      publicoUrl: () => lerConfigMaster(master).publico_url,
      definirPublico: (url) => master.prepare("UPDATE master_config SET valor = ? WHERE chave = 'publico_url' AND valor = ''").run(url),
      /** Antes de gravar um usuário: o e-mail não pode estar em outro salão nem no master. */
      verificarEmail(email) {
        const outro = master.prepare('SELECT salao_id FROM acessos WHERE email = ?').get(email);
        if ((outro && outro.salao_id !== salao.id) || master.prepare('SELECT 1 FROM master_usuarios WHERE email = ?').get(email)) {
          throw new ErroNegocio('Este e-mail já é usado em outra conta do Ficou Marcado. Use outro e-mail.', 409);
        }
      },
      /** Depois de gravar: atualiza o índice usado no login. */
      registrarEmail(email, antigo = null) {
        if (antigo && antigo.toLowerCase() !== email.toLowerCase()) master.prepare('DELETE FROM acessos WHERE email = ? AND salao_id = ?').run(antigo, salao.id);
        master.prepare('INSERT INTO acessos (email, salao_id) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET salao_id = excluded.salao_id').run(email, salao.id);
      },
      /** Aviso de mensalidade (vencendo ou em atraso) para o administrador do salão. */
      cobranca: () => require('./cobranca').avisoParaSalao(master, salao.id),
      renomear(nome) {
        master.prepare('UPDATE saloes SET nome = ? WHERE id = ?').run(nome, salao.id);
        salao.nome = nome;
      },
    };
  }

  function abrirSalao(s) {
    if (abertos.has(s.id)) {
      Object.assign(abertos.get(s.id).salao, s);
      return abertos.get(s.id);
    }
    const db = abrir(arquivo(s), { criarAdmin: false });
    const salao = { ...s };
    db.contexto = contexto(salao);
    const entrada = { salao, db, api: criarApi(db) };
    abertos.set(s.id, entrada);
    return entrada;
  }

  const obter = (id) => {
    const s = master.prepare('SELECT * FROM saloes WHERE id = ?').get(Number(id));
    if (!s) throw naoEncontrado('Salão');
    return abrirSalao(s);
  };
  const porSlug = (slug) => {
    const s = master.prepare('SELECT * FROM saloes WHERE slug = ?').get(String(slug));
    return s ? abrirSalao(s) : null;
  };
  const porEmail = (email) => {
    const a = master.prepare('SELECT salao_id FROM acessos WHERE email = ?').get(String(email).trim());
    return a ? obter(a.salao_id) : null;
  };

  /** Cria o salão, o banco dele e o administrador do salão. */
  function criar(dados, { usuarioMaster = null } = {}) {
    const email = String(dados.admin_email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErroNegocio('Informe um e-mail válido para o administrador do salão.');
    if (String(dados.admin_senha ?? '').length < 8) throw new ErroNegocio('A senha do administrador deve ter pelo menos 8 caracteres.');
    if (master.prepare('SELECT 1 FROM acessos WHERE email = ?').get(email) || master.prepare('SELECT 1 FROM master_usuarios WHERE email = ?').get(email)) {
      throw new ErroNegocio('Este e-mail já é usado em outra conta do Ficou Marcado.', 409);
    }
    let slug = slugDe(dados.nome);
    for (let i = 2; master.prepare('SELECT 1 FROM saloes WHERE slug = ?').get(slug); i++) slug = `${slugDe(dados.nome)}-${i}`;
    const agora = new Date().toISOString();
    const id = Number(master.prepare(`INSERT INTO saloes (nome, slug, responsavel, email, telefone, documento, cidade, plano, mensalidade_centavos, vencimento_dia, observacoes,
      inicio_cobranca, plano_id, adicionais, criado_em) VALUES (:nome, :slug, :responsavel, :email, :telefone, :documento, :cidade, :plano, :mensalidade_centavos, :vencimento_dia, :observacoes,
      :inicio_cobranca, :plano_id, :adicionais, :criado_em)`).run({
      inicio_cobranca: dados.inicio_cobranca || require('../lib/datas').local().data,
      nome: dados.nome, slug, responsavel: dados.responsavel ?? null, email: dados.email ?? email, telefone: dados.telefone ?? null, documento: dados.documento ?? null,
      cidade: dados.cidade ?? null, plano: dados.plano || 'Essencial', mensalidade_centavos: dados.mensalidade_centavos ?? 0, vencimento_dia: dados.vencimento_dia ?? 10,
      observacoes: dados.observacoes ?? null, plano_id: dados.plano_id ?? null, adicionais: dados.adicionais ?? '[]', criado_em: agora,
    }).lastInsertRowid);
    const { db } = obter(id);
    transacao(db, () => {
      salvarConfig(db, 'salao_nome', dados.nome);
      db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, 'admin', ?)")
        .run(dados.admin_nome || dados.responsavel || 'Administrador', email, hashSenha(dados.admin_senha), agora);
    });
    db.contexto.registrarEmail(email);
    if (usuarioMaster) require('./db').auditarMaster(master, usuarioMaster, 'salao.criar', { nome: dados.nome }, id);
    require('./cobranca').gerarFaturas(master);
    return id;
  }

  const ativos = () => master.prepare("SELECT * FROM saloes WHERE status = 'ativo' ORDER BY id").all().map(abrirSalao);

  return { master, obter, porSlug, porEmail, criar, ativos, abertos, slugDe };
}

module.exports = { criarGerenciador, slugDe };
