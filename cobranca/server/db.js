'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashSenha } = require('./lib/senha');
const { agora } = require('./lib/util');

// Valores em centavos (inteiros); percentuais em pontos-base (100 = 1%). Datas AAAA-MM-DD; carimbos ISO 8601 (UTC).
const SCHEMA = `
-- Empresas clientes da plataforma. Modalidade: departamento | assessoria | juridico | terceirizada.
-- modulos: JSON com os módulos contratados (liga/desliga pelo master).
CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  documento TEXT,
  email TEXT,
  telefone TEXT,
  modalidade TEXT NOT NULL DEFAULT 'departamento' CHECK (modalidade IN ('departamento','assessoria','juridico','terceirizada')),
  modulos TEXT NOT NULL DEFAULT '{}',
  plano TEXT NOT NULL DEFAULT 'Pro',
  mensalidade_centavos INTEGER NOT NULL DEFAULT 0,
  limite_usuarios INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa','bloqueada','excluida')),
  motivo_bloqueio TEXT,
  criada_em TEXT NOT NULL
);

-- master e suporte: equipe da plataforma (empresa_id nulo). gestor, supervisor, cobrador e advogado: da empresa.
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id),
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('master','suporte','gestor','supervisor','cobrador','advogado')),
  telefone TEXT,
  oab TEXT,
  meta_mensal_centavos INTEGER NOT NULL DEFAULT 0 CHECK (meta_mensal_centavos >= 0),
  recebe_carteira INTEGER NOT NULL DEFAULT 1,
  ativo INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL,
  CHECK ((perfil IN ('master','suporte')) = (empresa_id IS NULL))
);

CREATE TABLE IF NOT EXISTS configuracoes (
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  chave TEXT NOT NULL,
  valor TEXT NOT NULL,
  PRIMARY KEY (empresa_id, chave)
);
CREATE TABLE IF NOT EXISTS plataforma (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);

-- Assessoria e jurídico: credores (as empresas para quem se cobra), com a remuneração sobre o recuperado.
CREATE TABLE IF NOT EXISTS credores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  documento TEXT,
  contato TEXT,
  email TEXT,
  telefone TEXT,
  taxa_exito_bp INTEGER NOT NULL DEFAULT 2000 CHECK (taxa_exito_bp BETWEEN 0 AND 10000),
  honorarios_bp INTEGER NOT NULL DEFAULT 1000 CHECK (honorarios_bp BETWEEN 0 AND 10000),
  desconto_max_bp INTEGER NOT NULL DEFAULT 3000 CHECK (desconto_max_bp BETWEEN 0 AND 10000),
  dados_bancarios TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

-- Prestação de contas ao credor: recebido no mês, remuneração da assessoria e o valor repassado.
CREATE TABLE IF NOT EXISTS repasses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  credor_id INTEGER NOT NULL REFERENCES credores(id),
  competencia TEXT NOT NULL,
  recebido_centavos INTEGER NOT NULL,
  remuneracao_centavos INTEGER NOT NULL,
  repasse_centavos INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','pago')),
  pago_em TEXT,
  comprovante TEXT,
  criado_em TEXT NOT NULL,
  UNIQUE (credor_id, competencia)
);

-- Cobrança terceirizada: assessorias parceiras que recebem parte da carteira.
CREATE TABLE IF NOT EXISTS parceiros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  documento TEXT,
  contato TEXT,
  email TEXT,
  telefone TEXT,
  remuneracao_bp INTEGER NOT NULL DEFAULT 1500 CHECK (remuneracao_bp BETWEEN 0 AND 10000),
  prazo_dias INTEGER NOT NULL DEFAULT 90 CHECK (prazo_dias BETWEEN 1 AND 720),
  atraso_min_dias INTEGER NOT NULL DEFAULT 60,
  atraso_max_dias INTEGER,
  peso INTEGER NOT NULL DEFAULT 1 CHECK (peso BETWEEN 1 AND 100),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS parceiro_envios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  parceiro_id INTEGER NOT NULL REFERENCES parceiros(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  valor_centavos INTEGER NOT NULL,
  enviado_em TEXT NOT NULL,
  devolver_em TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','recuperado','devolvido')),
  encerrado_em TEXT
);
CREATE INDEX IF NOT EXISTS idx_envios ON parceiro_envios(empresa_id, status);

-- Clientes devedores (do IXC, de importação ou cadastrados à mão).
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  credor_id INTEGER REFERENCES credores(id),
  parceiro_id INTEGER REFERENCES parceiros(id),
  ixc_id TEXT,
  nome TEXT NOT NULL,
  documento TEXT NOT NULL,
  email TEXT,
  telefone TEXT,
  whatsapp TEXT,
  cep TEXT, endereco TEXT, numero TEXT, bairro TEXT, cidade TEXT, uf TEXT,
  contrato TEXT,
  plano TEXT,
  status_acesso TEXT,
  cobrador_id INTEGER REFERENCES usuarios(id),
  score INTEGER NOT NULL DEFAULT 600,
  opt_out INTEGER NOT NULL DEFAULT 0,
  pausado_ate TEXT,
  tags TEXT NOT NULL DEFAULT '',
  observacoes TEXT,
  portal_token TEXT NOT NULL UNIQUE,
  ultimo_contato_em TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clientes_doc ON clientes(empresa_id, IFNULL(credor_id, 0), documento);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clientes_ixc ON clientes(empresa_id, ixc_id) WHERE ixc_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clientes_cobrador ON clientes(empresa_id, cobrador_id);

-- Títulos (faturas). Parcelas de acordo também são títulos (acordo_id preenchido).
CREATE TABLE IF NOT EXISTS titulos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  ixc_id TEXT,
  descricao TEXT,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  vencimento TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','pago','negociado','cancelado')),
  pago_em TEXT,
  valor_pago_centavos INTEGER,
  origem TEXT NOT NULL DEFAULT 'manual' CHECK (origem IN ('manual','ixc','importacao','acordo')),
  acordo_id INTEGER REFERENCES acordos(id),
  parcela INTEGER,
  linha_digitavel TEXT,
  link_boleto TEXT,
  criado_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_titulos_ixc ON titulos(empresa_id, ixc_id) WHERE ixc_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_titulos_cliente ON titulos(cliente_id, status);
CREATE INDEX IF NOT EXISTS idx_titulos_venc ON titulos(empresa_id, status, vencimento);

CREATE TABLE IF NOT EXISTS pagamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  titulo_id INTEGER NOT NULL REFERENCES titulos(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  data TEXT NOT NULL,
  forma TEXT NOT NULL DEFAULT 'pix' CHECK (forma IN ('pix','boleto','cartao','dinheiro','transferencia','ixc','bureau','judicial')),
  dias_atraso INTEGER NOT NULL DEFAULT 0,
  cobrador_id INTEGER REFERENCES usuarios(id),
  comissao_centavos INTEGER NOT NULL DEFAULT 0,
  comissao_bp INTEGER NOT NULL DEFAULT 0,
  credor_id INTEGER REFERENCES credores(id),
  parceiro_id INTEGER REFERENCES parceiros(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pagamentos_data ON pagamentos(empresa_id, data);

CREATE TABLE IF NOT EXISTS acordos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  cobrador_id INTEGER REFERENCES usuarios(id),
  processo_id INTEGER REFERENCES processos(id),
  valor_original_centavos INTEGER NOT NULL,
  desconto_centavos INTEGER NOT NULL DEFAULT 0,
  valor_total_centavos INTEGER NOT NULL,
  entrada_centavos INTEGER NOT NULL DEFAULT 0,
  parcelas INTEGER NOT NULL CHECK (parcelas >= 1),
  primeiro_vencimento TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','quitado','quebrado','cancelado')),
  origem TEXT NOT NULL DEFAULT 'cobrador' CHECK (origem IN ('cobrador','portal','bureau','judicial')),
  observacoes TEXT,
  criado_em TEXT NOT NULL,
  encerrado_em TEXT
);
CREATE INDEX IF NOT EXISTS idx_acordos ON acordos(empresa_id, status);
CREATE TABLE IF NOT EXISTS acordo_titulos (
  acordo_id INTEGER NOT NULL REFERENCES acordos(id),
  titulo_id INTEGER NOT NULL REFERENCES titulos(id),
  PRIMARY KEY (acordo_id, titulo_id)
);

CREATE TABLE IF NOT EXISTS promessas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  data_prometida TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','cumprida','quebrada','cancelada')),
  observacoes TEXT,
  criado_em TEXT NOT NULL
);

-- Linha do tempo do cliente: tudo o que aconteceu na cobrança.
CREATE TABLE IF NOT EXISTS ocorrencias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  tipo TEXT NOT NULL,
  resultado TEXT,
  descricao TEXT NOT NULL,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ocorrencias_cliente ON ocorrencias(cliente_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_ocorrencias_data ON ocorrencias(empresa_id, criado_em);

-- Modelos de mensagem e de documento (notificação extrajudicial e peças do jurídico).
-- wa_template / wa_idioma: modelo aprovado na Meta (WhatsApp oficial), com as variáveis em wa_parametros (JSON, ex.: ["nome","valor"]).
CREATE TABLE IF NOT EXISTS modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  canal TEXT NOT NULL CHECK (canal IN ('whatsapp','email','sms','notificacao')),
  assunto TEXT,
  conteudo TEXT NOT NULL,
  wa_template TEXT,
  wa_idioma TEXT DEFAULT 'pt_BR',
  wa_parametros TEXT NOT NULL DEFAULT '[]',
  criado_em TEXT NOT NULL
);

-- Régua de cobrança: cada etapa roda N dias depois (ou antes, negativo) do vencimento.
CREATE TABLE IF NOT EXISTS regua_etapas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  dias INTEGER NOT NULL CHECK (dias BETWEEN -60 AND 720),
  acao TEXT NOT NULL CHECK (acao IN ('whatsapp','email','sms','tarefa','notificacao','negativar','oferta','bloqueio_ixc','parceiro','juridico')),
  modelo_id INTEGER REFERENCES modelos(id),
  bureau TEXT CHECK (bureau IN ('spc','boavista','serasa')),
  valor_minimo_centavos INTEGER NOT NULL DEFAULT 0,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS regua_execucoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  etapa_id INTEGER NOT NULL REFERENCES regua_etapas(id) ON DELETE CASCADE,
  titulo_id INTEGER NOT NULL REFERENCES titulos(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  status TEXT NOT NULL CHECK (status IN ('executada','ignorada','falha')),
  detalhe TEXT,
  executado_em TEXT NOT NULL,
  UNIQUE (etapa_id, titulo_id)
);

-- Mensagens (WhatsApp, e-mail, SMS), enviadas e recebidas. A fila envia as de status 'fila'.
CREATE TABLE IF NOT EXISTS mensagens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER REFERENCES clientes(id),
  direcao TEXT NOT NULL CHECK (direcao IN ('saida','entrada')),
  canal TEXT NOT NULL CHECK (canal IN ('whatsapp','email','sms')),
  destino TEXT NOT NULL,
  assunto TEXT,
  conteudo TEXT NOT NULL,
  modelo_id INTEGER REFERENCES modelos(id),
  wa_template TEXT,
  wa_parametros TEXT,
  status TEXT NOT NULL CHECK (status IN ('fila','enviando','enviada','entregue','lida','falha','recebida','cancelada')),
  campanha_id INTEGER REFERENCES campanhas(id),
  etapa_id INTEGER REFERENCES regua_etapas(id) ON DELETE SET NULL,
  usuario_id INTEGER REFERENCES usuarios(id),
  provedor_id TEXT,
  erro TEXT,
  tentativas INTEGER NOT NULL DEFAULT 0,
  agendada_para TEXT NOT NULL,
  enviada_em TEXT,
  lida_em TEXT,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mensagens_fila ON mensagens(status, agendada_para);
CREATE INDEX IF NOT EXISTS idx_mensagens_cliente ON mensagens(cliente_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_mensagens_provedor ON mensagens(provedor_id);
CREATE INDEX IF NOT EXISTS idx_mensagens_data ON mensagens(empresa_id, criado_em);

-- Disparos em massa.
CREATE TABLE IF NOT EXISTS campanhas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  modelo_id INTEGER NOT NULL REFERENCES modelos(id),
  filtro TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho','enviando','pausada','concluida','cancelada')),
  total INTEGER NOT NULL DEFAULT 0,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  iniciada_em TEXT,
  concluida_em TEXT
);

-- Birôs (SPC, Boa Vista, Serasa): negativação do título, com a notificação prévia exigida pelo CDC (art. 43, § 2º).
CREATE TABLE IF NOT EXISTS negativacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  titulo_id INTEGER NOT NULL REFERENCES titulos(id),
  bureau TEXT NOT NULL CHECK (bureau IN ('spc','boavista','serasa')),
  status TEXT NOT NULL CHECK (status IN ('aguardando_prazo','incluida','baixa_pendente','baixada','cancelada','falha')),
  valor_centavos INTEGER NOT NULL,
  protocolo TEXT,
  notificado_em TEXT,
  incluir_em TEXT NOT NULL,
  incluida_em TEXT,
  baixada_em TEXT,
  motivo_baixa TEXT,
  erro TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_negativacoes_status ON negativacoes(empresa_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_negativacao_ativa ON negativacoes(titulo_id, bureau) WHERE status IN ('aguardando_prazo','incluida','baixa_pendente');

-- Ofertas públicas de negociação nos birôs (Serasa Recupera / Limpa Nome e os programas do SPC e da Boa Vista).
CREATE TABLE IF NOT EXISTS ofertas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  bureau TEXT NOT NULL CHECK (bureau IN ('spc','boavista','serasa')),
  status TEXT NOT NULL CHECK (status IN ('publicada','acordo','paga','retirada','falha')),
  valor_original_centavos INTEGER NOT NULL,
  valor_oferta_centavos INTEGER NOT NULL,
  desconto_bp INTEGER NOT NULL DEFAULT 0,
  parcelas_max INTEGER NOT NULL DEFAULT 1,
  validade TEXT NOT NULL,
  titulos TEXT NOT NULL,
  protocolo TEXT,
  acordo_id INTEGER REFERENCES acordos(id),
  erro TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oferta_ativa ON ofertas(cliente_id, bureau) WHERE status IN ('publicada','acordo');

-- Notificações extrajudiciais emitidas (numeradas por ano, por empresa).
CREATE TABLE IF NOT EXISTS notificacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  numero TEXT NOT NULL,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  modelo_id INTEGER REFERENCES modelos(id),
  titulo TEXT NOT NULL,
  conteudo TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  hash TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  enviada_whatsapp_em TEXT,
  enviada_email_em TEXT,
  lida_em TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  UNIQUE (empresa_id, numero)
);

-- Escritório jurídico: processos judiciais e o andamento (com prazos e audiências).
CREATE TABLE IF NOT EXISTS processos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  credor_id INTEGER REFERENCES credores(id),
  advogado_id INTEGER REFERENCES usuarios(id),
  numero TEXT,
  tipo TEXT NOT NULL DEFAULT 'cobranca' CHECK (tipo IN ('cobranca','monitoria','execucao','cumprimento','juizado')),
  fase TEXT NOT NULL DEFAULT 'pre_ajuizamento' CHECK (fase IN ('pre_ajuizamento','notificado','ajuizado','citacao','audiencia','sentenca','execucao','penhora','acordo','encerrado')),
  vara TEXT,
  comarca TEXT,
  valor_causa_centavos INTEGER NOT NULL DEFAULT 0,
  custas_centavos INTEGER NOT NULL DEFAULT 0,
  honorarios_bp INTEGER NOT NULL DEFAULT 2000,
  distribuido_em TEXT,
  proximo_prazo TEXT,
  proximo_prazo_desc TEXT,
  resultado TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_processos ON processos(empresa_id, fase);
CREATE TABLE IF NOT EXISTS andamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  processo_id INTEGER NOT NULL REFERENCES processos(id) ON DELETE CASCADE,
  usuario_id INTEGER REFERENCES usuarios(id),
  data TEXT NOT NULL,
  descricao TEXT NOT NULL,
  prazo TEXT,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  cliente_id INTEGER REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  titulo TEXT NOT NULL,
  vencimento TEXT NOT NULL,
  concluida_em TEXT,
  origem TEXT NOT NULL DEFAULT 'manual',
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tarefas_usuario ON tarefas(empresa_id, usuario_id, concluida_em, vencimento);

-- Comissão dos cobradores por faixa de atraso do título recuperado.
CREATE TABLE IF NOT EXISTS comissao_regras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  nome TEXT NOT NULL,
  dias_min INTEGER NOT NULL CHECK (dias_min >= 0),
  dias_max INTEGER,
  percentual_bp INTEGER NOT NULL CHECK (percentual_bp BETWEEN 0 AND 10000),
  ativo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS comissao_fechamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  competencia TEXT NOT NULL,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  recuperado_centavos INTEGER NOT NULL,
  comissao_centavos INTEGER NOT NULL,
  bonus_centavos INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('aprovada','paga')),
  aprovado_por INTEGER REFERENCES usuarios(id),
  pago_em TEXT,
  criado_em TEXT NOT NULL,
  UNIQUE (competencia, usuario_id)
);

CREATE TABLE IF NOT EXISTS sincronizacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id),
  inicio TEXT NOT NULL,
  fim TEXT,
  status TEXT NOT NULL CHECK (status IN ('rodando','ok','falha')),
  clientes INTEGER NOT NULL DEFAULT 0,
  titulos INTEGER NOT NULL DEFAULT 0,
  pagos INTEGER NOT NULL DEFAULT 0,
  erro TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  acao TEXT NOT NULL,
  detalhe TEXT,
  ip TEXT,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auditoria ON auditoria(empresa_id, criado_em);
`;

