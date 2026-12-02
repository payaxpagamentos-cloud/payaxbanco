'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashSenha } = require('./lib/senha');

// Valores em centavos (inteiros). Datas de métricas em 'AAAA-MM-DD' (fuso da agência). Carimbos de tempo em ISO 8601 (UTC).
const SCHEMA = `
-- Clientes da agência (as marcas atendidas).
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  documento TEXT,
  email TEXT,
  telefone TEXT,
  -- Avisa quando o saldo de uma campanha cobre menos do que estes dias de gasto.
  alerta_dias INTEGER NOT NULL DEFAULT 3 CHECK (alerta_dias BETWEEN 0 AND 60),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

-- admin (dona da agência: confirma recargas e aprova o uso do saldo), equipe (opera campanhas e métricas) e cliente (portal do cliente).
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('admin','equipe','cliente')),
  cliente_id INTEGER REFERENCES clientes(id),
  ativo INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL,
  CHECK ((perfil = 'cliente') = (cliente_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS campanhas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  nome TEXT NOT NULL,
  plataforma TEXT NOT NULL CHECK (plataforma IN ('meta','google','tiktok','pinterest','linkedin','outra')),
  objetivo TEXT,
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','ativa','pausada','encerrada')),
  orcamento_diario_centavos INTEGER NOT NULL DEFAULT 0 CHECK (orcamento_diario_centavos >= 0),
  inicio TEXT,
  fim TEXT,
  -- Id da campanha na plataforma de anúncios, para casar as métricas importadas.
  id_externo TEXT,
  criado_em TEXT NOT NULL,
  UNIQUE (cliente_id, id_externo)
);

-- Uma linha por campanha e dia. O gasto consome o saldo da campanha.
CREATE TABLE IF NOT EXISTS metricas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campanha_id INTEGER NOT NULL REFERENCES campanhas(id),
  data TEXT NOT NULL,
  impressoes INTEGER NOT NULL DEFAULT 0 CHECK (impressoes >= 0),
  alcance INTEGER NOT NULL DEFAULT 0 CHECK (alcance >= 0),
  cliques INTEGER NOT NULL DEFAULT 0 CHECK (cliques >= 0),
  conversoes INTEGER NOT NULL DEFAULT 0 CHECK (conversoes >= 0),
  gasto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (gasto_centavos >= 0),
  receita_centavos INTEGER NOT NULL DEFAULT 0 CHECK (receita_centavos >= 0),
  origem TEXT NOT NULL DEFAULT 'manual',
  atualizado_em TEXT NOT NULL,
  UNIQUE (campanha_id, data)
);

-- Recargas da carteira do cliente. Só viram saldo quando a agência confirma o recebimento.
CREATE TABLE IF NOT EXISTS recargas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  forma TEXT NOT NULL DEFAULT 'pix' CHECK (forma IN ('pix','transferencia')),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','confirmada','cancelada')),
  txid TEXT NOT NULL UNIQUE,
  copia_e_cola TEXT,
  observacao TEXT,
  solicitada_por INTEGER REFERENCES usuarios(id),
  decidida_por INTEGER REFERENCES usuarios(id),
  decidida_em TEXT,
  criado_em TEXT NOT NULL
);

-- Pedidos para mover saldo da carteira para uma campanha (alocar) ou de volta (devolver). A dona da agência aprova.
CREATE TABLE IF NOT EXISTS alocacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  campanha_id INTEGER NOT NULL REFERENCES campanhas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('alocar','devolver')),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovada','recusada','cancelada')),
  observacao TEXT,
  motivo TEXT,
  solicitada_por INTEGER REFERENCES usuarios(id),
  decidida_por INTEGER REFERENCES usuarios(id),
  decidida_em TEXT,
  criado_em TEXT NOT NULL
);

-- Extrato da carteira. Saldo da carteira = soma de valor_centavos.
-- Com campanha_id: dinheiro que saiu (negativo) para a campanha ou voltou dela (positivo).
CREATE TABLE IF NOT EXISTS lancamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  campanha_id INTEGER REFERENCES campanhas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('recarga','alocacao','devolucao','ajuste')),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos <> 0),
  descricao TEXT NOT NULL,
  recarga_id INTEGER REFERENCES recargas(id),
  alocacao_id INTEGER REFERENCES alocacoes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS configuracoes (
  chave TEXT PRIMARY KEY,
  valor TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,
  cliente_id INTEGER,
  acao TEXT NOT NULL,
  detalhes TEXT,
  ip TEXT,
  criado_em TEXT NOT NULL
);

-- Sala de Operação: os funcionários-robôs (agentes de IA em .claude/agents), as tarefas e o que cada um fez.
CREATE TABLE IF NOT EXISTS funcionarios (
  chave TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  cargo TEXT NOT NULL,
  cor TEXT NOT NULL,
  descricao TEXT,
  ordem INTEGER NOT NULL DEFAULT 0,
  mensagem TEXT,
  ultimo_sinal TEXT
);

-- Tarefas: pedidos feitos na sala, tarefas abertas pelos agentes (API) e as entregas lidas da pasta entregas/ (arquivo).
CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  funcionario TEXT REFERENCES funcionarios(chave),
  cliente_slug TEXT,
  titulo TEXT NOT NULL,
  descricao TEXT,
  tipo TEXT,
  status TEXT NOT NULL DEFAULT 'fila' CHECK (status IN ('fila','trabalhando','aguardando_aprovacao','ajustes','aprovada','concluida','cancelada')),
  progresso INTEGER NOT NULL DEFAULT 0 CHECK (progresso BETWEEN 0 AND 100),
  prioridade TEXT NOT NULL DEFAULT 'normal' CHECK (prioridade IN ('normal','alta')),
  prazo TEXT,
  origem TEXT NOT NULL DEFAULT 'sala' CHECK (origem IN ('sala','agente','arquivo')),
  arquivo TEXT UNIQUE,
  grupo TEXT,
  data_entrega TEXT,
  comentario TEXT,
  criada_por INTEGER REFERENCES usuarios(id),
  decidida_por INTEGER REFERENCES usuarios(id),
  decidida_em TEXT,
  arquivo_mtime REAL,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS atividades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  funcionario TEXT,
  tarefa_id INTEGER REFERENCES tarefas(id),
  cliente_slug TEXT,
  tipo TEXT NOT NULL,
  mensagem TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tarefas_status ON tarefas(status, funcionario);

-- Perguntas que a equipe precisa que o CLIENTE responda (por um link, sem login). As respostas voltam para o robô.
CREATE TABLE IF NOT EXISTS questionarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tarefa_id INTEGER NOT NULL REFERENCES tarefas(id),
  token TEXT NOT NULL UNIQUE,
  titulo TEXT NOT NULL,
  perguntas TEXT NOT NULL,          -- JSON: ["pergunta 1", ...]
  respostas TEXT,                   -- JSON: ["resposta 1", ...]
  respondente TEXT,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','respondido','cancelado')),
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  respondido_em TEXT,
  expira_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questionarios_tarefa ON questionarios(tarefa_id);
CREATE INDEX IF NOT EXISTS idx_atividades_data ON atividades(id DESC);
CREATE INDEX IF NOT EXISTS idx_metricas_data ON metricas(data);
CREATE INDEX IF NOT EXISTS idx_lanc_cliente ON lancamentos(cliente_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_lanc_campanha ON lancamentos(campanha_id);
CREATE INDEX IF NOT EXISTS idx_recargas_cliente ON recargas(cliente_id, status);
CREATE INDEX IF NOT EXISTS idx_alocacoes_cliente ON alocacoes(cliente_id, status);
`;

