'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { agora, hoje, transacao } = require('../db');
const { ErroNegocio } = require('./erros');

/**
 * Sala de Operação — os funcionários-robôs da agência (os agentes de .claude/agents), as tarefas e as entregas.
 *
 * Três fontes de tarefa:
 *  - sala: pedidos feitos pela dona/equipe na tela ("Rui, faça o relatório da semana") — entram na fila;
 *  - agente: tarefas abertas e atualizadas pelos agentes pela API de integração (andamento, progresso);
 *  - arquivo: cada entrega salva em entregas/<cliente>/<pasta>/<arquivo>.md com o cabeçalho do CLAUDE.md
 *    (o status do arquivo manda: aguardando-aprovacao, aprovado, ajustes, publicado...).
 * Aprovar ou pedir ajustes na sala grava a decisão no próprio arquivo e em entregas/<cliente>/aprovacoes.md.
 */
const FUNCIONARIOS = [
  { chave: 'gerente', nome: 'Gil', cargo: 'Gerente de contas', cor: '#E0B000', descricao: 'Recebe os pedidos, divide o trabalho, revisa contra a base da marca e monta as aprovações.' },
  { chave: 'trafego-pago', nome: 'Tati', cargo: 'Tráfego pago', cor: '#E8590C', descricao: 'Revisa campanhas, acha desperdício de verba e propõe ajustes (nada sem aprovação).' },
  { chave: 'criativos', nome: 'Caio', cargo: 'Criativos', cor: '#D6336C', descricao: 'Escreve copies de anúncio, roteiros de Reels/TikTok e briefs de imagem.' },
  { chave: 'social-media', nome: 'Sol', cargo: 'Social media', cor: '#0CA678', descricao: 'Monta o calendário e os posts orgânicos da semana.' },
  { chave: 'relatorios', nome: 'Rui', cargo: 'Relatórios', cor: '#1C7ED6', descricao: 'Puxa os números e escreve o relatório semanal com a próxima ação.' },
];

/**
 * Chama os robôs agora (sem esperar o automático). Roda em segundo plano e não trava o portal;
 * o próprio expediente.sh garante um expediente por vez e sai sem gastar nada se a fila estiver vazia.
 */
let ultimoGatilho = 0;
function chamarRobos(motivo) {
  if (!config.expedienteCmd || Date.now() - ultimoGatilho < 3000) return false;
  ultimoGatilho = Date.now();
  try {
    const { spawn } = require('node:child_process');
    const filho = spawn(config.expedienteCmd, [], { detached: true, stdio: 'ignore', env: { ...process.env, AGENCIA_MOTIVO: motivo } });
    filho.on('error', (err) => console.error('[Agência] Não consegui chamar os robôs:', err.message));
    filho.unref();
    return true;
  } catch (err) {
    console.error('[Agência] Não consegui chamar os robôs:', err.message);
    return false;
  }
}

const STATUS = ['fila', 'trabalhando', 'aguardando_aprovacao', 'ajustes', 'aprovada', 'concluida', 'cancelada'];
const DO_ARQUIVO = { rascunho: 'trabalhando', 'aguardando-aprovacao': 'aguardando_aprovacao', ajustes: 'ajustes', aprovado: 'aprovada', publicado: 'concluida', 'no-ar': 'concluida', descartado: 'cancelada' };
const PARA_ARQUIVO = { aguardando_aprovacao: 'aguardando-aprovacao', ajustes: 'ajustes', aprovada: 'aprovado', concluida: 'publicado', cancelada: 'descartado', trabalhando: 'rascunho' };
const NOME_STATUS = { fila: 'na fila', trabalhando: 'trabalhando', aguardando_aprovacao: 'aguardando aprovação', ajustes: 'em ajustes', aprovada: 'aprovada', concluida: 'concluída', cancelada: 'cancelada' };

function criarFuncionarios(db) {
  const inserir = db.prepare('INSERT OR IGNORE INTO funcionarios (chave, nome, cargo, cor, descricao, ordem) VALUES (?, ?, ?, ?, ?, ?)');
  FUNCIONARIOS.forEach((f, i) => inserir.run(f.chave, f.nome, f.cargo, f.cor, f.descricao, i));
}

const nomeDe = (db, chave) => db.prepare('SELECT nome FROM funcionarios WHERE chave = ?').get(chave ?? '')?.nome ?? 'Alguém';

