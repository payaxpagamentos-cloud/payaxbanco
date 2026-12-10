'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashSenha } = require('./lib/senha');

// Valores em centavos (inteiros). Horários da agenda em minutos desde a meia-noite (fuso do salão) e datas 'AAAA-MM-DD'.
// Carimbos de tempo (criado_em etc.) em ISO 8601 (UTC).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS profissionais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  especialidade TEXT,
  telefone TEXT,
  cor TEXT NOT NULL DEFAULT '#36d6a8',
  comissao_pct REAL NOT NULL DEFAULT 40 CHECK (comissao_pct BETWEEN 0 AND 100),
  agenda_online INTEGER NOT NULL DEFAULT 1,
  ativo INTEGER NOT NULL DEFAULT 1,
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  perfil TEXT NOT NULL CHECK (perfil IN ('admin','recepcao','profissional')),
  profissional_id INTEGER REFERENCES profissionais(id),
  ativo INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em TEXT NOT NULL,
  CHECK (perfil <> 'profissional' OR profissional_id IS NOT NULL)
);

-- Expediente semanal de cada profissional (dia 0 = domingo). Sem linha no dia = folga.
CREATE TABLE IF NOT EXISTS expedientes (
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id) ON DELETE CASCADE,
  dia_semana INTEGER NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
  inicio_min INTEGER NOT NULL,
  fim_min INTEGER NOT NULL,
  pausa_inicio_min INTEGER,
  pausa_fim_min INTEGER,
  PRIMARY KEY (profissional_id, dia_semana),
  CHECK (fim_min > inicio_min)
);

CREATE TABLE IF NOT EXISTS servicos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'Geral',
  descricao TEXT,
  duracao_min INTEGER NOT NULL CHECK (duracao_min BETWEEN 5 AND 600),
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  -- Comissão própria do serviço; vazio usa a do profissional.
  comissao_pct REAL CHECK (comissao_pct IS NULL OR comissao_pct BETWEEN 0 AND 100),
  agenda_online INTEGER NOT NULL DEFAULT 1,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profissional_servicos (
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id) ON DELETE CASCADE,
  servico_id INTEGER NOT NULL REFERENCES servicos(id) ON DELETE CASCADE,
  PRIMARY KEY (profissional_id, servico_id)
);

CREATE TABLE IF NOT EXISTS produtos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  marca TEXT,
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  custo_centavos INTEGER NOT NULL DEFAULT 0 CHECK (custo_centavos >= 0),
  estoque INTEGER NOT NULL DEFAULT 0,
  estoque_minimo INTEGER NOT NULL DEFAULT 0,
  comissao_pct REAL NOT NULL DEFAULT 10 CHECK (comissao_pct BETWEEN 0 AND 100),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  telefone TEXT UNIQUE,
  email TEXT,
  nascimento TEXT,
  observacoes TEXT,
  origem TEXT NOT NULL DEFAULT 'balcao' CHECK (origem IN ('balcao','whatsapp')),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

-- Agendamento = comanda: os itens (serviços e produtos) e a baixa ficam nele.
CREATE TABLE IF NOT EXISTS agendamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id),
  data TEXT NOT NULL,
  inicio_min INTEGER NOT NULL CHECK (inicio_min BETWEEN 0 AND 1439),
  fim_min INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'agendado'
    CHECK (status IN ('agendado','confirmado','em_atendimento','concluido','cancelado','faltou')),
  origem TEXT NOT NULL DEFAULT 'sistema' CHECK (origem IN ('sistema','whatsapp','encaixe')),
  observacoes TEXT,
  subtotal_centavos INTEGER NOT NULL DEFAULT 0,
  desconto_centavos INTEGER NOT NULL DEFAULT 0,
  acrescimo_centavos INTEGER NOT NULL DEFAULT 0,
  total_centavos INTEGER NOT NULL DEFAULT 0,
  confirmado_em TEXT,
  iniciado_em TEXT,
  concluido_em TEXT,
  concluido_por INTEGER REFERENCES usuarios(id),
  cancelado_em TEXT,
  motivo_cancelamento TEXT,
  lembrete_em TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL,
  CHECK (fim_min > inicio_min AND fim_min <= 1440)
);
CREATE INDEX IF NOT EXISTS ix_agendamentos_data ON agendamentos(data, profissional_id);
CREATE INDEX IF NOT EXISTS ix_agendamentos_cliente ON agendamentos(cliente_id);

CREATE TABLE IF NOT EXISTS agendamento_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('servico','produto')),
  servico_id INTEGER REFERENCES servicos(id),
  produto_id INTEGER REFERENCES produtos(id),
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id),
  descricao TEXT NOT NULL,
  quantidade INTEGER NOT NULL DEFAULT 1 CHECK (quantidade > 0),
  duracao_min INTEGER NOT NULL DEFAULT 0,
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  comissao_pct REAL NOT NULL DEFAULT 0,
  -- Preenchida na baixa, já proporcional ao desconto/acréscimo.
  comissao_centavos INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_itens_agendamento ON agendamento_itens(agendamento_id);

