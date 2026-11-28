import { arte } from './api.js';
import { el, limpar, icone, repetir, hora, CATEGORIAS_CANAL, ORDEM_CATEGORIAS } from './ui.js';

/**
 * A tela inicial no formato de "tela inicial de TV": uma vitrine grande em cima, uma faixa de
 * categorias coloridas e os canais como atalhos, feito apps.
 *
 * A vitrine anuncia os PRÓPRIOS canais. O catálogo de filmes ainda não existe nesta operação, e
 * uma vitrine de filmes vazia seria um buraco no lugar mais nobre da tela; os canais são o que
 * o assinante tem para assistir agora, então é deles a propaganda — um quadro por categoria,
 * com a chamada, os logos dos canais daquela categoria e o que está no ar.
 */

/** Uma cor por tema: é a mesma na vitrine, na faixa de categorias e na tela de canais. */
export const CORES_TEMA = {
  aberta: '#5B6CD9', noticias: '#2F8FE3', esportes: '#58B02C', filmes: '#E5536B', series: '#B061D6',
  infantil: '#F08A24', documentarios: '#1FA7A0', variedades: '#E0559B', musica: '#7A6FE8',
  religioso: '#D9A21B', local: '#D94436', todos: '#E50914',
};

/** A chamada de cada tema: [primeira linha, linha em destaque, frase de apoio]. */
const CHAMADAS = {
  todos: ['Sua TV inteira,', 'num só lugar.', 'Abra, escolha e assista. Ao vivo, na TV, no celular e no computador.'],
  aberta: ['A TV aberta', 'que você já conhece.', 'Novela, jornal, auditório e futebol, com imagem digital.'],
  noticias: ['A notícia', 'na hora em que acontece.', 'Jornalismo ao vivo o dia inteiro, do Brasil e do mundo.'],
  esportes: ['Esporte ao vivo,', 'sem perder um lance.', 'Futebol, lutas, automobilismo e muito mais, do apito inicial ao final.'],
  filmes: ['Cinema em casa,', '24 horas por dia.', 'Ação, comédia, suspense e clássicos, um atrás do outro.'],
  series: ['Uma série', 'puxa a outra.', 'Maratonas, estreias e as séries que todo mundo comenta.'],
  infantil: ['Diversão garantida', 'para os pequenos.', 'Desenhos e programas para todas as idades, a qualquer hora.'],
  documentarios: ['O mundo', 'visto de perto.', 'Natureza, história, ciência e grandes descobertas.'],
  variedades: ['Tem de tudo', 'para todo gosto.', 'Culinária, casa, viagem, reality e entretenimento.'],
  musica: ['Aumenta o som:', 'música o dia todo.', 'Clipes, shows e os sucessos de todas as épocas.'],
  religioso: ['Fé, palavra', 'e reflexão.', 'Programação religiosa ao vivo, todos os dias.'],
  local: ['O que acontece', 'perto de você.', 'Os canais da sua região.'],
};

// ---------------------------------------------------------------- cores
//
// Os tons saem daqui, calculados, e vão para o CSS como variáveis (--cor, --cor-rgb, --cor-clara,
// --cor-escura). Fazer a mistura no próprio CSS (color-mix) seria mais curto, mas o navegador das
// TVs Samsung e LG até 2023 não conhece a função e descartaria a regra inteira — o botão colorido
// viraria texto branco no preto justamente na tela em que o cliente mais vai olhar.

const paraRgb = (hex) => [1, 3, 5].map((p) => parseInt(hex.slice(p, p + 2), 16));
const paraHex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const misturar = (rgb, alvo, quanto) => rgb.map((v, k) => v + (alvo[k] - v) * quanto);

/** Gira o matiz de uma cor (graus), mantendo brilho e saturação: dá "primos" da cor do tema. */
function girar([r, g, b], graus) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [r, g, b];
  const s = d / (1 - Math.abs(2 * l - 1));
  const [R, G, B] = [r / 255, g / 255, b / 255];
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h = (h * 60 + graus + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255];
}

