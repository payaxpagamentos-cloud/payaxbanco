'use strict';

/**
 * Normaliza um telefone brasileiro para o formato do WhatsApp (DDI 55 + DDD + número), só dígitos.
 * Aceita "(11) 98765-4321", "11987654321", "+55 11 98765-4321" ou o JID "5511987654321@s.whatsapp.net".
 * Devolve null quando não parece um telefone.
 */
function normalizar(valor) {
  let d = String(valor ?? '').split('@')[0].replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (d.length < 10 || d.length > 15) return null;
  return d;
}

/** 5511987654321 -> (11) 98765-4321 (outros países ficam como vieram). */
function formatar(d) {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(String(d ?? ''));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(d ?? '');
}

/**
 * Chaves de busca do mesmo número com e sem o nono dígito: o WhatsApp às vezes entrega celulares antigos sem o 9.
 */
function variantes(d) {
  const v = new Set([d]);
  const m = /^55(\d{2})(\d{8,9})$/.exec(d ?? '');
  if (m) {
    if (m[2].length === 9 && m[2][0] === '9') v.add(`55${m[1]}${m[2].slice(1)}`);
    if (m[2].length === 8 && /[6-9]/.test(m[2][0])) v.add(`55${m[1]}9${m[2]}`);
  }
  return [...v];
}

module.exports = { normalizar, formatar, variantes };
