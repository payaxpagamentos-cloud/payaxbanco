'use strict';

const express = require('express');
const config = require('../config');
const { permitir } = require('../auth');
const { lerConfig, salvarConfig, auditar } = require('../db');
const whatsapp = require('../lib/whatsapp');
const { enviarLembretes } = require('../lib/lembretes');
const { ErroNegocio } = require('../lib/erros');
const v = require('../lib/validacao');
const { normalizar } = require('../lib/telefone');

const equipe = permitir('admin', 'recepcao');
const admin = permitir('admin');

module.exports = (db) => {
  const r = express.Router();
  r.use(equipe);

  // No multi-clientes, o endereço do webhook leva o salão (slug~token) e o endereço público vem do master.
  const publico = (cfg) => (db.contexto ? db.contexto.publicoUrl() : cfg.publico_url) || '';
  const urlWebhook = (cfg) => `${publico(cfg).replace(/\/+$/, '')}${config.basePath}/api/whatsapp/webhook/${db.contexto ? `${db.contexto.salao.slug}~` : ''}${cfg.webhook_token}`;

  /** Situação da conexão com o WhatsApp. */
  r.get('/status', async (_req, res) => {
    const cfg = lerConfig(db);
    const evo = whatsapp.cliente(db);
    const m = whatsapp.memoria(db);
    const gerenciado = Boolean(db.contexto);
    const base = gerenciado
      ? { gerenciado, configurado: evo.configurado, instancia: db.contexto.evolution().instancia, webhook: publico(cfg) ? urlWebhook(cfg) : null, robo_ativo: cfg.robo_ativo === '1' }
      : { configurado: evo.configurado, instancia: cfg.evolution_instancia, url: cfg.evolution_url, apikey_definida: Boolean(cfg.evolution_apikey),
        publico_url: cfg.publico_url, webhook: cfg.publico_url ? urlWebhook(cfg) : null, robo_ativo: cfg.robo_ativo === '1' };
    if (!evo.configurado) return res.json({ ...base, estado: 'nao_configurado' });
    try {
      const estado = await evo.estado();
      m.estado = estado;
      const perfil = estado === 'open' ? await evo.perfil().catch(() => ({})) : {};
      // QR Code recente recebido pelo webhook (a Evolution renova a cada ~40 s).
      const qr = estado !== 'open' && m.qr && Date.now() - m.qrEm < 60_000 ? m.qr : null;
      res.json({ ...base, estado, perfil, qr });
    } catch (err) {
      res.json({ ...base, estado: 'erro', erro: err.message });
    }
  });

  /** Salva os dados da Evolution API (endereço, chave, instância e o endereço público do sistema para o webhook). */
  r.put('/configuracao', admin, (req, res) => {
    if (db.contexto) throw new ErroNegocio('A conexão com a Evolution API é configurada pelo painel master do Ficou Marcado.', 403);
    const b = req.body ?? {};
    const url = v.texto(b.evolution_url, 'o endereço da Evolution API', { max: 300 });
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new ErroNegocio('Endereço da Evolution API inválido (use http:// ou https://).');
    const instancia = v.texto(b.evolution_instancia || 'salao', 'o nome da instância', { max: 60 });
    if (!/^[\w-]+$/.test(instancia)) throw new ErroNegocio('Nome da instância: use letras, números, hífen ou sublinhado.');
    const publico = v.texto(b.publico_url, 'o endereço público do sistema', { max: 300, obrigatorio: false });
    if (publico && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(publico)) throw new ErroNegocio('Endereço público inválido.');
    salvarConfig(db, 'evolution_url', url.replace(/\/+$/, ''));
    salvarConfig(db, 'evolution_instancia', instancia);
    salvarConfig(db, 'publico_url', (publico ?? '').replace(/\/+$/, ''));
    if (b.evolution_apikey) salvarConfig(db, 'evolution_apikey', String(b.evolution_apikey).trim());
    auditar(db, req.usuario.id, 'whatsapp.configurar', { url, instancia });
    res.json({ ok: true });
  });

  /**
   * Gera o QR Code: cria a instância (se não existir), aponta o webhook para o sistema e pede a conexão.
   * Sem endereço público configurado, usa o endereço pelo qual o sistema está sendo acessado.
   */
  r.post('/conectar', admin, async (req, res) => {
    let cfg = lerConfig(db);
    if (!publico(cfg)) {
      const url = `${req.protocol}://${req.get('host')}`;
      if (db.contexto) db.contexto.definirPublico(url); else salvarConfig(db, 'publico_url', url);
      cfg = lerConfig(db);
    }
    const evo = whatsapp.cliente(db);
    let estado = await evo.estado();
    let qrDaCriacao = null;
    if (estado === 'inexistente') {
      const criado = await evo.criar();
      qrDaCriacao = criado?.qrcode?.base64 ?? null;
      estado = 'connecting';
    }
    let webhookErro = null;
    try { await evo.definirWebhook(urlWebhook(cfg)); } catch (err) { webhookErro = err.message; }
    if (estado === 'open') return res.json({ estado: 'open', webhook_erro: webhookErro });
    const qr = await evo.conectar();
    if (qr.conectado) return res.json({ estado: 'open', webhook_erro: webhookErro });
    const base64 = qr.base64 ?? qrDaCriacao;
    if (base64) Object.assign(whatsapp.memoria(db), { qr: base64, qrEm: Date.now() });
    auditar(db, req.usuario.id, 'whatsapp.conectar', null);
    res.json({ estado: 'connecting', qr: base64, codigo_pareamento: qr.pairingCode, webhook_erro: webhookErro });
  });

  r.post('/desconectar', admin, async (req, res) => {
    await whatsapp.cliente(db).desconectar();
    Object.assign(whatsapp.memoria(db), { estado: 'close', qr: null });
    auditar(db, req.usuario.id, 'whatsapp.desconectar', null);
    res.json({ ok: true });
  });

  /** Mensagem de teste para um número. */
  r.post('/teste', admin, async (req, res) => {
    const tel = normalizar(req.body?.telefone);
    if (!tel) throw new ErroNegocio('Telefone inválido.');
    const r2 = await whatsapp.enviar(db, tel, `✅ Teste do sistema ${lerConfig(db).salao_nome}: o WhatsApp está conectado.`, { autor: 'equipe' });
    if (r2.status === 'erro') throw new ErroNegocio(r2.erro, 502);
    res.json(r2);
  });

  // ---------- Conversas ----------
  r.get('/conversas', (req, res) => {
    const busca = `%${String(req.query.busca ?? '').trim()}%`;
    res.json(db.prepare(`SELECT w.*, c.nome AS cliente_nome FROM whatsapp_conversas w LEFT JOIN clientes c ON c.id = w.cliente_id
      WHERE w.ultima_mensagem IS NOT NULL AND (? = '%%' OR w.telefone LIKE ? OR w.nome LIKE ? OR c.nome LIKE ?)
      ORDER BY w.humano DESC, w.nao_lidas > 0 DESC, w.atualizado_em DESC LIMIT 100`).all(busca, busca, busca, busca));
  });

  r.get('/conversas/:telefone', (req, res) => {
    const tel = normalizar(req.params.telefone);
    if (!tel) throw new ErroNegocio('Telefone inválido.');
    const conversa = db.prepare(`SELECT w.*, c.nome AS cliente_nome FROM whatsapp_conversas w LEFT JOIN clientes c ON c.id = w.cliente_id WHERE w.telefone = ?`).get(tel)
      ?? { telefone: tel, humano: 0, nao_lidas: 0 };
    const mensagens = db.prepare('SELECT * FROM (SELECT * FROM whatsapp_mensagens WHERE telefone = ? ORDER BY id DESC LIMIT 200) ORDER BY id').all(tel);
    db.prepare('UPDATE whatsapp_conversas SET nao_lidas = 0 WHERE telefone = ?').run(tel);
    res.json({ conversa, mensagens });
  });

  r.post('/conversas/:telefone/enviar', async (req, res) => {
    const tel = normalizar(req.params.telefone);
    if (!tel) throw new ErroNegocio('Telefone inválido.');
    const texto = v.texto(req.body?.texto, 'a mensagem', { max: 4000 });
    // Quem responde pela equipe assume a conversa (o robô para de responder até devolver).
    db.prepare(`INSERT INTO whatsapp_conversas (telefone, humano, atualizado_em) VALUES (?, 1, ?)
      ON CONFLICT(telefone) DO UPDATE SET humano = CASE WHEN ? THEN 1 ELSE humano END`).run(tel, new Date().toISOString(), req.body?.assumir === false ? 0 : 1);
    const r2 = await whatsapp.enviar(db, tel, texto, { autor: 'equipe' });
    res.status(201).json(r2);
  });

  r.post('/conversas/:telefone/humano', (req, res) => {
    const tel = normalizar(req.params.telefone);
    const humano = req.body?.humano ? 1 : 0;
    db.prepare(`UPDATE whatsapp_conversas SET humano = ?, estado = CASE WHEN ? = 0 THEN 'inicio' ELSE estado END, contexto = CASE WHEN ? = 0 THEN '{}' ELSE contexto END,
      atualizado_em = ? WHERE telefone = ?`).run(humano, humano, humano, new Date().toISOString(), tel);
    res.json({ ok: true });
  });

  /** Simulador: conversa com o robô pelo sistema, sem enviar nada ao WhatsApp. */
  r.post('/simular', async (req, res) => {
    const tel = normalizar(req.body?.telefone || '5511900000000');
    if (!tel) throw new ErroNegocio('Telefone inválido.');
    const texto = v.texto(req.body?.texto, 'a mensagem', { max: 1000 });
    if (lerConfig(db).robo_ativo !== '1') throw new ErroNegocio('O robô de agendamento está desligado (Configurações do WhatsApp).');
    const respostas = await whatsapp.receber(db, { telefone: tel, nome: v.texto(req.body?.nome, 'o nome', { max: 80, obrigatorio: false }), texto, simular: true });
    res.json({ respostas });
  });

  r.post('/lembretes', admin, async (_req, res) => res.json({ enviados: await enviarLembretes(db) }));

  return r;
};
