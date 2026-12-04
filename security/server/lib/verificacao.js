'use strict';

const crypto = require('node:crypto');
const config = require('../config');
const { requisitar, dnsPadrao } = require('./rede');

/*
 * Verificação de dono do domínio, antes de qualquer scan:
 *  - DNS: registro TXT em _manager-security.<domínio> com "manager-security-verificacao=<token>"
 *    (vale para o domínio e para os subdomínios dele);
 *  - Arquivo: https://<host>/.well-known/manager-security.txt contendo o token (vale só para aquele host).
 */
const novoToken = () => crypto.randomBytes(18).toString('base64url');
const valorTxt = (token) => `manager-security-verificacao=${token}`;

/** Domínios onde o TXT pode estar: o próprio host e os "pais" dele (até o domínio registrado). */
function candidatosDns(hostname) {
  const partes = hostname.split('.');
  const lista = [];
  for (let i = 0; i <= partes.length - 2; i++) lista.push(partes.slice(i).join('.'));
  return lista;
}

function instrucoes(alvo) {
  return {
    dns: { tipo: 'TXT', nome: `${config.verificacao.prefixoTxt}.${alvo.hostname}`, valor: valorTxt(alvo.token_verificacao),
      ajuda: `Crie este registro TXT no DNS do domínio. Também vale no domínio principal (${config.verificacao.prefixoTxt}.<seu-domínio>).` },
    arquivo: { url: `${new URL(alvo.url).origin}${config.verificacao.arquivo}`, conteudo: alvo.token_verificacao,
      ajuda: 'Publique um arquivo de texto neste endereço contendo só o código. Vale apenas para este endereço (host).' },
  };
}

/** Tenta os dois métodos. Devolve { ok, metodo, detalhe }. */
async function verificar(alvo, { dns = dnsPadrao, fetchImpl } = {}) {
  const esperado = valorTxt(alvo.token_verificacao);
  const tentativas = [];
  for (const dominio of candidatosDns(alvo.hostname)) {
    const nome = `${config.verificacao.prefixoTxt}.${dominio}`;
    try {
      const registros = (await dns.resolveTxt(nome)).map((r) => r.join(''));
      if (registros.some((r) => r.trim() === esperado)) return { ok: true, metodo: 'dns', detalhe: `TXT encontrado em ${nome}` };
      tentativas.push(`${nome}: TXT sem o código esperado`);
    } catch (err) {
      if (!['ENOTFOUND', 'ENODATA'].includes(err.code)) tentativas.push(`${nome}: ${err.code || err.message}`);
    }
  }
  const url = `${new URL(alvo.url).origin}${config.verificacao.arquivo}`;
  const r = await requisitar(url, { maxBytes: 4096, fetchImpl });
  if (r.erro) tentativas.push(`${url}: ${r.erro}`);
  else if (r.status === 200 && r.corpo.trim().split(/\s+/).includes(alvo.token_verificacao)) return { ok: true, metodo: 'arquivo', detalhe: `Arquivo encontrado em ${url}` };
  else tentativas.push(`${url}: HTTP ${r.status}${r.status === 200 ? ' sem o código esperado' : ''}`);
  return { ok: false, detalhe: tentativas.length ? tentativas.join('; ') : 'Nenhum registro TXT nem arquivo de verificação encontrado.' };
}

/** A verificação ainda vale? (prazo em dias). */
function verificacaoVigente(alvo) {
  if (!alvo.verificado_em) return false;
  return Date.now() - Date.parse(alvo.verificado_em) < config.verificacao.validadeDias * 86_400_000;
}

module.exports = { novoToken, valorTxt, instrucoes, verificar, verificacaoVigente, candidatosDns };
