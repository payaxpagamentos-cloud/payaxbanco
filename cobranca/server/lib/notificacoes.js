'use strict';

const crypto = require('node:crypto');
const config = require('../config');
const { lerConfig, novoToken, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const { agora, hoje } = require('./util');
const { ocorrencia } = require('./registro');
const { variaveis, renderizar } = require('./textos');
const { resumoDivida } = require('./financeiro');
const { enfileirar } = require('./canais');

const linkNotificacao = (token) => `${config.urlPublica || `http://localhost:${config.port}`}${config.basePath}/n/${token}`;

/** Emite a notificação extrajudicial numerada (ANO/SEQUÊNCIA por empresa), com hash do conteúdo para comprovar a integridade. */
function emitir(db, cliente, modeloId, { usuarioId = null, enviar = true } = {}) {
  const modelo = db.prepare("SELECT * FROM modelos WHERE id = ? AND empresa_id = ? AND canal = 'notificacao'").get(modeloId, cliente.empresa_id);
  if (!modelo) throw new ErroNegocio('Modelo de notificação não encontrado.', 404);
  const cfg = lerConfig(db, cliente.empresa_id);
  const r = resumoDivida(db, cliente.id, cfg);
  if (!r.qtd) throw new ErroNegocio('Cliente sem débitos em aberto.', 422);
  const n = transacao(db, () => {
    const ano = hoje().slice(0, 4);
    const seq = db.prepare("SELECT COUNT(*) n FROM notificacoes WHERE empresa_id = ? AND numero LIKE ?").get(cliente.empresa_id, `${ano}/%`).n + 1;
    const numero = `${ano}/${String(seq).padStart(5, '0')}`;
    const vars = variaveis(db, cliente, { numero_notificacao: numero, prazo_notificacao: cfg.notificacao_prazo_dias });
    const conteudo = renderizar(modelo.conteudo, vars);
    const titulo = renderizar(modelo.assunto || 'NOTIFICAÇÃO EXTRAJUDICIAL', vars);
    const hash = crypto.createHash('sha256').update(conteudo).digest('hex');
    const token = novoToken();
    const id = Number(db.prepare(`INSERT INTO notificacoes (empresa_id, numero, cliente_id, modelo_id, titulo, conteudo, valor_centavos, hash, token, usuario_id, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(cliente.empresa_id, numero, cliente.id, modelo.id, titulo, conteudo, r.atualizado_vencido || r.atualizado, hash, token, usuarioId, agora()).lastInsertRowid);
    ocorrencia(db, cliente.id, 'notificacao', `Notificação extrajudicial nº ${numero} emitida (${modelo.nome}).`, { usuarioId });
    return { id, numero, token, titulo, vars };
  });
  if (enviar) enviarNotificacao(db, n.id, usuarioId);
  return n;
}

function enviarNotificacao(db, id, usuarioId = null) {
  const n = db.prepare('SELECT * FROM notificacoes WHERE id = ?').get(id);
  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(n.cliente_id);
  const link = linkNotificacao(n.token);
  const texto = `${cliente.nome.split(' ')[0]}, você recebeu a ${n.titulo.toLowerCase().replace(/^not/, 'Not')} nº ${n.numero}. Leia o documento completo: ${link}`;
  const canais = [];
  if (cliente.whatsapp || cliente.telefone) {
    enfileirar(db, { empresaId: cliente.empresa_id, clienteId: cliente.id, canal: 'whatsapp', destino: cliente.whatsapp || cliente.telefone, conteudo: texto, usuarioId });
    db.prepare('UPDATE notificacoes SET enviada_whatsapp_em = ? WHERE id = ?').run(agora(), id);
    canais.push('WhatsApp');
  }
  if (cliente.email) {
    enfileirar(db, { empresaId: cliente.empresa_id, clienteId: cliente.id, canal: 'email', destino: cliente.email, assunto: `${n.titulo} nº ${n.numero}`, conteudo: `${n.conteudo}\n\n---\nDocumento: ${link}\nHash SHA-256: ${n.hash}`, usuarioId });
    db.prepare('UPDATE notificacoes SET enviada_email_em = ? WHERE id = ?').run(agora(), id);
    canais.push('e-mail');
  }
  return canais;
}

module.exports = { emitir, enviarNotificacao, linkNotificacao };
