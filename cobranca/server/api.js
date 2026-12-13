'use strict';

const express = require('express');
const { autenticar, acessoEmpresa } = require('./auth');
const { ErroNegocio } = require('./lib/erros');

function criarApi(db) {
  const api = express.Router();
  const autenticado = autenticar(db);
  api.get('/saude', (_req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });
  api.get('/publico', (_req, res) => res.json({ nome: db.prepare("SELECT valor FROM plataforma WHERE chave = 'nome'").get()?.valor ?? 'Manager Cob' }));
  api.use('/auth', require('./routes/auth')(db, autenticado));
  api.use('/', require('./routes/publico')(db));
  api.use('/master', autenticado, require('./routes/master')(db));
  const empresa = express.Router({ mergeParams: true });
  empresa.use(require('./routes/operacao')(db));
  empresa.use(require('./routes/automacao')(db));
  empresa.use(require('./routes/gestao')(db));
  empresa.use(require('./routes/modalidades')(db));
  api.use('/empresas/:eid', autenticado, acessoEmpresa(db), empresa);
  api.use((_req, _res, next) => next(new ErroNegocio('Rota não encontrada.', 404)));
  return api;
}

function tratarErro(err, res) {
  if (err instanceof ErroNegocio) return res.status(err.status).json({ erro: err.message, detalhes: err.detalhes });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Requisição grande demais.' });
  if (/UNIQUE constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Já existe um cadastro com esses dados.' });
  if (/constraint failed/i.test(err.message)) return res.status(409).json({ erro: 'Operação viola uma restrição de integridade.' });
  if (['ErroIxc', 'ErroCanal', 'ErroBureau'].includes(err.constructor?.name)) return res.status(502).json({ erro: err.message });
  console.error(err);
  return res.status(500).json({ erro: 'Erro interno do servidor.' });
}

module.exports = { criarApi, tratarErro };
