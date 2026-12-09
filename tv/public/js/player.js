import { api, BASE, ErroApi, absoluto, copia, buscarEGuardar } from './api.js';
import { el, icone, relogio, duracao, toast, modal, acao, nomeDoAparelho, etiquetaIdade, QUALIDADES, LINHAS_QUALIDADE } from './ui.js';
import { temPonteAndroid, criarVideoTizen, tocarNoAndroidTV } from './motor-nativo.js';
import { vigiarReproducao } from './vigia.js';
import { cuidarDaReserva } from './ritmo.js';
import { criarDiagnostico } from './diagnostico.js';
import { iniciarReproducao } from './autoplay.js';
import { botaoTransmitir } from './transmitir.js';
import { vizinho, ligarDeslize } from './zapear.js';

/**
 * Player da PLAY TECH VIP: canais ao vivo (HLS pelo hls.js, com reserva para o HLS nativo do Safari)
 * e conteúdo sob demanda (MP4 com Range). Controles próprios, legendas, qualidade, telas simultâneas
 * e "continuar assistindo" salvo de tempo em tempo.
 */

/**
 * Tela cheia, com os três caminhos que existem — nessa ordem.
 *
 * O iPhone é o motivo deste código todo. Lá o `requestFullscreen` de um elemento qualquer
 * simplesmente não existe: o Safari do iPhone só abre tela cheia no próprio <video>, por
 * `webkitEnterFullscreen()`. (No iPad e no Android o jeito padrão funciona normalmente.) O bug
 * do WebKit segue aberto desde 2022. Como a nossa caixa do player é uma <div>, o botão caía
 * direto no "seu navegador não deixou" — que era verdade, mas inútil para quem só queria ver a
 * TV em tela cheia.
 *
 * Preço do caminho do iPhone: a Apple assume os controles e os nossos somem enquanto durar a
 * tela cheia. É assim em qualquer aplicativo de streaming no iPhone; não há outro caminho.
 */
export const naTelaCheia = (video) => Boolean(
  document.fullscreenElement ?? document.webkitFullscreenElement ?? video?.webkitDisplayingFullscreen,
);

export async function alternarTelaCheia(caixa, video) {
  if (naTelaCheia(video)) {
    if (document.exitFullscreen && document.fullscreenElement) return document.exitFullscreen();
    if (document.webkitExitFullscreen && document.webkitFullscreenElement) return document.webkitExitFullscreen();
    if (video?.webkitDisplayingFullscreen) return video.webkitExitFullscreen?.();
    return undefined;
  }
  // 1. O jeito padrão: Android, computador, iPad, TV.
  if (caixa.requestFullscreen) {
    try { return await caixa.requestFullscreen({ navigationUI: 'hide' }); } catch { /* tenta o próximo */ }
  }
  // 2. Safari antigo de computador.
  if (caixa.webkitRequestFullscreen) {
    try { return caixa.webkitRequestFullscreen(); } catch { /* tenta o próximo */ }
  }
  // 3. iPhone: só o <video> vai a tela cheia, e só depois de ter lido o cabeçalho do vídeo.
  if (video?.webkitEnterFullscreen && video.readyState >= 1) {
    try { return video.webkitEnterFullscreen(); } catch { /* acabaram os caminhos */ }
  }
  toast(video?.webkitEnterFullscreen
    ? 'A tela cheia abre assim que o vídeo começar. Tente de novo em um instante.'
    : 'Seu navegador não deixou abrir em tela cheia.', true);
  return undefined;
}

// TVs cujo navegador se apresenta como Chrome, mas onde o <video> é o decodificador do aparelho.
const TV_COM_PLAYER_PROPRIO = /Tizen|Web0S|webOS|NetCast|SmartTV|SMART-TV|HbbTV|BRAVIA|VIDAA|CrKey|Philips.*TV/i;

let Hls = null;
const carregarHls = async () => {
  if (Hls !== null) return Hls;
  try {
    const mod = await import(`${BASE}/vendor/hls/hls.mjs`);
    Hls = mod.default ?? mod.Hls ?? null;
  } catch {
    Hls = null;
  }
  return Hls;
};

const PASSO = 10;

/**
 * Pede a abertura ao servidor, esperando o canal subir quando ele ainda está frio.
 *
 * Canal que ninguém está vendo não fica convertendo (116 canais ligados o tempo todo não cabem
 * em servidor nenhum). Quem abre um canal frio liga a conversão — e ela leva alguns segundos
 * até ter vídeo suficiente para tocar sem travar. Nesse intervalo o servidor responde "está
 * entrando no ar, tente de novo".
 *
 * Antes isso virava um aviso discreto e PARAVA AÍ: o assinante clicava uma vez, não abria,
 * clicava de novo, e na segunda ou terceira vez funcionava — porque o primeiro clique é que
 * tinha ligado o canal. Quem repetia o pedido era a pessoa. Agora é o aplicativo, com a tela
 * dizendo o que está acontecendo e um botão para desistir.
 */
async function abrirNoServidor(corpo, { rotulo = null } = {}) {
  const PRAZO_MS = 45_000;
  const ENTRE_MS = 1500;
  // O próprio servidor já segura o primeiro pedido enquanto a conversão sobe. Sem este aviso,
  // seriam vários segundos de tela parada depois do toque, sem nada indicando que algo começou
  // — e é aí que a pessoa toca de novo, achando que o primeiro toque não pegou.
  const ANTES_DE_AVISAR_MS = 600;
  const fim = Date.now() + PRAZO_MS;
  let espera = null;
  let desistiu = false;

  const mostrarEspera = () => {
    if (espera || desistiu) return;
    // Só a rodinha, como em qualquer vídeo carregando. Havia aqui a frase "Entrando no ar…" (e,
    // antes dela, "este canal estava desligado, leva alguns segundos"): as duas contam o
    // funcionamento interno da plataforma a quem só quer ver televisão, e soam como defeito.
    // Quem assiste não precisa saber que a conversão é sob demanda.
    espera = el('div', { class: 'aquecendo' },
      el('div', { class: 'rodinha' }),
      // Trocando de canal sem sair do player: a espera diz PARA ONDE está indo.
      rotulo ? el('div', { class: 'canal-espera' }, rotulo) : null,
      // Sair da espera: um X no canto, onde fica o de fechar o player — sem botão no meio da tela.
      el('button', { class: 'fechar-espera', 'aria-label': 'Cancelar', onclick: () => { desistiu = true; } }, icone('fechar', 22)));
    document.body.append(espera);
  };
  const avisarSeDemorar = setTimeout(mostrarEspera, ANTES_DE_AVISAR_MS);

  try {
    for (;;) {
      try {
        const dados = await api.post('/play/abrir', corpo);
        if (!desistiu) return dados;
        // A pessoa tocou em Cancelar enquanto este pedido estava no ar. O servidor não sabe
        // disso: ele já abriu a sessão e já contou uma tela do plano. Sem fechar aqui, o
        // assinante perderia uma das telas simultâneas por ter desistido de assistir.
        api.post('/play/fechar', { sessao_id: dados.sessao_id, motivo: 'cancelado' }).catch(() => {});
        return null;
      } catch (err) {
        const aquecendo = err instanceof ErroApi && err.status === 503 && err.detalhes?.motivo === 'aquecendo';
        if (!aquecendo || desistiu || Date.now() >= fim) throw err;
        mostrarEspera();
        await new Promise((r) => { setTimeout(r, ENTRE_MS); });
        if (desistiu) return null;
      }
    }
  } finally {
    clearTimeout(avisarSeDemorar);
    espera?.remove();
  }
}

