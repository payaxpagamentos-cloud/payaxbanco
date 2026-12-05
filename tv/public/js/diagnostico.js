/**
 * Diagnóstico de travamento, do lado do aparelho.
 *
 * Quando o vídeo trava, a pergunta é "por quê?" — e boa parte da resposta só o aparelho tem:
 *  - havia vídeo já baixado quando a imagem parou? (se havia, o vídeo chegou: não foi a rede);
 *  - os últimos pedaços vinham chegando mais rápido ou mais devagar do que o canal toca?
 *  - a lista do canal continuou chegando, mas sem pedaço novo? (aí o defeito é no canal);
 *  - o player levou erro do servidor, ou ficou sem resposta?
 *  - e, na hora do travamento, um teste de conexão de verdade: quanto a resposta do servidor
 *    demora para chegar aqui e a que velocidade 256 KB descem.
 *
 * Este módulo junta essas medidas e as entrega prontas para irem no aviso do travamento
 * (POST /play/travamento). Quem decide a causa é o servidor, que cruza com o que ele próprio viu
 * (server/lib/monitoramento.js). Nada aqui muda a reprodução: é só olhar e anotar.
 *
 * Mora num arquivo só dele para ser testado sem navegador: o vídeo, o relógio e a rede entram
 * por parâmetro.
 */

const TEMPO_DA_IDA_MS = 5000;
const TEMPO_DO_LASTRO_MS = 8000;
const LASTRO_KB = 256;
const TETO_MBPS = 9999;

const mediana = (valores) => {
  const v = valores.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};
const uma = (n) => Math.round(n * 10) / 10;

/**
 * @param video       o <video> (ou o objeto do AVPlay que imita um)
 * @param urlDaSonda  endereço do teste de conexão, já com o token (`…/play/sonda?t=…`); sem
 *                    ele, o teste não é feito e o resto das medidas vai do mesmo jeito
 * @param motor       'nativo' | 'avplay' (vira 'hls' quando o hls.js é ligado)
 */