/** As variáveis de cor de um tema, prontas para o atributo style. `giro` desloca o matiz. */
export function estiloDaCor(tema, giro = 0) {
  const base = girar(paraRgb(CORES_TEMA[tema] ?? CORES_TEMA.todos), giro);
  return `--cor:${paraHex(base)};--cor-rgb:${base.map(Math.round).join(',')};`
    + `--cor-clara:${paraHex(misturar(base, [255, 255, 255], 0.34))};--cor-escura:${paraHex(misturar(base, [0, 0, 0], 0.52))}`;
}

const plural = (n, um, varios) => (n === 1 ? `1 ${um}` : `${n} ${varios}`);

/** Os temas que têm canal, na ordem em que a casa costuma procurar. */
const ORDEM_NA_HOME = ['esportes', 'filmes', 'series', 'noticias', 'infantil', 'aberta', 'documentarios', 'variedades', 'musica', 'religioso', 'local'];
export function temasComCanal(canais) {
  const presentes = new Set(canais.map((c) => c.categoria));
  return [...ORDEM_NA_HOME, ...ORDEM_CATEGORIAS.filter((c) => !ORDEM_NA_HOME.includes(c))].filter((c, i, v) => presentes.has(c) && v.indexOf(c) === i);
}

/**
 * O quadro de um canal: o logo, quando há; sem logo, um bloco na cor do tema com o nome do canal
 * escrito grande e o número ao fundo, em marca d'água.
 *
 * Só 15 dos 116 canais têm logo oficial. Com um quadradinho cinza no lugar dos outros 101, a
 * tela inteira pareceria inacabada; o bloco colorido faz o canal sem logo parecer tão "pronto"
 * quanto os outros (é como os apps aparecem na tela inicial de uma TV: cada um com a sua cor).
 */
function quadroDoLogo(canal, classe) {
  const logo = arte(canal.logo);
  if (logo) {
    // Logo escuro sumiria no preto: ganha fundo claro.
    const escuro = typeof canal.logo_luz === 'number' && canal.logo_luz < 0.4;
    return el('span', { class: `${classe} logo${escuro ? ' logo-escuro' : ''}` }, el('img', { src: logo, alt: canal.nome, loading: 'lazy' }));
  }
  const nome = String(canal.nome ?? '').trim();
  // Canais do mesmo tema ficam com tons vizinhos, não idênticos: uma fileira de vinte blocos
  // exatamente iguais não se lê.
  const giro = ((Number(canal.id) * 37) % 5 - 2) * 8;
  return el('span', { class: `${classe} letreiro`, style: `${estiloDaCor(canal.categoria, giro)};--t:${escalaDoNome(nome)}` },
    el('span', { class: 'letreiro-num', 'aria-hidden': 'true' }, canal.numero),
    // O hífen comum deixaria "Five-0" quebrar no meio; o hífen que não quebra mantém junto.
    el('span', { class: 'letreiro-nome' }, nome.replace(/-/g, '\u2011')));
}

/** Tamanho da letra de um nome dentro de um bloco: acompanha a maior palavra e o comprimento. */
function escalaDoNome(nome) {
  const maior = Math.max(4.5, ...nome.split(/\s+/).map((p) => p.length));
  return Math.min(1.5, Math.max(0.66, 7.4 / maior), nome.length > 16 ? 0.86 : 9).toFixed(2);
}

/** A foto de uma atração deste canal (endereço da imagem), ou null quando ela não tem foto. */
const fotoDaAtracao = (canal, programa) => arte(canal.atracoes_arte?.[programa]);

/**
 * O cartaz de um programa: o nome e, embaixo, o canal em que ele passa. Com foto, ela é o fundo
 * (escurecida embaixo, para o nome continuar legível); sem foto, o fundo é a cor do tema.
 */
function cartazDoPrograma({ canal, programa }, n) {
  const foto = fotoDaAtracao(canal, programa);
  const fundo = foto ? `;background-image:linear-gradient(0deg, rgba(8,8,12,.92) 0%, rgba(8,8,12,.35) 48%, rgba(8,8,12,0) 75%), url("${foto}")` : '';
  return el('span', { class: `quadro letreiro programa${foto ? ' com-foto' : ''}`, style: `${estiloDaCor(canal.categoria, (n % 3 - 1) * 14)};--t:${escalaDoNome(programa)}${fundo}` },
    el('span', { class: 'letreiro-nome' }, programa.replace(/-/g, '\u2011')),
    el('span', { class: 'letreiro-canal' }, canal.nome));
}