// Configurações com o valor padrão. Segredos das integrações ficam aqui e nunca voltam inteiros para o navegador.
const CONFIG_PADRAO = {
  empresa_nome: 'Minha Empresa',
  empresa_documento: '',
  empresa_telefone: '',
  empresa_endereco: '',
  pix_chave: '',
  pix_nome: 'MINHA EMPRESA',
  pix_cidade: 'SAO PAULO',
  multa_bp: 200,
  juros_mes_bp: 100,
  desconto_max_bp: { cobrador: 1500, supervisor: 3000, gestor: 10000 },
  parcelas_max: 12,
  parcela_minima_centavos: 3000,
  quebra_acordo_dias: 10,
  horario_inicio: '08:00',
  horario_fim: '20:00',
  enviar_sabado: true,
  enviar_domingo: false,
  envios_por_minuto: 30,
  distribuicao: 'menor_carteira',
  negativacao_prazo_dias: 10,
  negativacao_valor_minimo_centavos: 2000,
  portal_desconto_vista_bp: 1000,
  oferta_desconto_bp: 3000,
  oferta_parcelas_max: 10,
  oferta_validade_dias: 60,
  notificacao_prazo_dias: 10,
  portal_parcelas_max: 6,
  bonus_meta_bp: 100,
  // provedor: simulado | oficial (WhatsApp Cloud API da Meta) | evolution | zapi
  whatsapp: { provedor: 'simulado', url: '', token: '', instancia: '', client_token: '', phone_id: '', waba_id: '', app_secret: '', verify_token: '', versao: 'v21.0' },
  sms: { provedor: 'simulado', url: '', token: '' },
  email: { host: '', porta: 587, usuario: '', senha: '', remetente: '' },
  ixc: { url: '', token: '', sincronizar_horas: 1, bloqueio_recurso: '', ativo: false },
  spc: { modo: 'simulado', url: '', usuario: '', senha: '', codigo: '', programa: 'SPC Negocia' },
  boavista: { modo: 'simulado', url: '', usuario: '', senha: '', codigo: '', programa: 'Acordo Certo' },
  serasa: { modo: 'simulado', url: '', usuario: '', senha: '', codigo: '', programa: 'Serasa Recupera (Limpa Nome)' },
  webhook_segredo: '',
};

