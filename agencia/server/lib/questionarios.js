'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const sala = require('./sala');

const DIAS_VALIDO = 30;

/**
 * Perguntas para o cliente tiradas do texto da entrega: a seção "Perguntas para o cliente" (lista numerada ou com "-").
 * Sem essa seção, usa as linhas marcadas com [PREENCHER] / [CONFIRMAR] como ponto de partida (a dona revisa antes de enviar).
 */
function sugerirPerguntas(texto) {
  const md = String(texto ?? '').replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\s*/, '');
  const linhas = md.split(/\r?\n/);
  const limpar = (l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim();
  const out = [];
  const inicio = linhas.findIndex((l) => /^#{1,6}\s+.*perguntas?\b/i.test(l));
  if (inicio >= 0) {
    for (const l of linhas.slice(inicio + 1)) {
      if (/^#{1,6}\s/.test(l)) break;
      if (/^\s*(?:[-*]|\d+[.)])\s+/.test(l)) out.push(limpar(l));
    }
  }
  if (!out.length) {
    for (const l of linhas) {
      if (!/\[(PREENCHER|CONFIRMAR)/i.test(l)) continue;
      // Linha de tabela: "| 1 | Nome correto do produto | [CONFIRMAR] |" → "Nome correto do produto"
      const cel = l.includes('|') ? l.split('|').map((c) => c.trim()).filter((c) => c && !/^\d+$/.test(c) && !/^\[(PREENCHER|CONFIRMAR)/i.test(c)) : [];
      const t = limpar(cel[0] ?? l).replace(/\[(PREENCHER|CONFIRMAR)[^\]]*\]/gi, '').replace(/\s{2,}/g, ' ').replace(/[:—–-]\s*$/, '').trim();
      if (t.length > 3 && !out.includes(t)) out.push(t);
    }
  }
  return out.filter(Boolean).slice(0, 25).map((p) => p.slice(0, 300));
}

function criar(db, usuario, tarefaId, perguntas) {
  const t = db.prepare('SELECT * FROM tarefas WHERE id = ?').get(tarefaId);
  if (!t) throw new ErroNegocio('Tarefa não encontrada.', 404);
  const lista = (Array.isArray(perguntas) ? perguntas : String(perguntas ?? '').split(/\r?\n/))
    .map((p) => String(p).replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim()).filter(Boolean).slice(0, 25).map((p) => p.slice(0, 300));
  if (!lista.length) throw new ErroNegocio('Escreva pelo menos uma pergunta.', 422);
  // Um questionário aberto por entrega: o novo substitui o anterior.
  db.prepare("UPDATE questionarios SET status = 'cancelado' WHERE tarefa_id = ? AND status = 'aberto'").run(t.id);
  const token = crypto.randomBytes(18).toString('base64url');
  const expira = new Date(Date.now() + DIAS_VALIDO * 86_400_000).toISOString();
  db.prepare('INSERT INTO questionarios (tarefa_id, token, titulo, perguntas, criado_por, criado_em, expira_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(t.id, token, t.titulo, JSON.stringify(lista), usuario.id, agora(), expira);
  sala.registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: 'pedido', usuario_id: usuario.id,
    mensagem: `${usuario.nome} enviou ${lista.length} pergunta(s) ao cliente sobre "${t.titulo}"` });
  return { token, perguntas: lista, expira_em: expira };
}

const doTarefa = (db, tarefaId) => db.prepare("SELECT id, token, status, perguntas, respostas, respondente, criado_em, respondido_em, expira_em FROM questionarios WHERE tarefa_id = ? AND status <> 'cancelado' ORDER BY id DESC LIMIT 1").get(tarefaId) ?? null;

function porToken(db, token) {
  const q = db.prepare('SELECT * FROM questionarios WHERE token = ?').get(String(token ?? ''));
  if (!q || q.status === 'cancelado') throw new ErroNegocio('Este link de perguntas não existe ou foi substituído por um mais novo.', 404);
  if (q.status === 'aberto' && Date.parse(q.expira_em) < Date.now()) throw new ErroNegocio('Este link de perguntas expirou. Peça um novo à agência.', 410);
  return q;
}

/**
 * O cliente respondeu: as respostas vão para o robô que fez a entrega. Se a entrega está esperando aprovação, ela volta para
 * "ajustes" com as respostas (o robô refaz no mesmo arquivo); se não, vira um pedido novo na fila do mesmo robô.
 */
function responder(db, token, nome, respostas, { interno = false } = {}) {
  const q = porToken(db, token);
  if (q.status === 'respondido') throw new ErroNegocio('Estas perguntas já foram respondidas. Obrigado!', 409);
  const perguntas = JSON.parse(q.perguntas);
  const r = (Array.isArray(respostas) ? respostas : []).slice(0, perguntas.length).map((x) => String(x ?? '').trim().slice(0, 2000));
  if (!r.some(Boolean)) throw new ErroNegocio('Responda pelo menos uma pergunta.', 422);
  const quem = String(nome ?? '').trim().slice(0, 120) || 'Cliente';
  const rotulo = interno ? `Respostas do cliente (preenchidas por ${quem}, da agência)` : `Respostas do cliente (${quem})`;
  const texto = `${rotulo}: ${perguntas.map((p, i) => `${i + 1}. ${p} → ${r[i] || '(sem resposta)'}`).join(' | ')}`.slice(0, 4000);
  const t = db.prepare('SELECT * FROM tarefas WHERE id = ?').get(q.tarefa_id);
  transacao(db, () => {
    db.prepare("UPDATE questionarios SET status = 'respondido', respostas = ?, respondente = ?, respondido_em = ? WHERE id = ?").run(JSON.stringify(r), quem, agora(), q.id);
    if (t && t.status === 'aguardando_aprovacao' && t.arquivo) {
      const abs = sala.caminhoSeguro(t.arquivo);
      fs.writeFileSync(abs, sala.gravarCabecalho(fs.readFileSync(abs, 'utf8'), { status: 'ajustes', ajustes: texto }));
      db.prepare("UPDATE tarefas SET status = 'ajustes', comentario = ?, arquivo_mtime = ?, atualizado_em = ? WHERE id = ?").run(texto, fs.statSync(abs).mtimeMs, agora(), t.id);
    } else if (t) {
      db.prepare(`INSERT INTO tarefas (funcionario, cliente_slug, titulo, descricao, status, prioridade, origem, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, 'fila', 'alta', 'sala', ?, ?)`).run(t.funcionario, t.cliente_slug, `Continuar "${t.titulo}" com as respostas do cliente`.slice(0, 200), texto, agora(), agora());
    }
    sala.registrarAtividade(db, { funcionario: t?.funcionario ?? null, tarefa_id: t?.id ?? null, cliente_slug: t?.cliente_slug ?? null, tipo: 'ajustes',
      mensagem: `${quem} ${interno ? 'preencheu as pendências' : 'respondeu as perguntas'} de "${q.titulo}" — ${sala.nomeDe(db, t?.funcionario)} vai continuar` });
  });
  sala.chamarRobos('respostas');
  return { ok: true };
}

/** A própria dona (ou a equipe) preenche as pendências da entrega, sem link: mesmo caminho das respostas do cliente. */
function preencherInterno(db, usuario, tarefaId, perguntas, respostas) {
  const { token } = criar(db, usuario, tarefaId, perguntas);
  return responder(db, token, usuario.nome, respostas, { interno: true });
}

module.exports = { sugerirPerguntas, criar, doTarefa, porToken, responder, preencherInterno };