/** Abre a tela cheia de reprodução. Devolve uma promessa que resolve quando o player fecha. */
export async function tocar({ tipo, canal_id: canalId, titulo_id: tituloId, episodio_id: episodioId, aoFechar, aoTrocar, aoAbrir, vindoDeOutroCanal = null }) {
  let dados;
  try {
    dados = await abrirNoServidor({ tipo, canal_id: canalId, titulo_id: tituloId, episodio_id: episodioId, dispositivo: nomeDoAparelho() },
      { rotulo: vindoDeOutroCanal?.rotulo ?? null });
    if (!dados) return null;          // a pessoa cancelou a espera
  } catch (err) {
    // 409 com as telas em uso: o assinante decide qual parar.
    if (err instanceof ErroApi && err.status === 409 && err.detalhes?.em_uso) {
      const liberar = await modal('Telas em uso', (fechar) => [
        el('p', { class: 'mudo' }, err.message),
        el('div', { class: 'coluna', style: 'margin:12px 0' }, err.detalhes.em_uso.map((t) => el('div', { class: 'cartao fundo linha entre' },
          el('div', {}, el('strong', {}, t.o_que ?? 'Assistindo'), el('div', { class: 'pequeno mudo' }, t.dispositivo ?? 'Aparelho não informado')),
          el('span', { class: 'etiqueta' }, 'em uso')))),
        el('div', { class: 'linha fim' },
          el('button', { class: 'btn vazio', onclick: () => fechar(false) }, 'Deixar como está'),
          el('button', { class: 'btn primario', onclick: () => fechar(true) }, 'Parar as outras e assistir aqui')),
      ]);
      if (!liberar) return null;
      await api.post('/conta/telas/encerrar', {});
      return tocar({ tipo, canal_id: canalId, titulo_id: tituloId, episodio_id: episodioId, aoFechar, aoTrocar, aoAbrir, vindoDeOutroCanal });
    }
    throw err;
  }
  // O servidor abriu: quem estava cobrindo a tela durante a troca de canal pode sair. Daqui até
  // o player entrar na página não há espera nenhuma, então a tela de baixo não chega a aparecer.
  aoAbrir?.();

  // Canal que vem pelo player oficial da emissora: não é o nosso <video>, é o player dela.
  if (dados.fonte.tipo === 'embed') return tocarNoPlayerDaEmissora(dados, { aoFechar, aoTrocar, canalId });

  // Dentro do app nativo da Android TV (TCL, Google TV), quem toca é o ExoPlayer do aparelho.
  if (temPonteAndroid()) return tocarNativoAndroid(dados, { aoFechar });

  const aoVivo = Boolean(dados.ao_vivo);
  // Na Samsung, o motor é o AVPlay (player nativo do sistema); nos demais, o <video> do navegador,
  // que nas Smart TVs já é o decodificador do aparelho.
  const video = criarVideoTizen() ?? el('video', { playsinline: true, autoplay: true, preload: 'auto' });
  video.setAttribute('x-webkit-airplay', 'allow');
  // Anota o que o aparelho vê da reprodução, para explicar um travamento (ver diagnostico.js).
  const diagnostico = criarDiagnostico({
    video,
    motor: video.nativo === 'avplay' ? 'avplay' : 'nativo',
    urlDaSonda: dados.token ? `${BASE}/api/play/sonda?t=${encodeURIComponent(dados.token)}` : null,
  });
  let hls = null;
  // Atraso deste canal em relação ao ar, em segundos (TV aberta com a opção ligada no painel);
  // 0 nos demais. Só o hls.js obedece: no player nativo do iPhone e das TVs quem escolhe a
  // distância é o próprio aparelho.
  const atraso = aoVivo ? Math.max(0, Number(dados.fonte?.atraso_s) || 0) : 0;
  let pararRitmo = () => {};
  let fechado = false;
  let pararPing = null;
  let esconder = null;
  let menuAberto = null;

  // ---------- Montagem da tela ----------
  const titulo = el('h2', {}, dados.info.titulo);
  const subtitulo = el('div', { class: 'sub' }, dados.info.subtitulo ?? '');
  const rotuloQualidade = (q) => QUALIDADES[q] ?? String(q ?? '').toUpperCase();
  const seloQualidade = dados.fonte.qualidade
    ? el('span', { class: `etiqueta qualidade${dados.fonte.qualidade === '4k' ? ' ultra' : ''}` }, rotuloQualidade(dados.fonte.qualidade))
    : null;
  const selos = el('div', { class: 'linha', style: 'margin-top:6px' },
    aoVivo ? el('span', { class: 'etiqueta vivo' }, 'AO VIVO') : null,
    dados.info.classificacao !== undefined ? etiquetaIdade(dados.info.classificacao) : null,
    seloQualidade);
  // Aqui havia um selo "PLAY CDN". Saiu: ele aparecia em todos os canais, sempre, porque todos
  // passam pelos nossos servidores — etiqueta que nunca muda não informa nada, e "CDN" não quer
  // dizer nada para quem assiste. A operação vê a mesma informação no painel, em português.


  const btn = (nomeIcone, rotulo, fn, extra = '') => {
    const b = el('button', { class: `pbtn ${extra}`, title: rotulo, 'aria-label': rotulo }, icone(nomeIcone));
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
    return b;
  };

  const feito = el('div', { class: 'feito', style: 'width:0' });
  const buffer = el('div', { class: 'buffer', style: 'width:0' });
  const bolinha = el('div', { class: 'bolinha', style: 'left:0' });
  const trilho = el('div', { class: `trilho${aoVivo ? ' vivo' : ''}`, role: 'slider', 'aria-label': 'Posição', tabindex: '0' },
    el('div', { class: 'fundo' }, buffer, feito), bolinha);
  const agora = el('span', { class: 'relogio' }, '0:00');
  const total = el('span', { class: 'relogio' }, aoVivo ? 'ao vivo' : '0:00');

  const btnTocar = btn('tocar', 'Tocar ou pausar (espaço)', () => alternar(), 'grande');
  const btnSom = btn('som', 'Som (M)', () => { video.muted = !video.muted; });
  const faixaVolume = el('input', { type: 'range', min: '0', max: '1', step: '0.02', value: '1', 'aria-label': 'Volume' });
  faixaVolume.addEventListener('input', () => { video.volume = Number(faixaVolume.value); video.muted = Number(faixaVolume.value) === 0; });
  faixaVolume.addEventListener('click', (e) => e.stopPropagation());

  const btnLegenda = dados.legendas?.length ? btn('legenda', 'Legendas (C)', (b) => menuLegendas(b)) : null;
  const btnQualidade = btn('engrenagem', 'Qualidade', (b) => menuQualidade(b));
  const btnPip = document.pictureInPictureEnabled ? btn('pip', 'Janela flutuante', async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch { toast('A janela flutuante não está disponível aqui.', true); }
  }) : null;
  const btnTela = btn('tela', 'Tela cheia (F)', () => telaCheia());
  // "Assistir na TV": manda para a TV com o app aberto (mesma conta) ou, no iPhone, por AirPlay.
  // Mandou para a TV, o player do celular fecha — e libera a tela do plano para a TV.
  const ordemParaTv = tipo === 'canal' ? { tipo, canal_id: canalId }
    : tipo === 'episodio' ? { tipo, titulo_id: tituloId, episodio_id: episodioId }
      : tipo === 'filme' ? { tipo, titulo_id: tituloId } : null;
  const btnTv = ordemParaTv && dados.fonte.tipo !== 'embed'
    ? botaoTransmitir({ video: video.elemento ?? video, ordem: ordemParaTv, aoEnviar: () => fechar(), criarBotao: btn })
    : null;
  const btnProximo = dados.proximo_episodio ? btn('proximo', 'Próximo episódio', () => irParaProximo()) : null;
  // Trocar de canal sem sair do player: setas dos lados (e, no celular, o deslize; ver zapear.js).
  const btnCanalAntes = tipo === 'canal' ? btn('voltar', 'Canal anterior (←)', () => trocarDeCanal(-1), 'lado') : null;
  const btnCanalDepois = tipo === 'canal' ? btn('adiante', 'Próximo canal (→)', () => trocarDeCanal(1), 'lado') : null;
  const btnVivo = aoVivo ? el('button', { class: 'btn pequeno vazio', onclick: (e) => { e.stopPropagation(); voltarAoVivo(); } }, 'Voltar ao vivo') : null;

  const avisoCentro = el('div', { class: 'centro-aviso' }, el('div', { class: 'rodinha' }));
  const caixaErro = el('div', { class: 'erro-caixa oculto' });
  const caixaProximo = el('div', { class: 'proximo oculto' });

  const cobertura = el('div', { class: 'cobertura' },
    el('div', { class: 'p-topo' },
      btn('voltar', 'Voltar (Esc)', () => fechar(), ''),
      el('div', { class: 'info' }, titulo, subtitulo, selos),
      dados.download ? el('a', { class: 'btn pequeno vazio', href: dados.download, download: '', onclick: (e) => e.stopPropagation() }, icone('baixar'), 'Baixar') : null),
    btnCanalAntes ? el('div', { class: 'p-meio' }, btnCanalAntes, btnCanalDepois) : null,
    el('div', { class: 'p-base' },
      el('div', { class: 'tempo-barra' }, agora, trilho, total),
      el('div', { class: 'botoes' },
        btnTocar,
        aoVivo ? null : btn('voltar10', 'Voltar 10 segundos (←)', () => pular(-PASSO)),
        aoVivo ? null : btn('avancar10', 'Avançar 10 segundos (→)', () => pular(PASSO)),
        btnProximo,
        el('div', { class: 'volume' }, btnSom, faixaVolume),
        btnVivo,
        el('div', { class: 'espaco' }),
        btnLegenda,
        btnQualidade,
        btnPip,
        btnTv,
        btnTela)));

  const caixa = el('div', { class: 'player' }, video.elemento ?? video, cobertura, avisoCentro, caixaErro, caixaProximo);
  document.body.append(caixa);
  document.body.style.overflow = 'hidden';
  // Veio de outro canal que estava em tela cheia (Android, computador): tenta continuar nela.
  // Sem alarde se o navegador não deixar — a pessoa ainda tem o botão de tela cheia.
  if (vindoDeOutroCanal?.telaCheia && caixa.requestFullscreen) {
    // Em navegador antigo (TVs de alguns anos) a chamada não devolve promessa: daí o `?.`.
    try { caixa.requestFullscreen({ navigationUI: 'hide' })?.catch?.(() => { /* fica na janela */ }); } catch { /* fica na janela */ }
  }
  // Teclas de mídia do controle remoto e botão Voltar da TV.
  window.playtechvipPlayer = {
    fechar: () => fechar(),
    alternar: () => alternar(),
    tocar: () => { tentarTocar(); },
    pausar: () => video.pause(),
    parar: () => fechar(),
    avancar: () => pular(30),
    voltar: () => pular(-30),
  };

  // ---------- Fonte do vídeo ----------
  const semSuporteNativo = () => !video.canPlayType('application/vnd.apple.mpegurl');
  // O Chrome (e o Edge, e o navegador do Android) passou a tocar HLS por conta própria, e aí
  // `semSuporteNativo` deixou de valer para ele: o canal ia pelo player do navegador, que fica
  // colado no ao vivo — medido aqui, 4,6 s de reserva, contra os 18 s do hls.js — e não obedece
  // a distância, o cuidado com a reserva nem a recuperação que este arquivo configura. Nesses
  // navegadores o hls.js continua sendo o motor, como era antes de eles mudarem. O player do
  // próprio aparelho fica para quem ele é o melhor caminho: iPhone, Safari e Smart TV.
  const chromeDeNavegador = () => /Chrom(e|ium)\//.test(navigator.userAgent) && !TV_COM_PLAYER_PROPRIO.test(navigator.userAgent);

  /**
   * O navegador diz que toca HLS sozinho — mas disse a verdade?
   *
   * `canPlayType('application/vnd.apple.mpegurl')` é pergunta de resposta frouxa: o Chrome
   * responde "maybe" sem saber tocar HLS, e nesse caso o player ia pelo caminho nativo e ficava
   * na tela preta. Em vez de adivinhar pelo nome do navegador, a plataforma confere o fato: se
   * em alguns segundos o vídeo não carregou nem o cabeçalho, o suporte nativo era conversa e o
   * hls.js assume. Quem fala a verdade (Safari, iPhone) não é penalizado — lá carrega antes
   * disso e nada acontece.
   */
  let conferindoNativo = false;
  function conferirSuporteNativo() {
    if (dados.fonte.tipo !== 'hls' || video.nativo === 'avplay' || conferindoNativo) return;
    conferindoNativo = true;
    setTimeout(async () => {
      conferindoNativo = false;
      if (fechado || hls || video.readyState >= 1) return;
      const H = await carregarHls();
      if (!H?.isSupported()) return;      // sem hls.js não há para onde cair: fica como está
      usarHls(H);
    }, 6000);
  }

  function usarHls(H) {
    // Se o caminho nativo já tinha posto um `src`, ele precisa sair antes: hls.js alimenta o
    // vídeo por MSE, e os dois disputando o mesmo elemento dão tela preta sem erro nenhum.
    if (video.getAttribute('src')) { video.removeAttribute('src'); video.load?.(); }
    // Buffer do ao vivo: é o que decide se o canal atravessa um engasgo da rede sem parar.
    //
    // `maxBufferLength` é quanto vídeo o player guarda ADIANTADO — o "cache" que faz a imagem
    // continuar enquanto a rede falha. Eram 20 s para tudo; no ao vivo passa a 60 s, que é o
    // que a janela da lista permite guardar.
    //
    // A distância da ponta é o segundo ajuste (ver `liveSyncDuration` abaixo): no padrão do
    // hls.js o player fica colado no ao vivo e qualquer atraso o alcança; a 20 s, ele tem esses
    // 20 s inteiros de folga para absorver oscilação. É a troca que a operação pediu: um pouco
    // mais de atraso em relação ao ar, em nome de não travar.
    //
    // Medido com a origem cortada no meio da transmissão: com os 20 s de buffer de antes o canal
    // ficava 14 s na tela depois da queda; com estes, 21 s.
    //
    // Canal de TV não é videochamada: ninguém percebe vinte segundos de atraso, e todo mundo
    // percebe a imagem congelando.
    const distancia = atraso || 20;
    hls = new H({
      lowLatencyMode: aoVivo,
      enableWorker: true,
      backBufferLength: aoVivo ? 30 : 90,
      maxBufferLength: aoVivo ? 60 : 20,
      // A que distância da ponta o player se mantém, em SEGUNDOS: 20 s atrás do ao vivo, com
      // teto de 30. Antes isto era contado em pedaços (5 e 8), e a conta só fechava enquanto
      // todo pedaço tivesse 4 s — com os pedaços iniciais de 2 s de um canal recém-ligado,
      // "5 pedaços" viravam 10 s e o player ia para mais perto da ponta justamente na hora em
      // que a folga é menor. Em segundos, a distância é a mesma seja qual for o pedaço.
      // O teto fica abaixo da janela da lista (8 pedaços de 4 s = 32 s): passar dela seria
      // pedir pedaço que o servidor já apagou.
      //
      // Canal com atraso escolhido no painel (TV aberta): a distância é a que o servidor mandou,
      // e a lista desse canal guarda o atraso mais 14 s — o teto fica 4 s antes do fim dela.
      ...(aoVivo ? { liveSyncDuration: distancia, liveMaxLatencyDuration: distancia + 10 } : {}),
    });
    hls.on(H.Events.ERROR, (_e, info) => {
      if (!info.fatal) return;
      // Erro fatal de rede ou de mídia não é motivo para desistir: canal ao vivo cai e volta o
      // tempo todo. Mas também não pode virar laço apertado — `startLoad()` chamado sem parar
      // martela o servidor e nunca sai do lugar. Quem conta as tentativas e espera entre elas é
      // o vigia, que vale para os dois motores.
      if (info.type === H.ErrorTypes.NETWORK_ERROR || info.type === H.ErrorTypes.MEDIA_ERROR) {
        vigia.forcar();
        return;
      }
      mostrarErro('Não conseguimos manter a transmissão. Tente abrir de novo.');
    });
    hls.on(H.Events.MANIFEST_PARSED, () => { tentarTocar(); });
    // Canal ao vivo tocado pelo hls.js: se começou com pouca reserva (canal que estava frio), ela
    // é reconstruída aos poucos (ver ritmo.js). No player nativo do iPhone e das TVs quem cuida
    // do ritmo é o próprio aparelho, e ali não se mexe.
    //
    // Isto liga AQUI, quando o hls.js assume o vídeo. Ficava numa linha que rodava antes de a
    // fonte ser ligada, quando ainda não havia hls.js: o cuidado nunca entrava em ação.
    //
    // Canal com atraso: a reserva boa é a do atraso (menos o pedaço que o servidor ainda está
    // gravando), então o canal que começou perto da ponta vai recuando até lá.
    pararRitmo();
    pararRitmo = aoVivo ? cuidarDaReserva(video, atraso ? { baixaS: atraso - 14, boaS: atraso - 8 } : undefined) : () => {};
    diagnostico.ligarHls(hls, H);
    hls.loadSource(absoluto(dados.fonte.url));
    hls.attachMedia(video);
  }

  async function ligarFonte() {
    // O AVPlay toca HLS e MP4 direto, sem hls.js.
    if (video.nativo === 'avplay') {
      video.src = absoluto(dados.fonte.url);
      return;
    }
    if (dados.fonte.tipo === 'hls' && (semSuporteNativo() || chromeDeNavegador())) {
      const H = await carregarHls();
      if (H?.isSupported()) { usarHls(H); return; }
    }
    video.src = absoluto(dados.fonte.url);
    tentarTocar();
    conferirSuporteNativo();
  }

  // ---------- Começar a tocar sozinho ----------
  // A regra (tocar mudo quando o navegador bloqueia o som, e devolver o som em seguida) mora em
  // autoplay.js, para poder ser testada num navegador com a reprodução automática bloqueada —
  // que é a situação do iPhone. Aqui fica só o convite na tela.
  let avisoDeSom = null;
  // Pausa que a pessoa pediu. Sem isto, o código que insiste para o canal tocar brigaria com
  // quem simplesmente quer pausar: ela aperta pausa, ele manda tocar de novo.
  let pausouDeProposito = false;
  const tentarTocar = () => {
    pausouDeProposito = false;
    return iniciarReproducao(video, {
      cancelado: () => fechado,
      pausouDeProposito: () => pausouDeProposito,
      aoPrecisarDeToque: mostrarAvisoDeSom,
      aoVoltarOSom: tirarAvisoDeSom,
    });
  };

  function mostrarAvisoDeSom() {
    if (avisoDeSom || fechado) return;
    avisoDeSom = el('button', { class: 'btn primario aviso-som' }, icone('som'), 'Toque para ativar o som');
    avisoDeSom.addEventListener('click', (e) => {
      e.stopPropagation();
      video.muted = false;
      video.play().catch(() => {});
      tirarAvisoDeSom();
    });
    caixa.append(avisoDeSom);
  }
  function tirarAvisoDeSom() { avisoDeSom?.remove(); avisoDeSom = null; }

  // ---------- Vigia da reprodução: nada pode ficar travado ----------
  // A lógica (detectar parada, subir o remédio, esperar entre tentativas) mora em vigia.js, para
  // poder ser testada com um <video> e um HLS de verdade. Aqui ficam só os remédios, que
  // dependem do motor: no iPhone não há hls.js, então os passos 2 e 3 caem direto no último.

  /** Refaz a fonte do zero, guardando onde estava. É o último recurso, e o único do iPhone. */
  async function religarFonte() {
    const posicao = video.currentTime;
    pararRitmo();
    pararRitmo = () => {};
    try { hls?.destroy(); } catch { /* segue */ }
    hls = null;
    try { video.removeAttribute('src'); video.load?.(); } catch { /* segue */ }
    await ligarFonte();
    if (!aoVivo && posicao > 1) {
      video.addEventListener('loadedmetadata', () => {
        try { video.currentTime = posicao; } catch { /* o arquivo ainda não aceitou o salto */ }
      }, { once: true });
    }
    tentarTocar();
  }


  // Travamento: o aparelho avisa o servidor quando o vídeo volta (ou quando a pessoa fecha ainda
  // travado), com quanto tempo ficou parado e a velocidade que mediu. O servidor cruza com o que
  // viu no canal e em si mesmo e diz, no painel (Monitoramento), de onde veio o problema.
  //
  // Conta como travamento só o que o vigia teve de socorrer (estado 'tentando'): a parada de um
  // segundo que se resolve sozinha não é. E o 'voltou' só chega depois de RECUPERADO_MS andando
  // sem parar — esse tempo sai da conta.
  //
  // Junto vão as medidas que só o aparelho tem (diagnostico.js): quanto vídeo já estava baixado,
  // a que velocidade os pedaços vinham chegando, os erros do player e um teste de conexão feito
  // na hora. É com elas que o servidor diz a causa com prova, em vez de por eliminação.
  const PARADO_MS = 6000;
  const RECUPERADO_MS = 8000;
  let travadoDesde = null;
  let socorrido = false;
  const avisarTravamento = (fechou = false, voltou = false) => {
    if (travadoDesde === null || !socorrido) { travadoDesde = null; socorrido = false; diagnostico.esquecer(); return; }
    const acabou = Date.now() - (voltou ? RECUPERADO_MS : 0);
    const segundos = Math.max(1, Math.round((acabou - travadoDesde) / 1000));
    travadoDesde = null;
    socorrido = false;
    const conexao = navigator.connection;
    const mbpsHls = hls?.bandwidthEstimate ? hls.bandwidthEstimate / 1e6 : null;
    const mbps = mbpsHls ?? (conexao?.downlink || null);
    const rede = conexao?.type && conexao.type !== 'unknown' ? conexao.type : conexao?.effectiveType ?? null;
    // O teste de conexão pode estar terminando: espera um pouco por ele (menos, se a pessoa está
    // fechando o player) e diz ao servidor há quanto tempo o travamento acabou.
    diagnostico.relatorio({ esperarMs: fechou ? 1500 : 5000 }).catch(() => null).then((prova) => {
      const atraso = Math.max(0, Math.round((Date.now() - acabou) / 1000));
      return api.post('/play/travamento', { sessao_id: dados.sessao_id, segundos, mbps, rede, fechou, atraso_s: atraso, ...(prova ? { prova } : {}) });
    }).catch(() => { /* aviso é bônus */ });
  };
  // Para onde o ao vivo volta depois de parar (e no botão "Voltar ao vivo"): a um segundo da
  // ponta. Em canal com atraso, para a distância combinada — voltar para a ponta jogaria fora a
  // reserva justamente depois de um travamento. Se o player já está mais perto do que isso,
  // anda um segundo para a frente, que é o que tira o vídeo de cima de um trecho ruim.
  const pontoAoVivo = (fim) => (atraso && hls ? Math.max(video.currentTime + 1, fim - atraso) : Math.max(0, fim - 1));
  const vigia = vigiarReproducao(video, {
    aoVivo,
    paradoMs: PARADO_MS,
    recuperadoMs: RECUPERADO_MS,
    remedios: [
      // 1. Empurrão: no ao vivo, de volta para a ponta; no sob demanda, meio segundo à frente.
      () => {
        const s = video.seekable;
        const fim = s?.length ? s.end(s.length - 1) : null;
        try { video.currentTime = aoVivo && fim !== null ? pontoAoVivo(fim) : video.currentTime + 0.5; } catch { /* ainda não dá */ }
        tentarTocar();
      },
      // 2 e 3. A recuperação do próprio hls.js, quando é ele quem está tocando.
      () => (hls ? hls.recoverMediaError() : religarFonte()),
      () => { if (!hls) return religarFonte(); hls.stopLoad(); hls.startLoad(); return undefined; },
      // 4 em diante: refazer a fonte inteira.
      () => religarFonte(),
    ],
    aoMudar: ({ estado, passo }) => {
      if (estado === 'travado' && travadoDesde === null) travadoDesde = Date.now();
      if (estado === 'tentando') { socorrido = true; diagnostico.travou(); }
      if (estado === 'voltou') avisarTravamento(false, true);
      if (estado === 'desistiu') avisarTravamento();
      if (estado === 'voltou') { avisoCentro.classList.add('oculto'); avisoCentro.replaceChildren(el('div', { class: 'rodinha' })); return; }
      if (estado === 'desistiu') { mostrarErro('A reprodução parou e não voltou. Tente de novo em instantes.'); return; }
      avisoCentro.classList.remove('oculto');
      // Depois de algumas tentativas, dizer o que está havendo: rodinha muda por um minuto é o
      // que faz a pessoa achar que o aplicativo morreu.
      if (passo >= 3) {
        avisoCentro.replaceChildren(el('div', { class: 'rodinha' }),
          el('div', { class: 'pequeno mudo', style: 'margin-top:12px;text-align:center' }, 'Reconectando…'));
      }
    },
  });


  // ---------- Controles ----------
  const alternar = () => { if (video.paused) tentarTocar(); else { pausouDeProposito = true; video.pause(); } };
  const pular = (s) => { if (!aoVivo && Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration - 0.5, Math.max(0, video.currentTime + s)); };
  const voltarAoVivo = () => {
    const fim = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : null;
    if (fim) video.currentTime = pontoAoVivo(fim);
    tentarTocar();
  };
  const elVideo = () => (video.elemento ?? video);
  async function telaCheia() { await alternarTelaCheia(caixa, elVideo()); }
  const marcarBotao = () => btnTela.replaceChildren(icone(naTelaCheia(elVideo()) ? 'telaSair' : 'tela'));
  // No iPhone quem muda de estado é o <video>, não o documento: sem ouvir os eventos dele, o
  // ícone ficaria mentindo depois de sair da tela cheia pelo player da Apple.
  // Guardados para sair junto com o player: sem remover, cada abrir/fechar deixava dois
  // ouvintes presos no documento, apontando para um player que não existe mais. Em uma noite
  // de zapeada são centenas.
  const EVENTOS_TELA = ['fullscreenchange', 'webkitfullscreenchange'];
  for (const evento of EVENTOS_TELA) document.addEventListener(evento, marcarBotao);
  for (const evento of ['webkitbeginfullscreen', 'webkitendfullscreen']) {
    elVideo()?.addEventListener?.(evento, marcarBotao);
  }

  const fecharMenu = () => { menuAberto?.remove(); menuAberto = null; };
  function abrirMenu(titulo2, itens) {
    fecharMenu();
    const m = el('div', { class: 'menu-flutuante', onclick: (e) => e.stopPropagation() }, el('h4', {}, titulo2),
      itens.map(({ rotulo, detalhe, ligado, fn }) => el('button', { class: ligado ? 'on' : '', onclick: () => { fn(); fecharMenu(); } },
        el('span', {}, rotulo), detalhe ? el('span', { class: 'mini mudo' }, detalhe) : ligado ? icone('certo', 15) : null)));
    caixa.append(m);
    menuAberto = m;
  }

  const LEMBRETE = 'playtechvip.qualidade';

  /** Troca a versão do arquivo (SD, HD, Full HD, 4K) continuando de onde parou. */
  function trocarVersao(item) {
    if (!item?.url || item.bloqueada || item.atual) return;
    const posicao = video.currentTime;
    const tocando = !video.paused;
    avisoCentro.classList.remove('oculto');
    const retomar = () => {
      try { video.currentTime = posicao; } catch { /* o arquivo ainda não aceitou o salto */ }
      if (tocando) tentarTocar();
      avisoCentro.classList.add('oculto');
    };
    video.addEventListener('loadedmetadata', retomar, { once: true });
    video.src = absoluto(item.url);
    video.load?.();
    for (const q of dados.qualidades ?? []) q.atual = q === item;
    dados.fonte.qualidade = item.qualidade;
    dados.fonte.url = item.url;
    if (seloQualidade) {
      seloQualidade.textContent = rotuloQualidade(item.qualidade);
      seloQualidade.classList.toggle('ultra', item.qualidade === '4k');
    }
    try { localStorage.setItem(LEMBRETE, item.qualidade); } catch { /* navegador sem armazenamento */ }
    toast(`Qualidade: ${item.rotulo ?? rotuloQualidade(item.qualidade)}`);
  }

  /** Na abertura, respeita a qualidade que o assinante escolheu da última vez. */
  function aplicarPreferencia() {
    let preferida = null;
    try { preferida = localStorage.getItem(LEMBRETE); } catch { /* sem armazenamento */ }
    const alvo = (dados.qualidades ?? []).find((q) => q.qualidade === preferida && !q.bloqueada && !q.atual);
    if (alvo) {
      dados.fonte.qualidade = alvo.qualidade;
      dados.fonte.url = alvo.url;
      for (const q of dados.qualidades) q.atual = q === alvo;
      if (seloQualidade) {
        seloQualidade.textContent = rotuloQualidade(alvo.qualidade);
        seloQualidade.classList.toggle('ultra', alvo.qualidade === '4k');
      }
    }
  }

  function menuQualidade() {
    const itens = [];
    const versoes = dados.qualidades ?? [];
    if (!hls?.levels?.length && versoes.length) {
      // Sob demanda: cada versão é um arquivo próprio, do 4K ao SD.
      for (const q of versoes) {
        const linhas = q.linha ?? LINHAS_QUALIDADE[q.qualidade] ?? '';
        itens.push({
          rotulo: q.rotulo ?? rotuloQualidade(q.qualidade),
          detalhe: q.bloqueada ? 'plano superior' : [linhas, q.largura && q.altura ? `${q.largura}×${q.altura}` : null].filter(Boolean).join(' · '),
          ligado: Boolean(q.atual),
          fn: () => (q.bloqueada
            ? toast('Seu plano não inclui esta qualidade. Veja os planos em Minha conta.', true)
            : trocarVersao(q)),
        });
      }
    } else if (hls?.levels?.length) {
      itens.push({ rotulo: 'Automática', detalhe: hls.autoLevelEnabled && hls.currentLevel >= 0 ? `${hls.levels[hls.currentLevel]?.height}p` : null,
        ligado: hls.autoLevelEnabled, fn: () => { hls.currentLevel = -1; } });
      hls.levels.forEach((n, i) => itens.push({
        rotulo: `${n.height}p`,
        detalhe: n.bitrate ? `${Math.round(n.bitrate / 1000)} kbps` : null,
        ligado: !hls.autoLevelEnabled && hls.currentLevel === i,
        fn: () => { hls.currentLevel = i; },
      }));
    } else {
      itens.push({ rotulo: rotuloQualidade(dados.fonte.qualidade) || 'Qualidade do arquivo', detalhe: 'versão única', ligado: true, fn: () => {} });
    }
    itens.push({ rotulo: 'Velocidade normal', ligado: video.playbackRate === 1, fn: () => { video.playbackRate = 1; } });
    for (const r of [1.25, 1.5, 2]) itens.push({ rotulo: `Velocidade ${String(r).replace('.', ',')}×`, ligado: video.playbackRate === r, fn: () => { video.playbackRate = r; } });
    abrirMenu('Qualidade e velocidade', itens);
  }

  function menuLegendas() {
    const faixas = [...video.textTracks];
    const itens = [{ rotulo: 'Desligadas', ligado: faixas.every((f) => f.mode !== 'showing'), fn: () => faixas.forEach((f) => { f.mode = 'disabled'; }) }];
    faixas.forEach((f, i) => itens.push({
      rotulo: f.label || f.language || `Legenda ${i + 1}`,
      ligado: f.mode === 'showing',
      fn: () => faixas.forEach((x, j) => { x.mode = j === i ? 'showing' : 'disabled'; }),
    }));
    abrirMenu('Legendas', itens);
  }

  for (const l of dados.legendas ?? []) {
    const faixa = el('track', { kind: 'subtitles', label: l.rotulo, srclang: l.idioma, src: absoluto(l.url), ...(l.padrao ? { default: true } : {}) });
    video.append(faixa);
  }

  // ---------- Barra de tempo ----------
  const duracaoAtual = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration
    : (video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0));

  function pintarTempo() {
    const d = duracaoAtual();
    const p = d ? Math.min(100, (video.currentTime / d) * 100) : 0;
    feito.style.width = `${p}%`;
    bolinha.style.left = `${p}%`;
    if (video.buffered.length) buffer.style.width = `${Math.min(100, (video.buffered.end(video.buffered.length - 1) / (d || 1)) * 100)}%`;
    agora.textContent = aoVivo ? relogio(video.currentTime) : relogio(video.currentTime);
    if (!aoVivo) total.textContent = relogio(d);
    trilho.setAttribute('aria-valuetext', `${relogio(video.currentTime)} de ${aoVivo ? 'ao vivo' : relogio(d)}`);
  }

  const posicaoDoClique = (e) => {
    const r = trilho.getBoundingClientRect();
    const x = (e.touches?.[0]?.clientX ?? e.clientX) - r.left;
    return Math.min(1, Math.max(0, x / r.width));
  };
  let arrastando = false;
  const buscar = (e) => {
    const d = duracaoAtual();
    if (!d) return;
    video.currentTime = posicaoDoClique(e) * d;
    pintarTempo();
  };
  trilho.addEventListener('pointerdown', (e) => { e.stopPropagation(); arrastando = true; trilho.setPointerCapture(e.pointerId); buscar(e); });
  trilho.addEventListener('pointermove', (e) => { if (arrastando) buscar(e); });
  trilho.addEventListener('pointerup', () => { arrastando = false; });
  trilho.addEventListener('keydown', (e) => {
    if (tipo === 'canal') return; // no canal ao vivo as setas trocam de canal (ver `teclas`)
    if (e.key === 'ArrowLeft') { pular(-PASSO); e.preventDefault(); }
    if (e.key === 'ArrowRight') { pular(PASSO); e.preventDefault(); }
  });

  // ---------- Eventos do vídeo ----------
  video.addEventListener('timeupdate', pintarTempo);
  // Parada curta que andou de novo sem socorro: não foi travamento, esquece o começo marcado.
  video.addEventListener('timeupdate', () => { if (travadoDesde !== null && !socorrido) travadoDesde = null; });
  video.addEventListener('timeupdate', () => diagnostico.andando());
  video.addEventListener('progress', pintarTempo);
  video.addEventListener('loadedmetadata', () => {
    pintarTempo();
    if (dados.retomar_s > 0 && !aoVivo) {
      video.currentTime = dados.retomar_s;
      toast(`Retomando de ${duracao(dados.retomar_s)}`);
    }
  });
  video.addEventListener('play', () => { btnTocar.replaceChildren(icone('pausar')); avisoCentro.classList.add('oculto'); });
  video.addEventListener('pause', () => { btnTocar.replaceChildren(icone('tocar')); mostrarControles(); salvar(); });
  video.addEventListener('waiting', () => avisoCentro.classList.remove('oculto'));
  video.addEventListener('playing', () => avisoCentro.classList.add('oculto'));
  video.addEventListener('volumechange', () => {
    btnSom.replaceChildren(icone(video.muted || video.volume === 0 ? 'mudo' : 'som'));
    faixaVolume.value = String(video.muted ? 0 : video.volume);
  });
  video.addEventListener('error', () => {
    // Canal ao vivo não ganha tela de erro no primeiro tropeço: a origem cai e volta, e o vigia
    // reconecta sozinho. Só depois de insistir é que vale avisar — e, no ao vivo, nem aí.
    if (aoVivo || !vigia.desistiu) { vigia.forcar(); return; }
    mostrarErro('Não conseguimos tocar este vídeo.');
  });
  video.addEventListener('ended', () => {
    salvar();
    if (dados.proximo_episodio) oferecerProximo();
    else fechar();
  });

  function mostrarErro(msg) {
    avisoCentro.classList.add('oculto');
    caixaErro.classList.remove('oculto');
    caixaErro.replaceChildren(el('div', { class: 'cartao', style: 'max-width:440px;text-align:center' },
      el('h2', {}, 'Não foi possível assistir'),
      el('p', { class: 'mudo' }, msg),
      el('div', { class: 'linha', style: 'justify-content:center' },
        el('button', { class: 'btn primario', onclick: () => { caixaErro.classList.add('oculto'); vigia.rearmar(); religarFonte(); } }, 'Tentar de novo'),
        el('button', { class: 'btn vazio', onclick: () => fechar() }, 'Voltar'))));
  }

  // ---------- Próximo episódio ----------
  function oferecerProximo() {
    const p = dados.proximo_episodio;
    let restam = 8;
    const contador = el('strong', {}, `${restam}s`);
    const t = setInterval(() => {
      restam -= 1;
      contador.textContent = `${restam}s`;
      if (restam <= 0) { clearInterval(t); irParaProximo(); }
    }, 1000);
    caixaProximo.classList.remove('oculto');
    caixaProximo.replaceChildren(
      el('div', { class: 'pequeno mudo' }, 'A seguir'),
      el('strong', {}, `T${p.temporada} E${p.numero} · ${p.nome}`),
      el('div', { class: 'linha entre', style: 'margin-top:10px' },
        el('button', { class: 'btn vazio pequeno', onclick: () => { clearInterval(t); caixaProximo.classList.add('oculto'); } }, 'Agora não'),
        el('button', { class: 'btn primario pequeno', onclick: () => { clearInterval(t); irParaProximo(); } }, 'Assistir ', contador)));
  }

  async function irParaProximo() {
    const p = dados.proximo_episodio;
    if (!p) return;
    await fechar({ silencioso: true });
    const saida = await tocar({ tipo: 'episodio', titulo_id: dados.info.titulo_id, episodio_id: p.id, aoFechar, aoTrocar });
    aoTrocar?.(saida);
  }

  // ---------- Sinal de vida e progresso ----------
  let ultimoSalvo = 0;
  const salvar = async () => {
    if (fechado || aoVivo || !dados.info.titulo_id) return;
    const pos = Math.floor(video.currentTime);
    if (Math.abs(pos - ultimoSalvo) < 5) return;
    ultimoSalvo = pos;
    try {
      await api.post('/play/ping', { sessao_id: dados.sessao_id, segundos: Math.floor(video.currentTime), posicao: pos, duracao: Math.floor(duracaoAtual()), qualidade: dados.fonte.qualidade ?? null });
    } catch { /* tenta no próximo ciclo */ }
  };

  const ping = async () => {
    if (fechado) return;
    try {
      await api.post('/play/ping', {
        sessao_id: dados.sessao_id,
        segundos: Math.floor(aoVivo ? (Date.now() - inicio) / 1000 : video.currentTime),
        ...(aoVivo || !dados.info.titulo_id ? {} : { posicao: Math.floor(video.currentTime), duracao: Math.floor(duracaoAtual()) }),
      });
    } catch (err) {
      if (err.status === 409) {
        fechar({ silencioso: true });
        toast('Esta tela foi encerrada em outro aparelho.', true);
      }
    }
  };
  const inicio = Date.now();
  pararPing = setInterval(ping, 30_000);
  const pararSalvar = setInterval(salvar, 15_000);

  // ---------- Esconder controles ----------
  function mostrarControles() {
    caixa.classList.remove('limpo');
    clearTimeout(esconder);
    esconder = setTimeout(() => { if (!video.paused && !menuAberto) caixa.classList.add('limpo'); }, 3500);
  }
  caixa.addEventListener('pointermove', mostrarControles);

  // ---------- Toque na tela ----------
  // Com o DEDO (celular e tablet), um toque só mostra ou esconde os controles; pausar e voltar a
  // tocar é com DOIS toques seguidos. Antes um toque já pausava — e quem encosta na tela quase
  // sempre quer ver os botões ou está começando a deslizar para trocar de canal: o canal parava
  // sem a pessoa pedir. Com o MOUSE continua o costume de todo player: um clique pausa e dois
  // cliques abrem a tela cheia.
  const DUPLO_TOQUE_MS = 350;
  const DUPLO_TOQUE_PX = 56;       // os dois toques têm de cair perto um do outro
  let dedoEm = 0;                  // quando o dedo encostou: diz se o clique veio do toque
  let estavaLimpo = false;         // os controles estavam escondidos quando o dedo encostou?
  let toqueAnterior = null;
  caixa.addEventListener('touchstart', () => {
    dedoEm = Date.now();
    // Guardado aqui porque o próprio toque já mexe o ponteiro, e isso mostra os controles antes
    // de o clique chegar — sem esta memória, o toque mostraria e esconderia na mesma hora.
    estavaLimpo = caixa.classList.contains('limpo');
  }, { passive: true });
  const veioDoDedo = () => Date.now() - dedoEm < 1000;
  caixa.addEventListener('click', (e) => {
    if (menuAberto) return fecharMenu();
    if (e.target !== video && e.target !== cobertura) return undefined;
    if (!veioDoDedo()) return alternar();
    const em = Date.now();
    const duplo = toqueAnterior && em - toqueAnterior.em <= DUPLO_TOQUE_MS
      && Math.hypot(e.clientX - toqueAnterior.x, e.clientY - toqueAnterior.y) <= DUPLO_TOQUE_PX;
    if (duplo) {
      toqueAnterior = null;
      mostrarControles();
      return alternar();
    }
    toqueAnterior = { em, x: e.clientX, y: e.clientY };
    // Pausado, os controles ficam sempre à vista: é por eles (ou com dois toques) que se volta a tocar.
    if (estavaLimpo || video.paused) mostrarControles();
    else { clearTimeout(esconder); caixa.classList.add('limpo'); }
    return undefined;
  });
  // Dois toques do dedo já pausam (acima): a tela cheia por duplo clique é só do mouse.
  video.addEventListener('dblclick', () => { if (!veioDoDedo()) telaCheia(); });
  mostrarControles();
  if (document.body.classList.contains('tv')) requestAnimationFrame(() => btnTocar.focus({ preventScroll: true }));

  // ---------- Teclado ----------
  const teclas = (e) => {
    // A tecla pode vir do controle remoto (evento disparado no documento, sem elemento alvo).
    if (e.target.matches?.('input, textarea, select')) return;
    const mapa = {
      ' ': () => alternar(), k: () => alternar(), ArrowLeft: () => pular(-PASSO), ArrowRight: () => pular(PASSO),
      j: () => pular(-30), l: () => pular(30), f: () => telaCheia(), m: () => { video.muted = !video.muted; },
      c: () => (dados.legendas?.length ? menuLegendas() : null),
      ArrowUp: () => { video.volume = Math.min(1, video.volume + 0.1); video.muted = false; },
      ArrowDown: () => { video.volume = Math.max(0, video.volume - 0.1); },
      Escape: () => (document.fullscreenElement ? document.exitFullscreen() : fechar()),
    };
    // Canal ao vivo: as setas de lado (que no ao vivo não tinham o que avançar) e as teclas de
    // canal do controle remoto trocam de canal.
    if (tipo === 'canal') {
      const proximo = () => trocarDeCanal(1);
      const anterior = () => trocarDeCanal(-1);
      Object.assign(mapa, { ArrowRight: proximo, ArrowLeft: anterior, PageUp: proximo, PageDown: anterior, ChannelUp: proximo, ChannelDown: anterior });
      if (e.keyCode === 427) mapa[e.key] = proximo;      // Samsung: canal +
      if (e.keyCode === 428) mapa[e.key] = anterior;     // Samsung: canal −
    }
    const fn = mapa[e.key] ?? (/^[0-9]$/.test(e.key) && !aoVivo
      ? () => { const d = duracaoAtual(); if (d) video.currentTime = (Number(e.key) / 10) * d; }
      : null);
    if (!fn) return;
    e.preventDefault();
    mostrarControles();
    fn();
  };
  document.addEventListener('keydown', teclas);

  // ---------- Trocar de canal sem sair do player ----------
  let trocando = false;
  /**
   * Vai para o canal vizinho na ordem da lista (a mesma da tela "Canais ao vivo").
   * Este player fecha e o seguinte abre por conta própria (`abrirOutroCanal`, fora daqui): o que
   * fica para trás não segura vídeo nem lista na memória, por mais que a pessoa zapeie.
   */
  async function trocarDeCanal(passo) {
    if (tipo !== 'canal' || trocando || fechado) return;
    trocando = true;
    const candidatos = await candidatosDeTroca(canalId, passo);
    if (!candidatos.length || fechado) { trocando = false; return; }
    const telaCheia = Boolean(document.fullscreenElement ?? document.webkitFullscreenElement);
    const cortina = cortinaDeTroca(candidatos[0]);
    await fechar({ silencioso: true });
    abrirOutroCanal({ candidatos, cortina, telaCheia, aoFechar, aoTrocar, encerrando });
  }
  const pararDeslize = tipo === 'canal' ? ligarDeslize(caixa, (passo) => trocarDeCanal(passo)) : () => {};
  if (tipo === 'canal' && !vindoDeOutroCanal) dicaDoDeslize();

  // ---------- Fechar ----------
  let resolverFim;
  const fim = new Promise((r) => { resolverFim = r; });
  // O aviso de "fechei" ao servidor, que corre por trás. A troca de canal espera por ele antes
  // de abrir o canal seguinte: no plano de uma tela, abrir antes de o servidor saber que a tela
  // anterior fechou daria "telas em uso" a cada deslize.
  let encerrando = Promise.resolve();

  async function fechar({ silencioso = false } = {}) {
    if (fechado) return;
    fechado = true;
    pararDeslize();
    // O vigia sai PRIMEIRO. Ele religa a fonte sozinho quando o vídeo não anda, e um player que
    // está saindo tem o vídeo parado por definição: deixá-lo correr durante o encerramento
    // reabriria a conversão de um canal que ninguém está mais vendo.
    vigia.parar();
    avisarTravamento(true);
    pararRitmo();
    clearInterval(pararPing);
    clearInterval(pararSalvar);
    clearTimeout(esconder);
    document.removeEventListener('keydown', teclas);
    for (const evento of EVENTOS_TELA) document.removeEventListener(evento, marcarBotao);

    // A TELA SAI NA HORA. Antes, o encerramento avisava o servidor e só então removia o player:
    // quem tocava em "voltar" com a rede ruim ficava olhando o canal, achando que o botão não
    // funcionou. Avisar o servidor é importante (libera a tela do plano), mas é trabalho de
    // bastidor — não pode segurar a pessoa na tela.
    const posicao = Math.floor(video.currentTime);
    const duracao = Math.floor(duracaoAtual());
    try { hls?.destroy(); } catch { /* segue */ }
    video.pause();
    video.destruir?.();
    video.removeAttribute('src');
    video.load();
    if (naTelaCheia(elVideo())) { try { await alternarTelaCheia(caixa, elVideo()); } catch { /* segue */ } }
    caixa.remove();
    document.body.style.overflow = '';
    window.playtechvipPlayer = null;
    if (!silencioso) aoFechar?.();
    resolverFim({ titulo_id: dados.info.titulo_id ?? null });

    // Agora sim, sem ninguém esperando.
    encerrando = (async () => {
      if (!aoVivo && dados.info.titulo_id && posicao > 5) {
        try {
          await api.post('/play/ping', { sessao_id: dados.sessao_id, segundos: posicao, posicao, duracao });
        } catch { /* segue */ }
      }
      try { await api.post('/play/fechar', { sessao_id: dados.sessao_id, motivo: 'fim' }); } catch { /* segue */ }
    })();
  }

  aplicarPreferencia();
  await ligarFonte();
  return fim;
}

