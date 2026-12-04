'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashSenha } = require('./lib/senha');

/*
 * Convenções do banco:
 * - Toda entidade de negócio carrega organizacao_id; cada consulta filtra pela organização do usuário.
 * - Carimbos de tempo em ISO 8601 UTC.
 * - Segredos encontrados nos scans NUNCA são gravados inteiros: a evidência guarda só a versão mascarada e o SHA-256.
 * - Nada que serve de prova é apagado: autorizações são revogadas (com motivo), scans e achados ficam no histórico.
 */
const MIGRACOES = [
  {
    versao: 1,
    nome: 'fundacao',
    sql: `
CREATE TABLE organizacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  fuso TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  -- Limite de scans por mês (0 = sem limite). Base dos planos SaaS (gratuito, pro, agência).
  plano TEXT NOT NULL DEFAULT 'agencia' CHECK (plano IN ('gratuito','pro','agencia')),
  scans_mes INTEGER NOT NULL DEFAULT 0 CHECK (scans_mes >= 0),
  criada_em TEXT NOT NULL
);

CREATE TABLE usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('admin','analista','consulta')),
  ativo INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL
);

CREATE TABLE auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER REFERENCES organizacoes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  acao TEXT NOT NULL,
  recurso TEXT,
  recurso_id INTEGER,
  antes TEXT,
  depois TEXT,
  request_id TEXT,
  ip TEXT,
  criado_em TEXT NOT NULL
);
CREATE INDEX idx_auditoria_org ON auditoria(organizacao_id, id DESC);
CREATE INDEX idx_auditoria_recurso ON auditoria(organizacao_id, recurso, recurso_id);

CREATE TABLE idempotencia (
  organizacao_id INTEGER NOT NULL,
  usuario_id INTEGER NOT NULL,
  chave TEXT NOT NULL,
  rota TEXT NOT NULL,
  status INTEGER,
  corpo TEXT,
  criado_em TEXT NOT NULL,
  PRIMARY KEY (organizacao_id, usuario_id, chave)
);

-- Clientes atendidos (provedores, empresas, quem desenvolve com IA).
CREATE TABLE clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  nome TEXT NOT NULL,
  documento TEXT,
  segmento TEXT NOT NULL DEFAULT 'outro' CHECK (segmento IN ('provedor','sistema_ia','empresa','outro')),
  contato TEXT,
  email TEXT,
  telefone TEXT,
  observacoes TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1
);

-- Alvo: um site ou sistema (URL base). O hostname precisa ser verificado (TXT ou arquivo) antes de qualquer scan.
CREATE TABLE alvos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  nome TEXT,
  url TEXT NOT NULL,
  hostname TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'site' CHECK (tipo IN ('site','api','painel_isp','outro')),
  token_verificacao TEXT NOT NULL,
  verificado_em TEXT,
  verificado_metodo TEXT CHECK (verificado_metodo IN ('dns','arquivo')),
  ultima_tentativa_em TEXT,
  ultima_tentativa_erro TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  UNIQUE (organizacao_id, url)
);
CREATE INDEX idx_alvos_cliente ON alvos(organizacao_id, cliente_id);

-- Autorização (contrato assinado ou aceite eletrônico) com alvos, janela e intensidade. Sem uma vigente, nenhum scan roda.
CREATE TABLE autorizacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('contrato','aceite_eletronico')),
  nivel TEXT NOT NULL CHECK (nivel IN ('passivo','ativo')),
  signatario_nome TEXT NOT NULL,
  signatario_documento TEXT,
  signatario_cargo TEXT,
  signatario_email TEXT,
  assinado_em TEXT NOT NULL,
  inicio TEXT NOT NULL,
  fim TEXT NOT NULL,
  -- Janela diária permitida para testes ativos (HH:MM no fuso da organização). Nulo = qualquer horário.
  janela_inicio TEXT,
  janela_fim TEXT,
  intensidade TEXT NOT NULL DEFAULT 'baixa' CHECK (intensidade IN ('baixa','media','alta')),
  documento_referencia TEXT,
  documento_sha256 TEXT,
  observacoes TEXT,
  revogada_em TEXT,
  revogada_por INTEGER REFERENCES usuarios(id),
  motivo_revogacao TEXT,
  registrado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  CHECK (fim > inicio)
);
CREATE TABLE autorizacao_alvos (
  autorizacao_id INTEGER NOT NULL REFERENCES autorizacoes(id),
  alvo_id INTEGER NOT NULL REFERENCES alvos(id),
  PRIMARY KEY (autorizacao_id, alvo_id)
);

-- Scans: a fila fica no banco (status na_fila) e sobrevive a reinícios.
CREATE TABLE scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  alvo_id INTEGER NOT NULL REFERENCES alvos(id),
  autorizacao_id INTEGER NOT NULL REFERENCES autorizacoes(id),
  nivel TEXT NOT NULL CHECK (nivel IN ('passivo','ativo')),
  motivo TEXT NOT NULL DEFAULT 'manual' CHECK (motivo IN ('manual','reteste','agendado')),
  status TEXT NOT NULL DEFAULT 'na_fila' CHECK (status IN ('na_fila','executando','concluido','falhou','cancelado')),
  solicitado_por INTEGER REFERENCES usuarios(id),
  solicitado_em TEXT NOT NULL,
  iniciado_em TEXT,
  concluido_em TEXT,
  progresso TEXT,
  resumo TEXT,
  registro TEXT,
  erro TEXT,
  ia_status TEXT NOT NULL DEFAULT 'pendente' CHECK (ia_status IN ('pendente','concluida','sem_chave','falhou','nao_aplicavel')),
  ia_resumo TEXT,
  ia_erro TEXT
);
CREATE INDEX idx_scans_fila ON scans(status, id);
CREATE INDEX idx_scans_alvo ON scans(organizacao_id, alvo_id, id DESC);

-- Achado: um problema num alvo, identificado pela impressão digital (verificação + local). Cada scan que o reencontra fica em scan_achados.
CREATE TABLE achados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  alvo_id INTEGER NOT NULL REFERENCES alvos(id),
  impressao TEXT NOT NULL,
  verificacao TEXT NOT NULL,
  fonte TEXT NOT NULL DEFAULT 'interno' CHECK (fonte IN ('interno','nuclei')),
  severidade TEXT NOT NULL CHECK (severidade IN ('critica','alta','media','baixa','info')),
  titulo TEXT NOT NULL,
  local TEXT,
  evidencia TEXT,
  comprovado INTEGER NOT NULL DEFAULT 0,
  -- Explicação/correção específicas do motor (ex.: regra de firewall da porta, texto do modelo do Nuclei). Sem elas, vale o catálogo.
  explicacao_motor TEXT,
  correcao_motor TEXT,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','corrigido','falso_positivo','risco_aceito')),
  status_motivo TEXT,
  status_por INTEGER REFERENCES usuarios(id),
  status_em TEXT,
  primeiro_scan_id INTEGER NOT NULL REFERENCES scans(id),
  ultimo_scan_id INTEGER NOT NULL REFERENCES scans(id),
  corrigido_scan_id INTEGER REFERENCES scans(id),
  ia_falso_positivo INTEGER,
  ia_confianca TEXT,
  ia_explicacao TEXT,
  ia_risco TEXT,
  ia_correcao TEXT,
  ia_modelo TEXT,
  ia_em TEXT,
  criado_em TEXT NOT NULL,
  UNIQUE (alvo_id, impressao)
);
CREATE INDEX idx_achados_org ON achados(organizacao_id, status, severidade);

CREATE TABLE scan_achados (
  scan_id INTEGER NOT NULL REFERENCES scans(id),
  achado_id INTEGER NOT NULL REFERENCES achados(id),
  situacao TEXT NOT NULL CHECK (situacao IN ('novo','persistente','reaberto')),
  evidencia TEXT,
  PRIMARY KEY (scan_id, achado_id)
);

-- ===================== Escudo (proteção) =====================
-- Configuração do escudo da organização: Cloudflare for SaaS (nível 2) e o proxy próprio (nível 1, Caddy).
CREATE TABLE escudo_config (
  organizacao_id INTEGER PRIMARY KEY REFERENCES organizacoes(id),
  cf_zone_id TEXT,
  cf_token_cifrado TEXT,
  -- Hostname que os clientes apontam no CNAME (ex.: escudo.suaempresa.com.br).
  cf_cname_alvo TEXT,
  -- Origem padrão (fallback origin) do Cloudflare for SaaS: normalmente o proxy próprio (Caddy).
  cf_fallback_origem TEXT,
  cf_fallback_status TEXT,
  cf_ultimo_teste_em TEXT,
  cf_ultimo_teste_ok INTEGER,
  cf_ultimo_teste_erro TEXT,
  -- IPs públicos do proxy próprio (um por linha): liberados no firewall da origem.
  proxy_ips TEXT,
  -- API de administração do Caddy (opcional) para aplicar a configuração gerada.
  caddy_admin_url TEXT,
  caddy_email_acme TEXT,
  atualizado_em TEXT
);

CREATE TABLE escudo_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  hostname TEXT NOT NULL,
  origem TEXT NOT NULL,
  -- proprio: só o proxy próprio (cliente aponta o DNS para o Caddy). cloudflare: Cloudflare for SaaS na frente do proxy próprio.
  modo TEXT NOT NULL CHECK (modo IN ('proprio','cloudflare')),
  waf INTEGER NOT NULL DEFAULT 1,
  waf_modo TEXT NOT NULL DEFAULT 'bloquear' CHECK (waf_modo IN ('bloquear','detectar')),
  limite_rps INTEGER NOT NULL DEFAULT 20 CHECK (limite_rps BETWEEN 1 AND 10000),
  limite_login_rpm INTEGER NOT NULL DEFAULT 10 CHECK (limite_login_rpm BETWEEN 1 AND 1000),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','ativo','pausado','removido','erro')),
  cf_hostname_id TEXT,
  cf_status TEXT,
  cf_ssl_status TEXT,
  cf_registros TEXT,
  cf_erros TEXT,
  cf_sincronizado_em TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX uq_escudo_host ON escudo_sites(hostname) WHERE status <> 'removido';
CREATE INDEX idx_escudo_org ON escudo_sites(organizacao_id, status);
`,
  },
  {
    versao: 2,
    nome: 'analise_profunda',
    sql: `
-- Análise profunda de um achado: "entrar" na vulnerabilidade, examinar código e banco e gerar o laudo para o cliente.
-- Guarda só estrutura e provas (nomes de tabelas/colunas, contagens, trechos de código já públicos), nunca dados de clientes.
CREATE TABLE analises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  achado_id INTEGER NOT NULL REFERENCES achados(id),
  alvo_id INTEGER NOT NULL REFERENCES alvos(id),
  autorizacao_id INTEGER NOT NULL REFERENCES autorizacoes(id),
  tipo TEXT NOT NULL,
  nivel TEXT NOT NULL CHECK (nivel IN ('passivo','ativo')),
  status TEXT NOT NULL DEFAULT 'executando' CHECK (status IN ('executando','concluida','falhou')),
  -- Coleta bruta da sondagem (estrutura do banco, mapa do código, rotas), em JSON. Sem dados pessoais de clientes.
  coleta TEXT,
  -- Laudo da IA: o que foi examinado, o que está errado, o impacto provado e o passo a passo da correção.
  laudo TEXT,
  ia_status TEXT NOT NULL DEFAULT 'pendente' CHECK (ia_status IN ('pendente','concluida','sem_chave','falhou','nao_aplicavel')),
  ia_modelo TEXT,
  ia_erro TEXT,
  erro TEXT,
  solicitado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  concluido_em TEXT
);
CREATE INDEX idx_analises_achado ON analises(achado_id, id DESC);
CREATE INDEX idx_analises_org ON analises(organizacao_id, id DESC);

-- Repositório de código do alvo (opcional): permite a análise ler o código-fonte para confirmar a causa da falha.
CREATE TABLE repositorios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizacao_id INTEGER NOT NULL REFERENCES organizacoes(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  alvo_id INTEGER REFERENCES alvos(id),
  provedor TEXT NOT NULL DEFAULT 'github' CHECK (provedor IN ('github')),
  dono TEXT NOT NULL,
  nome TEXT NOT NULL,
  ref TEXT,
  token_cifrado TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  UNIQUE (organizacao_id, provedor, dono, nome)
);
`,
  },
  {
    versao: 3,
    nome: 'agendamento_janela',
    sql: `
-- Scan agendado: fica na fila esperando a janela horária autorizada (ex.: madrugada) e dispara sozinho quando ela abre.
-- aguardando_janela = 1 enquanto espera; a fila reavalia e, ao entrar na janela, roda. janela_* é um retrato para exibir.
ALTER TABLE scans ADD COLUMN aguardando_janela INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scans ADD COLUMN janela_inicio TEXT;
ALTER TABLE scans ADD COLUMN janela_fim TEXT;
CREATE INDEX idx_scans_espera ON scans(status, aguardando_janela);
`,
  },
];

