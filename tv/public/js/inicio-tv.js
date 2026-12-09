import { arte } from './api.js';
import { el, limpar, icone, hora, CATEGORIAS_CANAL, ORDEM_CATEGORIAS } from './ui.js';
import { programaNoAr, andamentoDoPrograma, canaisNoAr } from './no-ar.js';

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

/**
 * A foto de fundo de cada tema na vitrine. Mais de uma: alternam a cada vez que o quadro passa.
 *
 * São fotos de licença livre para uso comercial, guardadas no próprio app (public/img/temas, com
 * a origem de cada uma em CREDITOS.txt). A que pede crédito ao autor leva o crédito no canto do
 * quadro — é a condição da licença, não enfeite.
 */
const FOTOS_DO_TEMA = {
  esportes: [
    { arquivo: 'esportes-futebol.jpg', credito: 'Foto: Krzysztof Popławski · CC BY 4.0' },
    { arquivo: 'esportes-luta.jpg', credito: null },
  ],
  filmes: [
    // foco: o ponto da foto que fica sempre à vista quando a tela corta (aqui, as poltronas).
    { arquivo: 'filmes-sala.jpg', credito: 'Foto: Rob Chandler · CC BY 2.0', foco: 'center 78%' },
  ],
  noticias: [
    { arquivo: 'noticias-terra.jpg', credito: null },
    { arquivo: 'noticias-terra-2.jpg', credito: null },
  ],
  aberta: [
    { arquivo: 'aberta-paulista.jpg', credito: 'Foto: Boaventuravinicius · CC BY 4.0' },
  ],
  documentarios: [
    { arquivo: 'documentarios-cachoeira.jpg', credito: 'Foto: Jakub Hałun · CC BY 4.0' },
  ],
  variedades: [
    { arquivo: 'variedades-cozinha.jpg', credito: 'Foto: Shixart1985 · CC BY 2.0' },
  ],
  religioso: [
    { arquivo: 'religioso-amanhecer.jpg', credito: 'Foto: Karl-Sebastian Schulte · CC BY 2.0' },
  ],
  musica: [
    { arquivo: 'musica-show.jpg', credito: null },
  ],
  infantil: [
    { arquivo: 'infantil-parque.jpg', credito: null },
  ],
};
const vezDoTema = {};
function fotoDoTema(tema, qual = null) {
  const lista = FOTOS_DO_TEMA[tema];
  if (!lista) return null;
  // Na tela inicial o tema tem um quadro só, e as fotos se alternam a cada passada. Na página
  // do tema há um quadro por foto, e cada um pede a sua pelo número.
  if (qual === null) vezDoTema[tema] = (vezDoTema[tema] ?? -1) + 1;
  const escolhida = lista[(qual ?? vezDoTema[tema]) % lista.length];
  // Endereço relativo a este arquivo: vale no navegador e nos apps de TV, onde o app mora em outro lugar.
  return { ...escolhida, endereco: new URL(`../img/temas/${escolhida.arquivo}`, import.meta.url).href };
}

/**
 * Uma imagem que entra suave quando termina de baixar. A moldura dela (o elemento em volta) ganha
 * a classe "pronta" na mesma hora: é o que tira o fundo de espera.
 *
 * Sem isto a vitrine abria "quebrada" por um segundo: o espaço da foto ainda não existia, o cartão
 * ficava curto, o logo do canal era um quadrado branco vazio — e tudo pulava quando a foto chegava.
 */
function imagemSuave(endereco, classe = '', extras = {}) {
  // A foto do primeiro quadro da vitrine é a primeira coisa que a pessoa vê: passa na frente das
  // outras na fila do navegador.
  if (primeiraFoto) { extras = { fetchpriority: 'high', ...extras }; primeiraFoto = false; }
  const img = el('img', { class: `suave${classe ? ` ${classe}` : ''}`, src: endereco, alt: '', decoding: 'async', ...extras });
  const pronta = () => { img.classList.add('pronta'); img.parentElement?.classList.add('pronta'); };
  // Já estava guardada no navegador: o "load" pode ter passado antes de alguém escutar.
  if (img.complete && img.naturalWidth) queueMicrotask(pronta);
  else img.addEventListener('load', pronta, { once: true });
  // Não veio (sem rede, arquivo apagado): a moldura para de piscar à espera e fica o fundo.
  img.addEventListener('error', () => img.parentElement?.classList.add('pronta'), { once: true });
  return img;
}

