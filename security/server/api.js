'use strict';

const express = require('express');
const { autenticar, exigir } = require('./auth');
const { ErroNegocio } = require('./lib/erros');
const { idempotencia } = require('./lib/http');

function criarApi(db, extras = {}) {
  const api = express.Router();
  const autenticado = autenticar(db);

  api.get('/saude', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });

  // Consulta do Caddy (on_demand_tls "ask"): só emite certificado para hostname com escudo ativo. Sem login, sem dados.
  api.get('/escudo/permitido', require('./routes/escudo').permitido(db));

  api.use('/auth', require('./routes/auth')(db, autenticado));
  api.use(autenticado, idempotencia(db));
  api.use('/organizacao', require('./routes/organizacao')(db));
  api.use('/painel', exigir('painel.ver'), require('./routes/painel')(db));
  api.use('/clientes', require('./routes/clientes')(db));
  api.use('/alvos', require('./routes/alvos')(db, extras));
  api.use('/autorizacoes', require('./routes/autorizacoes')(db));
  api.use('/scans', require('./routes/scans')(db, extras));
  api.use('/achados', require('./routes/achados')(db, extras));
  api.use('/analises', require('./routes/analises')(db, extras));
  api.use('/repositorios', require('./routes/repositorios')(db, extras));
  api.use('/escudo', require('./routes/escudo')(db, extras));
  api.use((_req, _res, next) => next(new ErroNegocio('Rota não encontrada.', 404)));
  return api;
}

function tratarErro(err, req, res) {
  if (err instanceof ErroNegocio) return res.status(err.status).json({ erro: err.message, detalhes: err.detalhes, request_id: req.requestId });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.', request_id: req.requestId });
  if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Requisição grande demais.', request_id: req.requestId });
  if (/UNIQUE constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Já existe um registro com esses dados.', request_id: req.requestId });
  if (/constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Operação viola uma restrição de integridade.', request_id: req.requestId });
  console.error(`[Security] ${req.requestId}`, err);
  return res.status(500).json({ erro: 'Erro interno do servidor.', request_id: req.requestId });
}

module.exports = { criarApi, tratarErro };
