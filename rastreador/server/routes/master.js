'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

const fs = require('node:fs');
const path = require('node:path');
const { Router, raw } = require('express');
const config = require('../config');
const { transacao, agora, lerConfig, CONFIG_PADRAO, CONFIG_TEXTO } = require('../db');
const { permitir } = require('../auth');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { registrar } = require('../lib/auditoria');
const { criarUsuario, alterarUsuario, criarChave } = require('../lib/contas');
const { verificarSenha } = require('../lib/senha');
const { veiculosMapa, csv, reais, enviarCsv } = require('../lib/relatorios');
const { hoje, somarDias } = require('../lib/datas');
const zap = require('../lib/whatsapp');
const notif = require('../lib/notificacoes');
const seg = require('../lib/seguros');
const atualizador = require('../lib/atualizador');
const v = require('../lib/validacao');

const TIPOS = ['frota', 'pessoa', 'locadora'];
const PROTOCOLOS = ['gt06', 'osmand', 'api'];
const PERFIS = ['master', 'suporte', 'cliente', 'operador'];
const iniciado = new Date().toISOString();

/**
 * Painel do master (equipe da plataforma): empresas, estoque de rastreadores, mapa de todas as frotas, usuários, configurações,
 * diagnóstico e integrações. O suporte consulta e cuida de empresas e rastreadores; usuários, configurações e exclusões são do master.
 */
