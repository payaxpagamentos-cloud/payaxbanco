/**
 * Trocar de canal sem sair do player: passar o dedo para o lado (celular e tablet), os botões
 * "canal anterior / próximo canal" e as teclas de canal do controle remoto.
 *
 * Este módulo não importa nada de propósito: é só a conta de "qual é o canal vizinho" e a leitura
 * do gesto, e assim o teste (test/zapear.test.js) roda sem navegador.
 */

/**
 * O canal vizinho na ordem da lista de canais (a mesma da tela "Canais ao vivo").
 *
 * Pula os canais bloqueados pelo plano: quem está zapeando quer cair num canal que abre, não
 * num aviso de plano a cada dois deslizes. No fim da lista, volta para o começo (e vice-versa),
 * como no controle de uma TV.
 *
 * @param {Array<{ id: number, bloqueado?: boolean }>} canais na ordem da tela
 * @param {number} atualId o canal que está tocando
 * @param {1|-1} passo +1 = próximo, -1 = anterior
 * @returns {object|null} o canal vizinho, ou null quando não há outro para onde ir
 */
export function vizinho(canais, atualId, passo) {
  const lista = Array.isArray(canais) ? canais : [];
  const total = lista.length;
  if (total < 2) return null;
  const sentido = passo < 0 ? -1 : 1;
  const onde = lista.findIndex((c) => Number(c.id) === Number(atualId));
  // Canal que saiu da lista (desativado no painel enquanto tocava): o "próximo" é o primeiro e o
  // "anterior" é o último — sem isto a conta abaixo começaria de uma posição que não existe.
  const inicio = onde >= 0 ? onde : (sentido > 0 ? -1 : total);
  for (let n = 1; n <= total; n += 1) {
    const c = lista[(((inicio + sentido * n) % total) + total) % total];
    if (c && !c.bloqueado && Number(c.id) !== Number(atualId)) return c;
  }
  return null;
}

// Medidas do gesto. O deslize tem de ser claramente de lado: curto demais é um toque (que pausa),
// inclinado demais é a pessoa ajeitando o celular na mão, e lento demais é dedo apoiado na tela.
const MINIMO_PX = 60;
const MAXIMO_MS = 900;
const DE_LADO = 1.8;      // quantas vezes mais para o lado do que para cima/baixo
const BORDA_PX = 24;      // na beirada o gesto é do sistema (voltar página, no Safari)

/** Onde o gesto não vale: em cima dos controles, a pessoa está mexendo neles. */
const SOBRE_CONTROLE = 'button, a, input, select, .trilho, .p-base, .menu-flutuante, .erro-caixa, .proximo, .modal-fundo';

/**
 * Lê o deslize de lado dentro do player.
 *
 * Dedo indo para a ESQUERDA = próximo canal (o que está "à direita" entra na tela, como virar a
 * página); dedo indo para a direita = canal anterior.
 *
 * @param {HTMLElement} alvo a caixa do player
 * @param {(passo: 1|-1) => void} aoDeslizar
 * @returns {() => void} desliga a leitura
 */
export function ligarDeslize(alvo, aoDeslizar) {
  let comeco = null;

  const aoTocar = (e) => {
    comeco = null;
    if (e.touches.length !== 1) return;      // dois dedos é zoom, não troca de canal
    if (e.target?.closest?.(SOBRE_CONTROLE)) return;
    const t = e.touches[0];
    const largura = window.innerWidth || alvo.clientWidth || 0;
    if (t.clientX < BORDA_PX || (largura && t.clientX > largura - BORDA_PX)) return;
    comeco = { x: t.clientX, y: t.clientY, em: Date.now() };
  };

  const aoSoltar = (e) => {
    const de = comeco;
    comeco = null;
    if (!de || e.touches.length) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const passo = lerDeslize({ dx: t.clientX - de.x, dy: t.clientY - de.y, ms: Date.now() - de.em });
    if (passo) aoDeslizar(passo);
  };

  const aoCancelar = () => { comeco = null; };

  alvo.addEventListener('touchstart', aoTocar, { passive: true });
  alvo.addEventListener('touchend', aoSoltar, { passive: true });
  alvo.addEventListener('touchcancel', aoCancelar, { passive: true });
  return () => {
    alvo.removeEventListener('touchstart', aoTocar);
    alvo.removeEventListener('touchend', aoSoltar);
    alvo.removeEventListener('touchcancel', aoCancelar);
  };
}

/**
 * O movimento foi um deslize de lado? Devolve +1 (próximo), -1 (anterior) ou 0 (não foi).
 * @param {{ dx: number, dy: number, ms: number }} movimento
 */
export function lerDeslize({ dx, dy, ms }) {
  if (ms > MAXIMO_MS) return 0;
  if (Math.abs(dx) < MINIMO_PX) return 0;
  if (Math.abs(dx) < Math.abs(dy) * DE_LADO) return 0;
  return dx < 0 ? 1 : -1;
}
