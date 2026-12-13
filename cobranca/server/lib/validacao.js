'use strict';

const { ErroNegocio } = require('./erros');
const { dataValida, centavos: paraCentavos, documentoValido, digitos } = require('./util');

const falha = (campo, msg) => { throw new ErroNegocio(msg ?? `Campo inválido: ${campo}.`, 422); };

const v = {
  texto(x, campo, { obrigatorio = true, max = 500 } = {}) {
    const s = String(x ?? '').trim();
    if (!s) return obrigatorio ? falha(campo, `Informe ${campo}.`) : null;
    if (s.length > max) falha(campo, `${campo}: no máximo ${max} caracteres.`);
    return s;
  },
  inteiro(x, campo, { min = -Infinity, max = Infinity, obrigatorio = true } = {}) {
    if ((x === undefined || x === null || x === '') && !obrigatorio) return null;
    const n = Number(x);
    if (!Number.isInteger(n) || n < min || n > max) falha(campo, `${campo}: número inteiro entre ${min} e ${max}.`);
    return n;
  },
  /** Aceita centavos (inteiro) em *_centavos ou reais ("1.234,56"). */
  centavos(x, campo, { min = 1, obrigatorio = true } = {}) {
    if ((x === undefined || x === null || x === '') && !obrigatorio) return null;
    const n = Number.isInteger(x) ? x : paraCentavos(x);
    if (!Number.isInteger(n) || n < min) falha(campo, `${campo}: valor inválido.`);
    return n;
  },
  data(x, campo, { obrigatorio = true } = {}) {
    if (!x && !obrigatorio) return null;
    if (!dataValida(x)) falha(campo, `${campo}: data inválida.`);
    return x;
  },
  email(x, campo = 'e-mail', { obrigatorio = false } = {}) {
    const s = String(x ?? '').trim();
    if (!s) return obrigatorio ? falha(campo, `Informe ${campo}.`) : null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || s.length > 160) falha(campo, 'E-mail inválido.');
    return s.toLowerCase();
  },
  opcao(x, campo, opcoes, { obrigatorio = true } = {}) {
    if ((x === undefined || x === null || x === '') && !obrigatorio) return null;
    if (!opcoes.includes(x)) falha(campo, `${campo}: opção inválida.`);
    return x;
  },
  documento(x, { exigirValido = true } = {}) {
    const d = digitos(x);
    if (!d) falha('documento', 'Informe o CPF ou CNPJ.');
    if (exigirValido && !documentoValido(d)) falha('documento', 'CPF ou CNPJ inválido.');
    return d;
  },
  senha(x) {
    const s = String(x ?? '');
    if (s.length < 8) falha('senha', 'A senha precisa ter pelo menos 8 caracteres.');
    return s;
  },
  bp(x, campo) { return v.inteiro(Math.round(Number(String(x).replace(',', '.')) * 100), campo, { min: 0, max: 10000 }); },
  ids(x) { return Array.isArray(x) ? [...new Set(x.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 5000) : []; },
};

module.exports = v;
