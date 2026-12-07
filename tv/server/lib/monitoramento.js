'use strict';

/**
 * Monitoramento: quando um vídeo trava, de onde veio o problema?
 *
 * A regra da casa: ninguém é apontado sem prova. Cada travamento vira uma lista de PROVAS — o
 * que foi medido, de que lado — e a causa só é dita quando alguma prova a sustenta. Sem prova,
 * o travamento fica como "sem causa comprovada", em vez de ir para a conta do assinante.
 *
 * De onde saem as provas:
 *  - do CANAL (o sinal do fornecedor): a conversão para de receber vídeo — a lista do canal para
 *    de ganhar pedaço novo — ou cai e reconecta. O servidor vê sozinho, olhando a pasta do canal
 *    a cada 5 s; e o aparelho também conta quando recebe a lista sem pedaço novo;
 *  - do SERVIDOR: processador no teto, memória no fim ou o próprio programa respondendo devagar,
 *    medidos a cada 10 s; e erro 5xx respondido ao aparelho;
 *  - da REDE do nosso lado: vários assinantes travando juntos, em canais diferentes, com o
 *    servidor folgado — o que eles têm em comum é o link de saída ou a rede;
 *  - do CAMINHO até o assinante: os pedidos daquele aparelho param de chegar ao servidor (a
 *    conexão dele caiu), os pedaços chegam mais devagar do que o canal toca, o teste de conexão
 *    que o aparelho faz na hora do travamento demora ou falha — tudo isso enquanto o servidor
 *    entregava vídeo normalmente às outras telas;
 *  - do APARELHO: havia vídeo já baixado e a imagem parou assim mesmo, ou ele descartava quadros.
 *
 * O aparelho avisa quando travou (POST /play/travamento, ao destravar ou ao fechar travado), com
 * as medidas que tirou (public/js/diagnostico.js), e o servidor cruza com o que viu. O resultado
 * fica na tabela `travamentos` (7 dias) e aparece no painel, em Monitoramento.
 *
 * As medidas do servidor, os acontecimentos dos canais e os pedidos de cada tela ficam em
 * memória: reiniciar o servidor zera o gráfico, mas não os travamentos já classificados.
 */

const fs = require('node:fs');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const config = require('../config');
const aovivo = require('./aovivo');

const AMOSTRA_MS = 10_000;
const CANAIS_MS = 5_000;
const GUARDA_AMOSTRAS = 6 * 60 * 3; // 3 horas de amostras de 10 s, para classificar
const GUARDA_MINUTOS = 24 * 60;     // 24 horas de minutos, para o gráfico
const GUARDA_EVENTOS_MS = 24 * 3600_000;
const DIAS_DE_TRAVAMENTO = 7;

/** Acima disto o servidor é dado como sobrecarregado (o assinante sente). */
const LIMITES = { processador: 90, atrasoMs: 400, memoriaLivreMB: 300 };

/** Uma tela que passa este tempo sem pedir lista nem pedaço perdeu o contato com o servidor. */
const SILENCIO_MS = 12_000;
/** O aparelho recebeu a lista este tempo todo sem pedaço novo: o canal não estava sendo produzido. */
const LISTA_PARADA_S = 12;
/** Travamentos de assinantes diferentes a menos disto um do outro contam como "juntos". */
const JANELA_GRUPO_MS = 60_000;

const amostras = [];   // { em, processador, atrasoMs, memoriaLivreMB, discoLivreGB, saidaMbps, conversoes, pedidos, telas }
const minutos = [];    // { em (início do minuto), processador (máx), atrasoMs (máx), memoriaLivreMB (mín), saidaMbps (máx) }
const eventos = [];    // { canal_id, tipo: 'sinal_parou'|'conversao_caiu', inicio, fim, detalhe }
const abertos = new Map(); // canal_id → evento 'sinal_parou' em andamento
// Sinal chegando com perda de pacotes (imagem quadriculada, verde ou preta para todo mundo
// naquele canal): por canal, enquanto dura (evento 'sinal_com_perda'), e o episódio geral,
// quando são vários canais ao mesmo tempo — aí o defeito não é de um canal, é do caminho.
const comPerda = new Map();   // canal_id → evento 'sinal_com_perda' em andamento
const episodios = [];         // { inicio, fim, canais (máx. ao mesmo tempo), pacotes, entradaMbps (máx.), convertendo (máx.), descartados }
let episodio = null;
const tentativasVistas = new Map();
// Pedidos de vídeo de cada tela (lista e pedaços do ao vivo): quando ela pediu pela última vez e
// os intervalos em que ficou muda. É o que diz, sem depender do aparelho, se a conexão dele com
// o servidor caiu — e quantas outras telas seguiam recebendo vídeo no mesmo instante.
const telas = new Map();   // sessaoId → { primeiro, ultimo, silencios: [{ de, ate }] }
let contagem = { pedidos: 0, telas: new Set() };
let ligado = false;
let atraso = null;
let cpuAntes = null;
let appAntes = null;
let redeAntes = null;
let udpAntes = null;

// ---------------------------------------------------------------- servidor

/** Uso do processador (% do que a máquina ou o contêiner permite), entre uma leitura e outra. */
function lerProcessador() {
  const { nucleos } = aovivo.recursos();
  let usadoUs = null;
  try {
    // Contêiner: o tempo de CPU do próprio contêiner, que é o que o limite (cpu.max) mede.
    const m = /usage_usec\s+(\d+)/.exec(fs.readFileSync('/sys/fs/cgroup/cpu.stat', 'utf8'));
    if (m) usadoUs = Number(m[1]);
  } catch { /* fora de contêiner */ }
  const agora = process.hrtime.bigint();
  if (usadoUs === null) {
    try {
      const [, ...v] = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).map(Number);
      const total = v.reduce((a, b) => a + b, 0);
      const ocioso = v[3] + (v[4] ?? 0);
      const antes = cpuAntes;
      cpuAntes = { total, ocioso, modo: 'proc' };
      if (!antes || antes.modo !== 'proc') return null;
      const dt = total - antes.total;
      return dt > 0 ? Math.round(100 * (1 - (ocioso - antes.ocioso) / dt)) : null;
    } catch { return null; }
  }
  const antes = cpuAntes;
  cpuAntes = { usadoUs, agora, modo: 'cgroup' };
  if (!antes || antes.modo !== 'cgroup') return null;
  const passouUs = Number(agora - antes.agora) / 1000;
  return passouUs > 0 ? Math.min(100, Math.round((100 * (usadoUs - antes.usadoUs)) / (passouUs * nucleos))) : null;
}

/**
 * Megabits por segundo saindo do servidor (o que vai para os assinantes) e entrando nele (o
 * sinal dos canais, vindo do fornecedor). Devolve { saida, entrada }, cada um null sem medida.
 */
function lerRede() {
  try {
    const linhas = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
    let bytes = 0;
    let recebidos = 0;
    for (const l of linhas) {
      const [nome, resto] = l.split(':');
      if (!resto || nome.trim() === 'lo') continue;
      const campos = resto.trim().split(/\s+/);
      recebidos += Number(campos[0] ?? 0);
      bytes += Number(campos[8] ?? 0);
    }
    const agora = Date.now();
    const antes = redeAntes;
    redeAntes = { bytes, recebidos, agora };
    if (!antes || agora <= antes.agora) return { saida: null, entrada: null };
    const mbps = (de, para) => (para < de ? null : Math.round(((para - de) * 8) / ((agora - antes.agora) / 1000) / 1e5) / 10);
    return { saida: mbps(antes.bytes, bytes), entrada: mbps(antes.recebidos, recebidos) };
  } catch { return { saida: null, entrada: null }; }
}

