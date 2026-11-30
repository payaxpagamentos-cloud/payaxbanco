import { api } from './api.js';
import { el, icone, toast, modal } from './ui.js';

/**
 * "Assistir na TV", como no YouTube.
 *
 * Dois caminhos, no mesmo botão do player:
 *  - para a TV que está com o app da PLAY TECH VIP aberto, na mesma conta (Samsung, LG, TCL/Android
 *    TV): o celular manda a ordem e a TV abre o canal sozinha (ver server/lib/controle-remoto.js);
 *  - AirPlay, no iPhone, iPad e Mac: para Apple TV e TVs com AirPlay (muitas Samsung, LG e TCL
 *    recentes). Quem transmite é o próprio iPhone; a TV não precisa do app.
 */

// ---------------------------------------------------------------- na TV: esperar ordens

const CHAVE_APARELHO = 'playtechvip.aparelho';

/** Um número deste aparelho, guardado: é por ele que o celular escolhe "esta TV". */
function idDoAparelho() {
  try {
    let id = localStorage.getItem(CHAVE_APARELHO);
    if (!id) {
      id = `tv-${crypto.getRandomValues(new Uint32Array(3)).join('-')}`;
      localStorage.setItem(CHAVE_APARELHO, id);
    }
    return id;
  } catch {
    return null; // sem armazenamento a TV não aparece na lista; o resto do app segue
  }
}

let escutando = false;

/**
 * Na TV: fica pedindo ordens ao servidor enquanto o app está aberto e com conta.
 * @param {{ nome: string, aoReceber: (ordem: object) => void, ativo: () => boolean }} opcoes
 */
export function escutarOrdens({ nome, aoReceber, ativo }) {
  const aparelho = idDoAparelho();
  if (escutando || !aparelho) return;
  escutando = true;
  const esperar = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
  (async () => {
    let falhas = 0;
    while (ativo()) {
      try {
        const r = await api.get(`/tv/controle/esperar?aparelho=${encodeURIComponent(aparelho)}&nome=${encodeURIComponent(nome)}`);
        falhas = 0;
        if (r?.ordem) aoReceber(r.ordem);
      } catch {
        // Sem rede ou servidor reiniciando: espera um pouco mais a cada falha, até 1 minuto.
        falhas += 1;
        await esperar(Math.min(60_000, 2_000 * 2 ** Math.min(falhas, 5)));
      }
    }
    escutando = false;
  })();
}

// ---------------------------------------------------------------- no celular: o botão

const temAirPlay = () => typeof window.WebKitPlaybackTargetAvailabilityEvent !== 'undefined';

/**
 * O botão "Assistir na TV" do player. Em TV ele não aparece.
 * @param {{ video: HTMLVideoElement, ordem: object, aoEnviar: () => void, criarBotao: Function }} opcoes
 *   ordem: o que a TV deve tocar ({ tipo: 'canal', canal_id } ou { tipo: 'filme', titulo_id }…)
 *   aoEnviar: chamado quando a TV recebeu (o player do celular fecha e libera a tela do plano)
 */
export function botaoTransmitir({ video, ordem, aoEnviar, criarBotao }) {
  if (document.body.classList.contains('tv')) return null;
  return criarBotao('transmitir', 'Assistir na TV', () => escolherTv({ video, ordem, aoEnviar }));
}

async function escolherTv({ video, ordem, aoEnviar }) {
  let tvs = [];
  try { tvs = (await api.get('/tv/controle/tvs')).tvs ?? []; } catch { /* mostra só o AirPlay */ }
  const airplay = temAirPlay() && typeof video?.webkitShowPlaybackTargetPicker === 'function';

  await modal('Assistir na TV', (fechar) => {
    const enviarPara = async (tv, botao) => {
      botao.disabled = true;
      try {
        await api.post('/tv/controle/enviar', { tv: tv.id, ...ordem });
        toast(`Abrindo na ${tv.nome}…`);
        fechar(true);
        aoEnviar?.();
      } catch (err) {
        toast(err.message, true);
        botao.disabled = false;
      }
    };
    const lista = tvs.map((tv) => {
      const b = el('button', { class: 'cartao fundo linha', style: 'gap:12px;width:100%;text-align:left;cursor:pointer;border:0;color:inherit;font:inherit' },
        el('span', { class: 'icone-tv', style: 'display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:rgba(255,255,255,.1);color:#fff' }, icone('tv')),
        el('div', {}, el('strong', {}, tv.nome), el('div', { class: 'pequeno mudo' }, 'Com a PLAY TECH VIP aberta')));
      b.addEventListener('click', () => enviarPara(tv, b));
      return b;
    });
    const botaoAirPlay = airplay ? el('button', { class: 'btn vazio bloco', style: 'margin-top:12px' }, icone('transmitir'), 'AirPlay (Apple TV e TVs compatíveis)') : null;
    botaoAirPlay?.addEventListener('click', () => {
      fechar(false);
      try { video.webkitShowPlaybackTargetPicker(); } catch { toast('O AirPlay não está disponível agora.', true); }
    });
    return [
      tvs.length
        ? el('div', { class: 'coluna', style: 'gap:8px' }, lista)
        : el('p', { class: 'mudo', style: 'margin:0' },
          'Nenhuma TV encontrada. Abra a PLAY TECH VIP na TV, entrando com esta mesma conta, e toque de novo em "Assistir na TV": ela aparece aqui.'),
      botaoAirPlay,
      el('div', { class: 'linha fim', style: 'margin-top:14px' }, el('button', { class: 'btn vazio', onclick: () => fechar(false) }, 'Fechar')),
    ];
  });
}
