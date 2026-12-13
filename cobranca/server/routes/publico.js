'use strict';

const { Router } = require('express');
const QRCode = require('qrcode');
const config = require('../config');
const { lerConfig, modulosDe } = require('../db');
const { ErroNegocio, naoEncontrado } = require('../lib/erros');
const { abertos, simularAcordo, criarAcordo, registrarPagamento } = require('../lib/financeiro');
const { brCode } = require('../lib/pix');
const { aplicarWebhook, assinaturaValida } = require('../lib/canais');
const { ocorrencia } = require('../lib/registro');
const { agora, hoje, moeda, dataBr, primeiroNome } = require('../lib/util');
const v = require('../lib/validacao');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Página pública da notificação extrajudicial (o link enviado ao cliente). A primeira abertura registra a leitura. */
function paginaNotificacao(db, req, res) {
  const n = db.prepare('SELECT n.*, c.nome cliente, c.portal_token, e.nome empresa FROM notificacoes n JOIN clientes c ON c.id = n.cliente_id JOIN empresas e ON e.id = n.empresa_id WHERE n.token = ?').get(String(req.params.token));
  if (!n) return res.status(404).type('html').send('<h1>Notificação não encontrada.</h1>');
  if (!n.lida_em) {
    db.prepare('UPDATE notificacoes SET lida_em = ? WHERE id = ?').run(agora(), n.id);
    ocorrencia(db, n.cliente_id, 'notificacao', `Notificação nº ${n.numero} aberta pelo cliente (ciência registrada, IP ${req.ip}).`, { resultado: 'lida' });
  }
  const base = config.basePath;
  res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(n.titulo)} nº ${esc(n.numero)}</title><link rel="stylesheet" href="${base}/css/documento.css"></head><body>