const emFrase = (nomes) => (nomes.length < 2 ? nomes.join('') : `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`);

/** Gira uma lista: o primeiro de hoje não é o primeiro de amanhã. */
const girarLista = (lista, passo) => (lista.length ? lista.map((_, k) => lista[(k + passo) % lista.length]) : lista);

/**
 * Os quadros da vitrine, na ordem em que passam.
 *
 * Primeiro os PROGRAMAS: cada canal que tem atrações cadastradas (painel → Canais → "Programas em
 * destaque") anuncia uma delas — "Chicago Fire · Universal TV". Canal de série vai na frente, que
 * é o que a operação pediu em destaque; os demais entram intercalados. A cada dia o canal anuncia
 * a atração seguinte da lista dele, para a tela não ser sempre a mesma.
 * Depois, a plataforma inteira e os temas.
 */
function montarQuadros(base, dia) {
  const comPrograma = base.filter((c) => c.atracoes?.length);
  const anuncio = (c) => ({ tipo: 'programa', tema: c.categoria, canal: c, programa: c.atracoes[dia % c.atracoes.length] });
  const series = comPrograma.filter((c) => c.categoria === 'series');
  const outros = girarLista(comPrograma.filter((c) => c.categoria !== 'series'), dia);
  const escolhidos = (series.length > 5 ? girarLista(series, dia) : series).slice(0, 5);
  const programas = [];
  for (let k = 0; programas.length < 7 && (k < escolhidos.length || k < outros.length); k += 1) {
    if (escolhidos[k]) programas.push(anuncio(escolhidos[k]));
    if (outros[k] && k < 2) programas.push(anuncio(outros[k]));
  }
  // Tudo o que há para anunciar, para os cartazes ao lado de cada quadro.
  const todosOsProgramas = comPrograma.flatMap((c) => c.atracoes.map((programa) => ({ canal: c, programa })));

  const temas = [{ tipo: 'tema', tema: 'todos', canais: base }];
  for (const tema of temasComCanal(base)) temas.push({ tipo: 'tema', tema, canais: base.filter((c) => c.categoria === tema) });
  // Com programas na frente, bastam a plataforma e dois temas; sem nenhum, a vitrine é dos temas.
  return { quadros: [...programas, ...temas.slice(0, programas.length ? 3 : 6)], todosOsProgramas };
}

/**
 * A vitrine do topo: troca sozinha entre os programas dos canais e os temas.
 *
 * @param {object[]} canais  todos os canais que o perfil enxerga
 * @param {{ aoAssistir: (canal) => void, aoVerTema: (tema: string) => void, registrarParada: (fn) => void }} acoes
 */
