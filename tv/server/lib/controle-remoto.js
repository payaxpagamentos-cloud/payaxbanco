'use strict';

/**
 * "Assistir na TV", como no YouTube: o celular manda o canal (ou o filme) para uma TV que está
 * com o app da PLAY TECH VIP aberto, na mesma conta.
 *
 * Não precisa parear com código: as duas pontas já estão na mesma conta, então a TV aberta já é
 * "uma TV desta conta". Cada TV mantém um pedido aberto esperando ordem (GET /tv/controle/esperar,
 * que fica até 25 s sem resposta e é refeito); enquanto ela pede, aparece na lista do celular.
 * O celular escolhe a TV e manda a ordem, que sai pela resposta desse pedido aberto.
 *
 * Tudo em memória: ordem de "tocar agora" que não chegou em 1 minuto não vale mais, e TV que
 * parou de pedir há mais de 70 s sumiu da lista. Reiniciar o servidor só faz as TVs pedirem de
 * novo.
 */

const ESPERA_MS = 25_000;
const SUMIU_MS = 70_000;
const ORDEM_VALE_MS = 60_000;
const MAX_TVS_POR_CONTA = 10;
const TIPOS = new Set(['canal', 'filme', 'episodio']);

/** usuarioId → Map(aparelhoId → { id, nome, visto, espera: { res, timer } | null, fila: [] }) */
const contas = new Map();

const tvsDa = (usuarioId) => {
  if (!contas.has(usuarioId)) contas.set(usuarioId, new Map());
  return contas.get(usuarioId);
};

const idValido = (id) => typeof id === 'string' && /^[a-z0-9-]{8,40}$/i.test(id);
const nomeLimpo = (nome) => String(nome ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || 'TV';

/** Tira da lista as TVs que pararam de pedir. */
function aparar(tvs) {
  const agora = Date.now();
  for (const [id, tv] of tvs) if (!tv.espera && agora - tv.visto > SUMIU_MS) tvs.delete(id);
}

function responder(tv, corpo) {
  if (!tv.espera) return false;
  const { res, timer } = tv.espera;
  clearTimeout(timer);
  tv.espera = null;
  if (corpo) res.json(corpo); else res.status(204).end();
  return true;
}

/**
 * A TV pede ordens. Responde na hora se já há ordem esperando; senão segura o pedido até
 * chegar uma ou passar ESPERA_MS (aí responde 204 e a TV pede de novo).
 * @returns {boolean} false quando o aparelho ou a conta não são aceitos (quem chama responde 422)
 */
function esperar(usuarioId, aparelhoId, nome, req, res) {
  if (!idValido(aparelhoId)) return false;
  const tvs = tvsDa(usuarioId);
  aparar(tvs);
  if (!tvs.has(aparelhoId) && tvs.size >= MAX_TVS_POR_CONTA) return false;
  const tv = tvs.get(aparelhoId) ?? { id: aparelhoId, nome: nomeLimpo(nome), visto: 0, espera: null, fila: [] };
  tvs.set(aparelhoId, tv);
  tv.nome = nomeLimpo(nome);
  tv.visto = Date.now();
  // O mesmo aparelho com dois pedidos abertos (a página recarregou): o antigo termina vazio.
  responder(tv, null);

  tv.fila = tv.fila.filter((o) => Date.now() - o.criada < ORDEM_VALE_MS);
  if (tv.fila.length) {
    res.json({ ordem: tv.fila.shift().ordem });
    return true;
  }
  const timer = setTimeout(() => { if (tv.espera?.res === res) responder(tv, null); }, ESPERA_MS);
  timer.unref?.();
  tv.espera = { res, timer };
  req.on('close', () => {
    if (tv.espera?.res === res) { clearTimeout(timer); tv.espera = null; tv.visto = Date.now(); }
  });
  return true;
}

/** As TVs desta conta com o app aberto agora. */
function listar(usuarioId) {
  const tvs = tvsDa(usuarioId);
  aparar(tvs);
  return [...tvs.values()].map((tv) => ({ id: tv.id, nome: tv.nome })).sort((a, b) => a.nome.localeCompare(b.nome));
}

/**
 * Manda uma ordem para uma TV da conta.
 * @param {{ tipo: 'canal'|'filme'|'episodio', canal_id?: number, titulo_id?: number, episodio_id?: number }} ordem
 * @returns {boolean} false quando a TV não está (mais) na lista
 */
function enviar(usuarioId, aparelhoId, ordem) {
  if (!TIPOS.has(ordem?.tipo)) return false;
  const tvs = tvsDa(usuarioId);
  aparar(tvs);
  const tv = tvs.get(aparelhoId);
  if (!tv) return false;
  if (!responder(tv, { ordem })) tv.fila = [{ ordem, criada: Date.now() }]; // só a última ordem vale
  return true;
}

/** Para os testes. */
function limpar() {
  for (const tvs of contas.values()) for (const tv of tvs.values()) responder(tv, null);
  contas.clear();
}

module.exports = { esperar, listar, enviar, limpar, ESPERA_MS };