/**
 * Pacotes de sinal que CHEGARAM ao servidor e foram jogados fora por ele, desde a última
 * leitura: o sistema não tinha onde guardá-los até a conversão ler (`RcvbufErrors` do UDP, que
 * é por onde o SRT trafega). É o número que separa "o sinal se perdeu no caminho" de "o sinal
 * chegou e o servidor não deu conta": no primeiro caso ele fica em zero.
 */
function lerDescartados() {
  try {
    const linhas = fs.readFileSync('/proc/net/snmp', 'utf8').split('\n').filter((l) => l.startsWith('Udp:'));
    if (linhas.length < 2) return null;
    const nomes = linhas[0].split(/\s+/);
    const valores = linhas[1].split(/\s+/);
    const total = Number(valores[nomes.indexOf('RcvbufErrors')]);
    if (!Number.isFinite(total)) return null;
    const antes = udpAntes;
    udpAntes = total;
    return antes === null || total < antes ? null : total - antes;
  } catch { return null; }
}

function lerDisco() {
  try {
    const s = fs.statfsSync(config.aoVivo.pasta);
    return Math.round((s.bavail * s.bsize) / 1e8) / 10;
  } catch { return null; }
}

/** Núcleos usados pelo próprio programa da plataforma (atender assinantes, painel, banco). */
function lerApp() {
  const agora = process.hrtime.bigint();
  const uso = process.cpuUsage();
  const antes = appAntes;
  appAntes = { agora, uso };
  if (!antes) return null;
  const passouUs = Number(agora - antes.agora) / 1000;
  const gastoUs = (uso.user - antes.uso.user) + (uso.system - antes.uso.system);
  return passouUs > 0 ? Math.round((gastoUs / passouUs) * 100) / 100 : null;
}

function amostrar() {
  const { memoriaLivreMB } = aovivo.recursos();
  const rede = lerRede();
  const amostra = {
    em: Date.now(),
    processador: lerProcessador(),
    // O atraso do próprio programa: quanto uma tarefa esperou na fila (p99 dos últimos 10 s).
    atrasoMs: atraso ? Math.round(atraso.percentile(99) / 1e6) : null,
    memoriaLivreMB,
    discoLivreGB: lerDisco(),
    saidaMbps: rede.saida,
    // O sinal dos canais entrando, e o que dele o servidor recebeu e descartou (ver `lerDescartados`).
    entradaMbps: rede.entrada,
    descartados: lerDescartados(),
    conversoes: aovivo.idsConvertendo().length,
    appNucleos: lerApp(),
    // Quantos pedidos de vídeo foram atendidos nestes 10 s, e para quantas telas.
    pedidos: contagem.pedidos,
    telas: contagem.telas.size,
  };
  contagem = { pedidos: 0, telas: new Set() };
  atraso?.reset();
  // Tela que não pede nada há meia hora já fechou: sai da memória.
  if (telas.size > 200 || amostras.length % 30 === 0) {
    for (const [id, t] of telas) if (amostra.em - t.ultimo > 30 * 60_000) telas.delete(id);
  }
  amostras.push(amostra);
  if (amostras.length > GUARDA_AMOSTRAS) amostras.splice(0, amostras.length - GUARDA_AMOSTRAS);

  const minuto = Math.floor(amostra.em / 60_000) * 60_000;
  let m = minutos.at(-1);
  if (!m || m.em !== minuto) {
    m = { em: minuto, processador: null, atrasoMs: null, memoriaLivreMB: null, saidaMbps: null, entradaMbps: null };
    minutos.push(m);
    if (minutos.length > GUARDA_MINUTOS) minutos.splice(0, minutos.length - GUARDA_MINUTOS);
  }
  const maior = (a, b) => (b === null ? a : a === null ? b : Math.max(a, b));
  const menor = (a, b) => (b === null ? a : a === null ? b : Math.min(a, b));
  m.processador = maior(m.processador, amostra.processador);
  m.atrasoMs = maior(m.atrasoMs, amostra.atrasoMs);
  m.memoriaLivreMB = menor(m.memoriaLivreMB, amostra.memoriaLivreMB);
  m.saidaMbps = maior(m.saidaMbps, amostra.saidaMbps);
  m.entradaMbps = maior(m.entradaMbps, amostra.entradaMbps ?? null);
}

const sobrecarga = (a) => {
  const motivos = [];
  if (a.processador !== null && a.processador >= LIMITES.processador) motivos.push(`processador em ${a.processador}%`);
  if (a.atrasoMs !== null && a.atrasoMs >= LIMITES.atrasoMs) motivos.push(`servidor respondendo com ${a.atrasoMs} ms de atraso`);
  if (a.memoriaLivreMB !== null && a.memoriaLivreMB <= LIMITES.memoriaLivreMB) motivos.push(`só ${a.memoriaLivreMB} MB de memória livre`);
  return motivos;
};

// ---------------------------------------------------------------- canais

/** O sinal parou quando a lista do canal passa este tempo sem ganhar pedaço novo. */
const paradoMs = () => Math.max(15_000, 4 * config.aoVivo.segundosPorSegmento * 1000);

function vigiarCanais() {
  const agora = Date.now();
  for (const id of aovivo.idsConvertendo()) {
    const sit = aovivo.situacao(id);
    // A conversão caiu e reconectou (o fornecedor fechou a conexão, ou o sinal veio torto).
    const antes = tentativasVistas.get(id) ?? sit.tentativas;
    if (sit.tentativas > antes) {
      eventos.push({ canal_id: id, tipo: 'conversao_caiu', inicio: agora, fim: agora, detalhe: sit.erro ?? 'a conexão com o fornecedor caiu' });
    }
    tentativasVistas.set(id, sit.tentativas);

    let mtime = null;
    try { mtime = fs.statSync(aovivo.listaDoCanal(id)).mtimeMs; } catch { /* ainda não há lista */ }
    const parado = sit.convertendo && mtime !== null && agora - mtime > paradoMs();
    const aberto = abertos.get(id);
    if (parado && !aberto) {
      const ev = { canal_id: id, tipo: 'sinal_parou', inicio: mtime, fim: null, detalhe: 'o fornecedor parou de mandar vídeo' };
      abertos.set(id, ev);
      eventos.push(ev);
    } else if (!parado && aberto) {
      aberto.fim = mtime ?? agora;
      abertos.delete(id);
    }
  }
  vigiarPerda(agora);
  // Canal que parou de converter com o sinal parado: o acontecimento termina aí.
  for (const [id, ev] of abertos) {
    if (!aovivo.idsConvertendo().includes(id)) { ev.fim = agora; abertos.delete(id); }
  }
  const limite = agora - GUARDA_EVENTOS_MS;
  while (eventos.length && (eventos[0].fim ?? agora) < limite) eventos.shift();
}

/** Perda sem repetir por este tempo: o acontecimento daquele canal terminou. */
const PERDA_ACABOU_MS = 20_000;

/**
 * O sinal que chegou com perda: abre, alimenta e fecha o acontecimento de cada canal, e o
 * episódio geral quando são vários ao mesmo tempo (a mesma régua da proteção do conversor).
 */