let primeiraFoto = true;

/** Adianta o download de imagens que ainda vão aparecer (os próximos quadros da vitrine). */
const jaPedidas = new Set();
function adiantar(enderecos) {
  for (const endereco of enderecos) {
    if (!endereco || jaPedidas.has(endereco)) continue;
    jaPedidas.add(endereco);
    new Image().src = endereco;
  }
}

const plural = (n, um, varios) => (n === 1 ? `1 ${um}` : `${n} ${varios}`);

/** Os temas que têm canal, na ordem em que a casa costuma procurar. */
const ORDEM_NA_HOME = ['esportes', 'filmes', 'series', 'noticias', 'infantil', 'aberta', 'documentarios', 'variedades', 'musica', 'religioso', 'local'];
export function temasComCanal(canais) {
  const presentes = new Set(canais.map((c) => c.categoria));
  return [...ORDEM_NA_HOME, ...ORDEM_CATEGORIAS.filter((c) => !ORDEM_NA_HOME.includes(c))].filter((c, i, v) => presentes.has(c) && v.indexOf(c) === i);
}

/**
 * O quadro de um canal: o logo, quando há; sem logo, o nome do canal escrito grande no mesmo
 * bloco escuro dos outros, com o número ao fundo e um filete na cor do tema.
 *
 * (A primeira versão pintava o bloco inteiro na cor do tema. Ficou carregado: canal de série
 * virava um quadrado roxo que ninguém associa ao canal. A cor agora é só o filete.)
 */