const SEGREDOS = ['token', 'senha', 'app_secret', 'client_token'];

function abrir(arquivo = config.dbFile) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  iniciar(db);
  return db;
}

const abertas = new WeakSet();
/** Executa fn numa transação (aninhada vira parte da externa). */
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

function lerConfig(db, empresaId) {
  const salvo = Object.fromEntries(db.prepare('SELECT chave, valor FROM configuracoes WHERE empresa_id = ?').all(empresaId).map((r) => [r.chave, JSON.parse(r.valor)]));
  const c = {};
  for (const [k, padrao] of Object.entries(CONFIG_PADRAO)) {
    c[k] = padrao && typeof padrao === 'object' ? { ...padrao, ...(salvo[k] ?? {}) } : (salvo[k] ?? padrao);
  }
  return c;
}

function gravarConfig(db, empresaId, valores) {
  const up = db.prepare('INSERT INTO configuracoes (empresa_id, chave, valor) VALUES (?, ?, ?) ON CONFLICT(empresa_id, chave) DO UPDATE SET valor = excluded.valor');
  for (const [k, v] of Object.entries(valores)) if (k in CONFIG_PADRAO) up.run(empresaId, k, JSON.stringify(v));
}

/** Configuração para o navegador: segredos viram "••••1234" (ou vazio). */
function configPublica(db, empresaId) {
  const c = lerConfig(db, empresaId);
  for (const v of Object.values(c)) {
    if (!v || typeof v !== 'object') continue;
    for (const s of SEGREDOS) if (s in v && v[s]) v[s] = `••••${String(v[s]).slice(-4)}`;
  }
  return c;
}