export function criarDiagnostico({
  video,
  urlDaSonda = null,
  motor = 'nativo',
  agora = () => Date.now(),
  buscar = (url, opcoes) => fetch(url, opcoes),
  documento = typeof document === 'undefined' ? null : document,
  navegador = typeof navigator === 'undefined' ? null : navigator,
} = {}) {
  const pedacos = [];   // últimos pedaços baixados: { em, ttfbMs, mbps, kbps }
  const erros = [];     // erros do player: { em, d, http }
  const quadros = [];   // contagem de quadros a cada poucos segundos: { em, perdidos, total }
  const paradas = [];   // vezes em que a lista chegou sem pedaço novo: { em, s }
  let ultimoSn = null;
  let listaMudouEm = 0;
  let foto = null;      // o que foi visto no instante em que o travamento foi socorrido
  let sonda = null;     // o teste de conexão em andamento (promessa)

  /** Liga as medidas que só o hls.js dá. Chamado de novo a cada vez que a fonte é refeita. */
  function ligarHls(hls, H) {
    motor = 'hls';
    hls.on(H.Events.FRAG_LOADED, (_e, d) => {
      const st = d?.frag?.stats ?? d?.stats;
      const l = st?.loading;
      if (!l || !(l.end > l.start) || !(st.total > 0)) return;
      const segundos = Number(d?.frag?.duration) || 0;
      pedacos.push({
        em: agora(),
        ttfbMs: Math.max(0, (l.first || l.start) - l.start),
        // Do pedido ao último byte: é a velocidade com que o vídeo de fato chegou.
        mbps: Math.min(TETO_MBPS, (st.total * 8) / (l.end - l.start) / 1000),
        kbps: segundos > 0 ? (st.total * 8) / segundos / 1000 : null,
      });
      if (pedacos.length > 8) pedacos.shift();
    });
    hls.on(H.Events.LEVEL_LOADED, (_e, d) => {
      const sn = d?.details?.endSN;
      if (!d?.details?.live || !Number.isFinite(sn)) return;
      const t = agora();
      if (sn !== ultimoSn || !listaMudouEm) { ultimoSn = sn; listaMudouEm = t; return; }
      // A lista chegou (a conexão está de pé) e não trouxe nada novo: o canal é que não andou.
      paradas.push({ em: t, s: (t - listaMudouEm) / 1000 });
      if (paradas.length > 40) paradas.shift();
    });
    hls.on(H.Events.ERROR, (_e, d) => {
      erros.push({ em: agora(), d: String(d?.details ?? ''), http: Number(d?.response?.code) || 0 });
      if (erros.length > 20) erros.shift();
    });
  }

  /** Vídeo já baixado à frente do ponto em que a imagem está (s). `null` se o motor não informa. */
  function reserva() {
    try {
      const b = video.buffered;
      if (!b || typeof b.length !== 'number') return null;
      const t = video.currentTime;
      for (let i = 0; i < b.length; i += 1) if (b.start(i) - 0.5 <= t && t <= b.end(i)) return Math.max(0, b.end(i) - t);
      return 0;
    } catch { return null; }
  }

  /** Chamado enquanto o vídeo anda (a cada `timeupdate`): guarda a contagem de quadros. */
  function andando() {
    const t = agora();
    if (quadros.length && t - quadros.at(-1).em < 5000) return;
    try {
      const q = video.getVideoPlaybackQuality?.();
      if (!q || !Number.isFinite(q.totalVideoFrames)) return;
      quadros.push({ em: t, perdidos: q.droppedVideoFrames || 0, total: q.totalVideoFrames });
      if (quadros.length > 5) quadros.shift();
    } catch { /* o aparelho não conta quadros */ }
  }

  /** Quadros descartados nos últimos segundos antes de parar. */
  function quadrosRecentes() {
    if (quadros.length < 2) return null;
    const total = quadros.at(-1).total - quadros[0].total;
    const perdidos = quadros.at(-1).perdidos - quadros[0].perdidos;
    return total > 0 && perdidos >= 0 ? { perdidos, total } : null;
  }

  /** Um pedido ao servidor, cronometrado. */
  async function pedir(kb, tempoMs) {
    const corte = new AbortController();
    const relogio = setTimeout(() => corte.abort(), tempoMs);
    const t0 = agora();
    try {
      const resp = await buscar(`${urlDaSonda}&kb=${kb}&n=${t0}`, { cache: 'no-store', signal: corte.signal });
      const ms = agora() - t0;
      if (!resp.ok) return { ms, http: resp.status };
      const bytes = kb ? (await resp.arrayBuffer()).byteLength : 0;
      return { ms, totalMs: agora() - t0, bytes };
    } catch {
      return { falha: corte.signal.aborted ? 'tempo' : 'rede' };
    } finally {
      clearTimeout(relogio);
    }
  }

  /**
   * O teste de conexão: uma ida e volta vazia (quanto a resposta do servidor demora para chegar
   * aqui) e depois 256 KB de lastro (a que velocidade desce). Roda uma vez por travamento.
   */
  async function sondar() {
    const r = { ms: null, mbps: null, falha: null };
    const ida = await pedir(0, TEMPO_DA_IDA_MS);
    if (ida.falha) { r.falha = ida.falha; return r; }
    r.ms = Math.round(ida.ms);
    if (ida.http) { r.falha = 'http'; return r; }
    const lastro = await pedir(LASTRO_KB, TEMPO_DO_LASTRO_MS);
    if (lastro.falha) r.falha = lastro.falha;
    else if (lastro.bytes > 0) r.mbps = uma(Math.min(TETO_MBPS, (lastro.bytes * 8) / Math.max(1, lastro.totalMs - r.ms) / 1000));
    return r;
  }

  /** O vigia começou a socorrer o vídeo: é a hora de tirar a foto e fazer o teste de conexão. */
  function travou() {
    if (foto) return;
    foto = {
      em: agora(),
      reserva_s: reserva(),
      oculto: documento?.visibilityState === 'hidden',
      online: navegador?.onLine !== false,
      quadros: quadrosRecentes(),
    };
    quadros.length = 0;
    sonda = urlDaSonda ? sondar().catch(() => null) : null;
  }

  /** A parada se resolveu sozinha, sem virar travamento: joga a foto fora. */
  function esquecer() { foto = null; sonda = null; }

  /**
   * As medidas do travamento que acabou, prontas para o aviso — ou `null` se não houve foto.
   * Espera o teste de conexão terminar por no máximo `esperarMs`.
   */
  async function relatorio({ esperarMs = 5000 } = {}) {
    const f = foto;
    const s = sonda;
    esquecer();
    if (!f) return null;
    const medida = s ? await Promise.race([s, new Promise((ok) => { setTimeout(() => ok(null), esperarMs); })]) : null;
    const antes = pedacos.filter((x) => x.em <= f.em).slice(-3);
    const doTravamento = erros.filter((e) => e.em >= f.em - 30_000 && e.d);
    const juntos = new Map();
    for (const e of doTravamento) {
      const chave = `${e.d}|${e.http}`;
      juntos.set(chave, { d: e.d, http: e.http, n: (juntos.get(chave)?.n ?? 0) + 1 });
    }
    const parada = Math.max(0, ...paradas.filter((x) => x.em >= f.em - 30_000).map((x) => x.s));
    const kbps = mediana(pedacos.map((x) => x.kbps));
    return {
      motor,
      reserva_s: f.reserva_s === null ? null : uma(f.reserva_s),
      lista_parada_s: motor === 'hls' ? uma(parada) : null,
      kbps_canal: kbps === null ? null : Math.round(kbps),
      oculto: f.oculto,
      online: f.online,
      pedacos: antes.length ? { n: antes.length, mbps: uma(mediana(antes.map((x) => x.mbps))), ttfb_ms: Math.round(mediana(antes.map((x) => x.ttfbMs))) } : null,
      quadros: f.quadros,
      sonda: medida,
      erros: [...juntos.values()].slice(0, 6),
    };
  }

  return { ligarHls, andando, travou, esquecer, relatorio };
}
