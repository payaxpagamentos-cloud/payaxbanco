'use strict';

const { ErroNegocio } = require('./erros');
const { verificacaoVigente } = require('./verificacao');

/** HH:MM atual no fuso da organização. */
function horaLocal(fuso, quando = new Date()) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: fuso, hour: '2-digit', minute: '2-digit', hour12: false }).format(quando);
}

function dentroDaJanela(a, fuso, quando = new Date()) {
  if (!a.janela_inicio || !a.janela_fim) return true;
  const h = horaLocal(fuso, quando);
  return a.janela_inicio <= a.janela_fim ? h >= a.janela_inicio && h < a.janela_fim : h >= a.janela_inicio || h < a.janela_fim;
}

/**
 * A regra que separa a ferramenta legítima de uma arma: sem domínio verificado e sem autorização vigente para o alvo
 * e o nível pedido (dentro da vigência, não revogada e, para o teste ativo, dentro da janela horária), nenhum scan roda.
 * Devolve a autorização usada; lança erro com o motivo em português.
 */
function exigirLiberacao(db, { alvo, nivel, fuso, quando = new Date() }) {
  if (!alvo.ativo) throw new ErroNegocio('O alvo está desativado.', 422);
  if (!alvo.verificado_em) throw new ErroNegocio('Verifique o dono do domínio antes de rodar o scan (registro TXT ou arquivo).', 422);
  if (!verificacaoVigente(alvo)) throw new ErroNegocio('A verificação do domínio venceu. Verifique de novo antes de rodar o scan.', 422);
  const iso = quando.toISOString();
  const niveis = nivel === 'ativo' ? ['ativo'] : ['passivo', 'ativo'];
  const candidatas = db.prepare(`SELECT a.* FROM autorizacoes a JOIN autorizacao_alvos x ON x.autorizacao_id = a.id
    WHERE x.alvo_id = ? AND a.organizacao_id = ? AND a.revogada_em IS NULL AND a.inicio <= ? AND a.fim > ?
      AND a.nivel IN (${niveis.map(() => '?').join(',')}) ORDER BY a.nivel = 'ativo' DESC, a.fim DESC`)
    .all(alvo.id, alvo.organizacao_id, iso, iso, ...niveis);
  if (!candidatas.length) {
    throw new ErroNegocio(nivel === 'ativo'
      ? 'Não há autorização de teste ATIVO vigente para este alvo. Registre o contrato com o cliente (alvos, janela e intensidade).'
      : 'Não há autorização vigente para este alvo. Registre o contrato ou o aceite do cliente antes do scan.', 422);
  }
  if (nivel === 'ativo') {
    const naJanela = candidatas.find((a) => dentroDaJanela(a, fuso, quando));
    if (!naJanela) {
      const a = candidatas[0];
      throw new ErroNegocio(`Fora da janela autorizada para teste ativo (${a.janela_inicio}–${a.janela_fim}).`, 422);
    }
    return naJanela;
  }
  return candidatas[0];
}

module.exports = { exigirLiberacao, dentroDaJanela, horaLocal };