function vigiarPerda(agora = Date.now()) {
  // Só segundos já fechados, para nenhum pacote ser contado duas vezes nem pela metade.
  const ate = Math.floor(agora / 1000) * 1000 - 1;
  for (const [id, ev] of comPerda) {
    const novo = aovivo.defeitosDoSinal(GUARDA_EVENTOS_MS, ate, ev.contadoAte + 1).find((d) => d.id === id);
    if (novo) { ev.pacotes += novo.pacotes; ev.avisos += novo.avisos; ev.ultimo = novo.ultimo; ev.contadoAte = ate; }
    if (agora - ev.ultimo > PERDA_ACABOU_MS || !aovivo.idsConvertendo().includes(id)) {
      ev.fim = ev.ultimo + 1000;
      comPerda.delete(id);
    }
  }
  for (const d of aovivo.defeitosDoSinal(PERDA_ACABOU_MS, ate)) {
    if (comPerda.has(d.id)) continue;
    const ev = { canal_id: d.id, tipo: 'sinal_com_perda', inicio: d.primeiro, fim: null, pacotes: d.pacotes, avisos: d.avisos, ultimo: d.ultimo, contadoAte: ate, detalhe: 'o sinal chegou do fornecedor com pacotes faltando' };
    comPerda.set(d.id, ev);
    eventos.push(ev);
  }

  const saude = aovivo.saudeDoSinal(agora);
  const ultima = amostras.at(-1);
  if (saude.doente) {
    if (!episodio) {
      // A perda começa uns segundos antes de virar episódio (é preciso ela se repetir): o que o
      // servidor mediu nesse meio minuto anterior também conta.
      const antes = amostras.filter((a) => a.em >= agora - 40_000);
      episodio = {
        inicio: agora, fim: null, canais: 0, pacotes: 0, convertendo: 0, amostraVista: ultima?.em ?? 0,
        entradaMbps: antes.reduce((m, a) => (Number.isFinite(a.entradaMbps) ? Math.max(m ?? 0, a.entradaMbps) : m), null),
        descartados: antes.reduce((t, a) => t + (Number.isFinite(a.descartados) ? a.descartados : 0), 0),
      };
      episodios.push(episodio);
    }
    episodio.canais = Math.max(episodio.canais, saude.comDefeito.length);
    episodio.convertendo = Math.max(episodio.convertendo, saude.convertendo);
    episodio.pacotes = Math.max(episodio.pacotes, saude.comDefeito.reduce((t, d) => t + d.pacotes, 0));
    episodio.visto = agora;
    if (ultima && ultima.em > episodio.amostraVista) {
      episodio.amostraVista = ultima.em;
      if (Number.isFinite(ultima.entradaMbps)) episodio.entradaMbps = Math.max(episodio.entradaMbps ?? 0, ultima.entradaMbps);
      if (Number.isFinite(ultima.descartados)) episodio.descartados += ultima.descartados;
    }
  } else if (episodio && agora - episodio.visto > PERDA_ACABOU_MS) {
    episodio.fim = episodio.visto;
    episodio = null;
  }
  while (episodios.length && (episodios[0].fim ?? agora) < agora - GUARDA_EVENTOS_MS) episodios.shift();
}

// ---------------------------------------------------------------- pedidos de cada tela

/** Uma tela pediu lista ou pedaço do ao vivo. Chamado pelas rotas do player. */
function pedido(sessaoId, agora = Date.now()) {
  const id = Number(sessaoId);
  if (!id) return;
  contagem.pedidos += 1;
  contagem.telas.add(id);
  const t = telas.get(id);
  if (!t) { telas.set(id, { primeiro: agora, ultimo: agora, silencios: [] }); return; }
  if (agora - t.ultimo >= SILENCIO_MS) {
    t.silencios.push({ de: t.ultimo, ate: agora });
    if (t.silencios.length > 12) t.silencios.shift();
  }
  t.ultimo = agora;
}

/**
 * O maior intervalo (ms) em que a tela ficou sem pedir nada ao servidor, entre `de` e `ate`.
 * `null` quando o servidor não acompanha os pedidos dessa tela (filme, canal de origem externa).
 */
function silencioDaTela(sessaoId, de, ate) {
  const t = telas.get(Number(sessaoId));
  if (!t) return null;
  let maior = 0;
  for (const s of t.silencios) if (s.de <= ate && s.ate >= de) maior = Math.max(maior, s.ate - s.de);
  if (ate - t.ultimo >= SILENCIO_MS && t.ultimo <= ate) maior = Math.max(maior, ate - t.ultimo);
  return maior;
}

/** Quantas OUTRAS telas receberam vídeo do começo ao fim do intervalo, sem ficar mudas. */
function telasServidas(sessaoId, de, ate) {
  let n = 0;
  for (const [id, t] of telas) {
    if (id === Number(sessaoId) || t.primeiro > de || t.ultimo < ate - SILENCIO_MS) continue;
    if (!t.silencios.some((s) => s.de <= ate && s.ate >= de)) n += 1;
  }
  return n;
}

