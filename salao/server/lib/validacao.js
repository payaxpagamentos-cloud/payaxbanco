'use strict';

const { ErroNegocio } = require('./erros');
const { dataValida, paraMinutos } = require('./datas');

function texto(v, nome, { max = 200, obrigatorio = true } = {}) {
  const s = String(v ?? '').trim();
  if (!s) {
    if (obrigatorio) throw new ErroNegocio(`Informe ${nome}.`);
    return null;
  }
  if (s.length > max) throw new ErroNegocio(`${nome[0].toUpperCase()}${nome.slice(1)}: no máximo ${max} caracteres.`);
  return s;
}

function inteiro(v, nome, { min = -Infinity, max = Infinity, obrigatorio = true } = {}) {
  if (v === null || v === undefined || v === '') {
    if (obrigatorio) throw new ErroNegocio(`Informe ${nome}.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ErroNegocio(`Valor inválido para ${nome}.`);
  return n;
}

const centavos = (v, nome, o = {}) => inteiro(v, nome, { min: 0, max: 100_000_000, ...o });

function percentual(v, nome, { obrigatorio = true } = {}) {
  if (v === null || v === undefined || v === '') {
    if (obrigatorio) throw new ErroNegocio(`Informe ${nome}.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new ErroNegocio(`${nome[0].toUpperCase()}${nome.slice(1)} deve estar entre 0 e 100.`);
  return Math.round(n * 100) / 100;
}

function data(v, nome = 'a data', { obrigatorio = true } = {}) {
  if (!v) {
    if (obrigatorio) throw new ErroNegocio(`Informe ${nome}.`);
    return null;
  }
  if (!dataValida(v)) throw new ErroNegocio(`Data inválida em ${nome}.`);
  return v;
}

/** Aceita 'HH:MM' ou minutos (número). */
function horario(v, nome = 'o horário') {
  const m = typeof v === 'number' ? v : paraMinutos(v);
  if (!Number.isInteger(m) || m < 0 || m > 1440) throw new ErroNegocio(`Horário inválido em ${nome}.`);
  return m;
}

function email(v, { obrigatorio = false } = {}) {
  const s = texto(v, 'o e-mail', { max: 160, obrigatorio });
  if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new ErroNegocio('E-mail inválido.');
  return s ? s.toLowerCase() : null;
}

const booleano = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
const cor = (v) => (/^#[0-9a-f]{6}$/i.test(String(v ?? '')) ? String(v).toLowerCase() : '#36d6a8');

module.exports = { texto, inteiro, centavos, percentual, data, horario, email, booleano, cor };
