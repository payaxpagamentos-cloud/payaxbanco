/**
 * "O que está no ar agora", para a vitrine da tela inicial: qual programa cada canal está
 * passando neste instante (pela grade) e quais canais ganham quadro no carrossel.
 *
 * Este módulo não importa nada de propósito: é só conta em cima da lista de canais, e assim o
 * teste (test/no-ar.test.js) roda sem navegador.
 */

/** Títulos que a grade usa quando NÃO sabe o que está passando: não viram quadro. */
const SEM_INFORMACAO = /^(sem (informa|programa)|programa(ç|c)(ã|a)o (local|ao vivo|n(ã|a)o (informada|dispon))|a definir|no information|tba|to be announced)/i;

const quando = (texto) => {
  const t = Date.parse(texto ?? '');
  return Number.isFinite(t) ? t : null;
};

const vale = (p, instante) => {
  if (!p?.titulo || SEM_INFORMACAO.test(String(p.titulo).trim())) return false;
  const inicio = quando(p.inicio);
  const fim = quando(p.fim);
  if (inicio !== null && inicio > instante) return false;
  return fim === null || fim > instante;
};

/**
 * O programa que o canal está passando NESTE instante, ou null quando a grade não diz.
 *
 * A lista de canais é buscada de tempos em tempos, e o carrossel fica na tela entre uma busca e
 * outra. Se o programa "de agora" já acabou nesse intervalo, o que está no ar é o "a seguir" —
 * que veio na mesma lista. Sem isto o quadro anunciaria o jornal até a próxima atualização, com a
 * novela já no ar.
 *
 * @param {{ agora?: object|null, depois?: object|null }} canal
 * @param {number} [instante] em milissegundos (Date.now())
 * @returns {{ titulo: string, inicio?: string, fim?: string, arte?: number|null, depois: object|null }|null}
 */
export function programaNoAr(canal, instante = Date.now()) {
  if (!canal) return null;
  if (vale(canal.agora, instante)) {
    const depois = canal.depois?.titulo && !SEM_INFORMACAO.test(canal.depois.titulo) ? canal.depois : null;
    return { ...canal.agora, depois };
  }
  if (vale(canal.depois, instante) && quando(canal.depois.inicio) !== null) return { ...canal.depois, depois: null };
  return null;
}

/** Quanto do programa já passou, de 0 a 100; null quando a grade não traz os dois horários. */
export function andamentoDoPrograma(programa, instante = Date.now()) {
  const inicio = quando(programa?.inicio);
  const fim = quando(programa?.fim);
  if (inicio === null || fim === null || fim <= inicio) return null;
  return Math.round(Math.max(0, Math.min(1, (instante - inicio) / (fim - inicio))) * 100);
}

const chave = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Os canais que ganham quadro "no ar agora" na vitrine, na ordem em que passam.
 *
 * Na frente a TV aberta (Globo, SBT, Record, Band…), na ordem da lista de canais: é o que a casa
 * procura primeiro e onde "o que está passando agora" mais importa. Depois, um canal de cada
 * tema por vez (um de esportes, um de filmes, um de notícias…), para o carrossel não virar seis
 * canais de filme seguidos. O mesmo programa em dois canais (a mesma emissora em duas praças)
 * entra uma vez só.
 *
 * @param {object[]} canais na ordem da tela, já sem os bloqueados
 * @param {{ maximo?: number, abertas?: number, instante?: number, passo?: number }} [opcoes]
 *   `passo` gira os canais fechados de cada tema, para não anunciar sempre o primeiro da lista.
 * @returns {object[]} os canais escolhidos
 */
export function canaisNoAr(canais, { maximo = 10, abertas = 6, instante = Date.now(), passo = 0 } = {}) {
  const lista = (Array.isArray(canais) ? canais : []).filter((c) => programaNoAr(c, instante));
  const vistos = new Set();
  const escolhidos = [];
  const entra = (c) => {
    const k = chave(programaNoAr(c, instante).titulo);
    if (!k || vistos.has(k) || escolhidos.length >= maximo) return false;
    vistos.add(k);
    escolhidos.push(c);
    return true;
  };

  let quantas = 0;
  for (const c of lista) {
    if (c.categoria !== 'aberta' || quantas >= abertas) continue;
    if (entra(c)) quantas += 1;
  }

  // Os demais, por tema, na ordem em que os temas aparecem na lista.
  const porTema = new Map();
  for (const c of lista) {
    if (c.categoria === 'aberta') continue;
    if (!porTema.has(c.categoria)) porTema.set(c.categoria, []);
    porTema.get(c.categoria).push(c);
  }
  const filas = [...porTema.values()].map((fila) => {
    const giro = fila.length ? ((Math.trunc(passo) % fila.length) + fila.length) % fila.length : 0;
    return [...fila.slice(giro), ...fila.slice(0, giro)];
  });
  for (let k = 0; escolhidos.length < maximo && filas.some((f) => f[k]); k += 1) {
    for (const fila of filas) if (fila[k]) entra(fila[k]);
  }
  return escolhidos;
}