const rotuloDoCanal = (c) => (c.numero ? `${c.numero} · ${c.nome}` : c.nome);

/**
 * Para onde a troca de canal pode ir: até três canais na mesma direção, na ordem da lista. Três,
 * e não um, para a troca seguir adiante quando o primeiro estiver fora do ar, em vez de devolver
 * a pessoa para a lista. Só o necessário de cada canal — a lista inteira não fica guardada.
 */
async function candidatosDeTroca(canalId, passo) {
  let lista = copia.ler('/tv/canais')?.canais;
  if (!lista?.length) {
    try { lista = (await buscarEGuardar('/tv/canais')).canais; } catch { lista = []; }
  }
  const candidatos = [];
  let de = canalId;
  for (let n = 0; n < 3; n += 1) {
    const c = vizinho(lista, de, passo);
    if (!c || Number(c.id) === Number(canalId) || candidatos.some((x) => x.id === c.id)) break;
    candidatos.push({ id: c.id, nome: c.nome, numero: c.numero });
    de = c.id;
  }
  return candidatos;
}

/**
 * O que cobre a tela entre um canal e o outro: fundo preto (para a lista de canais não piscar
 * por baixo) e o número e o nome do canal que vem, como numa TV.
 */
function cortinaDeTroca(canal) {
  const texto = el('strong', {}, rotuloDoCanal(canal));
  const fundo = el('div', { class: 'troca-fundo' });
  const selo = el('div', { class: 'troca-canal', role: 'status' }, el('span', { class: 'pequeno' }, 'Canal'), texto);
  document.body.append(fundo, selo);
  return {
    mostrar: (c) => { texto.textContent = rotuloDoCanal(c); },
    tirar: () => { fundo.remove(); selo.remove(); },
  };
}