<main class="doc"><header><strong>${esc(n.empresa)}</strong><span>Documento nº ${esc(n.numero)} · emitido em ${esc(dataBr(n.criado_em))}</span></header>
<pre>${esc(n.conteudo)}</pre>
<footer><p>Integridade: SHA-256 <code>${esc(n.hash)}</code></p>
<div class="acoes"><a class="btn" href="${base}/pagar/?t=${esc(n.portal_token)}">Regularizar agora</a><button class="btn sec" id="imprimir">Imprimir / salvar PDF</button></div></footer></main>
<script src="${base}/js/imprimir.js"></script></body></html>`);
}

module.exports = (db) => {
  const r = Router();

  /* ----------------------- Autonegociação do devedor ----------------------- */
  function clientePorToken(token) {
    const c = db.prepare("SELECT c.*, e.status emp_status, e.modulos, e.nome empresa_nome FROM clientes c JOIN empresas e ON e.id = c.empresa_id WHERE c.portal_token = ?").get(String(token));
    if (!c || c.emp_status !== 'ativa' || !modulosDe(c).portal) throw new ErroNegocio('Link inválido ou expirado.', 404);
    return c;
  }
  const descontoPara = (cfg, parcelas) => (parcelas === 1 ? cfg.portal_desconto_vista_bp : parcelas <= 3 ? Math.round(cfg.portal_desconto_vista_bp / 2) : 0);

  r.get('/portal/:token', (req, res) => {
    const c = clientePorToken(req.params.token);
    const cfg = lerConfig(db, c.empresa_id);
    const lista = abertos(db, c.id, cfg);
    const credor = c.credor_id ? db.prepare('SELECT nome FROM credores WHERE id = ?').get(c.credor_id)?.nome : null;
    const opcoes = [];
    if (lista.some((t) => !t.acordo_id && t.atraso > 0)) {
      for (let p = 1; p <= Math.min(cfg.portal_parcelas_max, cfg.parcelas_max); p++) {
        try {
          const s = simularAcordo(db, { clienteId: c.id, descontoBp: descontoPara(cfg, p), parcelas: p });
          opcoes.push({ parcelas: p, total: s.total, desconto: s.desconto, parcela: s.parcelas[0].valor_centavos, primeiro_vencimento: s.parcelas[0].vencimento });
        } catch { /* parcela abaixo do mínimo */ }
      }
    }
    const hojeStr = hoje();
    if (!db.prepare("SELECT 1 FROM ocorrencias WHERE cliente_id = ? AND tipo = 'portal' AND criado_em >= ?").get(c.id, hojeStr)) ocorrencia(db, c.id, 'portal', 'Cliente abriu o link de autonegociação.');
    res.json({
      empresa: cfg.empresa_nome, credor, telefone: cfg.empresa_telefone, cliente: primeiroNome(c.nome),
      documento: `***${c.documento.slice(3, -2).replace(/\d/g, '•')}${c.documento.slice(-2)}`,
      titulos: lista.map((t) => ({ id: t.id, descricao: t.descricao, vencimento: t.vencimento, valor: t.valor_centavos, atualizado: t.total, atraso: t.atraso, acordo: !!t.acordo_id, linha_digitavel: t.linha_digitavel, link_boleto: t.link_boleto })),
      opcoes, pix: !!cfg.pix_chave, opt_out: !!c.opt_out,
    });
  });

  r.get('/portal/:token/pix', async (req, res) => {
    const c = clientePorToken(req.params.token);
    const cfg = lerConfig(db, c.empresa_id);
    if (!cfg.pix_chave) throw new ErroNegocio('PIX indisponível. Fale com a empresa.', 422);
    const lista = abertos(db, c.id, cfg);
    const t = lista.find((x) => x.id === Number(req.query.titulo));
    if (!t) throw naoEncontrado('Fatura');
    const codigo = brCode({ chave: cfg.pix_chave, nome: cfg.pix_nome, cidade: cfg.pix_cidade, valorCentavos: t.total, txid: `COB${t.id}`, descricao: `Fatura ${t.id}` });
    res.json({ codigo, valor: t.total, qr: await QRCode.toString(codigo, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
  });

  r.post('/portal/:token/acordo', (req, res) => {
    const c = clientePorToken(req.params.token);
    const cfg = lerConfig(db, c.empresa_id);
    const parcelas = v.inteiro(req.body.parcelas, 'parcelas', { min: 1, max: Math.min(cfg.portal_parcelas_max, cfg.parcelas_max) });
    const a = criarAcordo(db, { clienteId: c.id, parcelas, descontoBp: descontoPara(cfg, parcelas), origem: 'portal' });
    res.status(201).json({ id: a.id, total: a.total, parcelas: a.parcelas });
  });

  r.post('/portal/:token/optout', (req, res) => {
    const c = clientePorToken(req.params.token);
    db.prepare('UPDATE clientes SET opt_out = 1 WHERE id = ?').run(c.id);
    ocorrencia(db, c.id, 'portal', 'Cliente pediu, pelo link, para não receber mensagens (opt-out).', { resultado: 'opt_out' });
    res.status(204).end();
  });

  /* -------------------------------- Webhooks -------------------------------- */
  function empresaDoWebhook(req) {
    const e = db.prepare("SELECT * FROM empresas WHERE id = ? AND status = 'ativa'").get(Number(req.params.eid));
    const cfg = e ? lerConfig(db, e.id) : null;
    if (!e || !cfg.webhook_segredo || cfg.webhook_segredo !== String(req.params.segredo)) throw new ErroNegocio('Webhook não encontrado.', 404);
    return { e, cfg };
  }

  // Verificação do webhook do WhatsApp oficial (Meta): devolve o hub.challenge.
  r.get('/webhooks/whatsapp/:eid/:segredo', (req, res) => {
    const { cfg } = empresaDoWebhook(req);
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === cfg.whatsapp.verify_token) return res.type('text').send(String(req.query['hub.challenge'] ?? ''));
    throw new ErroNegocio('Token de verificação inválido.', 403);
  });

  r.post('/webhooks/whatsapp/:eid/:segredo', (req, res) => {
    const { e, cfg } = empresaDoWebhook(req);
    if (cfg.whatsapp.provedor === 'oficial' && !assinaturaValida(cfg.whatsapp.app_secret, req.corpoBruto, req.get('x-hub-signature-256'))) throw new ErroNegocio('Assinatura inválida.', 401);
    res.json({ eventos: aplicarWebhook(db, e.id, req.body) });
  });

  // Eventos dos birôs nas ofertas de negociação: { protocolo, evento: 'acordo'|'pagamento'|'retirada', parcelas, valor_centavos }.
  r.post('/webhooks/bureau/:eid/:segredo', (req, res) => {
    const { e } = empresaDoWebhook(req);
    const o = db.prepare('SELECT * FROM ofertas WHERE empresa_id = ? AND protocolo = ?').get(e.id, String(req.body.protocolo ?? ''));
    if (!o) throw naoEncontrado('Oferta');
    const ev = v.opcao(req.body.evento, 'evento', ['acordo', 'pagamento', 'retirada']);
    if (ev === 'acordo' && o.status === 'publicada') {
      const ids = JSON.parse(o.titulos);
      const a = criarAcordo(db, { clienteId: o.cliente_id, tituloIds: ids, descontoBp: o.desconto_bp, parcelas: Math.min(o.parcelas_max, v.inteiro(req.body.parcelas ?? 1, 'parcelas', { min: 1, max: 48 })), origem: 'bureau' });
      db.prepare("UPDATE ofertas SET status = 'acordo', acordo_id = ?, atualizado_em = ? WHERE id = ?").run(a.id, agora(), o.id);
    } else if (ev === 'pagamento') {
      const t = o.acordo_id
        ? db.prepare("SELECT * FROM titulos WHERE acordo_id = ? AND status = 'aberto' ORDER BY parcela LIMIT 1").get(o.acordo_id)
        : db.prepare(`SELECT * FROM titulos WHERE id IN (SELECT value FROM json_each(?)) AND status = 'aberto' ORDER BY vencimento LIMIT 1`).get(o.titulos);
      if (t) registrarPagamento(db, { tituloId: t.id, valorCentavos: Number.isInteger(req.body.valor_centavos) ? req.body.valor_centavos : undefined, forma: 'bureau' });
    } else if (ev === 'retirada') db.prepare("UPDATE ofertas SET status = 'retirada', atualizado_em = ? WHERE id = ?").run(agora(), o.id);
    ocorrencia(db, o.cliente_id, 'oferta', `Evento do birô na oferta ${o.protocolo}: ${ev}${req.body.valor_centavos ? ` (${moeda(req.body.valor_centavos)})` : ''}.`);
    res.json({ ok: true });
  });

  return r;
};

module.exports.paginaNotificacao = paginaNotificacao;