function registrarAtividade(db, { funcionario = null, tarefa_id = null, cliente_slug = null, tipo, mensagem, usuario_id = null }) {
  db.prepare('INSERT INTO atividades (funcionario, tarefa_id, cliente_slug, tipo, mensagem, usuario_id, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(funcionario, tarefa_id, cliente_slug, tipo, String(mensagem).slice(0, 500), usuario_id, agora());
}

// ---------------- Arquivos de entrega ----------------

/** Lê o cabeçalho "---\nchave: valor\n---" do arquivo. */
function lerCabecalho(texto) {
  const m = String(texto).match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out = {};
  for (const linha of m[1].split(/\r?\n/)) {
    const kv = linha.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].replace(/\s{2,}\(.*\)\s*$/, '').trim();
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } } else if (/^'.*'$/.test(v)) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

/** Troca (ou acrescenta) chaves no cabeçalho, mantendo o resto do arquivo igual. */
function gravarCabecalho(texto, mudancas) {
  const m = String(texto).match(/^(﻿?---\r?\n)([\s\S]*?)(\r?\n---)/);
  if (!m) throw new ErroNegocio('O arquivo não tem cabeçalho.', 422);
  let corpo = m[2];
  for (const [k, v] of Object.entries(mudancas)) {
    const valor = v === null ? null : /[:#"'\n]/.test(v) ? JSON.stringify(String(v).replace(/\n/g, ' ')) : String(v);
    const re = new RegExp(`^${k}:.*$`, 'm');
    if (valor === null) corpo = corpo.replace(new RegExp(`^${k}:.*(\\r?\\n)?`, 'm'), '');
    else if (re.test(corpo)) corpo = corpo.replace(re, `${k}: ${valor}`);
    else corpo = `${corpo}\n${k}: ${valor}`;
  }
  return m[1] + corpo.replace(/\n+$/, '') + m[3] + texto.slice(m[0].length);
}

/** Caminho absoluto seguro de um arquivo de entrega (sempre dentro da pasta de entregas). */
function caminhoSeguro(relativo) {
  const raiz = path.resolve(config.entregasDir);
  const abs = path.resolve(raiz, String(relativo ?? ''));
  if (!abs.startsWith(raiz + path.sep) || !abs.endsWith('.md')) throw new ErroNegocio('Arquivo fora da pasta de entregas.', 400);
  return abs;
}

let ultimaLeitura = 0;

/**
 * Lê entregas/<cliente>/<pasta>/*.md e atualiza as tarefas (uma por arquivo).
 * O arquivo é a fonte da verdade: se o agente mudou o status ou o texto, a sala acompanha.
 */
function sincronizar(db, { forcar = false } = {}) {
  if (!config.entregasDir || (!forcar && Date.now() - ultimaLeitura < 4000)) return;
  ultimaLeitura = Date.now();
  const raiz = path.resolve(config.entregasDir);
  if (!fs.existsSync(raiz)) return;
  const funcionarios = new Set(db.prepare('SELECT chave FROM funcionarios').all().map((f) => f.chave));
  const buscar = db.prepare('SELECT * FROM tarefas WHERE arquivo = ?');
  const vistos = new Set();
  for (const cliente of fs.readdirSync(raiz, { withFileTypes: true })) {
    if (!cliente.isDirectory() || cliente.name.startsWith('.') || cliente.name.startsWith('_')) continue;
    for (const pasta of fs.readdirSync(path.join(raiz, cliente.name), { withFileTypes: true })) {
      if (!pasta.isDirectory() || ['identidade', 'anexos'].includes(pasta.name) || pasta.name.startsWith('.') || pasta.name.startsWith('_')) continue;
      const dir = path.join(raiz, cliente.name, pasta.name);
      for (const arq of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!arq.isFile() || !arq.name.endsWith('.md')) continue;
        const abs = path.join(dir, arq.name);
        const rel = path.relative(raiz, abs).split(path.sep).join('/');
        vistos.add(rel);
        let st;
        try { st = fs.statSync(abs); } catch { continue; }
        const existente = buscar.get(rel);
        if (existente && existente.arquivo_mtime === st.mtimeMs) continue;
        const cab = lerCabecalho(fs.readFileSync(abs, 'utf8'));
        if (!cab) continue;
        const status = DO_ARQUIVO[cab.status] ?? 'trabalhando';
        const funcionario = funcionarios.has(cab.agente) ? cab.agente : null;
        const titulo = (cab.titulo || arq.name.replace(/\.md$/, '').replace(/[-_]/g, ' ')).slice(0, 200);
        const t = agora();
        transacao(db, () => {
          if (!existente) {
            const id = Number(db.prepare(`INSERT INTO tarefas (funcionario, cliente_slug, titulo, tipo, status, progresso, origem, arquivo, grupo, data_entrega, comentario, arquivo_mtime, criado_em, atualizado_em)
              VALUES (?, ?, ?, ?, ?, ?, 'arquivo', ?, ?, ?, ?, ?, ?, ?)`).run(funcionario, cliente.name, titulo, cab.tipo ?? null, status, status === 'trabalhando' ? 50 : 100,
              rel, pasta.name, cab.data ?? null, cab.ajustes ?? null, st.mtimeMs, t, t).lastInsertRowid);
            registrarAtividade(db, { funcionario, tarefa_id: id, cliente_slug: cliente.name, tipo: 'entrega',
              mensagem: status === 'aguardando_aprovacao' ? `${nomeDe(db, funcionario)} entregou "${titulo}" para aprovação` : `${nomeDe(db, funcionario)} criou "${titulo}" (${NOME_STATUS[status]})` });
          } else {
            db.prepare('UPDATE tarefas SET funcionario = ?, titulo = ?, tipo = ?, status = ?, grupo = ?, data_entrega = ?, comentario = COALESCE(?, comentario), arquivo_mtime = ?, atualizado_em = ? WHERE id = ?')
              .run(funcionario, titulo, cab.tipo ?? null, status, pasta.name, cab.data ?? null, cab.ajustes ?? null, st.mtimeMs, t, existente.id);
            if (existente.status !== status) {
              registrarAtividade(db, { funcionario, tarefa_id: existente.id, cliente_slug: cliente.name, tipo: 'status',
                mensagem: status === 'aguardando_aprovacao' && existente.status === 'ajustes' ? `${nomeDe(db, funcionario)} refez "${titulo}" e mandou de novo para aprovação` : `"${titulo}" agora está ${NOME_STATUS[status]}` });
            }
          }
        });
      }
    }
  }
  // Arquivo apagado: a tarefa sai da sala (fica como cancelada, com o histórico).
  for (const t of db.prepare("SELECT id, arquivo, titulo, funcionario, cliente_slug FROM tarefas WHERE origem = 'arquivo' AND status NOT IN ('cancelada')").all()) {
    if (!vistos.has(t.arquivo)) {
      db.prepare("UPDATE tarefas SET status = 'cancelada', atualizado_em = ? WHERE id = ?").run(agora(), t.id);
      registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: 'status', mensagem: `O arquivo de "${t.titulo}" foi removido` });
    }
  }
}

