'use strict';

const express = require('express');
const { autenticar } = require('./auth');
const { ErroNegocio } = require('./lib/erros');

function criarApi(db) {
  const api = express.Router();
  const autenticado = autenticar(db);

  api.get('/saude', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });
  api.get('/publico', (_req, res) => {
    const nome = db.prepare("SELECT valor FROM configuracoes WHERE chave = 'salao_nome'").get()?.valor;
    res.json({ salao_nome: nome, suporte_contato: require('./config').suporte });
  });

  // Webhook da Evolution API: autenticado pelo token secreto no endereço (não usa sessão).
  api.use('/whatsapp/webhook', require('./routes/webhook')(db));
  api.use('/auth', require('./routes/auth')(db, autenticado));
  api.use(autenticado);
  api.use('/', require('./routes/cadastros')(db));
  api.use('/', require('./routes/agenda')(db));
  api.use('/', require('./routes/financeiro')(db));
  api.use('/', require('./routes/beneficios')(db));
  api.use('/whatsapp', require('./routes/whatsapp')(db));
  api.use('/', require('./routes/sistema')(db));
  api.use((_req, _res, next) => next(new ErroNegocio('Rota não encontrada.', 404)));
  return api;
}

function tratarErro(err, res) {
  if (err instanceof ErroNegocio) return res.status(err.status).json({ erro: err.message, detalhes: err.detalhes });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Requisição grande demais.' });
  if (/UNIQUE constraint failed: clientes.telefone/i.test(err.message)) return res.status(409).json({ erro: 'Já existe um cliente com esse telefone.' });
  if (/UNIQUE constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Já existe um cadastro com esses dados.' });
  if (/constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Operação viola uma restrição de integridade.' });
  console.error(err);
  return res.status(500).json({ erro: 'Erro interno do servidor.' });
}

module.exports = { criarApi, tratarErro };