/**
 * Abre o canal para onde a pessoa deslizou, depois que o player anterior saiu.
 *
 * Fica fora do `tocar` de propósito: assim nada do player que fechou (vídeo, hls.js, a tela
 * dele) continua preso na memória enquanto o canal novo toca.
 */
async function abrirOutroCanal({ candidatos, cortina, telaCheia, aoFechar, aoTrocar, encerrando }) {
  // Espera o servidor saber que a tela anterior fechou — mas não para sempre: com a rede ruim,
  // quatro segundos e segue (no pior caso, o aviso de "telas em uso" aparece e a pessoa decide).
  await Promise.race([encerrando, new Promise((r) => { setTimeout(r, 4000); })]);
  for (let i = 0; i < candidatos.length; i += 1) {
    const canal = candidatos[i];
    cortina.mostrar(canal);
    try {
      const saida = await tocar({
        tipo: 'canal', canal_id: canal.id, aoFechar, aoTrocar,
        aoAbrir: () => cortina.tirar(),
        vindoDeOutroCanal: { rotulo: rotuloDoCanal(canal), telaCheia },
      });
      cortina.tirar();
      // null: a pessoa cancelou a espera (ou deixou as telas como estavam). O player anterior já
      // saiu sem avisar a tela de baixo; avisa agora, para ela se redesenhar.
      if (saida === null) aoFechar?.();
      else aoTrocar?.(saida);
      return;
    } catch (err) {
      const foraDoAr = err instanceof ErroApi && err.detalhes?.motivo === 'fora_do_ar';
      if (foraDoAr && i + 1 < candidatos.length) {
        toast(`${canal.nome} está fora do ar. Indo para o próximo…`, true);
        continue;
      }
      cortina.tirar();
      // Assinatura vencida e PIN do perfil têm tela própria, que já foi chamada: não redesenha por cima.
      if (err?.status === 402 || err?.status === 423) return;
      toast(err?.message || 'Não foi possível trocar de canal agora.', true);
      aoFechar?.();
      return;
    }
  }
}