const novoToken = () => crypto.randomBytes(18).toString('base64url');

function iniciar(db) {
  if (!db.prepare("SELECT 1 FROM usuarios WHERE perfil = 'master'").get()) {
    db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, recebe_carteira, criado_em) VALUES (?, ?, ?, 'master', 0, ?)")
      .run(config.admin.nome, config.admin.email, hashSenha(config.admin.senha), agora());
  }
  if (!db.prepare("SELECT 1 FROM plataforma WHERE chave = 'nome'").get()) db.prepare("INSERT INTO plataforma (chave, valor) VALUES ('nome', 'Manager Cob')").run();
}

// Módulos que o master liga e desliga por empresa. Os da modalidade aparecem só nela.
const MODULOS = {
  regua: 'Régua de cobrança automática',
  whatsapp: 'WhatsApp (oficial e não oficial)',
  disparos: 'Disparos em massa',
  email_sms: 'E-mail e SMS',
  negativacao: 'Negativação SPC / Boa Vista / Serasa',
  ofertas: 'Ofertas nos birôs (Serasa Recupera, SPC, Boa Vista)',
  notificacoes: 'Notificação extrajudicial',
  acordos: 'Acordos e promessas',
  portal: 'Autonegociação do devedor (PIX)',
  comissoes: 'Comissões, metas e ranking',
  ixc: 'Integração IXC Provedor',
};
const MODALIDADES = {
  departamento: { nome: 'Departamento de Cobrança', descricao: 'Cobranças com sistema inteligente: a empresa cobra os próprios clientes.' },
  assessoria: { nome: 'Assessoria de Cobrança', descricao: 'Software de cobrança para gestão ágil: carteiras de vários credores, remuneração e prestação de contas.' },
  juridico: { nome: 'Escritório Jurídico', descricao: 'Sistema de cobrança para jurídicos: processos, prazos, audiências e honorários.' },
  terceirizada: { nome: 'Cobrança Terceirizada', descricao: 'Plataforma de cobrança para gestão: distribui a carteira entre assessorias parceiras e compara o desempenho.' },
};
const modulosPadrao = () => Object.fromEntries(Object.keys(MODULOS).map((k) => [k, true]));
const modulosDe = (empresa) => ({ ...modulosPadrao(), ...JSON.parse(empresa?.modulos || '{}') });