export function vitrineDeCanais(canais, { aoAssistir, aoVerTema, registrarParada }) {
  const livres = canais.filter((c) => !c.bloqueado);
  const base = livres.length ? livres : canais;
  if (!base.length) return null;

  const { quadros, todosOsProgramas } = montarQuadros(base, Math.floor(Date.now() / 86_400_000));
  let i = 0;
  const caixa = el('section', { class: 'vitrine', 'aria-roledescription': 'carrossel', 'aria-label': 'Destaques dos canais' });
  const pontos = el('div', { class: 'vitrine-pontos' });
  const nomeDoTema = (tema) => CATEGORIAS_CANAL[tema] ?? tema;

  /** O que muda de um quadro para o outro: os textos, quem toca e o mosaico da direita. */
  const conteudoDoQuadro = (q) => {
    if (q.tipo === 'programa') {
      const c = q.canal;
      const outros = c.atracoes.filter((p) => p !== q.programa);
      // Ao lado: o canal em destaque e mais quatro cartazes — os outros programas dele primeiro,
      // depois os de canais do mesmo tema, depois os do resto.
      const vizinhos = todosOsProgramas.filter((x) => !(x.canal.id === c.id && x.programa === q.programa))
        .sort((x, y) => (y.canal.id === c.id) - (x.canal.id === c.id) || (y.canal.categoria === c.categoria) - (x.canal.categoria === c.categoria))
        .slice(0, 4);
      // Com foto, ela toma a vitrine inteira e os outros cartazes viram uma fileira pequena embaixo
      // (o quadro grande do canal sai: o nome dele já está no título).
      const foto = fotoDaAtracao(c, q.programa);
      return {
        foto,
        selo: [nomeDoTema(c.categoria), `Canal ${c.numero}`],
        titulo: [q.programa, c.nome],
        comprido: q.programa.length > 22,
        // Havendo grade, diz o que o canal está passando agora; sem grade, não promete horário.
        apoio: c.agora?.titulo ? `No ar agora: ${c.agora.titulo}${c.agora.fim ? ` · até ${hora(c.agora.fim)}` : ''}.`
          : outros.length ? `Também neste canal: ${emFrase(outros.slice(0, 3))}.` : (CHAMADAS[c.categoria] ?? CHAMADAS.todos)[2],
        tocar: c,
        // O botão diz o nome do canal: ele abre o canal, que pode estar passando outra atração.
        rotuloTocar: c.nome.length <= 18 ? `Assistir ${c.nome}` : 'Assistir o canal',
        mosaico: foto ? vizinhos : [{ canal: c }, ...vizinhos],
      };
    }
    const [linha1, linha2, apoio] = CHAMADAS[q.tema] ?? CHAMADAS.todos;
    // Na frente vão os canais que têm logo: é o que dá cara de vitrine.
    const comLogo = q.canais.filter((c) => arte(c.logo));
    const destaque = [...comLogo, ...q.canais.filter((c) => !arte(c.logo))].slice(0, 5);
    const noAr = destaque.find((c) => c.agora?.titulo);
    return {
      selo: [q.tema === 'todos' ? null : nomeDoTema(q.tema), plural(q.canais.length, 'canal', 'canais')],
      titulo: [linha1, linha2],
      apoio: noAr ? `No ar agora no canal ${noAr.nome}: ${noAr.agora.titulo}${noAr.agora.fim ? ` · até ${hora(noAr.agora.fim)}` : ''}.` : apoio,
      tocar: noAr ?? destaque[0],
      rotuloTocar: 'Assistir agora',
      mosaico: destaque.map((canal) => ({ canal })),
    };
  };

  const pintar = () => {
    const q = quadros[i];
    const v = conteudoDoQuadro(q);
    const assistir = el('button', { class: 'btn claro grande' }, icone('tocar'), v.rotuloTocar);
    assistir.addEventListener('click', () => aoAssistir(v.tocar));

    caixa.setAttribute('style', estiloDaCor(q.tema));
    caixa.classList.toggle('com-foto', Boolean(v.foto));
    limpar(caixa,
      el('div', { class: 'vitrine-fundo', 'aria-hidden': 'true' },
        // A foto do programa, com um véu escuro do lado do texto.
        v.foto ? [el('img', { class: 'vitrine-foto', src: v.foto, alt: '' }), el('div', { class: 'vitrine-veu' })] : null),
      el('div', { class: 'vitrine-texto' },
        el('div', { class: 'vitrine-selo' },
          el('span', { class: 'ponto-vivo' }), 'AO VIVO',
          v.selo.filter(Boolean).map((t) => [el('span', { class: 'sep' }, '·'), t])),
        el('h1', { class: v.comprido ? 'comprido' : '' }, v.titulo[0], ' ', el('em', {}, v.titulo[1])),
        el('p', { class: 'vitrine-apoio' }, v.apoio),
        el('div', { class: 'linha', style: 'gap:10px;flex-wrap:wrap' },
          assistir,
          el('button', { class: 'btn grande vitrine-mais', onclick: () => aoVerTema(q.tema) },
            q.tema === 'todos' ? 'Ver todos os canais' : `Ver ${nomeDoTema(q.tema)}`))),
      el('div', { class: `vitrine-logos n${v.mosaico.length}` }, v.mosaico.map((item, n) => {
        const b = el('button', {
          class: 'vitrine-logo', style: `--n:${n}`, title: item.canal.nome,
          'aria-label': item.programa ? `${item.programa}, no canal ${item.canal.nome}` : `Assistir ${item.canal.nome}`,
        }, item.programa ? cartazDoPrograma(item, n) : quadroDoLogo(item.canal, 'quadro'));
        b.addEventListener('click', () => aoAssistir(item.canal));
        return b;
      })),
      quadros.length > 1 ? pontos : null);

    // Os pontinhos são para o dedo e o mouse. Não são botões de propósito: na TV, o foco do
    // controle remoto parava neles a caminho das categorias, e a vitrine já gira sozinha.
    limpar(pontos, quadros.map((x, j) => el('i', {
      class: j === i ? 'on' : '',
      title: x.tipo === 'programa' ? `${x.programa} · ${x.canal.nome}` : x.tema === 'todos' ? 'Todos os canais' : nomeDoTema(x.tema),
      onclick: () => { i = j; pintar(); },
    })));
  };
  pintar();

  // Troca sozinha. Com o ponteiro em cima, espera: quem está escolhendo um botão não pode vê-lo
  // mudar debaixo do dedo. Com o FOCO em cima é diferente — na TV o foco está sempre em algum
  // lugar, e o primeiro lugar é justamente o "Assistir agora" da vitrine; parar por causa dele
  // seria nunca girar na TV. Então gira e devolve o foco ao mesmo botão do quadro novo. Só para
  // de vez quando o foco está num canal do mosaico ou nos pontinhos, que são escolhas específicas.
  if (quadros.length > 1) {
    let ponteiro = false;
    let primeira = true; // repetir() chama na hora; o primeiro quadro tem direito aos seus 7 s
    caixa.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') ponteiro = true; });
    caixa.addEventListener('pointerleave', () => { ponteiro = false; });
    registrarParada(repetir(() => {
      if (primeira) { primeira = false; return; }
      if (ponteiro || document.hidden) return;
      const foco = document.activeElement;
      const dentro = caixa.contains(foco);
      if (dentro && !foco.closest('.vitrine-texto')) return;
      const qual = dentro ? [...caixa.querySelectorAll('.vitrine-texto button')].indexOf(foco) : -1;
      i = (i + 1) % quadros.length;
      pintar();
      if (qual >= 0) caixa.querySelectorAll('.vitrine-texto button')[qual]?.focus({ preventScroll: true });
    }, 7000));
  }
  return caixa;
}