module.exports = (db, extras = {}) => {
  const r = Router();
  r.use(permitir('master', 'suporte'));
  const soMaster = permitir('master');
  const nid = (req) => Number(req.params.id);
  const empresa = (id) => {
    const e = Number.isInteger(Number(id)) ? db.prepare("SELECT * FROM empresas WHERE id = ? AND status <> 'excluida'").get(Number(id)) : null;
    if (!e) throw naoEncontrado('Empresa');
    return e;
  };
  const rastreador = (id) => {
    const x = db.prepare('SELECT * FROM rastreadores WHERE id = ?').get(Number(id));
    if (!x) throw naoEncontrado('Rastreador');
    return x;
  };

  r.get('/dashboard', (_req, res) => {
    const cfg = lerConfig(db);
    const corte = new Date(Date.now() - cfg.online_min * 60_000).toISOString();
    const dHoje = hoje();
    const recepcao = db.prepare('SELECT data, SUM(mensagens) AS n FROM recepcao_diaria WHERE data >= ? GROUP BY data').all(somarDias(dHoje, -13));
    const porDia = new Map(recepcao.map((x) => [x.data, x.n]));
    res.json({
      empresas: Object.fromEntries(db.prepare("SELECT status, COUNT(*) AS n FROM empresas WHERE status <> 'excluida' AND demo = 0 GROUP BY status").all().map((x) => [x.status, x.n])),
      veiculos: db.prepare(`SELECT COUNT(*) AS total, COUNT(CASE WHEN v.comunicacao_em >= ? THEN 1 END) AS online
        FROM veiculos v JOIN empresas e ON e.id = v.empresa_id WHERE v.ativo = 1 AND e.status <> 'excluida' AND e.demo = 0`).get(corte),
      rastreadores: db.prepare(`SELECT COUNT(*) AS total, COUNT(CASE WHEN r.empresa_id IS NULL THEN 1 END) AS estoque,
        COUNT(CASE WHEN v.id IS NOT NULL THEN 1 END) AS instalados FROM rastreadores r LEFT JOIN veiculos v ON v.rastreador_id = r.id`).get(),
      desconhecidos: db.prepare('SELECT COUNT(*) AS n FROM desconhecidos').get().n,
      conexoes_gt06: extras.gt06 ? extras.gt06.conectados() : null,
      mensagens_hoje: porDia.get(dHoje) ?? 0,
      mensagens_por_dia: Array.from({ length: 14 }, (_, i) => somarDias(dHoje, i - 13)).map((d) => ({ data: d, mensagens: porDia.get(d) ?? 0 })),
      alertas_pendentes: db.prepare("SELECT COUNT(*) AS n FROM alertas a JOIN empresas e ON e.id = a.empresa_id WHERE a.tratado_em IS NULL AND e.status <> 'excluida' AND e.demo = 0").get().n,
      faturamento_mensal_centavos: db.prepare(`SELECT COALESCE(SUM(e.mensalidade_centavos * (SELECT COUNT(*) FROM veiculos v WHERE v.empresa_id = e.id AND v.ativo = 1)),0) AS c
        FROM empresas e WHERE e.status = 'ativa' AND e.demo = 0`).get().c,
      top_empresas: db.prepare(`SELECT e.id, e.nome, e.limite_veiculos, COUNT(v.id) AS veiculos, COUNT(CASE WHEN v.comunicacao_em >= ? THEN 1 END) AS online,
          (SELECT COUNT(*) FROM alertas a WHERE a.empresa_id = e.id AND a.tratado_em IS NULL) AS alertas_pendentes
        FROM empresas e LEFT JOIN veiculos v ON v.empresa_id = e.id AND v.ativo = 1 WHERE e.status <> 'excluida' AND e.demo = 0
        GROUP BY e.id ORDER BY veiculos DESC, e.nome LIMIT 10`).all(corte),
      // Modo Roubo em andamento em todas as empresas (a central acompanha).
      roubos: db.prepare(`SELECT o.id, o.status, o.criada_em, o.empresa_id, e.nome AS empresa, v.id AS veiculo_id, v.placa, v.descricao, v.velocidade_kmh, v.posicao_em
        FROM ocorrencias o JOIN veiculos v ON v.id = o.veiculo_id JOIN empresas e ON e.id = o.empresa_id
        WHERE o.tipo = 'roubo' AND o.status <> 'encerrada' ORDER BY o.criada_em DESC`).all(),
    });
  });

  r.get('/mapa', (_req, res) => res.json({ veiculos: veiculosMapa(db) }));

  // ---------- Empresas ----------
  r.get('/empresas', (req, res) => {
    const q = req.query;
    const cfg = lerConfig(db);
    const onde = ["e.status <> 'excluida'", 'e.demo = 0'];
    const p = [];
    if (q.busca) { onde.push('(e.nome LIKE ? OR e.documento LIKE ?)'); p.push(`%${String(q.busca).trim()}%`, `%${v.digitos(q.busca) || String(q.busca).trim()}%`); }
    if (q.tipo) { onde.push('e.tipo = ?'); p.push(v.opcao(q.tipo, 'o tipo', TIPOS)); }
    if (q.status) { onde.push('e.status = ?'); p.push(v.opcao(q.status, 'o status', ['ativa', 'bloqueada'])); }
    res.json(db.prepare(`SELECT e.id, e.nome, e.documento, e.tipo, e.status, e.motivo_bloqueio, e.limite_veiculos, e.mensalidade_centavos, e.email, e.telefone,
        e.gestao_frota, e.gestao_frota_preco_centavos, e.rastreamento,
        (SELECT COUNT(*) FROM veiculos v WHERE v.empresa_id = e.id AND v.ativo = 1) AS veiculos,
        (SELECT COUNT(*) FROM veiculos v WHERE v.empresa_id = e.id AND v.ativo = 1 AND v.comunicacao_em >= ?) AS online,
        (SELECT COUNT(*) FROM rastreadores r WHERE r.empresa_id = e.id) AS rastreadores,
        (SELECT COUNT(*) FROM alertas a WHERE a.empresa_id = e.id AND a.tratado_em IS NULL) AS alertas_pendentes
      FROM empresas e WHERE ${onde.join(' AND ')} ORDER BY e.nome LIMIT 1000`).all(new Date(Date.now() - cfg.online_min * 60_000).toISOString(), ...p));
  });

  // ---------- Financeiro ----------
  /**
   * Valor mensal de cada cliente: mensalidade por veículo × veículos ativos (a mesma conta do dashboard). Só as empresas ativas entram
   * no faturamento; o valor das bloqueadas aparece à parte. Com ?csv=1, baixa a planilha.
   */
  r.get('/financeiro', soMaster, (req, res) => {
    const q = req.query;
    const onde = ["e.status <> 'excluida'", 'e.demo = 0'];
    const p = [];
    if (q.busca) { onde.push('(e.nome LIKE ? OR e.documento LIKE ?)'); p.push(`%${String(q.busca).trim()}%`, `%${v.digitos(q.busca) || String(q.busca).trim()}%`); }
    if (q.status) { onde.push('e.status = ?'); p.push(v.opcao(q.status, 'o status', ['ativa', 'bloqueada'])); }
    const clientes = db.prepare(`SELECT e.id, e.nome, e.documento, e.tipo, e.status, e.motivo_bloqueio, e.limite_veiculos, e.mensalidade_centavos, e.criada_em,
        (SELECT COUNT(*) FROM veiculos v WHERE v.empresa_id = e.id AND v.ativo = 1) AS veiculos
      FROM empresas e WHERE ${onde.join(' AND ')} ORDER BY e.nome LIMIT 1000`).all(...p)
      .map((c) => ({ ...c, total_centavos: c.mensalidade_centavos * c.veiculos }))
      .sort((a, b) => b.total_centavos - a.total_centavos || a.nome.localeCompare(b.nome, 'pt-BR'));
    const ativas = clientes.filter((c) => c.status === 'ativa');
    const faturamento = ativas.reduce((s, c) => s + c.total_centavos, 0);
    const veiculosCobrados = ativas.reduce((s, c) => s + c.veiculos, 0);
    const pagantes = ativas.filter((c) => c.total_centavos > 0).length;
    const resumo = {
      faturamento_mensal_centavos: faturamento,
      clientes_ativos: ativas.length,
      clientes_pagantes: pagantes,
      veiculos_cobrados: veiculosCobrados,
      ticket_medio_centavos: pagantes ? Math.round(faturamento / pagantes) : 0,
      valor_medio_veiculo_centavos: veiculosCobrados ? Math.round(faturamento / veiculosCobrados) : 0,
      bloqueadas: clientes.length - ativas.length,
      bloqueadas_centavos: clientes.filter((c) => c.status !== 'ativa').reduce((s, c) => s + c.total_centavos, 0),
      vagas_livres: ativas.reduce((s, c) => s + Math.max(0, c.limite_veiculos - c.veiculos), 0),
    };
    if (q.csv) {
      return enviarCsv(res, `financeiro-${hoje()}.csv`, csv([
        ['nome', 'Cliente'], ['documento', 'CNPJ/CPF'], ['tipo', 'Tipo'], [(c) => (c.status === 'ativa' ? 'Ativa' : 'Bloqueada'), 'Situação'],
        ['veiculos', 'Veículos ativos'], ['limite_veiculos', 'Limite'], [(c) => reais(c.mensalidade_centavos), 'Mensalidade por veículo (R$)'],
        [(c) => reais(c.total_centavos), 'Total mensal (R$)'],
      ], clientes));
    }
    res.json({ resumo, clientes });
  });

  r.get('/empresas/:id', (req, res) => {
    const e = empresa(req.params.id);
    res.json({ ...e, usuarios: db.prepare('SELECT id, nome, email, perfil, acesso, ativo, ultimo_acesso FROM usuarios WHERE empresa_id = ? ORDER BY nome').all(e.id) });
  });

  const dadosEmpresa = (d, atual) => {
    const cfg = lerConfig(db);
    const num = (k, nome, padrao, max) => (d[k] !== undefined && d[k] !== '' ? v.inteiro(d[k], nome, { min: 0, max }) : (atual?.[k] ?? padrao));
    const documento = d.documento !== undefined ? (v.digitos(d.documento) || null) : (atual?.documento ?? null);
    if (documento) v.exigir(v.cnpjValido(documento) || v.cpfValido(documento), 'CNPJ ou CPF inválido.');
    return {
      nome: v.texto(d.nome ?? atual?.nome, 'o nome da empresa', 160),
      documento,
      tipo: v.opcao(d.tipo ?? atual?.tipo ?? 'frota', 'o tipo', TIPOS),
      email: d.email !== undefined ? (d.email ? v.email(d.email) : null) : (atual?.email ?? null),
      telefone: d.telefone !== undefined ? (d.telefone ? v.telefone(d.telefone) : null) : (atual?.telefone ?? null),
      limite_veiculos: num('limite_veiculos', 'o limite de veículos', cfg.limite_veiculos_padrao, 100_000),
      mensalidade_centavos: num('mensalidade_centavos', 'a mensalidade por veículo', cfg.mensalidade_padrao_centavos, 10_000_000),
      sem_comunicacao_min: num('sem_comunicacao_min', 'o tempo sem comunicação', cfg.sem_comunicacao_padrao_min, 7 * 24 * 60),
    };
  };
  const CAMPOS = ['nome', 'documento', 'tipo', 'email', 'telefone', 'limite_veiculos', 'mensalidade_centavos', 'sem_comunicacao_min'];

  /** Nova empresa, com o primeiro administrador (opcional) já criado. */
  r.post('/empresas', soMaster, (req, res) => {
    // O plano é da empresa: sem valor padrão, o limite e a mensalidade são informados no cadastro.
    const informado = (k) => req.body[k] !== undefined && req.body[k] !== null && req.body[k] !== '';
    v.exigir(informado('limite_veiculos'), 'Informe o limite de veículos do plano.');
    v.exigir(informado('mensalidade_centavos'), 'Informe a mensalidade por veículo.');
    const d = dadosEmpresa(req.body);
    const id = transacao(db, () => {
      const eid = Number(db.prepare(`INSERT INTO empresas (${CAMPOS.join(', ')}, criada_em) VALUES (${CAMPOS.map(() => '?').join(', ')}, ?)`)
        .run(...CAMPOS.map((k) => d[k]), agora()).lastInsertRowid);
      if (req.body.administrador?.email) criarUsuario(db, { ...req.body.administrador, perfil: 'cliente' }, { perfis: ['cliente'], empresaId: eid });
      return eid;
    });
    registrar(db, req, 'empresa_criada', { nome: d.nome }, id);
    res.status(201).json({ id });
  });

  // Gestão de Frota: módulo vendido à parte, ligado por empresa (com o preço mensal combinado, para o financeiro).
  r.put('/empresas/:id/gestao-frota', (req, res) => {
    if (req.usuario.perfil !== 'master') throw new ErroNegocio('Só o master liga os módulos pagos.', 403);
    const e = empresa(req.params.id);
    const ativo = v.booleano(req.body.ativo) ? 1 : 0;
    // O que a empresa contratou: só o rastreamento, só a Gestão de Frota, ou os dois (ao menos um).
    const rastreamento = req.body.rastreamento === undefined ? e.rastreamento : (v.booleano(req.body.rastreamento) ? 1 : 0);
    v.exigir(ativo || rastreamento, 'A empresa precisa ter ao menos um produto ligado: Rastreamento ou Gestão de Frota.');
    const preco = req.body.preco_centavos === undefined || req.body.preco_centavos === '' || req.body.preco_centavos === null ? null : v.inteiro(req.body.preco_centavos, 'o preço', { min: 0, max: 10_000_000 });
    db.prepare('UPDATE empresas SET gestao_frota = ?, gestao_frota_preco_centavos = ?, rastreamento = ? WHERE id = ?').run(ativo, preco, rastreamento, e.id);
    registrar(db, req, ativo ? 'modulo_ligado' : 'modulo_desligado', { modulo: 'gestao_frota', preco_centavos: preco, rastreamento: Boolean(rastreamento) }, e.id);
    res.status(204).end();
  });

  r.put('/empresas/:id', (req, res) => {
    const atual = empresa(req.params.id);
    if (req.usuario.perfil !== 'master' && ['limite_veiculos', 'mensalidade_centavos'].some((k) => req.body[k] !== undefined)) {
      throw new ErroNegocio('Só o master altera o plano da empresa (limite de veículos e mensalidade).', 403);
    }
    const d = dadosEmpresa(req.body, atual);
    db.prepare(`UPDATE empresas SET ${CAMPOS.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...CAMPOS.map((k) => d[k]), atual.id);
    registrar(db, req, 'empresa_alterada', { campos: CAMPOS.filter((k) => d[k] !== atual[k]) }, atual.id);
    res.status(204).end();
  });

  /** Empresa bloqueada: os usuários dela não entram e as posições dos veículos deixam de ser gravadas. */
  r.post('/empresas/:id/bloquear', (req, res) => {
    const e = empresa(req.params.id);
    const motivo = v.texto(req.body.motivo, 'o motivo do bloqueio', 300);
    db.prepare("UPDATE empresas SET status = 'bloqueada', motivo_bloqueio = ? WHERE id = ?").run(motivo, e.id);
    registrar(db, req, 'empresa_bloqueada', { motivo }, e.id);
    res.status(204).end();
  });
  r.post('/empresas/:id/desbloquear', (req, res) => {
    const e = empresa(req.params.id);
    db.prepare("UPDATE empresas SET status = 'ativa', motivo_bloqueio = NULL WHERE id = ?").run(e.id);
    registrar(db, req, 'empresa_desbloqueada', undefined, e.id);
    res.status(204).end();
  });

  /**
   * Exclusão: a empresa some das listas (usuários desativados, chaves revogadas, links cancelados) e os rastreadores voltam ao estoque.
   * O histórico fica guardado até a retenção apagar. Exige confirmar o nome.
   */
  r.delete('/empresas/:id', soMaster, (req, res) => {
    const e = empresa(req.params.id);
    v.exigir(String(req.body?.confirmacao ?? '').trim() === e.nome, 'Digite o nome da empresa para confirmar a exclusão.');
    transacao(db, () => {
      db.prepare("UPDATE empresas SET status = 'excluida' WHERE id = ?").run(e.id);
      db.prepare('UPDATE usuarios SET ativo = 0 WHERE empresa_id = ?').run(e.id);
      db.prepare('UPDATE chaves_api SET revogada_em = COALESCE(revogada_em, ?) WHERE empresa_id = ?').run(agora(), e.id);
      db.prepare('UPDATE compartilhamentos SET revogado_em = COALESCE(revogado_em, ?) WHERE empresa_id = ?').run(agora(), e.id);
      db.prepare('UPDATE veiculos SET ativo = 0, rastreador_id = NULL WHERE empresa_id = ?').run(e.id);
      db.prepare("UPDATE comandos SET status = 'cancelado', respondido_em = ? WHERE empresa_id = ? AND status IN ('pendente','enviado')").run(agora(), e.id);
      db.prepare('UPDATE rastreadores SET empresa_id = NULL WHERE empresa_id = ?').run(e.id);
    });
    registrar(db, req, 'empresa_excluida', { nome: e.nome }, e.id);
    res.status(204).end();
  });

  // ---------- Rastreadores (estoque e instalados) ----------
  r.get('/rastreadores', (req, res) => {
    const q = req.query;
    const onde = ['1 = 1'];
    const p = [];
    if (q.busca) { onde.push('(r.imei LIKE ? OR r.chip_numero LIKE ? OR r.modelo LIKE ? OR v.placa LIKE ?)'); p.push(...Array(4).fill(`%${String(q.busca).trim()}%`)); }
    if (q.situacao === 'estoque') onde.push('r.empresa_id IS NULL');
    if (q.situacao === 'empresa') onde.push('r.empresa_id IS NOT NULL AND v.id IS NULL');
    if (q.situacao === 'instalado') onde.push('v.id IS NOT NULL');
    if (q.empresa_id) { onde.push('r.empresa_id = ?'); p.push(Number(q.empresa_id)); }
    if (q.protocolo) { onde.push('r.protocolo = ?'); p.push(v.opcao(q.protocolo, 'o protocolo', PROTOCOLOS)); }
    res.json(db.prepare(`SELECT r.*, e.nome AS empresa, v.id AS veiculo_id, v.placa FROM rastreadores r LEFT JOIN empresas e ON e.id = r.empresa_id
      LEFT JOIN veiculos v ON v.rastreador_id = r.id WHERE ${onde.join(' AND ')} ORDER BY r.ultima_comunicacao IS NULL, r.imei LIMIT 2000`).all(...p)
      .map((x) => ({ ...x, conectado: x.protocolo === 'gt06' && extras.gt06 ? extras.gt06.conectado(x.imei) : null })));
  });

  // Identificador que o próprio aparelho mandou (está na lista de não cadastrados): vale como veio. Alguns lotes do J16 mandam
  // um código de 15 dígitos que não é o IMEI da etiqueta e não passa no dígito verificador; recusar deixaria o aparelho fora.
  const imeiDoAparelho = (valor) => {
    const t = String(valor ?? '').replace(/^IMEI[:\s]*/i, '').trim();
    return db.prepare('SELECT 1 FROM desconhecidos WHERE imei = ?').get(t) ? t : v.imei(valor);
  };
  const dadosRastreador = (d, atual) => ({
    imei: d.imei !== undefined || !atual ? imeiDoAparelho(d.imei) : atual.imei,
    modelo: d.modelo !== undefined ? v.opcional(d.modelo, 'o modelo', 60) : atual?.modelo ?? null,
    protocolo: v.opcao(d.protocolo ?? atual?.protocolo ?? 'gt06', 'o protocolo', PROTOCOLOS),
    chip_numero: d.chip_numero !== undefined ? (v.digitos(d.chip_numero) || null) : atual?.chip_numero ?? null,
    chip_operadora: d.chip_operadora !== undefined ? v.opcional(d.chip_operadora, 'a operadora', 40) : atual?.chip_operadora ?? null,
    empresa_id: d.empresa_id !== undefined ? (d.empresa_id ? empresa(d.empresa_id).id : null) : atual?.empresa_id ?? null,
    observacoes: d.observacoes !== undefined ? v.opcional(d.observacoes, 'as observações', 300) : atual?.observacoes ?? null,
  });
  const CAMPOS_R = ['imei', 'modelo', 'protocolo', 'chip_numero', 'chip_operadora', 'empresa_id', 'observacoes'];

  r.post('/rastreadores', (req, res) => {
    const d = dadosRastreador(req.body);
    const id = transacao(db, () => {
      const x = Number(db.prepare(`INSERT INTO rastreadores (${CAMPOS_R.join(', ')}, criado_em) VALUES (${CAMPOS_R.map(() => '?').join(', ')}, ?)`)
        .run(...CAMPOS_R.map((k) => d[k]), agora()).lastInsertRowid);
      db.prepare('DELETE FROM desconhecidos WHERE imei = ?').run(d.imei);
      return x;
    });
    registrar(db, req, 'rastreador_criado', { imei: d.imei }, d.empresa_id);
    res.status(201).json({ id });
  });

  /** Trocar de empresa (ou devolver ao estoque) tira o rastreador do veículo em que estava. */
  r.put('/rastreadores/:id', (req, res) => {
    const atual = rastreador(req.params.id);
    const d = dadosRastreador(req.body, atual);
    transacao(db, () => {
      if (d.empresa_id !== atual.empresa_id) {
        db.prepare('UPDATE veiculos SET rastreador_id = NULL WHERE rastreador_id = ?').run(atual.id);
        db.prepare("UPDATE comandos SET status = 'cancelado', respondido_em = ? WHERE rastreador_id = ? AND status IN ('pendente','enviado')").run(agora(), atual.id);
      }
      db.prepare(`UPDATE rastreadores SET ${CAMPOS_R.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...CAMPOS_R.map((k) => d[k]), atual.id);
    });
    registrar(db, req, 'rastreador_alterado', { imei: d.imei, empresa_id: d.empresa_id }, d.empresa_id);
    res.status(204).end();
  });

  r.delete('/rastreadores/:id', soMaster, (req, res) => {
    const x = rastreador(req.params.id);
    v.exigir(!db.prepare('SELECT 1 FROM veiculos WHERE rastreador_id = ?').get(x.id), 'O rastreador está instalado num veículo: retire-o antes.');
    v.exigir(!db.prepare('SELECT 1 FROM comandos WHERE rastreador_id = ?').get(x.id), 'O rastreador já recebeu comandos: devolva ao estoque em vez de excluir.');
    db.prepare('DELETE FROM rastreadores WHERE id = ?').run(x.id);
    registrar(db, req, 'rastreador_excluido', { imei: x.imei });
    res.status(204).end();
  });

  // Cada equipamento não cadastrado vem com as prováveis trocas: rastreadores instalados do mesmo protocolo que pararam de
  // falar antes dele aparecer (o aparelho trocado na oficina, por exemplo), do mais recente para o mais antigo.
  r.get('/desconhecidos', (_req, res) => {
    const sugerir = db.prepare(`SELECT r.id, r.imei, r.modelo, r.ultima_comunicacao, v.placa, e.nome AS empresa FROM rastreadores r
      JOIN veiculos v ON v.rastreador_id = r.id AND v.ativo = 1 JOIN empresas e ON e.id = v.empresa_id
      WHERE r.protocolo = ? AND (r.ultima_comunicacao IS NULL OR r.ultima_comunicacao <= ?) ORDER BY r.ultima_comunicacao DESC LIMIT 3`);
    res.json(db.prepare('SELECT * FROM desconhecidos ORDER BY ultimo_contato DESC LIMIT 500').all()
      .map((x) => ({ ...x, sugestoes: sugerir.all(x.protocolo, x.primeiro_contato) })));
  });

  /**
   * Aparelho trocado (oficina, defeito): o rastreador cadastrado passa a ser o aparelho novo (IMEI novo), no mesmo veículo,
   * com o histórico e os comandos que ainda esperavam. Na próxima conexão ele recebe a configuração automática.
   */
  r.post('/rastreadores/:id/trocar-imei', (req, res) => {
    const atual = rastreador(req.params.id);
    const imei = imeiDoAparelho(req.body?.imei);
    v.exigir(!db.prepare('SELECT 1 FROM rastreadores WHERE imei = ?').get(imei), 'Este IMEI já está cadastrado em outro rastreador.');
    const visto = db.prepare('SELECT protocolo FROM desconhecidos WHERE imei = ?').get(imei);
    v.exigir(!visto || visto.protocolo === atual.protocolo, 'Este aparelho fala outro protocolo: ele não pode substituir este rastreador.');
    transacao(db, () => {
      db.prepare('UPDATE rastreadores SET imei = ?, configurado_em = NULL, firmware = NULL, saude = NULL, saude_em = NULL WHERE id = ?').run(imei, atual.id);
      // Bloqueio/desbloqueio ainda não confirmado foi montado para o aparelho antigo (o sentido do relé pode mudar entre lotes):
      // não vai para o novo. O operador manda de novo, já vendo o aparelho novo.
      db.prepare(`UPDATE comandos SET status = 'cancelado', respondido_em = ? WHERE rastreador_id = ? AND tipo IN ('bloquear','desbloquear')
        AND (status = 'pendente' OR (status = 'enviado' AND resposta IS NULL))`).run(agora(), atual.id);
      db.prepare('DELETE FROM desconhecidos WHERE imei = ?').run(imei);
      // O aparelho novo ainda não fez o teste de bloqueio.
      db.prepare('UPDATE veiculos SET teste_bloqueio_ok = NULL, teste_bloqueio_em = NULL WHERE rastreador_id = ?').run(atual.id);
    });
    registrar(db, req, 'rastreador_imei_trocado', { de: atual.imei, para: imei }, atual.empresa_id);
    res.status(204).end();
  });
  r.delete('/desconhecidos/:imei', (req, res) => {
    db.prepare('DELETE FROM desconhecidos WHERE imei = ?').run(String(req.params.imei));
    res.status(204).end();
  });

  // ---------- Permissões e usuários ----------
  r.get('/usuarios', soMaster, (req, res) => {
    const q = req.query;
    const onde = ["(u.empresa_id IS NULL OR e.status <> 'excluida')"];
    const p = [];
    if (q.empresa_id === 'plataforma') onde.push('u.empresa_id IS NULL');
    else if (q.empresa_id) { onde.push('u.empresa_id = ?'); p.push(Number(q.empresa_id)); }
    if (q.perfil) { onde.push('u.perfil = ?'); p.push(v.opcao(q.perfil, 'o perfil', PERFIS)); }
    if (q.busca) { onde.push('(u.nome LIKE ? OR u.email LIKE ?)'); p.push(`%${q.busca}%`, `%${q.busca}%`); }
    res.json(db.prepare(`SELECT u.id, u.nome, u.email, u.perfil, u.acesso, u.ativo, u.ultimo_acesso, u.criado_em, u.empresa_id, e.nome AS empresa_nome
      FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id WHERE ${onde.join(' AND ')} ORDER BY u.empresa_id IS NOT NULL, e.nome, u.nome LIMIT 1000`).all(...p));
  });
  // Criar ou mexer em conta da plataforma (master/suporte) pede a senha de quem está fazendo: com uma sessão roubada, ninguém
  // cria um segundo master nem troca a senha de outro para passar pela confirmação da atualização do sistema.
  const confirmarSenha = (req) => {
    const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
    if (!u || !verificarSenha(String(req.body.confirmacao ?? ''), u.senha_hash)) throw new ErroNegocio('Confirme com a sua senha para criar ou alterar um usuário da plataforma.', 403);
  };
  r.post('/usuarios', soMaster, (req, res) => {
    const d = req.body;
    const daEmpresa = ['cliente', 'operador'].includes(d.perfil);
    if (!daEmpresa) confirmarSenha(req);
    if (daEmpresa && d.acesso === 'frota' && !empresa(d.empresa_id).gestao_frota) throw new ErroNegocio('Ligue a Gestão de Frota na empresa antes de criar um usuário só do módulo.', 422);
    const id = criarUsuario(db, d, { perfis: PERFIS, empresaId: daEmpresa ? empresa(d.empresa_id).id : null });
    registrar(db, req, 'usuario_criado', { id, perfil: d.perfil }, daEmpresa ? Number(d.empresa_id) : null);
    res.status(201).json({ id });
  });
  r.patch('/usuarios/:id', soMaster, (req, res) => {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(nid(req));
    if (!u) throw naoEncontrado('Usuário');
    const desativando = req.body.ativo !== undefined && !v.booleano(req.body.ativo);
    // A própria senha só se troca em "Alterar senha" (pede a atual).
    if (u.id === req.usuario.id && req.body.senha) throw new ErroNegocio('Para trocar a sua senha, use "Alterar senha" no menu do seu usuário.', 422);
    const mudaPerfil = req.body.perfil && req.body.perfil !== u.perfil;
    const mudaAtivo = req.body.ativo !== undefined && v.booleano(req.body.ativo) !== Boolean(u.ativo);
    if (!u.empresa_id && u.id !== req.usuario.id && (req.body.senha || mudaPerfil || mudaAtivo)) confirmarSenha(req);
    v.exigir(!(u.id === req.usuario.id && (desativando || (req.body.perfil && req.body.perfil !== 'master'))), 'Você não pode desativar nem rebaixar o seu próprio usuário.');
    if (req.body.acesso === 'frota' && u.empresa_id && !empresa(u.empresa_id).gestao_frota) throw new ErroNegocio('Ligue a Gestão de Frota na empresa antes de deixar o usuário só no módulo.', 422);
    transacao(db, () => {
      alterarUsuario(db, u, req.body, { perfis: PERFIS });
      // Sempre sobra ao menos um master ativo.
      if (!db.prepare("SELECT 1 FROM usuarios WHERE perfil = 'master' AND ativo = 1").get()) throw new ErroNegocio('É preciso manter ao menos um master ativo.', 422);
    });
    registrar(db, req, 'usuario_alterado', { id: u.id, campos: Object.keys(req.body).filter((k) => k !== 'senha') }, u.empresa_id);
    res.status(204).end();
  });

  // ---------- Registro de atividades ----------
  r.get('/auditoria', soMaster, (req, res) => {
    const q = req.query;
    const onde = ['1 = 1'];
    const p = [];
    if (q.acao) { onde.push('a.acao = ?'); p.push(String(q.acao)); }
    if (q.empresa_id) { onde.push('a.empresa_id = ?'); p.push(Number(q.empresa_id)); }
    const pagina = Math.max(1, Number(q.pagina) || 1);
    res.json(db.prepare(`SELECT a.id, a.acao, a.detalhes, a.ip, a.criado_em, u.nome AS usuario, u.email, e.nome AS empresa
      FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id LEFT JOIN empresas e ON e.id = a.empresa_id
      WHERE ${onde.join(' AND ')} ORDER BY a.id DESC LIMIT 100 OFFSET ?`).all(...p, (pagina - 1) * 100).map((x) => ({ ...x, detalhes: x.detalhes ? JSON.parse(x.detalhes) : null })));
  });

  // ---------- Diagnóstico ----------
  r.get('/diagnostico', (_req, res) => {
    const cfg = lerConfig(db);
    let tamanho = null;
    try { tamanho = config.dbFile === ':memory:' ? null : fs.statSync(config.dbFile).size; } catch { /* sem arquivo */ }
    const umDia = new Date(Date.now() - 24 * 3600_000).toISOString();
    const ultima = db.prepare('SELECT MAX(ultima_comunicacao) AS t FROM rastreadores').get().t;
    const mudos = db.prepare(`SELECT COUNT(*) AS n FROM veiculos v JOIN empresas e ON e.id = v.empresa_id
      WHERE v.ativo = 1 AND e.status = 'ativa' AND e.demo = 0 AND v.rastreador_id IS NOT NULL AND (v.comunicacao_em IS NULL OR v.comunicacao_em < ?)`).get(umDia).n;
    const semRastreador = db.prepare(`SELECT COUNT(*) AS n FROM veiculos v JOIN empresas e ON e.id = v.empresa_id
      WHERE v.ativo = 1 AND e.status = 'ativa' AND e.demo = 0 AND v.rastreador_id IS NULL`).get().n;
    const parados = db.prepare("SELECT COUNT(*) AS n FROM comandos WHERE status IN ('pendente','enviado') AND criado_em < ?").get(new Date(Date.now() - 3600_000).toISOString()).n;
    const desconhecidos = db.prepare('SELECT COUNT(*) AS n FROM desconhecidos WHERE ultimo_contato >= ?').get(umDia).n;
    const lotadas = db.prepare(`SELECT COUNT(*) AS n FROM empresas e WHERE e.status = 'ativa' AND e.demo = 0
      AND (SELECT COUNT(*) FROM veiculos v WHERE v.empresa_id = e.id AND v.ativo = 1) >= e.limite_veiculos`).get().n;
    const verificacoes = [
      ['Banco de dados', 'ok', `respondendo${tamanho ? ` · ${(tamanho / 1048576).toFixed(1)} MB` : ''}`],
      ['Servidor GT06 (TCP)', extras.gt06 ? 'ok' : 'aviso', extras.gt06 ? `porta ${config.portaGt06} · ${extras.gt06.conectados()} equipamento(s) conectado(s)` : 'desligado'],
      ['Recepção de posições', ultima && Date.now() - Date.parse(ultima) < cfg.online_min * 60_000 ? 'ok' : 'aviso',
        ultima ? `última mensagem em ${ultima}` : 'nenhum rastreador comunicou ainda'],
      ['Veículos sem comunicar há 24 h', mudos ? 'aviso' : 'ok', mudos ? `${mudos} veículo(s)` : 'nenhum'],
      ['Veículos sem rastreador', semRastreador ? 'aviso' : 'ok', semRastreador ? `${semRastreador} veículo(s) ativo(s) sem equipamento` : 'nenhum'],
      ['Comandos sem resposta há 1 h', parados ? 'aviso' : 'ok', parados ? `${parados} comando(s) (expiram em ${cfg.comando_expira_horas} h)` : 'nenhum'],
      ['Equipamentos não cadastrados', desconhecidos ? 'aviso' : 'ok', desconhecidos ? `${desconhecidos} se apresentaram nas últimas 24 h` : 'nenhum'],
      ['Empresas no limite de veículos', lotadas ? 'aviso' : 'ok', lotadas ? `${lotadas} empresa(s)` : 'nenhuma'],
    ].map(([nome, situacao, detalhe]) => ({ nome, situacao, detalhe }));
    res.json({
      verificacoes,
      servidor: {
        iniciado_em: iniciado, node: process.version, memoria_mb: Math.round(process.memoryUsage().rss / 1048576), fuso: config.fuso,
        posicoes: db.prepare('SELECT COUNT(*) AS n FROM posicoes').get().n, retencao_dias: cfg.retencao_dias,
      },
      recepcao: db.prepare('SELECT data, protocolo, mensagens FROM recepcao_diaria WHERE data >= ? ORDER BY data DESC, protocolo').all(somarDias(hoje(), -6)),
    });
  });

  // ---------- Configurações da plataforma ----------
  r.get('/configuracoes', soMaster, (_req, res) => res.json(lerConfig(db)));
  r.patch('/configuracoes', soMaster, (req, res) => {
    const d = req.body;
    const limites = {
      online_min: [1, 1440], parada_min: [1, 240], retencao_dias: [7, 3650], velocidade_max_plausivel_kmh: [50, 1000], comando_expira_horas: [1, 720],
      limite_veiculos_padrao: [0, 100_000], mensalidade_padrao_centavos: [0, 10_000_000], sem_comunicacao_padrao_min: [0, 7 * 24 * 60],
      bloqueio_velocidade_segura_kmh: [5, 60],
      estacionado_raio_m: [30, 2000], sumico_min: [2, 120], liberacao_codigo_min: [3, 60], liberacao_aviso_min: [0, 120], ia_limite_dia: [0, 10_000],
    };
    const novos = {};
    for (const k of Object.keys(d)) {
      v.exigir(k in CONFIG_PADRAO, `Configuração desconhecida: ${k}.`);
      novos[k] = CONFIG_TEXTO.includes(k)
        ? v.texto(d[k], k === 'nome_plataforma' ? 'o nome da plataforma' : 'o texto do comando', 60)
        : String(v.inteiro(d[k], k.replace(/_/g, ' '), { min: limites[k][0], max: limites[k][1] }));
    }
    transacao(db, () => {
      const up = db.prepare('UPDATE configuracoes SET valor = ? WHERE chave = ?');
      for (const [k, val] of Object.entries(novos)) up.run(val, k);
    });
    registrar(db, req, 'configuracoes', novos);
    res.status(204).end();
  });

  // ---------- Integrações (chaves de todas as empresas) ----------
  r.get('/chaves', (_req, res) => res.json(db.prepare(`SELECT k.id, k.nome, k.prefixo, k.criada_em, k.ultimo_uso, k.revogada_em, e.id AS empresa_id, e.nome AS empresa
    FROM chaves_api k JOIN empresas e ON e.id = k.empresa_id WHERE e.status <> 'excluida' ORDER BY k.id DESC LIMIT 1000`).all()));
  r.post('/chaves', soMaster, (req, res) => {
    const e = empresa(req.body.empresa_id);
    const k = criarChave(db, e.id, req.body.nome, req.usuario.id);
    registrar(db, req, 'chave_criada', { prefixo: k.prefixo }, e.id);
    res.status(201).json(k);
  });
  r.delete('/chaves/:id', soMaster, (req, res) => {
    const k = db.prepare('SELECT * FROM chaves_api WHERE id = ? AND revogada_em IS NULL').get(nid(req));
    if (!k) throw naoEncontrado('Chave');
    db.prepare('UPDATE chaves_api SET revogada_em = ? WHERE id = ?').run(agora(), k.id);
    registrar(db, req, 'chave_revogada', { prefixo: k.prefixo }, k.empresa_id);
    res.status(204).end();
  });

  // ---------- WhatsApp (Evolution) e contatos da plataforma ----------
  r.get('/whatsapp', async (_req, res, next) => {
    try {
      res.json({
        situacao: await zap.situacao(),
        fila: db.prepare("SELECT status, COUNT(*) AS n FROM mensagens WHERE criado_em >= ? GROUP BY status").all(new Date(Date.now() - 86_400_000).toISOString()),
        mensagens: db.prepare(`SELECT m.id, m.numero, substr(m.texto, 1, 140) AS texto, m.origem, m.status, m.tentativas, m.erro, m.criado_em, m.enviado_em, e.nome AS empresa
          FROM mensagens m LEFT JOIN empresas e ON e.id = m.empresa_id ORDER BY m.id DESC LIMIT 50`).all(),
        contatos: db.prepare('SELECT * FROM contatos_notificacao WHERE empresa_id IS NULL ORDER BY nome').all(),
        tipos: notif.TIPOS_AVISO, seguranca: [...notif.SEGURANCA],
      });
    } catch (err) {
      next(err);
    }
  });
  r.post('/whatsapp/teste', soMaster, (req, res) => {
    v.exigir(zap.configurado(), 'Configure a Evolution no .env do servidor (RASTREADOR_EVOLUTION_URL, _INSTANCIA e _CHAVE).');
    zap.enfileirar(db, { numero: v.telefone(req.body.numero), texto: '*Gestão de Frota*\nMensagem de teste: o WhatsApp da plataforma está funcionando.', origem: 'teste' });
    res.status(202).json({ ok: true });
  });
  const dadosContato = (d, atual) => {
    const tipos = [].concat(d.tipos ?? (atual ? atual.tipos.split(',') : [])).map(String).filter((t) => notif.SEGURANCA.has(t));
    v.exigir(tipos.length, 'Marque pelo menos um aviso de segurança.');
    return { nome: v.texto(d.nome ?? atual?.nome, 'o nome', 80), numero: zap.normalizarNumero(v.telefone(d.numero ?? atual?.numero)), tipos: [...new Set(tipos)].join(','),
      ativo: d.ativo !== undefined ? (v.booleano(d.ativo) ? 1 : 0) : atual?.ativo ?? 1 };
  };
  r.post('/contatos', soMaster, (req, res) => {
    const x = dadosContato(req.body);
    const id = Number(db.prepare('INSERT INTO contatos_notificacao (empresa_id, nome, numero, tipos, ativo, criado_em) VALUES (NULL, ?, ?, ?, ?, ?)')
      .run(x.nome, x.numero, x.tipos, x.ativo, agora()).lastInsertRowid);
    res.status(201).json({ id });
  });
  r.put('/contatos/:id', soMaster, (req, res) => {
    const atual = db.prepare('SELECT * FROM contatos_notificacao WHERE id = ? AND empresa_id IS NULL').get(nid(req));
    if (!atual) throw naoEncontrado('Contato');
    const x = dadosContato(req.body, atual);
    db.prepare('UPDATE contatos_notificacao SET nome = ?, numero = ?, tipos = ?, ativo = ? WHERE id = ?').run(x.nome, x.numero, x.tipos, x.ativo, atual.id);
    res.status(204).end();
  });
  r.delete('/contatos/:id', soMaster, (req, res) => {
    db.prepare('DELETE FROM contatos_notificacao WHERE id = ? AND empresa_id IS NULL').run(nid(req));
    res.status(204).end();
  });

  // ---------- Assistente com IA: uso por empresa ----------
  r.get('/ia', soMaster, (_req, res) => {
    const cfgIa = config.ia;
    res.json({
      configurado: Boolean(cfgIa.chave), modelo: cfgIa.modelo, limite_dia: lerConfig(db).ia_limite_dia,
      uso: db.prepare(`SELECT u.empresa_id, e.nome AS empresa, SUM(CASE WHEN u.data = ? THEN u.perguntas ELSE 0 END) AS hoje, SUM(u.perguntas) AS mes,
          SUM(u.tokens_entrada) AS tokens_entrada, SUM(u.tokens_saida) AS tokens_saida
        FROM ia_uso u JOIN empresas e ON e.id = u.empresa_id WHERE u.data >= ? GROUP BY u.empresa_id ORDER BY mes DESC`).all(hoje(), hoje().slice(0, 8) + '01'),
    });
  });

  // ---------- Seguros: catálogo de tipos (master edita; suporte consulta) ----------
  r.get('/seguros/tipos', (_req, res) => res.json(seg.catalogo(db, { todos: true })));
  r.post('/seguros/tipos', soMaster, (req, res) => {
    const t = seg.criarTipo(db, req.body);
    registrar(db, req, 'seguro_tipo_criado', { id: t.id, nome: t.nome });
    res.status(201).json(t);
  });
  r.put('/seguros/tipos/:id', soMaster, (req, res) => {
    const t = seg.atualizarTipo(db, nid(req), req.body);
    registrar(db, req, 'seguro_tipo_alterado', { id: t.id });
    res.json(t);
  });
  r.delete('/seguros/tipos/:id', soMaster, (req, res) => {
    seg.removerTipo(db, nid(req));
    registrar(db, req, 'seguro_tipo_excluido', { id: nid(req) });
    res.status(204).end();
  });

  // ---------- Seguros: portfólio por empresa (o que cada empresa pode oferecer) ----------
  r.get('/empresas/:id/seguros', (req, res) => {
    const e = empresa(nid(req));
    res.json({ tipos: seg.catalogo(db, { todos: true }), habilitados: [...seg.idsPortfolio(db, e.id)] });
  });
  r.put('/empresas/:id/seguros', (req, res) => {
    const e = empresa(nid(req));
    const port = seg.definirPortfolio(db, e.id, req.body.tipos);
    registrar(db, req, 'seguro_portfolio_definido', { total: port.length }, e.id);
    res.json({ habilitados: port.map((t) => t.id) });
  });

  // ---------- Central de multas: todas as empresas ----------
  const multas = require('../lib/multas');
  r.get('/multas', (req, res) => {
    const lista = multas.listar(db, { empresaId: req.query.empresa_id ? Number(req.query.empresa_id) : undefined, situacao: req.query.situacao || undefined, limite: 1000, ...multas.periodo(req.query.ano, req.query.mes) });
    res.json({ resumo: multas.resumo(lista), multas: lista, consulta_automatica: require('../lib/multasConsulta').configurado(), automatica: require('../lib/multasConsulta').situacao(db), situacoes: multas.SITUACOES,
      gravidades: multas.GRAVIDADES, empresas: db.prepare("SELECT id, nome FROM empresas WHERE status <> 'excluida' AND demo = 0 ORDER BY nome").all() });
  });
  const consultaMultas = require('../lib/multasConsulta');
  // ---------- Créditos da central de multas (produto): preços, saldo de cada empresa, recargas PIX ----------
  const creditos = require('../lib/creditos');
  r.get('/multas/creditos', (req, res) => {
    const cfg = lerConfig(db);
    res.json({ config: { pix_chave: cfg.pix_chave, pix_nome: cfg.pix_nome, pix_cidade: cfg.pix_cidade, precos: Object.fromEntries(creditos.TIPOS.map((t) => [t, cfg[`multas_preco_${t}`]])) },
      empresas: db.prepare("SELECT id, nome, multas_credito_centavos AS saldo_centavos, multas_preco_completa, multas_preco_renainf, multas_preco_resumida FROM empresas WHERE status <> 'excluida' AND demo = 0 ORDER BY nome").all()
        .map((e) => ({ ...e, precos: creditos.precos(db, e.id) })),
      recargas: creditos.cobrancas(db, { limite: 50 }) });
  });
  r.put('/multas/creditos/config', soMaster, (req, res) => {
    const d = req.body ?? {};
    const grava = db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor');
    if (d.pix_chave !== undefined) grava.run('pix_chave', v.texto(d.pix_chave, 'a chave PIX', 77));
    if (d.pix_nome !== undefined) grava.run('pix_nome', String(d.pix_nome ?? '').slice(0, 25));
    if (d.pix_cidade !== undefined) grava.run('pix_cidade', String(d.pix_cidade ?? '').slice(0, 15) || 'SAO PAULO');
    for (const t of creditos.TIPOS) if (d.precos?.[t] !== undefined) grava.run(`multas_preco_${t}`, String(v.inteiro(d.precos[t], 'o preço', { min: 0, max: 100_000 })));
    registrar(db, req, 'multas_creditos_config', { pix: Boolean(d.pix_chave) });
    res.json({ ok: true });
  });
  r.put('/multas/creditos/empresas/:id/precos', soMaster, (req, res) => {
    const e = empresa(nid(req));
    const val = (x) => (x === null || x === '' || x === undefined ? null : v.inteiro(x, 'o preço', { min: 0, max: 100_000 }));
    db.prepare('UPDATE empresas SET multas_preco_completa = ?, multas_preco_renainf = ?, multas_preco_resumida = ? WHERE id = ?')
      .run(val(req.body.completa), val(req.body.renainf), val(req.body.resumida), e.id);
    registrar(db, req, 'multas_precos_empresa', req.body, e.id);
    res.json({ precos: creditos.precos(db, e.id) });
  });
  r.post('/multas/creditos/empresas/:id/ajuste', soMaster, (req, res) => {
    const e = empresa(nid(req));
    const valor = Number(req.body.valor_centavos);
    v.exigir(Number.isInteger(valor) && valor !== 0 && Math.abs(valor) <= 10_000_000, 'Informe o valor do ajuste.');
    const saldo = creditos.lancar(db, e.id, { tipo: valor > 0 ? 'ajuste' : 'ajuste', valor, descricao: String(req.body.descricao ?? (valor > 0 ? 'Crédito lançado pelo suporte' : 'Débito lançado pelo suporte')).slice(0, 120), usuarioId: req.usuario.id });
    registrar(db, req, 'multas_credito_ajuste', { valor }, e.id);
    res.json({ saldo_centavos: saldo });
  });
  r.post('/multas/creditos/pix/:id/confirmar', soMaster, (req, res) => {
    const c = creditos.confirmarPix(db, nid(req), req.usuario.id);
    registrar(db, req, 'multas_recarga_confirmada', { id: c.id, valor: c.valor_centavos }, c.empresa_id);
    res.json(c);
  });
  r.post('/multas/creditos/pix/:id/cancelar', soMaster, (req, res) => {
    const c = creditos.cancelarPix(db, nid(req));
    registrar(db, req, 'multas_recarga_cancelada', { id: c.id }, c.empresa_id);
    res.json(c);
  });
  r.get('/multas/consultas', (req, res) => res.json({ ligada: consultaMultas.configurado(), automatica: consultaMultas.situacao(db),
    consultas: consultaMultas.historico(db, { limite: 50 }), veiculos: [] }));
  r.get('/multas/consultas/:id', (req, res) => res.json(consultaMultas.consulta(db, nid(req))));
  r.post('/multas/consultar-placa', async (req, res, next) => {
    try {
      const { pronto: _p, ...r2 } = consultaMultas.iniciarConsulta(db, { placa: req.body.placa, renavam: req.body.renavam, usuarioId: req.usuario.id, forcar: Boolean(req.body.forcar), tipo: req.body.tipo,
        urlRetorno: `${config.urlPublica || `${req.protocol}://${req.get('host')}${config.basePath}`}/api/publico/multas-retorno` });
      registrar(db, req, 'multas_consulta', { placa: r2.placa });
      res.status(202).json(r2);
    } catch (err) { next(err); }
  });
  r.get('/multas/arquivos/:id', (req, res) => {
    const a = multas.arquivo(db, null, req.params.id);
    if (!a) throw new ErroNegocio('Arquivo não encontrado.', 404);
    res.set({ 'Content-Type': a.tipo, 'Cache-Control': 'private, max-age=86400' }).sendFile(a.caminho);
  });
  r.get('/multas/:id', (req, res) => res.json(multas.detalhe(db, nid(req))));

  // ---------- Seguros: contratações de todas as empresas ----------
  r.get('/seguros/contratacoes', (req, res) => res.json(seg.contratacoes(db, {
    empresaId: req.query.empresa_id ? Number(req.query.empresa_id) : null,
    status: req.query.status ? v.opcao(req.query.status, 'o status', Object.keys(seg.STATUS)) : null,
  })));
  r.patch('/seguros/contratacoes/:id', (req, res) => {
    const c = seg.atualizarContratacao(db, nid(req), req.body);
    registrar(db, req, 'seguro_contratacao_atualizada', { id: c.id, status: c.status }, c.empresa_id);
    res.json(c);
  });

  // ---------- Atualização do sistema pelo painel (só master) ----------
  const reiniciarEmBreve = () => setTimeout(() => process.exit(0), 1200); // o PM2/Docker sobe de novo com o código novo
  // Confere a senha do master antes de atualizar/reverter (vem no cabeçalho x-confirmacao, ou no corpo quando é JSON).
  const conferirSenha = (req) => {
    const senha = String(req.get('x-confirmacao') ?? (Buffer.isBuffer(req.body) ? '' : req.body?.senha) ?? '');
    const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
    // 403 (e não 401): senha de confirmação errada não pode derrubar a sessão do master.
    if (!u || !verificarSenha(senha, u.senha_hash)) throw new ErroNegocio('Senha incorreta. Confirme a sua senha para continuar.', 403);
  };
  const historicoSistema = () => db.prepare(`SELECT a.acao, a.detalhes, a.criado_em, u.nome AS usuario
    FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    WHERE a.acao IN ('sistema_atualizado', 'sistema_revertido') ORDER BY a.id DESC LIMIT 15`).all()
    .map((h) => ({ acao: h.acao, usuario: h.usuario, criado_em: h.criado_em, detalhes: h.detalhes ? JSON.parse(h.detalhes) : {} }));

  // Cópia do banco antes de atualizar (a versão nova pode mudar tabelas): fica uma só, em data/atualizacoes/banco-antes.db.
  // Banco muito grande (mais de 1 GB) ou criptografado não é copiado aqui, para não encher o disco; nesse caso faça o backup por fora.
  const copiarBancoAntes = () => {
    try {
      const arq = config.dbFile;
      // Banco criptografado: a cópia fica por conta do backup de fora (aqui não se arrisca gravar uma cópia sem a criptografia).
      if (!arq || arq === ':memory:' || process.env.RASTREADOR_DB_CHAVE || fs.statSync(arq).size > 1024 ** 3) return;
      const dir = path.join(path.dirname(arq), 'atualizacoes');
      fs.mkdirSync(dir, { recursive: true });
      const destino = path.join(dir, 'banco-antes.db');
      fs.rmSync(destino, { force: true });
      db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    } catch (err) {
      console.warn('[Rastreador] Não consegui copiar o banco antes da atualização:', err.message);
    }
  };
  // ---------- Publicar o painel num domínio próprio (servidor web Caddy) ----------
  const dominio = require('../lib/dominio');
  r.get('/sistema/dominio', soMaster, (_req, res) => res.json(dominio.situacao()));
  r.post('/sistema/dominio', soMaster, async (req, res) => {
    conferirSenha(req);
    const out = await dominio.publicar(req.body.dominio);
    registrar(db, req, 'dominio_publicado', { dominio: out.dominio });
    res.status(201).json(out);
  });
  r.post('/sistema/dominio/retirar', soMaster, (req, res) => {
    conferirSenha(req);
    const out = dominio.retirar(req.body.dominio);
    registrar(db, req, 'dominio_retirado', { dominio: out.dominio });
    res.json(out);
  });

  // Diagnóstico do servidor (consultas fixas, só leitura): servidor web, portas e como o painel está publicado.
  r.get('/sistema/diagnostico', soMaster, (req, res) => {
    registrar(db, req, 'sistema_diagnostico');
    res.json({ texto: require('../lib/diagnosticoServidor').diagnostico() });
  });
  r.get('/sistema', soMaster, (_req, res) => res.json({ ...atualizador.estado(), historico: historicoSistema(), exemplo_no_env: config.exemploNoEnv }));
  r.post('/sistema/atualizar', soMaster, raw({ type: '*/*', limit: '80mb' }), (req, res) => {
    conferirSenha(req);
    copiarBancoAntes();
    const out = atualizador.aplicar(req.body);
    registrar(db, req, 'sistema_atualizado', { de: out.anterior, para: out.versao });
    res.json({ ok: true, versao: out.versao });
    reiniciarEmBreve();
  });
  r.post('/sistema/reverter', soMaster, (req, res) => {
    conferirSenha(req);
    const out = atualizador.reverter();
    registrar(db, req, 'sistema_revertido', { de: out.de, para: out.versao });
    res.json({ ok: true, versao: out.versao });
    reiniciarEmBreve();
  });

  return r;
};