/** Uma vez por aparelho de toque: conta que dá para trocar de canal deslizando. */
function dicaDoDeslize() {
  const CHAVE = 'playtechvip.dica-deslize';
  try {
    if (document.body.classList.contains('tv') || !window.matchMedia?.('(pointer: coarse)').matches) return;
    if (localStorage.getItem(CHAVE)) return;
    localStorage.setItem(CHAVE, '1');
  } catch { return; }
  setTimeout(() => toast('Deslize para o lado para trocar de canal. Dois toques na tela pausam.'), 1800);
}

/**
 * Reprodução dentro do app nativo da Android TV: o ExoPlayer do aparelho abre em tela cheia,
 * com os controles nativos. A página continua cuidando da sessão (telas simultâneas) e de
 * guardar onde o assinante parou.
 */
async function tocarNativoAndroid(dados, { aoFechar }) {
  const aoVivo = Boolean(dados.ao_vivo);
  let ultimaPosicao = dados.retomar_s ?? 0;

  const anotarProgresso = (e) => {
    const segundos = Number(e.detail?.segundos) || 0;
    ultimaPosicao = segundos;
    if (!aoVivo && dados.info.titulo_id) {
      api.post('/play/ping', {
        sessao_id: dados.sessao_id,
        segundos,
        posicao: segundos,
        duracao: Math.round(Number(e.detail?.duracao) || dados.fonte.duracao_s || 0),
      }).catch(() => {});
    } else {
      api.post('/play/ping', { sessao_id: dados.sessao_id, segundos }).catch(() => {});
    }
  };
  window.addEventListener('tv:progresso-nativo', anotarProgresso);

  try {
    const fim = await tocarNoAndroidTV({
      url: absoluto(dados.fonte.url),
      titulo: dados.info.titulo,
      subtitulo: dados.info.subtitulo,
      aoVivo,
      posicao: dados.retomar_s ?? 0,
      sessaoId: dados.sessao_id,
    });
    ultimaPosicao = fim.segundos || ultimaPosicao;
  } finally {
    window.removeEventListener('tv:progresso-nativo', anotarProgresso);
    if (!aoVivo && dados.info.titulo_id && ultimaPosicao > 5) {
      await api.post('/play/ping', {
        sessao_id: dados.sessao_id,
        segundos: Math.round(ultimaPosicao),
        posicao: Math.round(ultimaPosicao),
        duracao: Math.round(dados.fonte.duracao_s || 0),
      }).catch(() => {});
    }
    await api.post('/play/fechar', { sessao_id: dados.sessao_id, motivo: 'fim' }).catch(() => {});
    aoFechar?.();
  }
  return { titulo_id: dados.info.titulo_id ?? null };
}

