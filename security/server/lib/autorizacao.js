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
 * Elegibilidade (sem olhar a janela horária): domínio verificado e autorização vigente para o alvo e o nível pedido.
 * Devolve { autorizacao, naJanela, janela } — naJanela diz se AGORA está dentro da janela autorizada (para teste ativo).
 * Lança erro em português quando falta verificação ou autorização. NÃO lança por estar fora da janela: quem chama decide
 * (rodar já ou agendar para a janela). janela = { inicio, fim } quando há janela horária definida, senão null.
 */
function avaliarLiberacao(db, { alvo, nivel, fuso, quando = new Date() }) {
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
  // O teste passivo (só leitura) não depende de janela; o ativo respeita a janela horária quando houver.
  if (nivel !== 'ativo') return { autorizacao: candidatas[0], naJanela: true, janela: null };
  const naJanela = candidatas.find((a) => dentroDaJanela(a, fuso, quando));
  const a = naJanela || candidatas[0];
  const janela = a.janela_inicio && a.janela_fim ? { inicio: a.janela_inicio, fim: a.janela_fim } : null;
  return { autorizacao: a, naJanela: Boolean(naJanela), janela };
}

/**
 * A regra que separa a ferramenta legítima de uma arma: exige elegibilidade E, para teste ativo, estar DENTRO da janela
 * agora. Lança erro se fora da janela. Use quando o teste precisa rodar na hora (ex.: análise profunda sob demanda).
 * Para enfileirar respeitando a janela (agendar para a madrugada), use avaliarLiberacao.
 */
function exigirLiberacao(db, args) {
  const r = avaliarLiberacao(db, args);
  if (!r.naJanela) throw new ErroNegocio(`Fora da janela autorizada para teste ativo (${r.janela.inicio}–${r.janela.fim}).`, 422);
  return r.autorizacao;
}

module.exports = { exigirLiberacao, avaliarLiberacao, dentroDaJanela, horaLocal };
