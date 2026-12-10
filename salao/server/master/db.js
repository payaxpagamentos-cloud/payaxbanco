'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');
const { hashSenha } = require('../lib/senha');

// Banco do painel master: salões (clientes da plataforma), usuários master, índice de e-mails para o login e configurações.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS master_usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  ativo INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saloes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  responsavel TEXT,
  email TEXT,
  telefone TEXT,
  documento TEXT,
  cidade TEXT,
  plano TEXT NOT NULL DEFAULT 'Essencial',
  mensalidade_centavos INTEGER NOT NULL DEFAULT 0 CHECK (mensalidade_centavos >= 0),
  vencimento_dia INTEGER NOT NULL DEFAULT 10 CHECK (vencimento_dia BETWEEN 1 AND 28),
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','suspenso','cancelado')),
  motivo_status TEXT,
  observacoes TEXT,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL
);

-- Cada e-mail de usuário de salão é único na plataforma: o login descobre o salão pelo e-mail.
CREATE TABLE IF NOT EXISTS acessos (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  salao_id INTEGER NOT NULL REFERENCES saloes(id)
);

CREATE TABLE IF NOT EXISTS master_config (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

-- Mensalidades (e cobranças avulsas) dos salões. O pagamento é só registrado (sem integração bancária).
CREATE TABLE IF NOT EXISTS faturas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  salao_id INTEGER NOT NULL REFERENCES saloes(id),
  competencia TEXT,
  descricao TEXT NOT NULL,
  vencimento TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos >= 0),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','paga','cancelada')),
  forma TEXT,
  pago_em TEXT,
  pago_por INTEGER REFERENCES master_usuarios(id),
  observacao TEXT,
  criado_em TEXT NOT NULL,
  UNIQUE (salao_id, competencia)
);
CREATE INDEX IF NOT EXISTS ix_faturas_status ON faturas(status, vencimento);

-- Financeiro da plataforma: receitas e despesas lançadas à mão (as mensalidades vêm das faturas).
CREATE TABLE IF NOT EXISTS lancamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL CHECK (tipo IN ('receita','despesa')),
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'Outros',
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  data TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','pago')),
  forma TEXT,
  pago_em TEXT,
  salao_id INTEGER REFERENCES saloes(id),
  observacao TEXT,
  criado_por INTEGER REFERENCES master_usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_lancamentos_data ON lancamentos(data);

-- Planos e serviços mensais vendidos aos salões (a mensalidade do salão = plano + adicionais).
CREATE TABLE IF NOT EXISTS planos_plataforma (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'plano' CHECK (tipo IN ('plano','adicional')),
  valor_centavos INTEGER NOT NULL DEFAULT 0 CHECK (valor_centavos >= 0),
  descricao TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_falhas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  email TEXT,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_falhas ON login_falhas (ip, criado_em);
CREATE TABLE IF NOT EXISTS ips_bloqueados (
  ip TEXT PRIMARY KEY,
  motivo TEXT,
  ate TEXT,
  criado_em TEXT NOT NULL,
  criado_por INTEGER
);
CREATE TABLE IF NOT EXISTS master_auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES master_usuarios(id),
  salao_id INTEGER REFERENCES saloes(id),
  acao TEXT NOT NULL,
  detalhes TEXT,
  criado_em TEXT NOT NULL
);
`;

const PADROES = {
  plataforma_nome: 'Ficou Marcado',
  suporte_contato: config.suporte,
  evolution_url: config.evolution.url,
  evolution_apikey: config.evolution.apikey,
  publico_url: '',
  // Cobrança dos salões.
  cobranca_tolerancia_dias: '10',
  cobranca_suspender: '1',
  cobranca_aviso_dias: '5',
  cobranca_instrucoes: '',
};

/** Colunas incluídas depois (bancos master já instalados recebem com ALTER TABLE). */
const COLUNAS = {
  saloes: { inicio_cobranca: 'TEXT', suspenso_auto: 'INTEGER NOT NULL DEFAULT 0', plano_id: 'INTEGER', adicionais: "TEXT NOT NULL DEFAULT '[]'" },
  // master: tudo; administrador: tudo menos a Configuração (plataforma, usuários e atualização).
  master_usuarios: { papel: "TEXT NOT NULL DEFAULT 'master'" },
};

function abrirMaster(arquivo = config.masterDb) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (arquivo !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  for (const [tabela, cols] of Object.entries(COLUNAS)) {
    const existentes = new Set(db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name));
    for (const [col, tipo] of Object.entries(cols)) if (!existentes.has(col)) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${col} ${tipo}`);
  }
  const ins = db.prepare('INSERT OR IGNORE INTO master_config (chave, valor) VALUES (?, ?)');
  for (const [k, v] of Object.entries(PADROES)) ins.run(k, v ?? '');
  if (!db.prepare('SELECT 1 FROM planos_plataforma LIMIT 1').get()) {
    const ins2 = db.prepare('INSERT INTO planos_plataforma (nome, tipo, valor_centavos, descricao, ordem, criado_em) VALUES (?, ?, ?, ?, ?, ?)');
    const agora = new Date().toISOString();
    ins2.run('Ficou Marcado', 'plano', 29900, 'Sistema completo: agenda, atendimento, robô do WhatsApp, caixa, comissões e relatórios.', 1, agora);
    ins2.run('Hospedagem e manutenção do site', 'adicional', 5900, 'Site do salão no ar, com domínio, cadeado e pequenos ajustes.', 2, agora);
    ins2.run('Gestão de redes sociais', 'adicional', 99000, 'Posts, stories e acompanhamento das redes do salão.', 3, agora);
  }
  if (!db.prepare('SELECT 1 FROM master_usuarios LIMIT 1').get()) {
    db.prepare('INSERT INTO master_usuarios (nome, email, senha_hash, criado_em) VALUES (?, ?, ?, ?)')
      .run(config.master.nome, config.master.email, hashSenha(config.master.senha), new Date().toISOString());
  }
  return db;
}

const lerConfigMaster = (db) => Object.fromEntries(db.prepare('SELECT chave, valor FROM master_config').all().map((r) => [r.chave, r.valor]));
const salvarConfigMaster = (db, chave, valor) => db.prepare('INSERT INTO master_config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor')
  .run(chave, String(valor ?? ''));
function auditarMaster(db, usuarioId, acao, detalhes, salaoId = null) {
  db.prepare('INSERT INTO master_auditoria (usuario_id, salao_id, acao, detalhes, criado_em) VALUES (?, ?, ?, ?, ?)')
    .run(usuarioId ?? null, salaoId, acao, detalhes ? JSON.stringify(detalhes) : null, new Date().toISOString());
}

module.exports = { abrirMaster, lerConfigMaster, salvarConfigMaster, auditarMaster };