/** Cria o que uma empresa nova precisa: modelos, régua e regras de comissão padrão, conforme a modalidade. */
function prepararEmpresa(db, empresaId) {
  const emp = db.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
  gravarConfig(db, empresaId, {
    empresa_nome: emp.nome,
    empresa_documento: emp.documento ?? '',
    webhook_segredo: crypto.randomBytes(16).toString('hex'),
    whatsapp: { ...CONFIG_PADRAO.whatsapp, verify_token: crypto.randomBytes(12).toString('hex') },
  });
  if (db.prepare('SELECT 1 FROM modelos WHERE empresa_id = ?').get(empresaId)) return;
  const m = db.prepare('INSERT INTO modelos (empresa_id, nome, canal, assunto, conteudo, wa_template, wa_parametros, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const t = agora();
  const ids = {};
  const add = (k, nome, canal, conteudo, assunto = null, wa = null, params = []) => {
    ids[k] = Number(m.run(empresaId, nome, canal, assunto, conteudo, wa, JSON.stringify(params), t).lastInsertRowid);
  };
  add('lembrete', 'Lembrete de vencimento', 'whatsapp',
    'Olá, {{primeiro_nome}}! 👋 Passando para lembrar que sua fatura de {{valor}} vence em {{vencimento}}. Pague pelo PIX ou boleto aqui: {{link}}',
    null, 'lembrete_vencimento', ['primeiro_nome', 'valor', 'vencimento', 'link']);
  add('dia', 'Vence hoje', 'whatsapp',
    '{{primeiro_nome}}, sua fatura de {{valor}} vence *hoje*. Evite juros e a suspensão do serviço: {{link}}',
    null, 'vencimento_hoje', ['primeiro_nome', 'valor', 'link']);
  add('atraso', 'Atraso leve', 'whatsapp',
    'Oi, {{primeiro_nome}}. Não identificamos o pagamento de {{valor}} vencido há {{dias_atraso}} dias. Regularize em 1 minuto pelo link: {{link}}',
    null, 'fatura_em_atraso', ['primeiro_nome', 'valor', 'dias_atraso', 'link']);
  add('proposta', 'Proposta de acordo', 'whatsapp',
    '{{primeiro_nome}}, preparamos uma condição especial para você quitar {{valor_atualizado}}: desconto à vista ou parcelado. Veja as opções e feche o acordo agora: {{link}}',
    null, 'proposta_acordo', ['primeiro_nome', 'valor_atualizado', 'link']);
  add('aviso_neg', 'Aviso de negativação', 'whatsapp',
    '{{primeiro_nome}}, o débito de {{valor_atualizado}} com {{credor}} será enviado aos órgãos de proteção ao crédito em {{prazo_negativacao}} dias. Evite: negocie agora em {{link}}',
    null, 'aviso_negativacao', ['primeiro_nome', 'valor_atualizado', 'credor', 'prazo_negativacao', 'link']);
  add('email', 'Cobrança por e-mail', 'email',
    'Olá, {{nome}}.\n\nConsta em aberto o valor de {{valor_atualizado}} referente a {{qtd_titulos}} fatura(s) com {{credor}}, a mais antiga vencida em {{vencimento}}.\n\nRegularize agora pelo link: {{link}}\n\nAtenciosamente,\n{{empresa}}',
    'Pendência financeira - {{credor}}');
  add('sms', 'SMS de atraso', 'sms', '{{empresa}}: fatura de {{valor}} em atraso. Regularize: {{link}}');
  add('notificacao', 'Notificação extrajudicial - padrão', 'notificacao', NOTIFICACAO_PADRAO, 'NOTIFICAÇÃO EXTRAJUDICIAL');
  add('notificacao_final', 'Notificação extrajudicial - última oportunidade', 'notificacao', NOTIFICACAO_FINAL, 'NOTIFICAÇÃO EXTRAJUDICIAL - ÚLTIMA OPORTUNIDADE');
  if (emp.modalidade === 'juridico') add('constituicao', 'Notificação de constituição em mora', 'notificacao', NOTIFICACAO_MORA, 'NOTIFICAÇÃO DE CONSTITUIÇÃO EM MORA');

  const e = db.prepare('INSERT INTO regua_etapas (empresa_id, nome, dias, acao, modelo_id, bureau, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const etapa = (nome, dias, acao, modelo = null, bureau = null) => e.run(empresaId, nome, dias, acao, modelo, bureau, t);
  if (emp.modalidade === 'departamento' || emp.modalidade === 'terceirizada') {
    etapa('Lembrete 3 dias antes', -3, 'whatsapp', ids.lembrete);
    etapa('Vence hoje', 0, 'whatsapp', ids.dia);
  }
  etapa('1 dia de atraso', 1, 'whatsapp', ids.atraso);
  etapa('E-mail de cobrança', 3, 'email', ids.email);
  etapa('Ligação do cobrador', 5, 'tarefa');
  if (emp.modalidade === 'departamento') etapa('Bloqueio no IXC', 15, 'bloqueio_ixc');
  etapa('Proposta de acordo', 10, 'whatsapp', ids.proposta);
  etapa('Notificação extrajudicial', 20, 'notificacao', ids.notificacao);
  etapa('Aviso de negativação', 30, 'whatsapp', ids.aviso_neg);
  etapa('Negativar no SPC', 40, 'negativar', null, 'spc');
  etapa('Oferta no Serasa Recupera', 60, 'oferta', null, 'serasa');
  if (emp.modalidade === 'terceirizada') etapa('Enviar para assessoria parceira', 90, 'parceiro');
  if (emp.modalidade === 'juridico') etapa('Encaminhar para ajuizamento', 120, 'juridico');

  const r = db.prepare('INSERT INTO comissao_regras (empresa_id, nome, dias_min, dias_max, percentual_bp) VALUES (?, ?, ?, ?, ?)');
  r.run(empresaId, 'Até 30 dias', 0, 30, 300);
  r.run(empresaId, '31 a 90 dias', 31, 90, 600);
  r.run(empresaId, '91 a 180 dias', 91, 180, 1000);
  r.run(empresaId, 'Acima de 180 dias', 181, null, 1500);
}

const NOTIFICACAO_PADRAO = `NOTIFICAÇÃO EXTRAJUDICIAL Nº {{numero_notificacao}}

{{cidade_empresa}}, {{data_extenso}}.

NOTIFICANTE: {{empresa}}, inscrita no CPF/CNPJ sob o nº {{empresa_documento}}, com endereço em {{empresa_endereco}}.

NOTIFICADO(A): {{nome}}, inscrito(a) no CPF/CNPJ sob o nº {{documento}}, residente em {{endereco_completo}}.

Prezado(a) Senhor(a),

Pela presente, a NOTIFICANTE vem, de forma amigável e extrajudicial, NOTIFICAR Vossa Senhoria de que constam em aberto os débitos abaixo, decorrentes do contrato {{contrato}}:

{{tabela_titulos}}

Valor original: {{valor}}
Valor atualizado (multa e juros contratuais): {{valor_atualizado}}

Fica Vossa Senhoria notificado(a) a regularizar a pendência no prazo de {{prazo_notificacao}} ({{prazo_notificacao_extenso}}) dias contados do recebimento desta, pelo link {{link}} ou pelos canais oficiais de atendimento.

O não atendimento a esta notificação poderá ensejar a inclusão do nome do(a) NOTIFICADO(A) nos cadastros de proteção ao crédito (SPC, Boa Vista e Serasa), nos termos do art. 43, § 2º, do Código de Defesa do Consumidor, bem como a adoção das medidas judiciais cabíveis para a cobrança do débito, acrescido de custas processuais e honorários advocatícios.

Caso o pagamento já tenha sido efetuado, pedimos que desconsidere esta notificação.

Atenciosamente,

{{empresa}}
{{empresa_telefone}}`;

const NOTIFICACAO_FINAL = `NOTIFICAÇÃO EXTRAJUDICIAL Nº {{numero_notificacao}} - ÚLTIMA OPORTUNIDADE

{{cidade_empresa}}, {{data_extenso}}.

À(o) Sr(a). {{nome}} - CPF/CNPJ {{documento}}
{{endereco_completo}}

Apesar dos contatos anteriores, permanece em aberto o débito de {{valor_atualizado}} (valor original {{valor}}), referente a {{qtd_titulos}} fatura(s), a mais antiga vencida em {{vencimento}} ({{dias_atraso}} dias de atraso).

Esta é a ÚLTIMA OPORTUNIDADE para a solução amigável. Oferecemos condição especial de quitação, válida por {{prazo_notificacao}} dias: acesse {{link}} e escolha pagamento à vista com desconto ou parcelamento.

Decorrido o prazo sem manifestação, o débito será encaminhado para negativação nos órgãos de proteção ao crédito e para cobrança judicial, sem novo aviso.

{{empresa}} - {{empresa_documento}}
{{empresa_telefone}}`;

const NOTIFICACAO_MORA = `NOTIFICAÇÃO DE CONSTITUIÇÃO EM MORA Nº {{numero_notificacao}}

{{cidade_empresa}}, {{data_extenso}}.

NOTIFICANTE: {{credor}}, por seus advogados ({{empresa}}).
NOTIFICADO(A): {{nome}} - CPF/CNPJ {{documento}} - {{endereco_completo}}

Pela presente, fica Vossa Senhoria CONSTITUÍDO(A) EM MORA, nos termos do art. 397, parágrafo único, do Código Civil, em relação às obrigações abaixo:

{{tabela_titulos}}

Débito atualizado: {{valor_atualizado}}.

Concede-se o prazo de {{prazo_notificacao}} ({{prazo_notificacao_extenso}}) dias para pagamento ou proposta de acordo pelo link {{link}}. Findo o prazo, serão adotadas as medidas judiciais cabíveis (ação de cobrança, monitória ou execução), com acréscimo de custas, honorários advocatícios de 20% e correção monetária.

{{empresa}}
{{empresa_telefone}}`;

module.exports = { abrir, transacao, lerConfig, gravarConfig, configPublica, novoToken, prepararEmpresa, modulosDe, CONFIG_PADRAO, SEGREDOS, MODULOS, MODALIDADES };