const IMAGENS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const VIDEOS = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
/** O que pode chegar como anexo de pedido (foto, logo, vídeo, áudio, PDF). */
const ANEXOS = { ...IMAGENS, ...VIDEOS, '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };

/** Imagens da entrega: na pasta do arquivo e nas subpastas (até 2 níveis), no máximo 40. Caminhos relativos à pasta de entregas. */
function imagensDaEntrega(tarefa) {
  if (!tarefa.arquivo || !config.entregasDir) return [];
  const raiz = path.resolve(config.entregasDir);
  let pasta;
  try { pasta = path.dirname(caminhoSeguro(tarefa.arquivo)); } catch { return []; }
  const out = [];
  const varrer = (dir, nivel) => {
    let itens = [];
    try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const i of itens.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= 40) return;
      const abs = path.join(dir, i.name);
      if (i.isDirectory() && nivel < 2 && !i.name.startsWith('.')) varrer(abs, nivel + 1);
      else if (i.isFile() && (IMAGENS[path.extname(i.name).toLowerCase()] || VIDEOS[path.extname(i.name).toLowerCase()])) out.push(path.relative(raiz, abs).split(path.sep).join('/'));
    }
  };
  varrer(pasta, 0);
  return out;
}

/** Caminho seguro de uma imagem dentro da pasta de entregas (e o tipo dela). */
function imagemSegura(relativo) {
  const raiz = path.resolve(config.entregasDir || '');
  const abs = path.resolve(raiz, String(relativo ?? ''));
  const tipo = ANEXOS[path.extname(abs).toLowerCase()];
  if (!config.entregasDir || !abs.startsWith(raiz + path.sep) || !tipo) throw new ErroNegocio('Imagem fora da pasta de entregas.', 400);
  if (!fs.existsSync(abs)) throw new ErroNegocio('Imagem não encontrada.', 404);
  return { abs, tipo };
}

