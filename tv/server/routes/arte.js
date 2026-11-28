'use strict';

const { Router } = require('express');
const { ErroNegocio } = require('../lib/erros');
const midia = require('../lib/midia');
const v = require('../lib/validacao');
const miniaturas = require('../lib/miniaturas');

/**
 * Artes do catálogo (capas, banners, logos e miniaturas). São públicas e cacheáveis:
 * é o que o navegador coloca em <img>, que não envia cabeçalho de autorização.
 * Vídeos e legendas, não: esses só saem com token de reprodução (routes/play.js).
 */
module.exports = (db) => {
  const r = Router();
  // Com ?l=<largura> sai a versão menor (WebP), feita uma vez e guardada: é o que o app pede
  // para a tela inicial. Sem ?l=, ou quando a versão menor não pôde ser feita, sai o original.
  r.get('/:id', async (req, res) => {
    const m = midia.buscar(db, v.inteiro(req.params.id, 'a imagem', { min: 1 }));
    if (m.tipo !== 'imagem' || m.status !== 'pronta') throw new ErroNegocio('Imagem não disponível.', 404);
    const { registro, definitivo } = await miniaturas.obterSemEspera(m, miniaturas.larguraPedida(req.query.l));
    // O original entregue "por enquanto" (a versão menor ainda está sendo feita) não pode ser
    // guardado como se fosse ela: vale 30 s. Daí em diante este endereço responde com a menor.
    midia.enviar(req, res, registro ?? m, { cache: definitivo ? 'public, max-age=2592000, immutable' : 'public, max-age=30' });
  });
  return r;
};
