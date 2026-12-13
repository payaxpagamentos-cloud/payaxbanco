'use strict';

/**
 * PIX "copia e cola" (BR Code estático, padrão EMV do Banco Central) com valor e identificador.
 * O pagamento cai na chave da empresa; a baixa vem do IXC/banco ou é lançada pela equipe.
 */
const campo = (id, valor) => `${id}${String(valor.length).padStart(2, '0')}${valor}`;

function crc16(s) {
  let crc = 0xffff;
  for (const b of Buffer.from(s, 'utf8')) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const limpar = (s, max) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().trim().slice(0, max);

function brCode({ chave, nome, cidade, valorCentavos, txid = '***', descricao }) {
  if (!chave) return null;
  const conta = campo('00', 'br.gov.bcb.pix') + campo('01', String(chave).trim()) + (descricao ? campo('02', limpar(descricao, 40)) : '');
  const id = String(txid).replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***';
  const corpo = campo('00', '01')
    + campo('26', conta)
    + campo('52', '0000')
    + campo('53', '986')
    + (valorCentavos ? campo('54', (valorCentavos / 100).toFixed(2)) : '')
    + campo('58', 'BR')
    + campo('59', limpar(nome, 25) || 'RECEBEDOR')
    + campo('60', limpar(cidade, 15) || 'BRASIL')
    + campo('62', campo('05', id))
    + '6304';
  return corpo + crc16(corpo);
}

module.exports = { brCode, crc16 };