function quadroDoLogo(canal, classe) {
  const logo = arte(canal.logo, LOGO_DE_ATALHO);
  if (logo) {
    // Logo escuro sumiria no preto: ganha fundo claro.
    const escuro = typeof canal.logo_luz === 'number' && canal.logo_luz < 0.4;
    return el('span', { class: `${classe} logo${escuro ? ' logo-escuro' : ''}` }, imagemSuave(logo, '', { alt: canal.nome, loading: 'lazy' }));
  }
  const nome = String(canal.nome ?? '').trim();
  return el('span', { class: `${classe} letreiro`, style: `${estiloDaCor(canal.categoria)};--t:${escalaDoNome(nome)}` },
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
const fotoDaAtracao = (canal, programa, largura = FOTO_GRANDE) => arte(canal.atracoes_arte?.[programa], largura);
// As larguras pedidas ao servidor. A foto grande da vitrine: 960 no celular, 1280 nas telas largas.
// (Decidido uma vez, ao abrir: girar o aparelho não troca a versão, para não baixar a mesma foto duas vezes.)
const FOTO_GRANDE = window.innerWidth <= 760 ? 960 : 1280;
const FOTO_DE_CARTAZ = 480;
const LOGO_DE_ATALHO = 320;
const LOGO_PEQUENO = 160;

/**
 * O cartaz de um programa: a foto (inteira, no formato deitado em que ela vem) com o nome e o
 * canal embaixo. Sem foto, o mesmo cartão com o nome no lugar da imagem.
 */
function cartazDoPrograma({ canal, programa }, { aoAssistir, aoParar, classe = '' } = {}) {
  const foto = fotoDaAtracao(canal, programa, FOTO_DE_CARTAZ);
  const imagem = foto ? el('img', { src: foto, alt: '', loading: 'lazy' }) : null;
  // Algumas atrações só têm cartaz em pé. Cortado para caber no formato deitado ele perderia
  // as cabeças; então aparece inteiro, centralizado, com o fundo escuro dos lados.
  imagem?.addEventListener('load', () => { if (imagem.naturalHeight > imagem.naturalWidth) imagem.classList.add('em-pe'); });
  const b = el('button', { class: `cartaz-programa${classe ? ` ${classe}` : ''}`, title: `${programa} · ${canal.nome}`, 'aria-label': `${programa}, no canal ${canal.nome}` },
    el('span', { class: `foto${foto ? '' : ' sem-foto'}` }, imagem ?? el('span', {}, programa.replace(/-/g, '\u2011'))),
    el('strong', { class: 'cortar' }, programa),
    el('small', { class: 'cortar' }, canal.nome));
  b.addEventListener('click', () => aoAssistir?.(canal));
  aoParar?.(b, canal);
  return b;
}

/**
 * A fileira "Em cartaz nos canais": um cartaz por programa que tem foto, misturando os canais
 * (um de cada, depois o segundo de cada…) para não virar quatro seguidos do mesmo.
 */
export function cartazesEmCartaz(canais, acoes) {
  const listas = canais.filter((c) => !c.bloqueado && c.atracoes?.length)
    .sort((x, y) => (y.categoria === 'series') - (x.categoria === 'series'))
    .map((c) => c.atracoes.filter((p) => fotoDaAtracao(c, p)).map((programa) => ({ canal: c, programa })));
  const itens = [];
  const vistos = new Set();
  for (let k = 0; itens.length < 36 && listas.some((l) => l[k]); k += 1) {
    for (const l of listas) {
      const item = l[k];
      if (!item || vistos.has(item.programa.toLowerCase())) continue;
      vistos.add(item.programa.toLowerCase());
      itens.push(item);
    }
  }
  return itens.map((item) => cartazDoPrograma(item, acoes));
}

const emFrase = (nomes) => (nomes.length < 2 ? nomes.join('') : `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`);

/** Gira uma lista: o primeiro de hoje não é o primeiro de amanhã. */
const girarLista = (lista, passo) => (lista.length ? lista.map((_, k) => lista[(k + passo) % lista.length]) : lista);

/**
 * Os quadros da vitrine, na ordem em que passam.
 *
 * Havendo GRADE, a vitrine anuncia o que está NO AR AGORA: um quadro por canal, com o programa
 * que a grade diz que ele está passando neste instante ("Jornal Hoje · Globo · até 14:45") e o
 * botão "Assista agora", que abre o canal. A TV aberta vai na frente; depois, um canal de cada
 * tema (ver canaisNoAr em no-ar.js).
 *
 * Sem grade (ou com grade em poucos canais), entram os PROGRAMAS: cada canal que tem atrações
 * cadastradas (painel → Canais → "Programas em destaque") anuncia uma delas — "Chicago Fire ·
 * Universal TV". Canal de série vai na frente; os demais entram intercalados. A cada dia o canal
 * anuncia a atração seguinte da lista dele, para a tela não ser sempre a mesma.
 * Depois, a plataforma inteira e os temas.
 */
/** Os quadros "no ar agora" de uma lista de canais. O programa é lido na hora de pintar. */
const quadrosNoAr = (canais, opcoes) => canaisNoAr(canais, opcoes).map((c) => ({ tipo: 'noar', tema: c.categoria, canal: c }));
/** Gira de hora em hora os canais fechados que ganham quadro: não é sempre o primeiro de cada tema. */
const vezDaHora = () => Math.floor(Date.now() / 3_600_000);
/** Com menos quadros "no ar" do que isto, os anúncios de programa completam a vitrine. */
const NO_AR_BASTANTE = 4;
/**
 * Os canais com as atrações que podem ganhar quadro na vitrine. Programa sem foto não ganha: o
 * quadro dele ficava só com o nome escrito e o fundo escuro, com cara de tela vazia (foi o que
 * apareceu em Kids, com "Detetives do Prédio Azul"). Ele continua na lista do canal ("Também
 * neste canal: …"). Só quando nenhum programa tem foto — servidor novo, antes de a busca
 * automática terminar — vão todos, para a vitrine não ficar sem programa nenhum.
 */
function comAtracoesDaVitrine(canais) {
  const comFoto = (c) => (c.atracoes ?? []).filter((p) => c.atracoes_arte?.[p]);
  const algumaFoto = canais.some((c) => comFoto(c).length);
  return canais
    .map((c) => ({ ...c, atracoes_vitrine: algumaFoto ? comFoto(c) : (c.atracoes ?? []) }))
    .filter((c) => c.atracoes_vitrine.length);
}

function montarQuadros(base, dia, tema = null) {
  if (tema) return quadrosDoTema(base.filter((c) => c.categoria === tema), tema);
  const comPrograma = comAtracoesDaVitrine(base);
  const anuncio = (c) => ({ tipo: 'programa', tema: c.categoria, canal: c, programa: c.atracoes_vitrine[dia % c.atracoes_vitrine.length] });
  const series = comPrograma.filter((c) => c.categoria === 'series');
  const outros = girarLista(comPrograma.filter((c) => c.categoria !== 'series'), dia);
  const escolhidos = (series.length > 5 ? girarLista(series, dia) : series).slice(0, 5);
  const programas = [];
  for (let k = 0; programas.length < 7 && (k < escolhidos.length || k < outros.length); k += 1) {
    if (escolhidos[k]) programas.push(anuncio(escolhidos[k]));
    if (outros[k] && k < 2) programas.push(anuncio(outros[k]));
  }
  // Tudo o que há para anunciar, para os cartazes ao lado de cada quadro.
  const todosOsProgramas = comPrograma.flatMap((c) => c.atracoes_vitrine.map((programa) => ({ canal: c, programa })));

  // O que está no ar agora, pela grade. Com a grade cobrindo poucos canais (só os abertos, por
  // exemplo), os anúncios de programa completam até sete quadros.
  const noAr = quadrosNoAr(base, { maximo: 10, passo: vezDaHora() });
  const naFrente = [...noAr, ...(noAr.length >= NO_AR_BASTANTE ? [] : programas.slice(0, 7 - noAr.length))];

  const temas = [{ tipo: 'tema', tema: 'todos', canais: base }];
  for (const tema of temasComCanal(base)) temas.push({ tipo: 'tema', tema, canais: base.filter((c) => c.categoria === tema) });
  // Com programas na frente, bastam a plataforma e dois temas; sem nenhum, a vitrine é dos temas.
  return { quadros: [...naFrente, ...temas.slice(0, naFrente.length ? 3 : 6)], todosOsProgramas };
}

/**
 * Os quadros da página de UM tema (Esportes, Filmes, Séries…): o quadro do tema, um para cada
 * foto de fundo que ele tem (Esportes: o do futebol e o da luta), e os programas dos canais dele
 * — um de cada canal, depois o segundo de cada, até oito.
 */
function quadrosDoTema(doTema, tema) {
  const comPrograma = comAtracoesDaVitrine(doTema);
  const programas = [];
  for (let k = 0; programas.length < 8 && comPrograma.some((c) => c.atracoes_vitrine[k]); k += 1) {
    for (const c of comPrograma) {
      if (c.atracoes_vitrine[k] && programas.length < 8) programas.push({ tipo: 'programa', tema, canal: c, programa: c.atracoes_vitrine[k] });
    }
  }
  // Havendo grade nos canais deste tema, o lugar dos programas é do que está no ar agora.
  const noAr = quadrosNoAr(doTema, { maximo: 8, abertas: 8, passo: vezDaHora() });
  if (noAr.length) programas.splice(0, programas.length, ...noAr);
  const fotos = FOTOS_DO_TEMA[tema];
  const quadrosDeTema = doTema.length
    ? (fotos ?? [null]).map((_, n) => ({ tipo: 'tema', tema, canais: doTema, qualFoto: fotos ? n : null }))
    : [];
  // A ordem: tema que tem foto de fundo abre com ela (Filmes abre no cinema, Esportes no estádio)
  // e os programas vêm depois. Tema sem foto abre direto nos programas; o quadro só de texto fica
  // para quando não há programa nenhum a anunciar.
  const quadros = fotos ? [...quadrosDeTema, ...programas] : (programas.length ? programas : quadrosDeTema);
  return {
    quadros,
    todosOsProgramas: comPrograma.flatMap((c) => c.atracoes.map((programa) => ({ canal: c, programa }))),
  };
}

/**
 * A vitrine do topo: troca sozinha entre os programas dos canais e os temas.
 * Com `tema`, é a vitrine da página daquele tema: só os canais e os programas dele.
 *
 * @param {object[]} canais  todos os canais que o perfil enxerga
 * @param {{ aoAssistir: (canal) => void, aoVerTema: (tema: string) => void, registrarParada: (fn) => void,
 *   renovar?: () => Promise<object[]> }} acoes  `renovar` busca a lista de canais de novo: é chamada
 *   quando um programa anunciado como "no ar agora" termina com a tela aberta.
 */
export function vitrineDeCanais(canais, { aoAssistir, aoVerTema, registrarParada, tema = null, renovar = null }) {
  const livres = canais.filter((c) => !c.bloqueado);
  const base = livres.length ? livres : canais;
  if (!base.length) return null;

  const { quadros, todosOsProgramas } = montarQuadros(base, Math.floor(Date.now() / 86_400_000), tema);
  if (!quadros.length) return null;
  // As imagens de cada quadro: a foto do programa e o logo do canal; nos temas, as fotos de fundo.
  const fotosDeFundo = (qualTema) => (FOTOS_DO_TEMA[qualTema] ?? []).map((f) => new URL(`../img/temas/${f.arquivo}`, import.meta.url).href);
  const imagensDoQuadro = (q) => {
    if (q.tipo === 'programa') return [fotoDaAtracao(q.canal, q.programa), arte(q.canal.logo, LOGO_PEQUENO)];
    if (q.tipo !== 'noar') return fotosDeFundo(q.tema);
    // No ar agora: a foto do programa quando há; sem ela, o fundo do tema e o logo grande do canal.
    const foto = arte(programaNoAr(q.canal)?.arte, FOTO_GRANDE);
    return foto ? [foto, arte(q.canal.logo, LOGO_PEQUENO)] : [fotosDeFundo(q.tema)[0], arte(q.canal.logo, LOGO_DE_ATALHO), arte(q.canal.logo, LOGO_PEQUENO)];
  };
  // A do primeiro quadro já; as outras um instante depois, para não disputarem a rede com ela.
  adiantar(imagensDoQuadro(quadros[0]));
  setTimeout(() => adiantar(quadros.slice(1).flatMap(imagensDoQuadro)), 1200);
  let i = 0;
  const caixa = el('section', { class: 'vitrine', 'aria-roledescription': 'carrossel', 'aria-label': 'Destaques dos canais' });
  const pontos = el('div', { class: 'vitrine-pontos' });
  const nomeDoTema = (tema) => CATEGORIAS_CANAL[tema] ?? tema;

  /** O que muda de um quadro para o outro: os textos, quem toca e o mosaico da direita. */
  const conteudoDoQuadro = (q) => {
    if (q.tipo === 'noar') {
      const c = q.canal;
      // Lido na hora de pintar: se o programa virou desde a última busca, o quadro acompanha.
      const p = programaNoAr(c);
      if (!p) {
        // A grade deste canal acabou enquanto a tela estava aberta: o quadro continua levando ao
        // canal, só não promete um programa que ninguém sabe qual é.
        return {
          fundo: fotoDoTema(c.categoria),
          selo: [nomeDoTema(c.categoria), `Canal ${c.numero}`],
          titulo: [c.nome],
          comprido: c.nome.length > 22,
          apoio: (CHAMADAS[c.categoria] ?? CHAMADAS.todos)[2],
          tocar: c,
          rotuloTocar: 'Assista agora',
          mosaico: [{ canal: c }],
        };
      }
      const foto = arte(p.arte, FOTO_GRANDE);
      return {
        canal: c,
        foto,
        // Sem foto do programa: a foto do tema ao fundo e, à direita, o logo do canal em grande.
        fundo: foto ? null : fotoDoTema(c.categoria),
        mosaico: foto ? null : [{ canal: c }],
        selo: [nomeDoTema(c.categoria)],
        titulo: [p.titulo],
        comprido: p.titulo.length > 22,
        apoio: `No ar agora${p.fim ? ` · até ${hora(p.fim)}` : ''}.${p.depois?.titulo ? ` A seguir: ${p.depois.titulo}.` : ''}`,
        andamento: andamentoDoPrograma(p),
        tocar: c,
        rotuloTocar: 'Assista agora',
      };
    }
    if (q.tipo === 'programa') {
      const c = q.canal;
      const outros = c.atracoes.filter((p) => p !== q.programa);
      // Sem foto, o lado direito mostra outros quatro cartazes — os do mesmo canal primeiro,
      // depois os de canais do mesmo tema. Com foto, o lado direito é a foto, inteira.
      const vizinhos = todosOsProgramas.filter((x) => !(x.canal.id === c.id && x.programa === q.programa))
        .sort((x, y) => (y.canal.id === c.id) - (x.canal.id === c.id) || (y.canal.categoria === c.categoria) - (x.canal.categoria === c.categoria))
        .slice(0, 4);
      return {
        canal: c,
        foto: fotoDaAtracao(c, q.programa),
        selo: [nomeDoTema(c.categoria)],
        titulo: [q.programa],
        comprido: q.programa.length > 22,
        // Havendo grade, diz o que o canal está passando agora; sem grade, não promete horário.
        apoio: c.agora?.titulo ? `No ar agora: ${c.agora.titulo}${c.agora.fim ? ` · até ${hora(c.agora.fim)}` : ''}.`
          : outros.length ? `Também neste canal: ${emFrase(outros.slice(0, 3))}.` : (CHAMADAS[c.categoria] ?? CHAMADAS.todos)[2],
        tocar: c,
        // O botão diz o nome do canal: ele abre o canal, que pode estar passando outra atração.
        rotuloTocar: c.nome.length <= 18 ? `Assistir ${c.nome}` : 'Assistir o canal',
        cartazes: vizinhos,
      };
    }
    const [linha1, linha2, apoio] = CHAMADAS[q.tema] ?? CHAMADAS.todos;
    // Na frente vão os canais que têm logo: é o que dá cara de vitrine.
    const comLogo = q.canais.filter((c) => arte(c.logo));
    const destaque = [...comLogo, ...q.canais.filter((c) => !arte(c.logo))].slice(0, 5);
    const noAr = destaque.find((c) => c.agora?.titulo);
    return {
      fundo: fotoDoTema(q.tema, q.qualFoto ?? null),
      selo: [q.tema === 'todos' ? null : nomeDoTema(q.tema), plural(q.canais.length, 'canal', 'canais')],
      titulo: [linha1, linha2],
      apoio: noAr ? `No ar agora no canal ${noAr.nome}: ${noAr.agora.titulo}${noAr.agora.fim ? ` · até ${hora(noAr.agora.fim)}` : ''}.` : apoio,
      tocar: noAr ?? destaque[0],
      rotuloTocar: 'Assista agora',
      mosaico: destaque.map((canal) => ({ canal })),
    };
  };

  // Trocar o quadro na mão (pontinho ou dedo) recomeça a contagem da troca automática.
  let rearmar = () => {};
  /** @param {'direita'|'esquerda'|null} veio  de que lado o quadro entra, quando foi o dedo que puxou */
  const pintar = (veio = null) => {
    const q = quadros[i];
    const v = conteudoDoQuadro(q);
    if (veio) caixa.dataset.veio = veio; else delete caixa.dataset.veio;
    const assistir = el('button', { class: 'btn claro grande' }, icone('tocar'), v.rotuloTocar);
    assistir.addEventListener('click', () => aoAssistir(v.tocar));

    caixa.setAttribute('style', estiloDaCor(q.tema));
    // O quadro "no ar agora" com foto se desenha como o de programa (foto inteira à direita);
    // sem foto, como o de tema (fundo do tema), com o logo do canal no lugar do mosaico.
    caixa.classList.toggle('programa', q.tipo === 'programa' || (q.tipo === 'noar' && Boolean(v.foto)));
    caixa.classList.toggle('no-ar', q.tipo === 'noar');
    caixa.classList.toggle('com-foto', Boolean(v.foto));
    caixa.classList.toggle('com-fundo', Boolean(v.fundo));
    // No quadro de programa, embaixo do título vai o canal: o logo dele (quando há), o nome e o número.
    const linhaDoCanal = v.canal ? el('div', { class: 'vitrine-canal' },
      arte(v.canal.logo) ? el('span', { class: `logo${typeof v.canal.logo_luz === 'number' && v.canal.logo_luz < 0.4 ? ' logo-escuro' : ''}` }, imagemSuave(arte(v.canal.logo, LOGO_PEQUENO))) : null,
      el('strong', {}, v.canal.nome), el('span', {}, `Canal ${v.canal.numero}`)) : null;
    const direita = v.foto
      // A foto inteira, na proporção em que veio: nada é cortado, só a borda esquerda esmaece.
      ? el('div', { class: 'vitrine-imagem' }, imagemSuave(v.foto))
      : v.cartazes
        ? el('div', { class: 'vitrine-cartazes' }, v.cartazes.map((item) => cartazDoPrograma(item, { aoAssistir })))
        : el('div', { class: `vitrine-logos n${v.mosaico.length}` }, v.mosaico.map((item, n) => {
          const b = el('button', { class: 'vitrine-logo', style: `--n:${n}`, title: item.canal.nome, 'aria-label': `Assistir ${item.canal.nome}` }, quadroDoLogo(item.canal, 'quadro'));
          b.addEventListener('click', () => aoAssistir(item.canal));
          return b;
        }));
    limpar(caixa,
      el('div', { class: 'vitrine-fundo', 'aria-hidden': 'true' },
        // Foto de fundo do tema (estádio, arena), escurecida do lado do texto.
        v.fundo ? [imagemSuave(v.fundo.endereco, 'vitrine-fundo-foto', v.fundo.foco ? { style: `object-position:${v.fundo.foco}` } : {}), el('div', { class: 'vitrine-fundo-veu' })] : null),
      v.fundo?.credito ? el('small', { class: 'vitrine-credito' }, v.fundo.credito) : null,
      el('div', { class: 'vitrine-texto' },
        el('div', { class: 'vitrine-selo' },
          el('span', { class: 'ponto-vivo' }), 'AO VIVO',
          v.selo.filter(Boolean).map((t) => [el('span', { class: 'sep' }, '·'), t])),
        el('h1', { class: v.comprido ? 'comprido' : '', title: q.tipo === 'noar' ? v.titulo[0] : null }, v.titulo[0], v.titulo[1] ? [' ', el('em', {}, v.titulo[1])] : null),
        linhaDoCanal,
        el('p', { class: 'vitrine-apoio' }, v.apoio),
        // Quanto do programa já passou (só quando a grade traz os dois horários).
        typeof v.andamento === 'number'
          ? el('div', { class: 'barra-progresso vivo vitrine-andamento', role: 'presentation' }, el('span', { style: `width:${v.andamento}%` })) : null,
        el('div', { class: 'linha', style: 'gap:10px;flex-wrap:wrap' },
          assistir,
          el('button', { class: 'btn grande vitrine-mais', onclick: () => aoVerTema(q.tema) },
            q.tema === 'todos' ? 'Ver todos os canais' : tema ? 'Ver os canais' : `Ver ${nomeDoTema(q.tema)}`))),
      direita,
      quadros.length > 1 ? pontos : null);
    // Muitos quadros (a grade enche a vitrine): os tracinhos encolhem para caberem ao lado do
    // crédito da foto, no celular.
    pontos.classList.toggle('muitos', quadros.length > 9);
    caixa.classList.toggle('muitos-quadros', quadros.length > 9);

    // Os pontinhos são para o dedo e o mouse. Não são botões de propósito: na TV, o foco do
    // controle remoto parava neles a caminho das categorias, e a vitrine já gira sozinha.
    limpar(pontos, quadros.map((x, j) => el('i', {
      class: j === i ? 'on' : '',
      title: x.tipo === 'programa' ? `${x.programa} · ${x.canal.nome}`
        : x.tipo === 'noar' ? `No ar agora · ${x.canal.nome}`
          : x.tema === 'todos' ? 'Todos os canais' : nomeDoTema(x.tema),
      onclick: () => { i = j; pintar(); rearmar(); },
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
    // A tela inicial pode ficar aberta por horas (a TV da sala parada nela). Quando um programa
    // anunciado termina, a vitrine busca a grade de novo — no máximo uma vez por minuto, e só
    // nesse caso. Até a resposta chegar, o quadro mostra o "a seguir", que já está na mão.
    let renovando = false;
    let renovadoEm = Date.now();
    const venceu = (q) => q.tipo === 'noar' && q.canal.agora?.fim && Date.parse(q.canal.agora.fim) <= Date.now();
    const renovarSePreciso = () => {
      if (!renovar || renovando || Date.now() - renovadoEm < 60_000 || !quadros.some(venceu)) return;
      renovando = true;
      Promise.resolve().then(renovar).then((novos) => {
        const porId = new Map((Array.isArray(novos) ? novos : []).map((c) => [c.id, c]));
        for (const q of quadros) {
          const novo = q.tipo === 'noar' ? porId.get(q.canal.id) : null;
          // Só o programa muda; o quadro continua sendo do mesmo canal. Vale na próxima pintura.
          if (novo) q.canal = { ...q.canal, agora: novo.agora ?? null, depois: novo.depois ?? null };
        }
      }).catch(() => { /* sem rede: fica o que está, e tenta de novo daqui a um minuto */ })
        .finally(() => { renovando = false; renovadoEm = Date.now(); });
    };
    caixa.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') ponteiro = true; });
    caixa.addEventListener('pointerleave', () => { ponteiro = false; });
    let dedo = null; // onde o dedo encostou, enquanto ele está na vitrine
    const girar = () => {
      if (document.hidden) return; // tela apagada ou outra aba: nem troca, nem busca a grade
      renovarSePreciso();
      if (ponteiro || dedo) return;
      const foco = document.activeElement;
      const dentro = caixa.contains(foco);
      if (dentro && !foco.closest('.vitrine-texto')) return; // escolhendo um canal ou cartaz: espera
      const qual = dentro ? [...caixa.querySelectorAll('.vitrine-texto button')].indexOf(foco) : -1;
      i = (i + 1) % quadros.length;
      pintar();
      if (qual >= 0) caixa.querySelectorAll('.vitrine-texto button')[qual]?.focus({ preventScroll: true });
    };
    // Cada quadro tem direito aos seus 7 s: a contagem recomeça quando a troca foi feita na mão,
    // para o quadro que a pessoa escolheu não ir embora um segundo depois.
    let parado = false;
    let timer = null;
    rearmar = () => {
      clearTimeout(timer);
      if (parado) return;
      timer = setTimeout(() => {
        rearmar();
        try { girar(); } catch { /* a próxima volta tenta de novo */ }
      }, 7000);
    };
    rearmar();
    registrarParada(() => { parado = true; clearTimeout(timer); });

    // Com o dedo: desliza para a esquerda e vem o próximo quadro; para a direita, volta o anterior.
    // Só vale o gesto deitado e com alguma distância — rolar a página para baixo continua sendo
    // rolar a página, e um toque num botão continua sendo um toque.
    let deslizouEm = 0;
    caixa.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      dedo = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      deslizouEm = 0; // toque novo: o clique dele vale, mesmo logo depois de um deslize
    }, { passive: true });
    caixa.addEventListener('touchend', (e) => {
      const de = dedo;
      const t = e.changedTouches[0];
      dedo = null;
      rearmar();
      if (!de || !t) return;
      const dx = t.clientX - de.x;
      const dy = t.clientY - de.y;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      deslizouEm = Date.now();
      i = (i + (dx < 0 ? 1 : -1) + quadros.length) % quadros.length;
      pintar(dx < 0 ? 'direita' : 'esquerda');
    }, { passive: true });
    caixa.addEventListener('touchcancel', () => { dedo = null; rearmar(); }, { passive: true });
    // O dedo que deslizou não aperta o botão em que por acaso estava em cima. Só o clique que
    // nasce daquele mesmo gesto é engolido; um toque seguinte, por mais rápido que venha, vale.
    caixa.addEventListener('click', (e) => {
      if (Date.now() - deslizouEm < 400) { e.preventDefault(); e.stopPropagation(); }
    }, true);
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
