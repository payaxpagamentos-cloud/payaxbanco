'use strict';

const { ErroNegocio } = require('./erros');

const falhar = (msg) => { throw new ErroNegocio(msg, 422); };
const exigir = (condicao, msg) => { if (!condicao) falhar(msg); };
const maiuscula = (t) => t[0].toUpperCase() + t.slice(1);

const emailValido = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v ?? ''));

/** Data 'AAAA-MM-DD' que existe no calendário. */
function dataValida(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ''))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function texto(v, nome, max = 255) {
  const t = String(v ?? '').trim();
  exigir(t, `Informe ${nome}.`);
  exigir(t.length <= max, `${maiuscula(nome)} deve ter até ${max} caracteres.`);
  return t;
}
const opcional = (v, nome, max = 255) => (v === undefined || v === null || String(v).trim() === '' ? null : texto(v, nome, max));

function inteiro(v, nome, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof v === 'string' ? Number(v.replace(/\./g, '').trim()) : Number(v);
  exigir(v !== '' && v !== null && v !== undefined && Number.isInteger(n) && n >= min && n <= max, `${maiuscula(nome)} inválido.`);
  return n;
}

/**
 * Valor em reais (número ou texto "1.234,56" / "1234.56") convertido para centavos inteiros.
 * Texto com vírgula: ponto é separador de milhar. Sem vírgula: ponto é decimal.
 */
function centavos(v, nome, { min = 0, max = 100_000_000_00 } = {}) {
  let n;
  if (typeof v === 'number') n = v;
  else {
    const t = String(v ?? '').trim().replace(/^R\$\s*/i, '');
    n = t === '' ? NaN : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  }
  exigir(Number.isFinite(n), `${maiuscula(nome)} inválido.`);
  const c = Math.round(n * 100);
  exigir(c >= min && c <= max, `${maiuscula(nome)} fora do limite.`);
  return c;
}

function data(v, nome) {
  exigir(dataValida(v), `${maiuscula(nome)} inválida (use AAAA-MM-DD).`);
  return v;
}
const dataOpcional = (v, nome) => (v === undefined || v === null || v === '' ? null : data(v, nome));

function opcao(v, nome, opcoes) {
  exigir(opcoes.includes(v), `${maiuscula(nome)} inválido.`);
  return v;
}

function email(v) {
  const e = texto(v, 'o e-mail', 160).toLowerCase();
  exigir(emailValido(e), 'E-mail inválido.');
  return e;
}

function senha(v) {
  const s = String(v ?? '');
  exigir(s.length >= 8 && s.length <= 128, 'A senha deve ter de 8 a 128 caracteres.');
  return s;
}

function slug(v) {
  const s = String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  exigir(s.length >= 2 && s.length <= 60, 'Identificador do cliente inválido.');
  return s;
}

module.exports = { falhar, exigir, texto, opcional, inteiro, centavos, data, dataOpcional, dataValida, opcao, email, senha, slug };
