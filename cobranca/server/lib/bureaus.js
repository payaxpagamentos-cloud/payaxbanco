'use strict';

/**
 * Birôs de crédito: SPC Brasil, Boa Vista (SCPC) e Serasa Experian.
 * Dois serviços em cada um: negativação (inclusão e baixa) e oferta pública de negociação
 * (Serasa Recupera / Limpa Nome, e os programas equivalentes do SPC e da Boa Vista).
 *
 * Modo "simulado": registra tudo com protocolo local (para treinar a equipe e testar a régua).
 * Modo "producao": envia ao endereço contratado. Cada birô entrega um layout próprio no contrato
 * (REST ou SOAP, com certificado ou usuário/senha); o mapeamento dos campos fica em `montar` abaixo,
 * num lugar só, para ajustar ao layout recebido sem mexer no resto do sistema.
 */
const crypto = require('node:crypto');
const { digitos } = require('./util');

const NOMES = { spc: 'SPC Brasil', boavista: 'Boa Vista', serasa: 'Serasa' };

class ErroBureau extends Error {}

function montar(acao, d) {
  return {
    acao,
    credor: { documento: digitos(d.credor_documento), nome: d.credor_nome },
    devedor: d.cliente && {
      documento: digitos(d.cliente.documento), nome: d.cliente.nome, email: d.cliente.email, telefone: digitos(d.cliente.whatsapp || d.cliente.telefone),
      endereco: { logradouro: d.cliente.endereco, numero: d.cliente.numero, bairro: d.cliente.bairro, cidade: d.cliente.cidade, uf: d.cliente.uf, cep: digitos(d.cliente.cep) },
    },
    divida: d.titulo && { contrato: d.cliente?.contrato || String(d.titulo.id), numero: String(d.titulo.id), vencimento: d.titulo.vencimento, valor: (d.titulo.valor_centavos / 100).toFixed(2), natureza: 'SERVICOS' },
    oferta: d.oferta && { valor_original: (d.oferta.valor_original_centavos / 100).toFixed(2), valor_oferta: (d.oferta.valor_oferta_centavos / 100).toFixed(2), parcelas_max: d.oferta.parcelas_max, validade: d.oferta.validade },
    protocolo: d.protocolo,
    motivo: d.motivo,
  };
}

async function chamar(c, acao, dados) {
  if (c.modo !== 'producao') return { protocolo: `${acao.slice(0, 3).toUpperCase()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, simulado: true };
  if (!c.url) throw new ErroBureau('Endereço da integração não configurado.');
  let resp;
  try {
    resp = await fetch(`${c.url.replace(/\/+$/, '')}/${acao}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${c.usuario}:${c.senha}`).toString('base64')}`, 'X-Codigo-Associado': c.codigo || '' },
      body: JSON.stringify(montar(acao, dados)),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new ErroBureau(err.name === 'TimeoutError' ? 'O birô não respondeu a tempo.' : `Sem conexão com o birô (${err.message}).`);
  }
  let r = null;
  try { r = await resp.json(); } catch { /* sem corpo */ }
  if (!resp.ok) throw new ErroBureau(`O birô recusou (${resp.status}): ${r?.mensagem ?? r?.message ?? 'sem detalhe'}`);
  return { protocolo: r?.protocolo ?? r?.id ?? r?.numero ?? null, simulado: false };
}

const criar = (bureau, cfg) => {
  const c = cfg[bureau];
  const base = { credor_documento: cfg.empresa_documento, credor_nome: cfg.empresa_nome };
  return {
    nome: NOMES[bureau],
    programa: c.programa,
    simulado: c.modo !== 'producao',
    incluir: (cliente, titulo) => chamar(c, 'negativacao/inclusao', { ...base, cliente, titulo }),
    baixar: (cliente, titulo, protocolo, motivo) => chamar(c, 'negativacao/baixa', { ...base, cliente, titulo, protocolo, motivo }),
    publicarOferta: (cliente, oferta) => chamar(c, 'ofertas/publicar', { ...base, cliente, oferta }),
    retirarOferta: (cliente, protocolo) => chamar(c, 'ofertas/retirar', { ...base, cliente, protocolo }),
    testar: async () => (c.modo !== 'producao' ? 'Modo simulado (protocolos locais).' : (await chamar(c, 'status', base)) && 'Conectado.'),
  };
};

module.exports = { criar, NOMES, ErroBureau };