const CONFIG_PADRAO = {
  nome_agencia: 'Konquiste Soluções',
  pix_chave: config.pix.chave,
  pix_recebedor: config.pix.recebedor,
  pix_cidade: config.pix.cidade,
  recarga_minima_centavos: '5000',
  instrucoes_recarga: 'Pague o PIX e aguarde: o saldo entra na carteira assim que a agência confirmar o recebimento.',
};

const agora = () => new Date().toISOString();

/** Data de hoje ('AAAA-MM-DD') no fuso da agência. */
const hoje = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: config.fuso }).format(d);

function lerConfig(db) {
  const out = { ...CONFIG_PADRAO };
  for (const { chave, valor } of db.prepare('SELECT chave, valor FROM configuracoes').all()) out[chave] = valor;
  return out;
}

/** Executa fn numa transação (tudo ou nada). */
function transacao(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function abrir(arquivo = config.dbFile) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  const inserir = db.prepare('INSERT OR IGNORE INTO configuracoes (chave, valor) VALUES (?, ?)');
  for (const [k, v] of Object.entries(CONFIG_PADRAO)) inserir.run(k, v);
  require('./lib/sala').criarFuncionarios(db);
  if (!db.prepare("SELECT 1 FROM usuarios WHERE perfil = 'admin' LIMIT 1").get()) {
    db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, 'admin', ?)")
      .run(config.admin.nome, config.admin.email, hashSenha(config.admin.senha), agora());
  }
  return db;
}

module.exports = { abrir, agora, hoje, lerConfig, transacao };