const agora = () => new Date().toISOString();

function migrar(db) {
  db.exec('CREATE TABLE IF NOT EXISTS migracoes (versao INTEGER PRIMARY KEY, nome TEXT NOT NULL, aplicada_em TEXT NOT NULL)');
  const feitas = new Set(db.prepare('SELECT versao FROM migracoes').all().map((m) => m.versao));
  for (const m of MIGRACOES) {
    if (feitas.has(m.versao)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO migracoes (versao, nome, aplicada_em) VALUES (?, ?, ?)').run(m.versao, m.nome, agora());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function criarOrganizacao(db, { nome, fuso = config.fusoPadrao, plano = 'agencia' }) {
  return Number(db.prepare('INSERT INTO organizacoes (nome, fuso, plano, criada_em) VALUES (?, ?, ?, ?)').run(nome, fuso, plano, agora()).lastInsertRowid);
}

function abrir(arquivo = config.dbFile) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrar(db);
  if (!db.prepare("SELECT 1 FROM usuarios WHERE perfil = 'admin' LIMIT 1").get()) {
    const org = criarOrganizacao(db, { nome: config.admin.organizacao });
    db.prepare("INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, ?, 'admin', ?)")
      .run(org, config.admin.nome, config.admin.email, hashSenha(config.admin.senha), agora());
  }
  return db;
}

const abertas = new WeakSet();
/** Executa fn numa transação IMMEDIATE (aninhada vira parte da externa). */
function transacao(db, fn) {
  if (abertas.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  abertas.add(db);
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    abertas.delete(db);
  }
}

module.exports = { abrir, migrar, transacao, agora, criarOrganizacao, MIGRACOES };