/**
 * A faixa de categorias coloridas.
 * @param {{ chave: string, rotulo: string, aoAbrir: () => void }[]} itens
 */
export function faixaDeTemas(itens) {
  if (!itens.length) return null;
  return el('nav', { class: 'temas-home', 'aria-label': 'Categorias' },
    itens.map((t) => el('button', { class: 'tema-pilula', style: estiloDaCor(t.chave), onclick: t.aoAbrir }, t.rotulo)));
}

/** O canal como atalho: o quadradinho com o logo, feito um app na tela inicial de uma TV. */
export function canalAtalho(canal, { aoAbrir, aoParar } = {}) {
  const b = el('button', { class: `canal-atalho${canal.bloqueado ? ' bloqueado' : ''}`, 'aria-label': `${canal.nome}, canal ${canal.numero}`, title: canal.nome },
    quadroDoLogo(canal, 'quadro'),
    el('span', { class: 'nome cortar' }, canal.nome));
  b.addEventListener('click', () => aoAbrir?.(canal));
  aoParar?.(b, canal);
  return b;
}

/** O último atalho da fileira: leva à lista completa. */
export function atalhoVerTodos(quantos, aoAbrir) {
  return el('button', { class: 'canal-atalho todos', onclick: aoAbrir },
    el('span', { class: 'quadro letreiro', style: `${estiloDaCor('todos')};--t:1.5` }, el('span', { class: 'letreiro-nome' }, `+${quantos}`)),
    el('span', { class: 'nome' }, 'Ver todos'));
}

/** O título de uma fileira de tema: a barrinha na cor do tema, o nome e quantos canais. */
export function tituloDoTema(tema, quantos) {
  return [el('span', { class: 'tema-barra', style: estiloDaCor(tema), 'aria-hidden': 'true' }),
    CATEGORIAS_CANAL[tema] ?? tema, el('small', { class: 'tema-conta' }, plural(quantos, 'canal', 'canais'))];
}