/**
 * Canal com fonte "embed": a PLAY TECH VIP abre o player público da própria emissora dentro da tela,
 * com os anúncios dela — por isso aqui não há controles nossos
 * (quem manda no vídeo é o player da emissora). A tela continua contando para o limite do plano.
 */
function tocarNoPlayerDaEmissora(dados, { aoFechar, aoTrocar, canalId }) {
  let fechado = false;
  let trocando = false;
  // Aqui não há deslize (quem recebe o toque é o player da emissora, dentro do quadro): a troca
  // de canal é pelas setas do topo e pelas teclas de canal do controle.
  const trocarDeCanal = async (passo) => {
    if (trocando || fechado) return;
    trocando = true;
    const candidatos = await candidatosDeTroca(canalId, passo);
    if (!candidatos.length || fechado) { trocando = false; return; }
    const telaCheia = Boolean(document.fullscreenElement ?? document.webkitFullscreenElement);
    const cortina = cortinaDeTroca(candidatos[0]);
    await fechar({ silencioso: true });
    abrirOutroCanal({ candidatos, cortina, telaCheia, aoFechar, aoTrocar, encerrando: Promise.resolve() });
  };
  const seta = (nomeIcone, rotulo, passo) => {
    const b = el('button', { class: 'pbtn', title: rotulo, 'aria-label': rotulo }, icone(nomeIcone));
    b.addEventListener('click', () => trocarDeCanal(passo));
    return b;
  };
  const quadro = el('iframe', {
    src: dados.fonte.url,
    allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
    allowfullscreen: true,
    referrerpolicy: 'origin-when-cross-origin',
    style: 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#000',
    title: dados.info.titulo,
  });

  const caixa = el('div', { class: 'player' }, quadro,
    el('div', { class: 'cobertura', style: 'background:linear-gradient(180deg, rgba(0,0,0,.8), transparent 18%);justify-content:flex-start;pointer-events:none' },
      el('div', { class: 'p-topo', style: 'pointer-events:auto' },
        (() => {
          const b = el('button', { class: 'pbtn', title: 'Voltar (Esc)', 'aria-label': 'Voltar' }, icone('voltar'));
          b.addEventListener('click', () => fechar());
          return b;
        })(),
        el('div', { class: 'info' },
          el('h2', {}, dados.info.titulo),
          el('div', { class: 'sub' }, dados.info.subtitulo ?? 'Ao vivo'),
          el('div', { class: 'linha', style: 'margin-top:6px' },
            el('span', { class: 'etiqueta vivo' }, 'AO VIVO'),
            dados.info.classificacao !== undefined ? etiquetaIdade(dados.info.classificacao) : null,
            el('span', { class: 'etiqueta', title: 'A transmissão é do player oficial da emissora' }, 'Player da emissora'))),
        canalId ? seta('voltar', 'Canal anterior', -1) : null,
        canalId ? seta('adiante', 'Próximo canal', 1) : null,
        (() => {
          const b = el('button', { class: 'btn pequeno vazio' }, icone('tela'), 'Tela cheia');
          // Aqui o conteúdo é o player da emissora dentro de um quadro: não há <video> nosso
          // para mandar a tela cheia, então no iPhone o botão de tela cheia é o da emissora.
          b.addEventListener('click', () => alternarTelaCheia(caixa, null));
          return b;
        })())));

  document.body.append(caixa);
  document.body.style.overflow = 'hidden';
  window.playtechvipPlayer = { fechar: () => fechar(), alternar: () => {}, parar: () => fechar() };

  const inicio = Date.now();
  const ping = setInterval(async () => {
    if (fechado) return;
    try {
      await api.post('/play/ping', { sessao_id: dados.sessao_id, segundos: Math.floor((Date.now() - inicio) / 1000) });
    } catch (err) {
      if (err.status === 409) { fechar(); toast('Esta tela foi encerrada em outro aparelho.', true); }
    }
  }, 30_000);

  const teclas = (e) => {
    if (e.key === 'Escape' && !document.fullscreenElement) fechar();
    if (!canalId) return;
    if (e.key === 'PageUp' || e.key === 'ChannelUp' || e.keyCode === 427) trocarDeCanal(1);
    if (e.key === 'PageDown' || e.key === 'ChannelDown' || e.keyCode === 428) trocarDeCanal(-1);
  };
  document.addEventListener('keydown', teclas);

  let resolverFim;
  const fim = new Promise((r) => { resolverFim = r; });
  async function fechar({ silencioso = false } = {}) {
    if (fechado) return;
    fechado = true;
    clearInterval(ping);
    document.removeEventListener('keydown', teclas);
    try { await api.post('/play/fechar', { sessao_id: dados.sessao_id, motivo: 'fim' }); } catch { /* segue */ }
    if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { /* segue */ } }
    caixa.remove();
    document.body.style.overflow = '';
    window.playtechvipPlayer = null;
    if (!silencioso) aoFechar?.();
    resolverFim({ titulo_id: null });
  }
  return fim;
}

/** Botão "Assistir" pronto, com o tratamento de erro padrão. */
export function botaoAssistir(rotulo, alvo, { classe = 'btn primario grande', aoFechar } = {}) {
  const b = el('button', { class: classe }, icone('tocar'), rotulo);
  b.addEventListener('click', () => acao(b, () => tocar({ ...alvo, aoFechar })));
  return b;
}