-- Folgas, férias, feriados e horários bloqueados. profissional_id vazio = salão inteiro.
CREATE TABLE IF NOT EXISTS bloqueios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profissional_id INTEGER REFERENCES profissionais(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  inicio_min INTEGER NOT NULL DEFAULT 0,
  fim_min INTEGER NOT NULL DEFAULT 1440,
  motivo TEXT,
  criado_em TEXT NOT NULL,
  CHECK (fim_min > inicio_min)
);
CREATE INDEX IF NOT EXISTS ix_bloqueios_data ON bloqueios(data);

-- Caixa: entradas da baixa (uma por forma de pagamento) e lançamentos avulsos (despesas, sangrias, suprimentos).
CREATE TABLE IF NOT EXISTS caixa (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada','saida')),
  forma TEXT NOT NULL CHECK (forma IN ('dinheiro','pix','debito','credito','outro')),
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'atendimento',
  agendamento_id INTEGER REFERENCES agendamentos(id),
  estornado INTEGER NOT NULL DEFAULT 0,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_caixa_data ON caixa(data);

-- Pagamento das comissões aos profissionais.
CREATE TABLE IF NOT EXISTS comissoes_pagas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profissional_id INTEGER NOT NULL REFERENCES profissionais(id),
  de TEXT NOT NULL,
  ate TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
  observacao TEXT,
  pago_por INTEGER REFERENCES usuarios(id),
  pago_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS configuracoes (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

-- Conversa do robô por telefone (estado do fluxo de agendamento).
CREATE TABLE IF NOT EXISTS whatsapp_conversas (
  telefone TEXT PRIMARY KEY,
  nome TEXT,
  cliente_id INTEGER REFERENCES clientes(id),
  estado TEXT NOT NULL DEFAULT 'inicio',
  contexto TEXT NOT NULL DEFAULT '{}',
  humano INTEGER NOT NULL DEFAULT 0,
  nao_lidas INTEGER NOT NULL DEFAULT 0,
  ultima_mensagem TEXT,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_mensagens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telefone TEXT NOT NULL,
  direcao TEXT NOT NULL CHECK (direcao IN ('entrada','saida')),
  texto TEXT NOT NULL,
  autor TEXT NOT NULL DEFAULT 'robo' CHECK (autor IN ('cliente','robo','equipe','sistema')),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','pendente','erro','simulado')),
  erro TEXT,
  id_externo TEXT,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_mensagens_telefone ON whatsapp_mensagens(telefone, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mensagens_externo ON whatsapp_mensagens(id_externo) WHERE id_externo IS NOT NULL;

-- ---------- Módulo opcional: fidelidade (pontos e recompensas) ----------
CREATE TABLE IF NOT EXISTS recompensas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  pontos INTEGER NOT NULL CHECK (pontos > 0),
  -- 'desconto': abate valor_centavos; 'servico': o serviço sai de graça (precisa estar na comanda).
  tipo TEXT NOT NULL CHECK (tipo IN ('desconto','servico')),
  valor_centavos INTEGER NOT NULL DEFAULT 0 CHECK (valor_centavos >= 0),
  servico_id INTEGER REFERENCES servicos(id),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL,
  CHECK (tipo <> 'servico' OR servico_id IS NOT NULL)
);

-- Extrato de pontos: o saldo é a soma. Ganho e resgate na baixa; estorno desfaz os dois; ajuste manual.
CREATE TABLE IF NOT EXISTS fidelidade_movimentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('ganho','resgate','estorno','ajuste')),
  pontos INTEGER NOT NULL,
  descricao TEXT NOT NULL,
  agendamento_id INTEGER REFERENCES agendamentos(id),
  recompensa_id INTEGER REFERENCES recompensas(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_fidelidade_cliente ON fidelidade_movimentos(cliente_id);

-- ---------- Módulo opcional: planos de assinatura (clube mensal) ----------
CREATE TABLE IF NOT EXISTS planos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  descricao TEXT,
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  -- Desconto em serviços e produtos que não estão inclusos no plano.
  desconto_servicos_pct REAL NOT NULL DEFAULT 0 CHECK (desconto_servicos_pct BETWEEN 0 AND 100),
  desconto_produtos_pct REAL NOT NULL DEFAULT 0 CHECK (desconto_produtos_pct BETWEEN 0 AND 100),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL
);

-- Serviços inclusos por mês (quantidade 0 = ilimitado).
CREATE TABLE IF NOT EXISTS plano_servicos (
  plano_id INTEGER NOT NULL REFERENCES planos(id) ON DELETE CASCADE,
  servico_id INTEGER NOT NULL REFERENCES servicos(id),
  quantidade INTEGER NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
  PRIMARY KEY (plano_id, servico_id)
);

CREATE TABLE IF NOT EXISTS assinaturas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  plano_id INTEGER NOT NULL REFERENCES planos(id),
  status TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa','suspensa','cancelada')),
  inicio TEXT NOT NULL,
  dia_vencimento INTEGER NOT NULL CHECK (dia_vencimento BETWEEN 1 AND 28),
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  observacoes TEXT,
  cancelada_em TEXT,
  criado_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_assinaturas_cliente ON assinaturas(cliente_id);

CREATE TABLE IF NOT EXISTS mensalidades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assinatura_id INTEGER NOT NULL REFERENCES assinaturas(id),
  competencia TEXT NOT NULL,
  vencimento TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL CHECK (valor_centavos >= 0),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','paga','cancelada')),
  forma TEXT,
  pago_em TEXT,
  pago_por INTEGER REFERENCES usuarios(id),
  UNIQUE (assinatura_id, competencia)
);

-- Serviços usados pela assinatura em cada mês (controla o limite do plano).
CREATE TABLE IF NOT EXISTS assinatura_usos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assinatura_id INTEGER NOT NULL REFERENCES assinaturas(id),
  agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id),
  item_id INTEGER NOT NULL REFERENCES agendamento_itens(id) ON DELETE CASCADE,
  servico_id INTEGER NOT NULL REFERENCES servicos(id),
  competencia TEXT NOT NULL,
  criado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_usos_assinatura ON assinatura_usos(assinatura_id, competencia);

