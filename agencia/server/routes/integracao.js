'use strict';

// Pedido que um agente abre para um cliente também leva a identidade visual dele.
const { comIdentidade } = require('../lib/identidade');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { Router } = require('express');
const config = require('../config');
const { ErroNegocio } = require('../lib/erros');
const { resumo } = require('../lib/painel');
const metricas = require('../lib/metricas');
const sala = require('../lib/sala');
const { agora } = require('../db');
const v = require('../lib/validacao');

/**
 * API de integração (cabeçalho X-Api-Key = AGENCIA_API_KEY): para os agentes da agência enviarem as métricas
 * puxadas do Supermetrics / AdWhispr e lerem os saldos. Não mexe em dinheiro.
 */
module.exports = (db) => {
  const r = Router();

  r.use((req, _res, next) => {
    if (!config.apiKey) return next(new ErroNegocio('Integração desligada (defina AGENCIA_API_KEY).', 404));
    const a = Buffer.from(String(req.get('x-api-key') ?? ''));
    const b = Buffer.from(config.apiKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next(new ErroNegocio('Chave de API inválida.', 401));
    next();
  });

  const cliente = (slug) => {
    const c = db.prepare('SELECT * FROM clientes WHERE slug = ?').get(String(slug ?? ''));
    if (!c) throw new ErroNegocio('Cliente não encontrado.', 404);
    return c;
  };

  r.get('/clientes/:slug/resumo', (req, res) => res.json(resumo(db, cliente(req.params.slug), req.query.de || null, req.query.ate || null)));

  /** { linhas: [{ campanha: "<id_externo | nome | #id>", data, impressoes, alcance, cliques, conversoes, gasto, receita }] } */
  r.post('/clientes/:slug/metricas', (req, res) => {
    const c = cliente(req.params.slug);
    const linhas = Array.isArray(req.body?.linhas) ? req.body.linhas : null;
    if (!linhas?.length) throw new ErroNegocio('Envie "linhas".', 422);
    if (linhas.length > 20_000) throw new ErroNegocio('Envie até 20.000 linhas por vez.', 413);
    const cab = 'campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita';
    const csv = [cab, ...linhas.map((l) => [l.campanha, l.data, l.impressoes, l.alcance, l.cliques, l.conversoes, l.gasto, l.receita].map((x) => String(x ?? '').replace(/;/g, ' ')).join(';'))].join('\n');
    const { itens, erros } = metricas.lerCsv(db, c.id, csv);
    if (erros.length) throw new ErroNegocio(`Nada foi gravado: ${erros.length} linha(s) com problema.`, 422, { erros: erros.slice(0, 50) });
    res.json({ gravadas: metricas.gravar(db, itens, 'integracao') });
  });

  // ---------- Sala de Operação: os agentes contam o que estão fazendo ----------
  const funcionario = (chave) => {
    const f = db.prepare('SELECT * FROM funcionarios WHERE chave = ?').get(String(chave ?? ''));
    if (!f) throw new ErroNegocio('Funcionário não encontrado (use gerente, trafego-pago, criativos, social-media ou relatorios).', 404);
    return f;
  };
  const tarefa = (id) => {
    const t = db.prepare('SELECT * FROM tarefas WHERE id = ?').get(Number(id));
    if (!t) throw new ErroNegocio('Tarefa não encontrada.', 404);
    return t;
  };

  /** Fila de trabalho: pedidos e ajustes (com o comentário da dona). ?funcionario=&status=fila,ajustes */
  r.get('/sala/tarefas', (req, res) => {
    sala.sincronizar(db, { forcar: true });
    const status = String(req.query.status || 'fila,ajustes,trabalhando,aprovada').split(',').filter((s) => sala.STATUS.includes(s));
    const params = [...status];
    let sql = `SELECT * FROM tarefas WHERE status IN (${status.map(() => '?').join(',') || "''"})`;
    if (req.query.funcionario) { sql += ' AND funcionario = ?'; params.push(String(req.query.funcionario)); }
    if (req.query.cliente) { sql += ' AND cliente_slug = ?'; params.push(String(req.query.cliente)); }
    res.json({ tarefas: db.prepare(`${sql} ORDER BY CASE prioridade WHEN 'alta' THEN 0 ELSE 1 END, id`).all(...params) });
  });

  /** Sinal de vida: "estou fazendo X". Deixa o funcionário como trabalhando na sala por 20 minutos. */
  r.post('/sala/sinal', (req, res) => {
    const f = funcionario(req.body?.funcionario);
    const mensagem = v.opcional(req.body?.mensagem, 'a mensagem', 300);
    db.prepare('UPDATE funcionarios SET ultimo_sinal = ?, mensagem = COALESCE(?, mensagem) WHERE chave = ?').run(agora(), mensagem, f.chave);
    if (mensagem && mensagem !== f.mensagem) sala.registrarAtividade(db, { funcionario: f.chave, cliente_slug: req.body?.cliente ?? null, tipo: 'sinal', mensagem: `${f.nome}: ${mensagem}` });
    res.json({ ok: true });
  });

  /** O agente abre uma tarefa que ele mesmo vai fazer (ex.: o gerente dividindo um pedido). */
  r.post('/sala/tarefas', (req, res) => {
    const f = funcionario(req.body?.funcionario);
    const status = v.opcao(req.body?.status ?? 'fila', 'o status', ['fila', 'trabalhando']);
    const t = agora();
    const id = Number(db.prepare(`INSERT INTO tarefas (funcionario, cliente_slug, titulo, descricao, tipo, status, progresso, origem, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, 0, 'agente', ?, ?)`).run(f.chave, req.body?.cliente ? v.slug(req.body.cliente) : null, v.texto(req.body?.titulo, 'o título', 200),
      comIdentidade(v.opcional(req.body?.descricao, 'a descrição', 4000), req.body?.cliente ? v.slug(req.body.cliente) : null), v.opcional(req.body?.tipo, 'o tipo', 40), status, t, t).lastInsertRowid);
    sala.registrarAtividade(db, { funcionario: f.chave, tarefa_id: id, cliente_slug: req.body?.cliente ?? null, tipo: 'inicio', mensagem: `${f.nome} ${status === 'trabalhando' ? 'começou' : 'colocou na fila'}: "${req.body.titulo}"` });
    res.status(201).json({ tarefa: tarefa(id) });
  });

  /**
   * Andamento: { status, progresso, mensagem }. O agente NÃO aprova: 'aprovada' e 'ajustes' só pela dona na sala.
   * Entregas em arquivo mudam pelo próprio arquivo; aqui o agente só marca 'concluida' depois de executar algo já aprovado.
   */
  r.patch('/sala/tarefas/:id', (req, res) => {
    const t = tarefa(req.params.id);
    const b = req.body ?? {};
    const status = b.status === undefined ? t.status : v.opcao(b.status, 'o status', ['trabalhando', 'aguardando_aprovacao', 'concluida', 'cancelada']);
    if (status !== t.status) {
      if (t.origem === 'arquivo' && status !== 'concluida') throw new ErroNegocio('Entrega em arquivo: mude o status no cabeçalho do arquivo.', 422);
      if (status === 'concluida' && ['aguardando_aprovacao', 'ajustes'].includes(t.status)) throw new ErroNegocio('Ainda falta a aprovação da dona.', 409);
      if (status === 'concluida' && t.arquivo && t.status !== 'aprovada') throw new ErroNegocio('Só entrega aprovada pode ser concluída.', 409);
      if (['concluida', 'cancelada'].includes(t.status)) throw new ErroNegocio('Tarefa já encerrada.', 409);
    }
    const progresso = b.progresso === undefined ? (status === 'concluida' ? 100 : t.progresso) : v.inteiro(b.progresso, 'o progresso', { max: 100 });
    let mtime = t.arquivo_mtime;
    if (t.arquivo && status === 'concluida' && t.status !== 'concluida') {
      // Executado (ex.: post publicado): o arquivo passa a "publicado".
      const abs = sala.caminhoSeguro(t.arquivo);
      fs.writeFileSync(abs, sala.gravarCabecalho(fs.readFileSync(abs, 'utf8'), { status: 'publicado' }));
      mtime = fs.statSync(abs).mtimeMs;
    }
    db.prepare('UPDATE tarefas SET status = ?, progresso = ?, arquivo_mtime = ?, atualizado_em = ? WHERE id = ?').run(status, progresso, mtime, agora(), t.id);
    if (t.funcionario) db.prepare('UPDATE funcionarios SET ultimo_sinal = ?, mensagem = COALESCE(?, mensagem) WHERE chave = ?').run(agora(), b.mensagem ?? null, t.funcionario);
    const nome = sala.nomeDe(db, t.funcionario);
    if (status !== t.status) {
      sala.registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: 'status',
        mensagem: status === 'trabalhando' ? `${nome} começou "${t.titulo}"` : status === 'concluida' ? `${nome} concluiu "${t.titulo}"` : `${nome}: "${t.titulo}" ${sala.NOME_STATUS[status]}` });
    } else if (b.mensagem) {
      sala.registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: 'progresso', mensagem: `${nome}: ${String(b.mensagem).slice(0, 300)}` });
    }
    res.json({ tarefa: tarefa(t.id) });
  });

  return r;
};