/** Pasta dos anexos de um pedido: entregas/<cliente>/anexos/pedido-<id> (cliente "interno" quando não tem). */
function pastaAnexos(tarefa) {
  if (!config.entregasDir) throw new ErroNegocio('Anexos precisam da pasta de entregas neste servidor (AGENCIA_ENTREGAS_DIR).', 422);
  const raiz = path.resolve(config.entregasDir);
  const dir = path.join(raiz, tarefa.cliente_slug || 'interno', 'anexos', `pedido-${tarefa.id}`);
  if (!dir.startsWith(raiz + path.sep)) throw new ErroNegocio('Cliente inválido.', 400);
  return { raiz, dir };
}

/** Anexos enviados com o pedido (caminhos relativos à pasta de entregas). */
function anexosDoPedido(tarefa) {
  if (!config.entregasDir) return [];
  try {
    const { raiz, dir } = pastaAnexos(tarefa);
    return fs.readdirSync(dir, { withFileTypes: true }).filter((i) => i.isFile() && ANEXOS[path.extname(i.name).toLowerCase()])
      .map((i) => path.relative(raiz, path.join(dir, i.name)).split(path.sep).join('/')).sort();
  } catch { return []; }
}

/** Nome de arquivo seguro: sem pastas, sem acentos estranhos, com extensão permitida. */
function nomeAnexo(nome) {
  const base = path.basename(String(nome ?? '')).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-80);
  const ext = path.extname(base).toLowerCase();
  if (!base || !ANEXOS[ext]) throw new ErroNegocio('Tipo de arquivo não aceito. Envie foto (JPG, PNG, WEBP, SVG), vídeo (MP4, MOV), áudio ou PDF.', 415);
  return base;
}

function conteudo(tarefa) {
  if (!tarefa.arquivo) return null;
  try { return fs.readFileSync(caminhoSeguro(tarefa.arquivo), 'utf8'); } catch { return null; }
}

/** Uma linha no registro de aprovações do cliente (entregas/<cliente>/aprovacoes.md). */
function registrarNoArquivoDeAprovacoes(tarefa, acao, usuario, observacao) {
  if (!tarefa.cliente_slug || !config.entregasDir) return;
  const raiz = path.resolve(config.entregasDir);
  const arq = path.join(raiz, tarefa.cliente_slug, 'aprovacoes.md');
  if (!arq.startsWith(raiz + path.sep) || !fs.existsSync(path.dirname(arq))) return;
  if (!fs.existsSync(arq)) {
    fs.writeFileSync(arq, `# Aprovações — ${tarefa.cliente_slug}\n\n| Data | Item | Ação | Custo | Aprovado por | Executado em | Resultado / link |\n|---|---|---|---|---|---|---|\n`);
  }
  const esc = (t) => String(t ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.appendFileSync(arq, `| ${hoje()} | ${esc(tarefa.titulo)} (\`${esc(tarefa.arquivo ?? `tarefa #${tarefa.id}`)}\`) | ${esc(acao)} na Sala de Operação${observacao ? `: ${esc(observacao)}` : ''} | sem custo | ${esc(usuario.nome)} | — | — |\n`);
}

/**
 * Decisão da dona sobre uma tarefa que aguarda aprovação: 'aprovar' ou 'ajustes' (com comentário).
 * Aprovar o conteúdo aqui não publica nada: a execução (postar, subir anúncio) continua com o agente e com a confirmação da ferramenta.
 */
function decidir(db, usuario, id, acao, comentario) {
  const t = db.prepare('SELECT * FROM tarefas WHERE id = ?').get(id);
  if (!t) throw new ErroNegocio('Tarefa não encontrada.', 404);
  if (t.status !== 'aguardando_aprovacao') throw new ErroNegocio(`Esta tarefa está ${NOME_STATUS[t.status]}, não aguardando aprovação.`, 409);
  if (acao === 'ajustes' && !String(comentario ?? '').trim()) throw new ErroNegocio('Diga o que precisa mudar.', 422);
  // aprovar → aprovada; ajustes → volta para o robô refazer; reprovar → descartado (o robô não refaz).
  const novo = { aprovar: 'aprovada', ajustes: 'ajustes', reprovar: 'cancelada' }[acao];
  if (!novo) throw new ErroNegocio('Decisão inválida.', 422);
  const nota = acao === 'aprovar' ? null : (String(comentario ?? '').trim().slice(0, 1000) || null);
  if (t.arquivo) {
    const abs = caminhoSeguro(t.arquivo);
    const texto = fs.readFileSync(abs, 'utf8');
    fs.writeFileSync(abs, gravarCabecalho(texto, {
      status: PARA_ARQUIVO[novo],
      ajustes: acao === 'ajustes' ? nota : null,
      reprovado_motivo: acao === 'reprovar' ? (nota ?? 'sem motivo informado') : null,
      aprovado_por: acao === 'aprovar' ? usuario.nome : null,
      aprovado_em: acao === 'aprovar' ? hoje() : null,
    }));
  }
  const mtime = t.arquivo ? fs.statSync(caminhoSeguro(t.arquivo)).mtimeMs : null;
  db.prepare('UPDATE tarefas SET status = ?, comentario = ?, decidida_por = ?, decidida_em = ?, arquivo_mtime = COALESCE(?, arquivo_mtime), atualizado_em = ? WHERE id = ?')
    .run(novo, nota, usuario.id, agora(), mtime, agora(), t.id);
  const ACAO = { aprovar: 'conteúdo aprovado', ajustes: 'ajustes pedidos', reprovar: 'reprovado' };
  registrarNoArquivoDeAprovacoes(t, ACAO[acao], usuario, nota);
  const MSG = {
    aprovar: `${usuario.nome} aprovou "${t.titulo}"`,
    ajustes: `${usuario.nome} pediu ajustes em "${t.titulo}": ${nota}`,
    reprovar: `${usuario.nome} reprovou "${t.titulo}"${nota ? `: ${nota}` : ''}`,
  };
  registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: acao === 'aprovar' ? 'aprovacao' : acao, usuario_id: usuario.id, mensagem: MSG[acao] });
  return db.prepare('SELECT * FROM tarefas WHERE id = ?').get(t.id);
}