-- Pedido de encaixe feito pelo cliente no WhatsApp (a recepção aprova ou recusa).
CREATE TABLE IF NOT EXISTS pedidos_encaixe (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telefone TEXT NOT NULL,
  cliente_id INTEGER REFERENCES clientes(id),
  nome TEXT,
  servico_id INTEGER NOT NULL REFERENCES servicos(id),
  profissional_id INTEGER REFERENCES profissionais(id),
  data TEXT NOT NULL,
  inicio_min INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovado','recusado')),
  agendamento_id INTEGER REFERENCES agendamentos(id),
  criado_em TEXT NOT NULL,
  respondido_em TEXT
);
CREATE INDEX IF NOT EXISTS ix_encaixe_status ON pedidos_encaixe(status, data);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES usuarios(id),
  acao TEXT NOT NULL,
  detalhes TEXT,
  criado_em TEXT NOT NULL
);
`;

const MSG_CONFIRMACAO_ANTIGA = '✅ Agendamento registrado!\n\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {salao} {endereco}\n\nSe precisar, é só mandar *menu* para remarcar ou cancelar.';

/** Configurações e valores iniciais. Textos das mensagens aceitam {cliente}, {servico}, {profissional}, {data}, {hora}, {salao}, {endereco}. */
const PADROES = {
  salao_nome: 'Studio Glamour',
  salao_endereco: '',
  salao_telefone: '',
  intervalo_agenda_min: '30',
  antecedencia_min: '60',
  dias_agendamento: '14',
  formas_pagamento: 'dinheiro,pix,debito,credito',
  evolution_url: config.evolution.url,
  evolution_apikey: config.evolution.apikey,
  evolution_instancia: config.evolution.instancia,
  publico_url: '',
  robo_ativo: '1',
  confirmar_automatico: '0',
  avisar_agendamento: '1',
  lembrete_ativo: '1',
  lembrete_horas: '24',
  pos_atendimento_ativo: '0',
  // Encaixe pedido pelo cliente no WhatsApp, aprovado pela recepção.
  encaixe_whatsapp: '1',
  // Falta automática: passou a tolerância sem o cliente chegar, o horário é cancelado e fica registrado como falta.
  falta_automatica: '1',
  falta_tolerancia_min: '10',
  // Módulos opcionais.
  modulo_fidelidade: '0',
  fidelidade_pontos_por_real: '1',
  fidelidade_avisar: '1',
  modulo_assinatura: '0',
  assinatura_tolerancia_dias: '5',
  assinatura_comissao: 'tabela',
  msg_boas_vindas: 'Olá, {cliente}! 💇 Bem-vindo(a) ao *{salao}*.',
  msg_confirmacao: '✅ *Ficou marcado!*\n\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {salao} {endereco}\n\nSe precisar, é só mandar *menu* para remarcar ou cancelar.',
  msg_lembrete: 'Oi, {cliente}! Lembrete do seu horário no *{salao}*:\n\n*{servico}* com {profissional}\n📅 {data} às {hora}\n\nResponda *1* para confirmar ou *2* para cancelar.',
  msg_cancelamento: 'Seu agendamento de *{servico}* em {data} às {hora} foi cancelado. Quando quiser remarcar, mande *menu*. 💜',
  msg_pontos: '⭐ Você ganhou *{pontos} pontos* no {salao}! Seu saldo agora é de *{saldo} pontos*. Mande *menu* e escolha *Meus pontos* para ver as recompensas.',
  msg_encaixe_pedido: '🙋 Pedido de encaixe enviado!\n\n*{servico}*\n📅 {data}, por volta das *{hora}*\n\nA recepção vai verificar a agenda e te responde aqui em instantes.',
  msg_encaixe_aprovado: '✅ *Encaixe confirmado!*\n\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {salao} {endereco}\n\nTe esperamos! 💜',
  msg_encaixe_recusado: 'Oi, {cliente}! Infelizmente não conseguimos encaixar *{servico}* em {data} por volta das {hora}. 😕 Mande *menu* e escolha *Agendar* para ver os horários livres.',
  msg_falta: 'Oi, {cliente}. Seu horário de *{servico}* hoje às {hora} foi cancelado, porque passou a tolerância de {tolerancia} minutos. Quando quiser remarcar, é só mandar *menu*. 💜',
  msg_pos_atendimento: 'Obrigado pela visita, {cliente}! Esperamos você de volta no *{salao}*. ✨',
};

/** Abre (e cria/migra) o banco de um salão. `criarAdmin`: no modo de um salão só, cria o administrador inicial. */
function abrir(arquivo = config.dbFile, { criarAdmin = true } = {}) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (arquivo !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrar(db);
  const agora = new Date().toISOString();
  const inserirConfig = db.prepare('INSERT OR IGNORE INTO configuracoes (chave, valor) VALUES (?, ?)');
  for (const [k, v] of Object.entries(PADROES)) inserirConfig.run(k, v);
  // Salões que ainda usam o texto de confirmação antigo (sem edição) passam a usar o novo, com a marca.
  db.prepare("UPDATE configuracoes SET valor = ? WHERE chave = 'msg_confirmacao' AND valor = ?").run(PADROES.msg_confirmacao, MSG_CONFIRMACAO_ANTIGA);
  // Token secreto que autentica as chamadas da Evolution ao webhook.
  inserirConfig.run('webhook_token', crypto.randomBytes(18).toString('base64url'));
  if (criarAdmin && !db.prepare('SELECT 1 FROM usuarios LIMIT 1').get()) {
    db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, criado_em) VALUES (?, ?, ?, 'admin', ?)")
      .run(config.admin.nome, config.admin.email, hashSenha(config.admin.senha), agora);
  }
  return db;
}

/** Colunas incluídas depois da primeira versão (bancos já instalados recebem com ALTER TABLE). */
const COLUNAS = {
  agendamentos: {
    desconto_assinatura_centavos: 'INTEGER NOT NULL DEFAULT 0',
    desconto_fidelidade_centavos: 'INTEGER NOT NULL DEFAULT 0',
    assinatura_id: 'INTEGER REFERENCES assinaturas(id)',
    recompensa_id: 'INTEGER REFERENCES recompensas(id)',
  },
  agendamento_itens: { desconto_assinatura_centavos: 'INTEGER NOT NULL DEFAULT 0', coberto_assinatura: 'INTEGER NOT NULL DEFAULT 0' },
  caixa: { mensalidade_id: 'INTEGER REFERENCES mensalidades(id)' },
};
function migrar(db) {
  for (const [tabela, cols] of Object.entries(COLUNAS)) {
    const existentes = new Set(db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name));
    for (const [col, tipo] of Object.entries(cols)) if (!existentes.has(col)) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${col} ${tipo}`);
  }
}

/** Transação simples: confirma se fn termina, desfaz se lançar erro. */
const emTransacao = new WeakSet();
/** Executa fn numa transação. Chamadas aninhadas fazem parte da transação de fora. */
function transacao(db, fn) {
  if (emTransacao.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  emTransacao.add(db);
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    emTransacao.delete(db);
  }
}

const lerConfig = (db) => Object.fromEntries(db.prepare('SELECT chave, valor FROM configuracoes').all().map((r) => [r.chave, r.valor]));
const salvarConfig = (db, chave, valor) => db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor')
  .run(chave, String(valor ?? ''));

function auditar(db, usuarioId, acao, detalhes) {
  db.prepare('INSERT INTO auditoria (usuario_id, acao, detalhes, criado_em) VALUES (?, ?, ?, ?)')
    .run(usuarioId ?? null, acao, detalhes ? JSON.stringify(detalhes) : null, new Date().toISOString());
}

module.exports = { abrir, transacao, lerConfig, salvarConfig, auditar, PADROES, SCHEMA };
