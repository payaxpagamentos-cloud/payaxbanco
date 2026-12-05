'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Router } = require('express');
const config = require('../config');
const { agora } = require('../db');
const { permitir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const sala = require('../lib/sala');
const questionarios = require('../lib/questionarios');
const { comIdentidade } = require('../lib/identidade');
const v = require('../lib/validacao');

const admin = permitir('admin');


/** Sala de Operação na área da agência (/agencia/sala). Aprovar e pedir ajustes: só a admin. */
module.exports = (db) => {
  const r = Router();
  const tarefa = (id) => {
    const t = db.prepare('SELECT * FROM tarefas WHERE id = ?').get(Number(id));
    if (!t) throw naoEncontrado('Tarefa');
    return t;
  };

  r.get('/', (_req, res) => res.json(sala.situacao(db)));

  r.get('/tarefas/:id', (req, res) => {
    sala.sincronizar(db);
    const t = tarefa(req.params.id);
    res.json({
      tarefa: t,
      conteudo: sala.conteudo(t),
      imagens: sala.imagensDaEntrega(t),
      anexos: sala.anexosDoPedido(t),
      questionario: questionarios.doTarefa(db, t.id),
      funcionario_nome: sala.nomeDe(db, t.funcionario),
      atividades: db.prepare('SELECT a.*, f.nome AS funcionario_nome FROM atividades a LEFT JOIN funcionarios f ON f.chave = a.funcionario WHERE a.tarefa_id = ? ORDER BY a.id DESC').all(t.id),
    });
  });

  /** Uma imagem de entrega (logo, arte). SVG vai com CSP restrita: só é exibido como imagem, nunca executa nada. */
  r.get('/imagem', (req, res) => {
    const { abs, tipo } = sala.imagemSegura(req.query.caminho);
    res.set({ 'Content-Type': tipo, 'Cache-Control': 'private, max-age=60', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:" });
    res.sendFile(abs);
  });

  /** Pedido da dona/equipe para um funcionário: entra na fila; o agente pega no /expediente. */
  r.post('/tarefas', (req, res) => {
    const b = req.body ?? {};
    const funcionario = v.opcao(b.funcionario, 'o funcionário', db.prepare('SELECT chave FROM funcionarios').all().map((f) => f.chave));
    const cliente = b.cliente_slug ? v.slug(b.cliente_slug) : null;
    // "interno" = trabalho da própria agência (não precisa estar cadastrado em Clientes).
    if (cliente && cliente !== 'interno' && !db.prepare('SELECT 1 FROM clientes WHERE slug = ?').get(cliente) && !(config.entregasDir && fs.existsSync(path.join(config.entregasDir, cliente)))) {
      throw new ErroNegocio('Cliente não encontrado.', 404);
    }
    const t = agora();
    const id = Number(db.prepare(`INSERT INTO tarefas (funcionario, cliente_slug, titulo, descricao, status, prioridade, prazo, origem, criada_por, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, 'fila', ?, ?, 'sala', ?, ?, ?)`).run(funcionario, cliente, v.texto(b.titulo, 'o pedido', 200), comIdentidade(v.opcional(b.descricao, 'os detalhes', 4000), cliente),
      v.opcao(b.prioridade || 'normal', 'a prioridade', ['normal', 'alta']), v.dataOpcional(b.prazo, 'o prazo'), req.usuario.id, t, t).lastInsertRowid);
    const novo = tarefa(id);
    sala.registrarAtividade(db, { funcionario, tarefa_id: id, cliente_slug: cliente, tipo: 'pedido', usuario_id: req.usuario.id,
      mensagem: `${req.usuario.nome} pediu a ${sala.nomeDe(db, funcionario)}: "${novo.titulo}"` });
    res.status(201).json({ tarefa: novo, robos_chamados: sala.chamarRobos('pedido') });
  });

  /**
   * Anexo do pedido (foto, logo, vídeo, áudio, PDF): o corpo é o próprio arquivo e o nome vai em X-Nome-Arquivo.
   * Grava direto no disco (sem guardar na memória), até 500 MB, em entregas/<cliente>/anexos/pedido-<id>/,
   * e acrescenta o caminho nos detalhes do pedido para a equipe achar o arquivo.
   */
  r.post('/tarefas/:id/anexos', (req, res, next) => {
    const t = tarefa(req.params.id);
    if (['concluida', 'cancelada'].includes(t.status)) throw new ErroNegocio(`Este pedido está ${sala.NOME_STATUS[t.status]}.`, 409);
    let nome;
    try { nome = sala.nomeAnexo(decodeURIComponent(req.get('X-Nome-Arquivo') ?? '')); } catch (e) { if (e instanceof URIError) throw new ErroNegocio('Nome de arquivo inválido.', 400); throw e; }
    const { dir } = sala.pastaAnexos(t);
    fs.mkdirSync(dir, { recursive: true });
    let destino = path.join(dir, nome);
    for (let n = 2; fs.existsSync(destino); n++) destino = path.join(dir, nome.replace(/(\.[^.]+)$/, `-${n}$1`));
    const temp = `${destino}.parcial`;
    const LIMITE = 500 * 1024 * 1024;
    let tamanho = 0;
    let falhou = false;
    const saida = fs.createWriteStream(temp);
    const desistir = (err) => {
      if (falhou) return;
      falhou = true;
      req.unpipe(saida); saida.destroy(); fs.rm(temp, { force: true }, () => {});
      next(err);
    };
    req.on('data', (parte) => { tamanho += parte.length; if (tamanho > LIMITE) { desistir(new ErroNegocio('Arquivo maior que 500 MB.', 413)); req.resume(); } });
    req.on('aborted', () => desistir(new ErroNegocio('Envio interrompido.', 400)));
    saida.on('error', desistir);
    saida.on('finish', () => {
      if (falhou) return;
      if (!tamanho) { fs.rm(temp, { force: true }, () => {}); return next(new ErroNegocio('Arquivo vazio.', 422)); }
      fs.renameSync(temp, destino);
      const rel = path.relative(path.resolve(config.entregasDir), destino).split(path.sep).join('/');
      const atual = db.prepare('SELECT descricao FROM tarefas WHERE id = ?').get(t.id).descricao ?? '';
      db.prepare('UPDATE tarefas SET descricao = ?, atualizado_em = ? WHERE id = ?').run(`${atual}${atual ? '\n' : ''}Anexo: entregas/${rel}`, agora(), t.id);
      res.status(201).json({ anexo: rel, tamanho });
    });
    req.pipe(saida);
  });

  /** Perguntas para o cliente responder por um link (sem login). GET sugere as perguntas a partir da entrega. */
  r.get('/tarefas/:id/perguntas', (req, res) => {
    const t = tarefa(req.params.id);
    res.json({ sugeridas: questionarios.sugerirPerguntas(sala.conteudo(t) ?? t.descricao ?? ''), atual: questionarios.doTarefa(db, t.id) });
  });
  r.post('/tarefas/:id/perguntas', (req, res) => {
    res.status(201).json(questionarios.criar(db, req.usuario, Number(req.params.id), req.body?.perguntas));
  });

  /** Preencher as pendências direto no portal: { perguntas: [...], respostas: [...] }. */
  r.post('/tarefas/:id/preencher', (req, res) => {
    const perguntas = Array.isArray(req.body?.perguntas) ? req.body.perguntas : [];
    const respostas = Array.isArray(req.body?.respostas) ? req.body.respostas : [];
    const usados = perguntas.map((p, i) => [String(p ?? '').trim(), String(respostas[i] ?? '').trim()]).filter(([p, r]) => p && r);
    if (!usados.length) throw new ErroNegocio('Preencha pelo menos um item.', 422);
    res.json(questionarios.preencherInterno(db, req.usuario, Number(req.params.id), usados.map(([p]) => p), usados.map(([, r]) => r)));
  });

  r.post('/tarefas/:id/reprovar', admin, (req, res) => res.json({ tarefa: sala.decidir(db, req.usuario, Number(req.params.id), 'reprovar', req.body?.comentario) }));
  r.post('/tarefas/:id/aprovar', admin, (req, res) => res.json({ tarefa: sala.decidir(db, req.usuario, Number(req.params.id), 'aprovar') }));
  r.post('/tarefas/:id/ajustes', admin, (req, res) => {
    const tarefa = sala.decidir(db, req.usuario, Number(req.params.id), 'ajustes', req.body?.comentario);
    res.json({ tarefa, robos_chamados: sala.chamarRobos('ajustes') });
  });

  /** Aprova vários itens de uma vez (cada um aparece listado na tela antes do clique). */
  r.post('/aprovar', admin, (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
    if (!ids.length || ids.length > 50) throw new ErroNegocio('Escolha de 1 a 50 itens.', 422);
    const aprovadas = [];
    const erros = [];
    for (const id of ids) {
      try { aprovadas.push(sala.decidir(db, req.usuario, id, 'aprovar').id); } catch (err) {
        if (!(err instanceof ErroNegocio)) throw err;
        erros.push(`#${id}: ${err.message}`);
      }
    }
    res.json({ aprovadas, erros });
  });

  /** Cancela um pedido que ainda não virou entrega. */
  r.post('/tarefas/:id/cancelar', (req, res) => {
    const t = tarefa(req.params.id);
    if (t.origem === 'arquivo') throw new ErroNegocio('Entrega em arquivo: peça ajustes ou descarte pelo arquivo.', 422);
    if (!['fila', 'trabalhando', 'ajustes'].includes(t.status)) throw new ErroNegocio(`Esta tarefa está ${sala.NOME_STATUS[t.status]}.`, 409);
    db.prepare("UPDATE tarefas SET status = 'cancelada', atualizado_em = ? WHERE id = ?").run(agora(), t.id);
    sala.registrarAtividade(db, { funcionario: t.funcionario, tarefa_id: t.id, cliente_slug: t.cliente_slug, tipo: 'status', usuario_id: req.usuario.id, mensagem: `${req.usuario.nome} cancelou "${t.titulo}"` });
    res.json({ tarefa: tarefa(t.id) });
  });

  return r;
};