/** Situação de cada funcionário, calculada pelas tarefas e pelo último sinal. */
function situacao(db) {
  sincronizar(db);
  const funcionarios = db.prepare('SELECT * FROM funcionarios ORDER BY ordem').all();
  const tarefas = db.prepare(`SELECT t.*, u.nome AS decidida_por_nome FROM tarefas t LEFT JOIN usuarios u ON u.id = t.decidida_por
    WHERE t.status IN ('fila','trabalhando','aguardando_aprovacao','ajustes') OR t.atualizado_em >= ?
    ORDER BY CASE t.prioridade WHEN 'alta' THEN 0 ELSE 1 END, t.id`).all(new Date(Date.now() - 7 * 86_400_000).toISOString());
  const corte = Date.now() - 20 * 60_000;
  // Miniaturas para validar direto na lista "Esperando você".
  for (const t of tarefas) if (t.status === 'aguardando_aprovacao' && t.arquivo) t.imagens = imagensDaEntrega(t).slice(0, 8);
  return {
    funcionarios: funcionarios.map((f) => {
      const minhas = tarefas.filter((t) => t.funcionario === f.chave);
      const atual = minhas.find((t) => t.status === 'trabalhando') ?? null;
      const ativo = f.ultimo_sinal && Date.parse(f.ultimo_sinal) > corte;
      const conta = (s) => minhas.filter((t) => t.status === s).length;
      const estado = atual || ativo ? 'trabalhando' : conta('aguardando_aprovacao') ? 'esperando' : conta('fila') || conta('ajustes') ? 'com_fila' : 'livre';
      return { ...f, estado, tarefa_atual: atual, fila: conta('fila'), ajustes: conta('ajustes'), aguardando: conta('aguardando_aprovacao'),
        feitas_7d: minhas.filter((t) => ['aprovada', 'concluida'].includes(t.status)).length };
    }),
    tarefas,
    atividades: db.prepare(`SELECT a.*, f.nome AS funcionario_nome, f.cor FROM atividades a LEFT JOIN funcionarios f ON f.chave = a.funcionario
      ORDER BY a.id DESC LIMIT 60`).all(),
    agora: agora(),
    entregas_lidas: Boolean(config.entregasDir && fs.existsSync(path.resolve(config.entregasDir))),
  };
}

module.exports = { chamarRobos, imagensDaEntrega, anexosDoPedido, pastaAnexos, nomeAnexo, VIDEOS, imagemSegura, caminhoSeguro, FUNCIONARIOS, STATUS, NOME_STATUS, criarFuncionarios, registrarAtividade, sincronizar, situacao, decidir, conteudo, lerCabecalho, gravarCabecalho, nomeDe };
