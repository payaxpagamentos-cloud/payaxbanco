'use strict';

const express = require('express');
const { permitir } = require('../auth');
const { transacao, auditar } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const v = require('../lib/validacao');
const { normalizar } = require('../lib/telefone');
const { hashSenha } = require('../lib/senha');

const equipe = permitir('admin', 'recepcao');
const admin = permitir('admin');

module.exports = (db) => {
  const r = express.Router();
  const agora = () => new Date().toISOString();

  // ---------- Profissionais ----------
  function listarProfissionais({ todos = false } = {}) {
    const lista = db.prepare(`SELECT * FROM profissionais ${todos ? '' : 'WHERE ativo = 1'} ORDER BY ativo DESC, ordem, nome`).all();
    const servicos = db.prepare('SELECT servico_id FROM profissional_servicos WHERE profissional_id = ?');
    const exp = db.prepare('SELECT dia_semana, inicio_min, fim_min, pausa_inicio_min, pausa_fim_min FROM expedientes WHERE profissional_id = ? ORDER BY dia_semana');
    return lista.map((p) => ({ ...p, servicos: servicos.all(p.id).map((x) => x.servico_id), expedientes: exp.all(p.id) }));
  }

  r.get('/profissionais', (req, res) => res.json(listarProfissionais({ todos: req.query.todos === '1' })));

  function salvarProfissional(id, b) {
    const dados = {
      nome: v.texto(b.nome, 'o nome', { max: 80 }),
      especialidade: v.texto(b.especialidade, 'a especialidade', { max: 80, obrigatorio: false }),
      telefone: b.telefone ? normalizar(b.telefone) : null,
      cor: v.cor(b.cor),
      comissao_pct: v.percentual(b.comissao_pct ?? 40, 'a comissão'),
      agenda_online: v.booleano(b.agenda_online ?? 1),
      ativo: v.booleano(b.ativo ?? 1),
      ordem: v.inteiro(b.ordem ?? 0, 'a ordem', { min: 0, max: 999 }),
    };
    const expedientes = (b.expedientes ?? []).map((e) => {
      const ini = v.horario(e.inicio_min ?? e.inicio, 'o início do expediente');
      const fim = v.horario(e.fim_min ?? e.fim, 'o fim do expediente');
      if (fim <= ini) throw new ErroNegocio('O fim do expediente deve ser depois do início.');
      const pi = e.pausa_inicio_min ?? e.pausa_inicio;
      const pf = e.pausa_fim_min ?? e.pausa_fim;
      const temPausa = pi !== null && pi !== undefined && pi !== '' && pf !== null && pf !== undefined && pf !== '';
      const pausa = temPausa ? [v.horario(pi, 'o início da pausa'), v.horario(pf, 'o fim da pausa')] : [null, null];
      if (temPausa && (pausa[1] <= pausa[0] || pausa[0] < ini || pausa[1] > fim)) throw new ErroNegocio('A pausa deve ficar dentro do expediente.');
      return [v.inteiro(e.dia_semana, 'o dia da semana', { min: 0, max: 6 }), ini, fim, ...pausa];
    });
    return transacao(db, () => {
      let pid = id;
      if (id) {
        if (!db.prepare('SELECT 1 FROM profissionais WHERE id = ?').get(id)) throw naoEncontrado('Profissional');
        db.prepare(`UPDATE profissionais SET nome = :nome, especialidade = :especialidade, telefone = :telefone, cor = :cor, comissao_pct = :comissao_pct,
          agenda_online = :agenda_online, ativo = :ativo, ordem = :ordem WHERE id = :id`).run({ ...dados, id });
      } else {
        pid = Number(db.prepare(`INSERT INTO profissionais (nome, especialidade, telefone, cor, comissao_pct, agenda_online, ativo, ordem, criado_em)
          VALUES (:nome, :especialidade, :telefone, :cor, :comissao_pct, :agenda_online, :ativo, :ordem, :criado_em)`).run({ ...dados, criado_em: agora() }).lastInsertRowid);
      }
      if (Array.isArray(b.servicos)) {
        db.prepare('DELETE FROM profissional_servicos WHERE profissional_id = ?').run(pid);
        const ins = db.prepare('INSERT OR IGNORE INTO profissional_servicos (profissional_id, servico_id) SELECT ?, id FROM servicos WHERE id = ?');
        for (const s of b.servicos) ins.run(pid, Number(s));
      }
      if (Array.isArray(b.expedientes)) {
        db.prepare('DELETE FROM expedientes WHERE profissional_id = ?').run(pid);
        const ins = db.prepare('INSERT OR REPLACE INTO expedientes (profissional_id, dia_semana, inicio_min, fim_min, pausa_inicio_min, pausa_fim_min) VALUES (?, ?, ?, ?, ?, ?)');
        for (const e of expedientes) ins.run(pid, ...e);
      }
      return pid;
    });
  }

  r.post('/profissionais', admin, (req, res) => {
    const id = salvarProfissional(null, req.body ?? {});
    auditar(db, req.usuario.id, 'profissional.criar', { id });
    res.status(201).json({ id });
  });
  r.put('/profissionais/:id', admin, (req, res) => {
    salvarProfissional(Number(req.params.id), req.body ?? {});
    auditar(db, req.usuario.id, 'profissional.editar', { id: Number(req.params.id) });
    res.json({ ok: true });
  });

  // ---------- Serviços ----------
  r.get('/servicos', (req, res) => {
    const lista = db.prepare(`SELECT s.*, (SELECT group_concat(profissional_id) FROM profissional_servicos WHERE servico_id = s.id) AS profs
      FROM servicos s ${req.query.todos === '1' ? '' : 'WHERE ativo = 1'} ORDER BY ativo DESC, categoria, nome`).all();
    res.json(lista.map(({ profs, ...s }) => ({ ...s, profissionais: profs ? String(profs).split(',').map(Number) : [] })));
  });

  function dadosServico(b) {
    return {
      nome: v.texto(b.nome, 'o nome do serviço', { max: 80 }),
      categoria: v.texto(b.categoria || 'Geral', 'a categoria', { max: 40 }),
      descricao: v.texto(b.descricao, 'a descrição', { max: 300, obrigatorio: false }),
      duracao_min: v.inteiro(b.duracao_min, 'a duração', { min: 5, max: 600 }),
      preco_centavos: v.centavos(b.preco_centavos, 'o preço'),
      comissao_pct: v.percentual(b.comissao_pct, 'a comissão', { obrigatorio: false }),
      agenda_online: v.booleano(b.agenda_online ?? 1),
      ativo: v.booleano(b.ativo ?? 1),
    };
  }
  function vincularProfissionais(id, lista) {
    if (!Array.isArray(lista)) return;
    db.prepare('DELETE FROM profissional_servicos WHERE servico_id = ?').run(id);
    const ins = db.prepare('INSERT OR IGNORE INTO profissional_servicos (profissional_id, servico_id) SELECT id, ? FROM profissionais WHERE id = ?');
    for (const p of lista) ins.run(id, Number(p));
  }
  r.post('/servicos', admin, (req, res) => {
    const d = dadosServico(req.body ?? {});
    const id = transacao(db, () => {
      const novo = Number(db.prepare(`INSERT INTO servicos (nome, categoria, descricao, duracao_min, preco_centavos, comissao_pct, agenda_online, ativo, criado_em)
        VALUES (:nome, :categoria, :descricao, :duracao_min, :preco_centavos, :comissao_pct, :agenda_online, :ativo, :criado_em)`).run({ ...d, criado_em: agora() }).lastInsertRowid);
      vincularProfissionais(novo, req.body.profissionais);
      return novo;
    });
    res.status(201).json({ id });
  });
  r.put('/servicos/:id', admin, (req, res) => {
    const d = dadosServico(req.body ?? {});
    const id = Number(req.params.id);
    transacao(db, () => {
      if (!db.prepare(`UPDATE servicos SET nome = :nome, categoria = :categoria, descricao = :descricao, duracao_min = :duracao_min, preco_centavos = :preco_centavos,
        comissao_pct = :comissao_pct, agenda_online = :agenda_online, ativo = :ativo WHERE id = :id`).run({ ...d, id }).changes) throw naoEncontrado('Serviço');
      vincularProfissionais(id, req.body.profissionais);
    });
    res.json({ ok: true });
  });

  // ---------- Produtos ----------
  r.get('/produtos', (req, res) => res.json(db.prepare(`SELECT * FROM produtos ${req.query.todos === '1' ? '' : 'WHERE ativo = 1'} ORDER BY ativo DESC, nome`).all()));
  function dadosProduto(b) {
    return {
      nome: v.texto(b.nome, 'o nome do produto', { max: 80 }),
      marca: v.texto(b.marca, 'a marca', { max: 60, obrigatorio: false }),
      preco_centavos: v.centavos(b.preco_centavos, 'o preço'),
      custo_centavos: v.centavos(b.custo_centavos ?? 0, 'o custo'),
      estoque_minimo: v.inteiro(b.estoque_minimo ?? 0, 'o estoque mínimo', { min: 0, max: 99999 }),
      comissao_pct: v.percentual(b.comissao_pct ?? 10, 'a comissão'),
      ativo: v.booleano(b.ativo ?? 1),
    };
  }
  r.post('/produtos', admin, (req, res) => {
    const d = dadosProduto(req.body ?? {});
    const estoque = v.inteiro(req.body.estoque ?? 0, 'o estoque', { min: -99999, max: 99999 });
    const id = Number(db.prepare(`INSERT INTO produtos (nome, marca, preco_centavos, custo_centavos, estoque, estoque_minimo, comissao_pct, ativo, criado_em)
      VALUES (:nome, :marca, :preco_centavos, :custo_centavos, :estoque, :estoque_minimo, :comissao_pct, :ativo, :criado_em)`).run({ ...d, estoque, criado_em: agora() }).lastInsertRowid);
    res.status(201).json({ id });
  });
  r.put('/produtos/:id', admin, (req, res) => {
    const d = dadosProduto(req.body ?? {});
    if (!db.prepare(`UPDATE produtos SET nome = :nome, marca = :marca, preco_centavos = :preco_centavos, custo_centavos = :custo_centavos,
      estoque_minimo = :estoque_minimo, comissao_pct = :comissao_pct, ativo = :ativo WHERE id = :id`).run({ ...d, id: Number(req.params.id) }).changes) throw naoEncontrado('Produto');
    res.json({ ok: true });
  });
  /** Entrada (compra) ou saída (uso interno, perda) de estoque. */
  r.post('/produtos/:id/estoque', equipe, (req, res) => {
    const ajuste = v.inteiro(req.body?.ajuste, 'a quantidade', { min: -99999, max: 99999 });
    if (!ajuste) throw new ErroNegocio('Informe uma quantidade diferente de zero.');
    if (!db.prepare('UPDATE produtos SET estoque = estoque + ? WHERE id = ?').run(ajuste, Number(req.params.id)).changes) throw naoEncontrado('Produto');
    auditar(db, req.usuario.id, 'produto.estoque', { id: Number(req.params.id), ajuste, motivo: req.body?.motivo ?? null });
    res.json(db.prepare('SELECT * FROM produtos WHERE id = ?').get(Number(req.params.id)));
  });

  // ---------- Clientes ----------
  r.get('/clientes', equipe, (req, res) => {
    const busca = String(req.query.busca ?? '').trim();
    const digitos = busca.replace(/\D/g, '');
    const lista = db.prepare(`SELECT c.*,
        (SELECT COUNT(*) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'concluido') AS visitas,
        (SELECT MAX(data) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'concluido') AS ultima_visita,
        (SELECT COALESCE(SUM(total_centavos), 0) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'concluido') AS total_gasto
      FROM clientes c WHERE c.ativo = 1 AND (? = '' OR c.nome LIKE ? OR (? <> '' AND c.telefone LIKE ?))
      ORDER BY c.nome LIMIT ?`).all(busca, `%${busca}%`, digitos, `%${digitos}%`, Math.min(Number(req.query.limite) || 200, 500));
    res.json(lista);
  });

  function dadosCliente(b) {
    const telefone = b.telefone ? normalizar(b.telefone) : null;
    if (b.telefone && !telefone) throw new ErroNegocio('Telefone inválido. Use DDD + número.');
    return {
      nome: v.texto(b.nome, 'o nome do cliente', { max: 100 }),
      telefone,
      email: v.email(b.email),
      nascimento: v.data(b.nascimento, 'o nascimento', { obrigatorio: false }),
      observacoes: v.texto(b.observacoes, 'as observações', { max: 1000, obrigatorio: false }),
    };
  }
  r.post('/clientes', equipe, (req, res) => {
    const d = dadosCliente(req.body ?? {});
    const id = Number(db.prepare(`INSERT INTO clientes (nome, telefone, email, nascimento, observacoes, criado_em)
      VALUES (:nome, :telefone, :email, :nascimento, :observacoes, :criado_em)`).run({ ...d, criado_em: agora() }).lastInsertRowid);
    res.status(201).json(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id));
  });
  r.put('/clientes/:id', equipe, (req, res) => {
    const d = dadosCliente(req.body ?? {});
    if (!db.prepare(`UPDATE clientes SET nome = :nome, telefone = :telefone, email = :email, nascimento = :nascimento, observacoes = :observacoes
      WHERE id = :id`).run({ ...d, id: Number(req.params.id) }).changes) throw naoEncontrado('Cliente');
    res.json({ ok: true });
  });
  r.delete('/clientes/:id', admin, (req, res) => {
    db.prepare('UPDATE clientes SET ativo = 0, telefone = NULL WHERE id = ?').run(Number(req.params.id));
    auditar(db, req.usuario.id, 'cliente.excluir', { id: Number(req.params.id) });
    res.json({ ok: true });
  });
  r.get('/clientes/:id', equipe, (req, res) => {
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.params.id));
    if (!c) throw naoEncontrado('Cliente');
    c.historico = db.prepare(`SELECT a.id, a.data, a.inicio_min, a.status, a.total_centavos, p.nome AS profissional_nome,
      (SELECT group_concat(descricao, ' + ') FROM agendamento_itens WHERE agendamento_id = a.id) AS itens
      FROM agendamentos a JOIN profissionais p ON p.id = a.profissional_id WHERE a.cliente_id = ? ORDER BY a.data DESC, a.inicio_min DESC LIMIT 100`).all(c.id);
    c.resumo = db.prepare(`SELECT COUNT(*) FILTER (WHERE status = 'concluido') AS visitas, COUNT(*) FILTER (WHERE status = 'faltou') AS faltas,
      COUNT(*) FILTER (WHERE status = 'cancelado') AS cancelados, COALESCE(SUM(total_centavos) FILTER (WHERE status = 'concluido'), 0) AS total
      FROM agendamentos WHERE cliente_id = ?`).get(c.id);
    res.json(c);
  });

  // ---------- Usuários (equipe do sistema) ----------
  r.get('/usuarios', admin, (_req, res) => res.json(db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.profissional_id, u.ativo, u.ultimo_acesso, p.nome AS profissional_nome
    FROM usuarios u LEFT JOIN profissionais p ON p.id = u.profissional_id ORDER BY u.ativo DESC, u.nome`).all()));
  function dadosUsuario(b) {
    const perfil = ['admin', 'recepcao', 'profissional'].includes(b.perfil) ? b.perfil : null;
    if (!perfil) throw new ErroNegocio('Perfil inválido.');
    const profissionalId = perfil === 'profissional' ? v.inteiro(b.profissional_id, 'o profissional', { min: 1 }) : null;
    return { nome: v.texto(b.nome, 'o nome', { max: 80 }), email: v.email(b.email, { obrigatorio: true }), perfil, profissional_id: profissionalId, ativo: v.booleano(b.ativo ?? 1) };
  }
  r.post('/usuarios', admin, (req, res) => {
    const d = dadosUsuario(req.body ?? {});
    const senha = String(req.body?.senha ?? '');
    if (senha.length < 8) throw new ErroNegocio('A senha deve ter pelo menos 8 caracteres.');
    db.contexto?.verificarEmail(d.email);
    const id = Number(db.prepare(`INSERT INTO usuarios (nome, email, senha_hash, perfil, profissional_id, ativo, criado_em)
      VALUES (:nome, :email, :senha_hash, :perfil, :profissional_id, :ativo, :criado_em)`).run({ ...d, senha_hash: hashSenha(senha), criado_em: agora() }).lastInsertRowid);
    db.contexto?.registrarEmail(d.email);
    auditar(db, req.usuario.id, 'usuario.criar', { id, perfil: d.perfil });
    res.status(201).json({ id });
  });
  r.put('/usuarios/:id', admin, (req, res) => {
    const id = Number(req.params.id);
    const d = dadosUsuario(req.body ?? {});
    if (id === req.usuario.id && (d.perfil !== 'admin' || !d.ativo)) throw new ErroNegocio('Você não pode tirar o próprio acesso de administrador.');
    const antigo = db.prepare('SELECT email FROM usuarios WHERE id = ?').get(id)?.email;
    db.contexto?.verificarEmail(d.email);
    if (!db.prepare('UPDATE usuarios SET nome = :nome, email = :email, perfil = :perfil, profissional_id = :profissional_id, ativo = :ativo WHERE id = :id')
      .run({ ...d, id }).changes) throw naoEncontrado('Usuário');
    if (req.body?.senha) {
      if (String(req.body.senha).length < 8) throw new ErroNegocio('A senha deve ter pelo menos 8 caracteres.');
      db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(hashSenha(req.body.senha), id);
    }
    db.contexto?.registrarEmail(d.email, antigo);
    auditar(db, req.usuario.id, 'usuario.editar', { id });
    res.json({ ok: true });
  });

  return r;
};