/** Quanto o canal pesa agora (Mbps), pelos últimos pedaços que a conversão escreveu. */
function mbpsDoCanal(id) {
  try {
    const lista = aovivo.listaDoCanal(id);
    const linhas = fs.readFileSync(lista, 'utf8').split('\n').map((l) => l.trim());
    let bytes = 0;
    let segundos = 0;
    for (let i = linhas.length - 1, n = 0; i > 0 && n < 4; i -= 1) {
      const duracao = /^p\d{6}\.ts$/.test(linhas[i]) ? /^#EXTINF:([\d.]+)/.exec(linhas[i - 1]) : null;
      if (!duracao) continue;
      try { bytes += fs.statSync(path.join(path.dirname(lista), linhas[i])).size; segundos += Number(duracao[1]); n += 1; } catch { /* já foi apagado */ }
    }
    return segundos > 0 && bytes > 0 ? Math.round((bytes * 8) / segundos / 1e5) / 10 : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- o que o aparelho mediu

const numero = (x, min, max) => {
  const n = x === null || x === undefined || x === '' ? NaN : Number(x);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/**
 * As medidas que o aparelho manda junto do aviso (public/js/diagnostico.js), conferidas campo a
 * campo: vêm de fora, então só passa número dentro da faixa e nome de erro com cara de nome.
 */
function lerProva(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const p = {
    motor: /^(hls|nativo|avplay)$/.test(String(b.motor ?? '')) ? b.motor : null,
    reserva_s: numero(b.reserva_s, 0, 3600),
    lista_parada_s: numero(b.lista_parada_s, 0, 3600),
    kbps_canal: numero(b.kbps_canal, 50, 200_000),
    oculto: b.oculto === true,
    online: b.online !== false,
    pedacos: null,
    quadros: null,
    sonda: null,
    erros: [],
  };
  if (b.pedacos && typeof b.pedacos === 'object') {
    const mbps = numero(b.pedacos.mbps, 0.01, 10_000);
    if (mbps !== null) p.pedacos = { n: numero(b.pedacos.n, 1, 50) ?? 1, mbps: Math.round(mbps * 10) / 10 || 0.1, ttfb_ms: numero(b.pedacos.ttfb_ms, 0, 120_000) };
  }
  if (b.quadros && typeof b.quadros === 'object') {
    const total = numero(b.quadros.total, 1, 1e7);
    const perdidos = numero(b.quadros.perdidos, 0, 1e7);
    if (total !== null && perdidos !== null && perdidos <= total) p.quadros = { perdidos, total };
  }
  if (b.sonda && typeof b.sonda === 'object') {
    const mbps = numero(b.sonda.mbps, 0.01, 10_000);
    p.sonda = {
      ms: numero(b.sonda.ms, 0, 120_000),
      mbps: mbps === null ? null : Math.round(mbps * 10) / 10 || 0.1,
      falha: /^(rede|tempo|http)$/.test(String(b.sonda.falha ?? '')) ? b.sonda.falha : null,
    };
    if (p.sonda.ms !== null) p.sonda.ms = Math.round(p.sonda.ms);
  }
  if (Array.isArray(b.erros)) {
    for (const e of b.erros.slice(0, 6)) {
      if (!e || !/^[A-Za-z]{3,40}$/.test(String(e.d ?? ''))) continue;
      p.erros.push({ d: e.d, http: numero(e.http, 0, 599) ?? 0, n: numero(e.n, 1, 999) ?? 1 });
    }
  }
  return p;
}

// ---------------------------------------------------------------- classificar

const CAUSAS = {
  canal: 'Canal (sinal do fornecedor)',
  servidor: 'Servidor',
  rede: 'Rede ou link do servidor',
  internet: 'Conexão do assinante',
  aparelho: 'Aparelho do assinante',
  indefinido: 'Sem causa comprovada',
  origem_externa: 'Origem externa do canal',
};

/** De que lado cada causa fica: é o que o painel soma em "do nosso lado" e "do lado do assinante". */
const LADO = { canal: 'nosso', servidor: 'nosso', rede: 'nosso', internet: 'assinante', aparelho: 'assinante', indefinido: 'indefinido', origem_externa: 'indefinido' };

const REDES_LENTAS = ['slow-2g', '2g', '3g'];
const br = (n, casas = 1) => Number(Number(n).toFixed(casas)).toLocaleString('pt-BR');
const vezes = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/**
 * De onde veio um travamento que durou de `inicio` a `fim` (ms), num canal (ou sem canal: filme).
 *
 * `prova` é o que o aparelho mediu (ver `lerProva`); `contexto`, o que o servidor sabe daquele
 * instante além de si mesmo (ver `contextoDe`). Os dois são opcionais: com menos informação
 * sobram menos provas, e a causa tende a "sem causa comprovada" — nunca ao assinante por falta
 * de outra explicação.
 *
 * @returns {{ causa: keyof CAUSAS, detalhe: string, provas: { lado: 'nosso'|'assinante'|'limpo'|'info', texto: string }[] }}
 */
function classificar({ inicio, fim, canal = null, rede = null, prova = null, contexto = null }) {
  const p = prova ?? {};
  const cx = contexto ?? {};
  const provas = [];
  const por = (lado, texto) => { provas.push({ lado, texto }); return texto; };
  let causa = null;
  let detalhe = '';
  const decidir = (c, d) => { if (!causa) { causa = c; detalhe = d; } };
  const janelaIni = inicio - 20_000;
  const janelaFim = fim + 5_000;
  const nome = canal?.nome ?? 'vídeo';

  // ---- 1. O canal: o que o servidor viu na pasta dele, e o que o aparelho viu na lista.
  if (canal) {
    const doCanal = eventos.filter((e) => e.canal_id === canal.id && e.inicio <= janelaFim && (e.fim ?? Date.now()) >= janelaIni);
    const parou = doCanal.find((e) => e.tipo === 'sinal_parou');
    const caiu = doCanal.find((e) => e.tipo === 'conversao_caiu');
    if (parou) {
      const s = Math.round(((parou.fim ?? Date.now()) - parou.inicio) / 1000);
      decidir('canal', por('nosso', `O sinal do ${nome} parou de chegar do fornecedor${s > 0 ? ` por ${s} s` : ''}.`));
    }
    if (caiu) decidir('canal', por('nosso', `A conexão com o fornecedor do ${nome} caiu e reconectou (${caiu.detalhe}).`));
    // O sinal chegou com pacotes faltando: a imagem quebra para todos os que assistem ao canal.
    // Se eram vários canais ao mesmo tempo, o defeito é do caminho de entrada, não do canal — e
    // o contador do sistema diz se os pacotes se perderam antes do servidor ou dentro dele.
    const perda = doCanal.find((e) => e.tipo === 'sinal_com_perda');
    if (perda && !perda.pacotes) {
      // Nenhum pacote se perdeu no caminho: o sinal já saiu corrompido de quem o gera.
      decidir('canal', por('nosso', `O sinal do ${nome} chegou corrompido da origem (${vezes(perda.avisos, 'aviso', 'avisos')} do conversor, sem pacote perdido no caminho): a imagem quebra para todos os que assistem ao canal, e o defeito é do sinal dele no fornecedor.`));
    } else if (perda) {
      const geral = episodios.find((e) => e.inicio <= janelaFim && (e.fim ?? Date.now()) >= janelaIni);
      const texto = `O sinal do ${nome} chegou com perda (${vezes(perda.pacotes, 'pacote perdido', 'pacotes perdidos')}): a imagem quebra para todos os que assistem ao canal.`;
      // Servidor sobrecarregado no mesmo instante: a perda é mostrada, e quem responde por ela
      // é a sobrecarga (o passo 2, logo abaixo, decide).
      const sobrecarregado = amostras.some((a) => a.em >= janelaIni && a.em <= janelaFim + AMOSTRA_MS && sobrecarga(a).length);
      if (sobrecarregado) por('nosso', texto);
      else if (!geral) decidir('canal', por('nosso', `${texto} Só este canal estava assim: o defeito é do sinal dele no fornecedor.`));
      else {
        const entrada = geral.entradaMbps ? `, com ${br(geral.entradaMbps)} Mbps de sinal entrando` : '';
        if (geral.descartados > 0) {
          decidir('servidor', por('nosso', `${texto} Outros ${geral.canais - 1} canais estavam assim ao mesmo tempo${entrada}, e o servidor recebeu e descartou ${vezes(geral.descartados, 'pacote', 'pacotes')} de sinal por falta de espaço de recepção: a perda aconteceu dentro do servidor.`));
        } else {
          decidir('rede', por('nosso', `${texto} Outros ${geral.canais - 1} canais estavam assim ao mesmo tempo, de ${geral.convertendo} ligados${entrada}, e o servidor não registrou descarte de pacote na recepção: a perda aconteceu no caminho até ele (link de entrada do servidor ou saída do fornecedor).`));
        }
      }
    }
    if (p.lista_parada_s >= LISTA_PARADA_S) {
      decidir('canal', por('nosso', `O aparelho recebeu a lista do ${nome} por ${Math.round(p.lista_parada_s)} s sem nenhum pedaço novo: o vídeo do canal não estava sendo produzido.`));
    }
  }

  // ---- 2. O servidor.
  const doPeriodo = amostras.filter((a) => a.em >= janelaIni && a.em <= janelaFim + AMOSTRA_MS);
  const pesadas = doPeriodo.map(sobrecarga).filter((m) => m.length);
  if (pesadas.length) {
    decidir('servidor', por('nosso', `O servidor estava sobrecarregado: ${pesadas[0].join(', ')}.`));
  } else if (doPeriodo.length) {
    const maior = (campo) => doPeriodo.reduce((m, a) => (a[campo] === null || a[campo] === undefined ? m : Math.max(m ?? 0, a[campo])), null);
    const partes = [];
    if (maior('processador') !== null) partes.push(`processador em no máximo ${maior('processador')}%`);
    if (maior('atrasoMs') !== null) partes.push(`resposta em até ${maior('atrasoMs')} ms`);
    por('limpo', `Servidor folgado naquele momento${partes.length ? `: ${partes.join(', ')}` : ''}.`);
  } else {
    por('info', 'Não há medida do servidor para aquele instante (ele tinha acabado de ligar).');
  }
  const erroDoServidor = (p.erros ?? []).find((e) => e.http >= 500);
  if (erroDoServidor) {
    decidir('servidor', por('nosso', `O servidor respondeu erro ${erroDoServidor.http} a um pedido de vídeo deste aparelho.`));
  }

  // ---- 3. Vários juntos, em canais diferentes: o que eles têm em comum é nosso.
  if (cx.grupo?.tipo === 'rede' && !pesadas.length) {
    decidir('rede', por('nosso', `${cx.grupo.assinantes} assinantes travaram no mesmo minuto, em ${cx.grupo.canais} canais diferentes, com o servidor folgado: o que eles têm em comum é a saída de internet do servidor ou a rede.`));
  }

  // ---- 4. A comparação com quem assistia na mesma hora.
  if (canal && Number.isFinite(cx.assistindoNoCanal)) {
    const bem = Math.max(0, cx.assistindoNoCanal - (cx.travaramNoCanal ?? 0));
    if (bem > 0) por('limpo', `${vezes(bem, 'outro assinante assistia', 'outros assinantes assistiam')} ao ${nome} no mesmo momento, sem travar.`);
    else if (!cx.assistindoNoCanal) por('info', `Ninguém mais assistia ao ${nome} naquele momento: não há com quem comparar o canal.`);
  }
  const comparado = cx.telasServidas > 0 || (Number.isFinite(cx.assistindoNoCanal) && cx.assistindoNoCanal - (cx.travaramNoCanal ?? 0) > 0);
  if (cx.telasServidas > 0) por('limpo', `O servidor entregou vídeo sem interrupção a ${vezes(cx.telasServidas, 'outra tela', 'outras telas')} no mesmo intervalo.`);
  else if (cx.telasServidas === 0) por('info', 'Nenhuma outra tela recebia vídeo do servidor naquele intervalo: não há como comparar a saída do servidor.');
  if (Number.isFinite(cx.saidaMbps)) {
    por('info', `Saída de internet do servidor naquele momento: ${br(cx.saidaMbps)} Mbps${Number.isFinite(cx.picoMbps) && cx.picoMbps > 0 ? ` (o pico das últimas 24 horas foi ${br(cx.picoMbps)} Mbps)` : ''}.`);
  }

  // ---- 5. O caminho até o aparelho.
  // `fortes` valem sozinhas (o aparelho disse que estava sem rede); as `fracas` só valem quando
  // dá para comparar: a mesma falha, sem mais ninguém assistindo, pode ser o link do servidor.
  const fortes = [];
  const fracas = [];
  const precisa = cx.canalMbps ?? (p.kbps_canal ? Math.round(p.kbps_canal / 100) / 10 : null);
  if (precisa) por('info', `O ${nome} pesa ${br(precisa)} Mbps: é o mínimo que precisa chegar ao aparelho.`);

  if (Number.isFinite(cx.silencioMs)) {
    if (cx.silencioMs >= SILENCIO_MS) {
      fracas.push(por('assinante', `Os pedidos deste aparelho pararam de chegar ao servidor por ${Math.round(cx.silencioMs / 1000)} s: a conexão dele com o servidor caiu nesse intervalo.`));
    } else {
      por('info', 'O aparelho continuou pedindo vídeo ao servidor o tempo todo: a conexão dele não chegou a cair.');
    }
  }
  if (p.online === false) fortes.push(por('assinante', 'O próprio aparelho informou que estava sem rede (Wi-Fi ou dados fora de alcance).'));
  if (rede?.tipo && REDES_LENTAS.includes(rede.tipo)) fortes.push(por('assinante', `O aparelho estava numa rede de celular lenta (${rede.tipo}).`));
  else if (rede?.tipo === 'wifi' || rede?.tipo === 'ethernet') por('info', `Aparelho ligado por ${rede.tipo === 'wifi' ? 'Wi-Fi' : 'cabo'}.`);
  else if (rede?.tipo) por('info', `Aparelho na rede de celular (${rede.tipo}).`);

  if (p.pedacos?.mbps && precisa) {
    if (p.pedacos.mbps < precisa * 1.1) {
      fracas.push(por('assinante', `Os últimos pedaços de vídeo chegaram ao aparelho a ${br(p.pedacos.mbps)} Mbps, e o canal precisa de ${br(precisa)} Mbps: o vídeo chegava mais devagar do que toca.`));
    } else {
      por('info', `Antes de travar, o vídeo chegava ao aparelho a ${br(p.pedacos.mbps)} Mbps${p.pedacos.mbps >= precisa * 2 ? ', com folga' : ''}.`);
    }
  } else if (rede?.mbps && precisa && rede.mbps < precisa * 1.1) {
    fracas.push(por('assinante', `Velocidade medida no aparelho: ${br(rede.mbps)} Mbps, e o canal precisa de ${br(precisa)} Mbps.`));
  } else if (rede?.mbps) {
    por('info', `Velocidade medida no aparelho: ${br(rede.mbps)} Mbps.`);
  }

  let sondaBoa = false;
  if (p.sonda) {
    const { ms, mbps, falha } = p.sonda;
    if ((falha === 'rede' || falha === 'tempo') && ms === null) {
      fracas.push(por('assinante', 'O teste de conexão que o aparelho fez durante o travamento ficou sem resposta do servidor.'));
    } else if (ms !== null && ms >= 1500) {
      fracas.push(por('assinante', `No teste de conexão feito durante o travamento, a resposta do servidor levou ${br(ms / 1000)} s para chegar ao aparelho (o normal é menos de 0,3 s).`));
    } else if (falha === 'tempo') {
      fracas.push(por('assinante', 'No teste de conexão feito durante o travamento, o aparelho não conseguiu baixar 256 KB em 8 segundos (menos de 0,3 Mbps).'));
    } else if (mbps !== null && precisa && mbps < precisa * 0.7) {
      fracas.push(por('assinante', `O teste de conexão feito durante o travamento mediu ${br(mbps)} Mbps, e o canal precisa de ${br(precisa)} Mbps.`));
    } else if (ms !== null) {
      sondaBoa = true;
      por('info', `Teste de conexão feito pelo aparelho durante o travamento: resposta do servidor em ${ms} ms${mbps !== null ? ` e ${br(mbps)} Mbps` : ''}. A conexão respondia bem naquele instante.`);
    }
  }
  const semResposta = (p.erros ?? []).filter((e) => !e.http && /Load(Error|TimeOut)$/.test(e.d));
  if (semResposta.length) {
    const quantos = semResposta.reduce((t, e) => t + e.n, 0);
    fracas.push(por('assinante', `O player não conseguiu baixar ${vezes(quantos, 'pedido', 'pedidos')} de vídeo (${[...new Set(semResposta.map((e) => e.d))].join(', ')}): falha de rede entre o aparelho e o servidor.`));
  }
  for (const e of (p.erros ?? []).filter((x) => !semResposta.includes(x) && x.http < 500)) {
    por('info', e.http === 404 ? 'O aparelho pediu um pedaço que já tinha saído do ar: ele tinha ficado para trás na transmissão.' : `Erro informado pelo player: ${e.d}${e.http ? ` (HTTP ${e.http})` : ''}.`);
  }

  // ---- Vários juntos no mesmo canal, e só nele: defeito no sinal do canal. Não vale para quem
  // tem prova de que perdeu a própria conexão: sinal ruim não derruba a rede de ninguém.
  if (cx.grupo?.tipo === 'canal' && !fortes.length && !fracas.length) {
    decidir('canal', por('nosso', `${cx.grupo.assinantes} assinantes travaram no mesmo minuto no ${nome}, e só nele: o defeito veio no sinal do canal, mesmo sem ele ter parado de chegar.`));
  }

  // ---- 6. O aparelho.
  // Vídeo baixado e imagem parada é do aparelho — desde que mais alguém assistisse ao mesmo
  // canal sem travar. Sozinho no canal, um defeito no próprio sinal daria o mesmo retrato.
  const doAparelho = [];
  const incertas = [];
  const outrosBemNoCanal = Number.isFinite(cx.assistindoNoCanal) && cx.assistindoNoCanal - (cx.travaramNoCanal ?? 0) > 0;
  if (p.reserva_s >= 4) {
    const texto = `Havia ${Math.round(p.reserva_s)} s de vídeo já baixados no aparelho quando a imagem parou: o vídeo chegou, mas não foi reproduzido.`;
    if (outrosBemNoCanal) doAparelho.push(por('assinante', texto));
    else incertas.push(por('info', texto));
  } else if (p.reserva_s !== null && p.reserva_s !== undefined && p.reserva_s < 1) {
    por('info', 'A reserva de vídeo do aparelho estava vazia quando ele parou: o vídeo não chegou a tempo.');
  }
  if (p.quadros && p.quadros.total >= 150 && p.quadros.perdidos / p.quadros.total >= 0.15) {
    doAparelho.push(por('assinante', `O aparelho descartou ${Math.round((100 * p.quadros.perdidos) / p.quadros.total)}% dos quadros antes de travar: não estava dando conta de reproduzir este canal.`));
  }
  if (p.oculto) por('info', 'O aplicativo estava em segundo plano (outro aplicativo ou aba na frente) quando travou.');

  // ---- 7. O histórico do assinante (informação, não prova).
  if (cx.historico) {
    por('info', cx.historico.n
      ? `Este assinante já teve ${vezes(cx.historico.n, 'outro travamento', 'outros travamentos')} nos últimos 7 dias, em ${vezes(cx.historico.canais, 'canal', 'canais diferentes')}.`
      : 'É o primeiro travamento deste assinante nos últimos 7 dias.');
  }
  if (!prova) por('info', 'Este aparelho não mandou medidas da conexão (aplicativo ainda na versão anterior).');

  // ---- A causa, na ordem: o nosso lado já foi decidido acima; depois o que tem prova.
  if (canal && canal.fonte !== 'rtmp' && !fortes.length && !doAparelho.length) {
    decidir('origem_externa', 'Este canal vem de origem externa, que a plataforma não acompanha: não dá para separar a origem do caminho até o assinante.');
  }
  if (doAparelho.length) decidir('aparelho', doAparelho[0]);
  if (fortes.length) decidir('internet', fortes[0]);
  if (fracas.length && comparado) decidir('internet', `${fracas[0]} No mesmo instante o servidor atendia normalmente as outras telas.`);
  if (fracas.length) {
    decidir('indefinido', `${fracas[0]} Mas ninguém mais assistia naquele momento: não dá para dizer se a falha foi do lado do assinante ou da saída do servidor.`);
  }
  if (incertas.length) {
    decidir('indefinido', `${incertas[0]} Mas ninguém mais assistia a este ${canal ? 'canal' : 'vídeo'} para comparar: pode ter sido o aparelho ou um defeito no próprio ${canal ? 'sinal' : 'arquivo'}.`);
  }
  decidir('indefinido', sondaBoa
    ? 'Do nosso lado não apareceu falha, e a conexão do aparelho respondia bem durante o travamento. Causa não comprovada.'
    : 'Do nosso lado não apareceu falha, mas também não há medida que mostre defeito na conexão ou no aparelho do assinante. Causa não comprovada.');
  return { causa, detalhe, provas };
}

// ---------------------------------------------------------------- o instante, visto pelo servidor

const iso = (ms) => new Date(ms).toISOString();

/**
 * O que o servidor sabe daquele instante, além das próprias medidas: quem mais assistia, quem
 * mais travou, se os pedidos daquela tela continuaram chegando e quanto o canal pesa.
 */
function contextoDe(db, { sessao, inicio, fim, canal }) {
  const corte = iso(fim - config.sessaoPlayerSegundos * 1000);
  const eu = sessao.usuario_id;
  const assistindo = db.prepare('SELECT COUNT(DISTINCT usuario_id) AS n FROM sessoes_player WHERE encerrada_em IS NULL AND ultimo_ping >= ? AND usuario_id <> ?').get(corte, eu).n;
  const assistindoNoCanal = canal
    ? db.prepare('SELECT COUNT(DISTINCT usuario_id) AS n FROM sessoes_player WHERE encerrada_em IS NULL AND ultimo_ping >= ? AND canal_id = ? AND usuario_id <> ?').get(corte, canal.id, eu).n
    : null;

  // Quem mais travou por perto (o aviso chega quando o vídeo volta, então vale o intervalo todo).
  const outros = db.prepare(`SELECT id, usuario_id, canal_id, causa, detalhe, provas FROM travamentos
    WHERE criado_em >= ? AND inicio <= ? AND usuario_id IS NOT NULL AND usuario_id <> ?`).all(iso(inicio - JANELA_GRUPO_MS), iso(fim + JANELA_GRUPO_MS), eu);
  // Travamento que já tem explicação própria não entra na conta do grupo errado: o que veio de
  // um canal ou do servidor não é sinal de rede ruim, e o de quem perdeu a própria conexão não
  // é sinal de canal com defeito.
  const paraRede = outros.filter((o) => o.causa !== 'canal' && o.causa !== 'servidor');
  const paraCanal = canal ? outros.filter((o) => o.canal_id === canal.id && o.causa !== 'internet' && o.causa !== 'servidor') : [];
  const porCanal = new Map([[canal?.id ?? 0, new Set([eu])]]);
  for (const o of paraRede) {
    const chave = o.canal_id ?? 0;
    if (!porCanal.has(chave)) porCanal.set(chave, new Set());
    porCanal.get(chave).add(o.usuario_id);
  }
  const assinantes = new Set(paraRede.map((o) => o.usuario_id)).size + 1;
  const noCanal = new Set(paraCanal.map((o) => o.usuario_id)).size + 1;
  const travaramNoCanal = canal ? new Set(outros.filter((o) => o.canal_id === canal.id).map((o) => o.usuario_id)).size : null;
  const maior = Math.max(...[...porCanal.values()].map((x) => x.size));
  // Quantos travamentos seriam de esperar num intervalo deste tamanho, pelo ritmo das últimas 24 h.
  const dia = db.prepare('SELECT COUNT(*) AS n FROM travamentos WHERE criado_em >= ?').get(iso(fim - 86_400_000)).n;
  const esperado = Math.max(0, dia - outros.length) * ((fim - inicio + 2 * JANELA_GRUPO_MS) / 86_400_000);

  let grupo = null;
  if (assinantes >= 3 && porCanal.size >= 2 && maior / assinantes < 0.8
    && (assinantes / (assistindo + 1) >= 0.1 || assinantes >= Math.max(5, 10 * esperado))) {
    grupo = { tipo: 'rede', assinantes, canais: porCanal.size, ids: paraRede.map((o) => o.id) };
  } else if (canal && noCanal >= 2
    && (noCanal / Math.max(assistindoNoCanal + 1, noCanal) >= 0.25 || noCanal >= Math.max(4, 10 * esperado))) {
    grupo = { tipo: 'canal', assinantes: noCanal, canais: 1, ids: paraCanal.map((o) => o.id) };
  }

  const historico = db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT COALESCE(canal_id, 0)) AS canais FROM travamentos WHERE usuario_id = ? AND criado_em >= ?')
    .get(eu, iso(fim - DIAS_DE_TRAVAMENTO * 86_400_000));
  const doPeriodo = amostras.filter((a) => a.em >= inicio - 20_000 && a.em <= fim + AMOSTRA_MS && Number.isFinite(a.saidaMbps));
  const pico = minutos.reduce((m, x) => (x.saidaMbps === null ? m : Math.max(m ?? 0, x.saidaMbps)), null);
  const acompanhado = canal && (canal.fonte === 'rtmp' || canal.relay);
  return {
    assistindo,
    assistindoNoCanal,
    travaramNoCanal,
    grupo,
    historico,
    silencioMs: acompanhado ? silencioDaTela(sessao.id, inicio - 15_000, fim) : null,
    telasServidas: telas.size ? telasServidas(sessao.id, inicio - 5_000, fim) : (assistindo ? null : 0),
    canalMbps: canal?.fonte === 'rtmp' ? mbpsDoCanal(canal.id) : null,
    saidaMbps: doPeriodo.length ? Math.max(...doPeriodo.map((a) => a.saidaMbps)) : null,
    picoMbps: pico,
  };
}

// ---------------------------------------------------------------- registrar e consultar

/** Causas que um travamento em grupo pode corrigir: as que tinham ficado sem o nosso lado. */
const CORRIGIVEIS = ['internet', 'indefinido', 'aparelho', 'origem_externa'];

/** Grava um travamento já classificado. Apaga os de mais de 7 dias de vez em quando. */
function registrar(db, { sessao, segundos, rede, prova = null, fechou, fim = Date.now() }) {
  const inicio = fim - segundos * 1000;
  const canal = sessao.canal_id ? db.prepare('SELECT id, nome, fonte, relay FROM canais WHERE id = ?').get(sessao.canal_id) : null;
  let contexto = null;
  try { contexto = contextoDe(db, { sessao, inicio, fim, canal }); } catch { /* sem o contexto, classifica com o que tem */ }
  const { causa, detalhe, provas } = classificar({ inicio, fim, canal, rede, prova, contexto });
  db.prepare(`INSERT INTO travamentos (criado_em, inicio, usuario_id, sessao_id, canal_id, titulo_id, dispositivo, segundos, causa, detalhe, mbps, rede, fechou, provas, medidas)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(iso(fim), iso(inicio), sessao.usuario_id, sessao.id, sessao.canal_id ?? null, sessao.titulo_id ?? null,
      sessao.dispositivo ?? null, segundos, causa, detalhe, rede?.mbps ?? null, rede?.tipo ?? null, fechou ? 1 : 0,
      JSON.stringify(provas), prova ? JSON.stringify(prova) : null);

  // Formou-se um grupo: os que chegaram antes, e tinham ficado sem explicação do nosso lado,
  // passam a ter a mesma causa — com a prova do grupo na frente das que já tinham.
  if (contexto?.grupo && causa === contexto.grupo.tipo) {
    const doGrupo = provas.find((x) => x.lado === 'nosso' && /travaram no mesmo minuto/.test(x.texto));
    const corrigir = db.prepare('UPDATE travamentos SET causa = ?, detalhe = ?, provas = ? WHERE id = ?');
    const ler = db.prepare(`SELECT id, causa, provas FROM travamentos WHERE id IN (${contexto.grupo.ids.map(() => '?').join(',') || 'NULL'})`);
    for (const o of ler.all(...contexto.grupo.ids)) {
      if (!CORRIGIVEIS.includes(o.causa) || !doGrupo) continue;
      let antigas = [];
      try { antigas = JSON.parse(o.provas ?? '[]'); } catch { /* fica só a do grupo */ }
      corrigir.run(causa, doGrupo.texto, JSON.stringify([doGrupo, ...antigas.filter((x) => x.texto !== doGrupo.texto)]), o.id);
    }
  }
  if (Math.random() < 0.05) {
    db.prepare('DELETE FROM travamentos WHERE criado_em < ?').run(iso(fim - DIAS_DE_TRAVAMENTO * 86_400_000));
  }
  return { causa, detalhe };
}

const lerProvas = (texto) => { try { return JSON.parse(texto ?? '[]') ?? []; } catch { return []; } };

/** O que os travamentos de um assinante, juntos, dizem (a leitura da linha dele no painel). */
function leituraDoAssinante(a) {
  const nosso = a.canal + a.servidor + a.rede;
  if (nosso && nosso >= a.total / 2) return 'A maior parte veio do nosso lado (canal, servidor ou rede): não é a casa dele.';
  if (a.total >= 3 && a.canais >= 2 && a.internet + a.aparelho >= a.total / 2) {
    return `Recorrente, em ${a.canais} canais, com prova do lado dele${a.aparelhos === 1 ? ' e sempre no mesmo aparelho' : ''}: vale o suporte conferir Wi-Fi, cabo e aparelho.`;
  }
  if (a.total >= 3 && a.indefinido >= a.total / 2) return 'Recorrente, mas sem causa comprovada: vale acompanhar antes de concluir.';
  return a.total === 1 ? 'Caso isolado.' : 'Poucos casos: ainda não dá para concluir.';
}

/**
 * O que a tela de Monitoramento mostra.
 * @param {{ assinante?: string }} filtro `assinante`: parte do nome ou do e-mail, para ver os
 *   travamentos de uma pessoa só (os dos 7 dias guardados, não só os últimos).
 */
function resumo(db, { assinante = '' } = {}) {
  const agora = Date.now();
  const ultima = amostras.at(-1) ?? null;
  const desde = new Date(agora - 86_400_000).toISOString();
  const porCausa = Object.fromEntries(Object.keys(CAUSAS).map((c) => [c, 0]));
  for (const r of db.prepare('SELECT causa, COUNT(*) AS n FROM travamentos WHERE criado_em >= ? GROUP BY causa').all(desde)) porCausa[r.causa] = r.n;

  const nomes = new Map(db.prepare('SELECT id, nome, numero FROM canais').all().map((c) => [c.id, c]));
  const porCanal = new Map();
  const doCanal = (id) => {
    if (!porCanal.has(id)) porCanal.set(id, { canal_id: id, nome: nomes.get(id)?.nome ?? `Canal ${id}`, numero: nomes.get(id)?.numero ?? null, sinal_parou: 0, segundos_parado: 0, quedas: 0, perdas: 0, corrompido: 0, pacotes_perdidos: 0, travamentos: 0 });
    return porCanal.get(id);
  };
  for (const e of eventos) {
    const c = doCanal(e.canal_id);
    if (e.tipo === 'sinal_parou') { c.sinal_parou += 1; c.segundos_parado += Math.round(((e.fim ?? agora) - e.inicio) / 1000); }
    else if (e.tipo === 'sinal_com_perda') { if (e.pacotes > 0) c.perdas += 1; else c.corrompido += 1; c.pacotes_perdidos += e.pacotes; }
    else c.quedas += 1;
  }
  for (const r of db.prepare('SELECT canal_id, COUNT(*) AS n FROM travamentos WHERE criado_em >= ? AND canal_id IS NOT NULL GROUP BY canal_id').all(desde)) {
    doCanal(r.canal_id).travamentos = r.n;
  }

  const semana = new Date(agora - DIAS_DE_TRAVAMENTO * 86_400_000).toISOString();
  const busca = String(assinante ?? '').trim().slice(0, 80);
  const curinga = `%${busca.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const ultimos = db.prepare(`SELECT t.id, t.criado_em, t.segundos, t.causa, t.detalhe, t.mbps, t.rede, t.dispositivo, t.fechou, t.provas, t.usuario_id,
      c.nome AS canal_nome, c.numero AS canal_numero, ti.nome AS titulo_nome, u.nome AS assinante, u.email
    FROM travamentos t LEFT JOIN canais c ON c.id = t.canal_id LEFT JOIN titulos ti ON ti.id = t.titulo_id LEFT JOIN usuarios u ON u.id = t.usuario_id
    WHERE t.criado_em >= ?${busca ? " AND (u.nome LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')" : ''}
    ORDER BY t.criado_em DESC, t.id DESC LIMIT ?`).all(...(busca ? [semana, curinga, curinga, 200] : [semana, 60]))
    .map(({ provas, ...t }) => ({ ...t, provas: lerProvas(provas) }));

  // Por assinante, nos 7 dias guardados: quem trava de novo e de novo, e com que causa.
  const somaCausas = Object.keys(CAUSAS).map((c) => `SUM(t.causa = '${c}') AS ${c}`).join(', ');
  const assinantes = db.prepare(`SELECT t.usuario_id, u.nome, u.email, COUNT(*) AS total, MAX(t.criado_em) AS ultimo,
      COUNT(DISTINCT COALESCE(t.canal_id, 0)) AS canais, COUNT(DISTINCT COALESCE(t.dispositivo, '')) AS aparelhos, ${somaCausas}
    FROM travamentos t JOIN usuarios u ON u.id = t.usuario_id WHERE t.criado_em >= ?
    GROUP BY t.usuario_id ORDER BY total DESC, ultimo DESC LIMIT 30`).all(semana)
    .map((a) => ({ ...a, leitura: leituraDoAssinante(a) }));
  const lados = { nosso: 0, assinante: 0, indefinido: 0 };
  for (const [c, n] of Object.entries(porCausa)) lados[LADO[c] ?? 'indefinido'] += n;

  // Por hora, para o gráfico das últimas 24 h: o pior minuto de cada hora.
  const horas = [];
  for (const m of minutos) {
    const hora = Math.floor(m.em / 3_600_000) * 3_600_000;
    let h = horas.at(-1);
    if (!h || h.em !== hora) { h = { em: new Date(hora).toISOString(), processador: null, atrasoMs: null, memoriaLivreMB: null, saidaMbps: null, entradaMbps: null, _em: hora }; horas.push(h); }
    for (const k of ['processador', 'atrasoMs', 'saidaMbps', 'entradaMbps']) if (m[k] !== null && m[k] !== undefined) h[k] = Math.max(h[k] ?? 0, m[k]);
    if (m.memoriaLivreMB !== null) h.memoriaLivreMB = Math.min(h.memoriaLivreMB ?? Infinity, m.memoriaLivreMB);
  }

  // Quem está usando o processador: cada conversão (medida pelo /proc), o programa da plataforma
  // e o resto. Com o motivo de cada canal pesado — é o que diz o que dá para desligar.
  const dadosCanal = new Map(db.prepare('SELECT id, melhoria, sinal_video, sinal_audio FROM canais').all().map((c) => [c.id, c]));
  const porConversao = aovivo.usoPorCanal().map((x) => {
    const c = dadosCanal.get(x.id) ?? {};
    const video = String(c.sinal_video ?? '').toLowerCase();
    const audio = String(c.sinal_audio ?? '').toLowerCase();
    const tratamento = c.melhoria && c.melhoria !== 'nenhuma';
    const motivo = tratamento ? (c.melhoria === 'fullhd' ? 'tratamento de imagem "esticar para Full HD" (recodifica o vídeo)' : 'tratamento de imagem "limpar" (recodifica o vídeo)')
      : video && !aovivo.VIDEO_COPIAVEL.includes(video) && config.aoVivo.recodificarVideo ? `vídeo em ${video}, que precisa ser recodificado`
        : audio && !aovivo.AUDIO_COPIAVEL.includes(audio) ? `só converte o áudio (${audio} para AAC)` : 'só copia o sinal';
    return { canal_id: x.id, nome: x.nome, numero: x.numero, nucleos: x.uso === null ? null : Math.round(x.uso * 1000) / 1000, motivo, tratamento: Boolean(tratamento) };
  }).sort((a, b) => (b.nucleos ?? 0) - (a.nucleos ?? 0));
  const nucleosConversoes = Math.round(porConversao.reduce((t, x) => t + (x.nucleos ?? 0), 0) * 100) / 100;
  const nucleosTotal = ultima?.processador === null || !ultima ? null : Math.round((ultima.processador / 100) * aovivo.recursos().nucleos * 100) / 100;

  return {
    ligado,
    limites: LIMITES,
    processador: {
      nucleos: aovivo.recursos().nucleos,
      nucleos_maquina: aovivo.recursos().nucleosDaMaquina ?? aovivo.recursos().nucleos,
      total: nucleosTotal,
      conversoes: nucleosConversoes,
      app: ultima?.appNucleos ?? null,
      outros: nucleosTotal === null ? null : Math.max(0, Math.round((nucleosTotal - nucleosConversoes - (ultima?.appNucleos ?? 0)) * 100) / 100),
      canais: porConversao.slice(0, 12),
    },
    causas: CAUSAS,
    lados: LADO,
    travamentos_24h_lado: lados,
    assinantes,
    busca,
    servidor: ultima ? { ...ultima, em: new Date(ultima.em).toISOString(), nucleos: aovivo.recursos().nucleos, nucleos_maquina: aovivo.recursos().nucleosDaMaquina ?? aovivo.recursos().nucleos, sobrecarga: sobrecarga(ultima) } : null,
    sinal_parado_agora: [...abertos.values()].map((e) => ({
      canal_id: e.canal_id, nome: nomes.get(e.canal_id)?.nome ?? `Canal ${e.canal_id}`, desde: new Date(e.inicio).toISOString(),
      segundos: Math.round((agora - e.inicio) / 1000),
    })),
    travamentos_24h: porCausa,
    // O sinal que chega do fornecedor: quem está com perda agora, se é geral (vários canais ao
    // mesmo tempo), quanto de sinal está entrando e o que a proteção dos sempre ligados fez.
    sinal: {
      com_perda_agora: [...comPerda.values()].filter((e) => e.pacotes > 0 && agora - e.ultimo <= PERDA_ACABOU_MS)
        .map((e) => ({ canal_id: e.canal_id, nome: nomes.get(e.canal_id)?.nome ?? `Canal ${e.canal_id}`, pacotes: e.pacotes })),
      geral_agora: Boolean(episodio),
      entrada_mbps: ultima?.entradaMbps ?? null,
      pico_entrada_mbps: minutos.reduce((m, x) => (x.entradaMbps === null || x.entradaMbps === undefined ? m : Math.max(m ?? 0, x.entradaMbps)), null),
      // O último episódio geral das 24 h: quando, quantos canais, com quanto sinal entrando e onde a perda aconteceu.
      episodio: episodios.length ? (({ inicio, fim, canais, convertendo, entradaMbps, descartados }) => ({
        inicio: new Date(inicio).toISOString(), fim: fim ? new Date(fim).toISOString() : null, canais, convertendo,
        entrada_mbps: entradaMbps, descartados, onde: descartados > 0 ? 'servidor' : 'caminho',
      }))(episodios.at(-1)) : null,
      episodios_24h: episodios.length,
      protecao: aovivo.sinalDosQuentes(),
    },
    canais: [...porCanal.values()].filter((c) => c.sinal_parou || c.quedas || c.perdas || c.corrompido || c.travamentos)
      .sort((a, b) => (b.travamentos + b.sinal_parou + b.quedas + b.perdas + b.corrompido) - (a.travamentos + a.sinal_parou + a.quedas + a.perdas + a.corrompido)).slice(0, 30),
    ultimos,
    horas: horas.map(({ _em, ...h }) => h),
  };
}

/** Liga as medições (no início do servidor). */
function ligar() {
  if (ligado) return;
  ligado = true;
  try { atraso = monitorEventLoopDelay({ resolution: 20 }); atraso.enable(); } catch { atraso = null; }
  amostrar();
  setInterval(() => { try { amostrar(); } catch { /* a próxima tenta */ } }, AMOSTRA_MS).unref();
  setInterval(() => { try { vigiarCanais(); } catch { /* a próxima tenta */ } }, CANAIS_MS).unref();
}

/** Para os testes: põe acontecimentos e amostras à mão. */
const _teste = {
  evento: (e) => eventos.push(e),
  amostra: (a) => amostras.push(a),
  episodio: (e) => episodios.push(e),
  vigiarPerda,
  limpar: () => { eventos.length = 0; amostras.length = 0; minutos.length = 0; abertos.clear(); comPerda.clear(); episodios.length = 0; episodio = null; telas.clear(); contagem = { pedidos: 0, telas: new Set() }; },
};

module.exports = {
  ligar, registrar, classificar, contextoDe, lerProva, pedido, silencioDaTela, telasServidas, resumo,
  CAUSAS, LADO, LIMITES, SILENCIO_MS, _teste,
};
