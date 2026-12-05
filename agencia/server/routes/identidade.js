'use strict';

const express = require('express');
const { Router } = express;
const { ErroNegocio } = require('../lib/erros');
const identidade = require('../lib/identidade');
const v = require('../lib/validacao');

/** Identidade visual dos clientes (/agencia/identidade). Admin e equipe; o cliente final não entra aqui. */
module.exports = (db) => {
  const r = Router();
  const cliente = (slugBruto) => {
    const slug = v.slug(slugBruto);
    if (slug === 'interno') return { slug, nome: 'Konquiste (Interno)' };
    const c = db.prepare('SELECT slug, nome FROM clientes WHERE slug = ?').get(slug);
    if (!c) throw new ErroNegocio('Cliente não encontrado.', 404);
    return c;
  };

  /** Resumo de todos (para a lista de clientes e os formulários de pedido). */
  r.get('/', (_req, res) => {
    const slugs = ['interno', ...db.prepare('SELECT slug FROM clientes ORDER BY nome').all().map((c) => c.slug)];
    res.json({ identidades: Object.fromEntries(slugs.map((s) => [s, identidade.resumo(s)])) });
  });

  r.get('/:slug', (req, res) => {
    const c = cliente(req.params.slug);
    res.json({ cliente: c, ...identidade.ler(c.slug), tipos_logo: identidade.LOGOS });
  });

  r.put('/:slug', (req, res) => {
    const c = cliente(req.params.slug);
    res.json({ cliente: c, ...identidade.salvar(c.slug, c.nome, req.body ?? {}, req.usuario) });
  });

  /** Logo ou referência: o corpo é a imagem; ?tipo=logo-principal|logo-fundo-escuro|simbolo|referencia e o nome em X-Nome-Arquivo. */
  r.post('/:slug/arquivo', express.raw({ type: () => true, limit: '20mb' }), (req, res) => {
    const c = cliente(req.params.slug);
    let nome;
    try { nome = decodeURIComponent(req.get('X-Nome-Arquivo') ?? ''); } catch { throw new ErroNegocio('Nome de arquivo inválido.', 400); }
    res.status(201).json({ cliente: c, ...identidade.gravarArquivo(c.slug, c.nome, String(req.query.tipo ?? ''), nome, req.body) });
  });

  r.delete('/:slug/arquivo', (req, res) => {
    const c = cliente(req.params.slug);
    res.json({ cliente: c, ...identidade.apagarArquivo(c.slug, c.nome, req.query.caminho) });
  });

  return r;
};
