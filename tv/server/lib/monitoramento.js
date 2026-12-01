'use strict';

/**
 * Monitoramento: quando um canal trava, de onde veio o problema?
 *
 * Três suspeitos, e cada um deixa um rastro diferente:
 *  - o CANAL (o sinal do fornecedor): a conversão para de receber vídeo — a lista do canal para
 *    de ganhar pedaço novo — ou cai e reconecta. Isso o servidor vê sozinho, olhando a pasta do
 *    canal a cada 5 s;
 *  - o SERVIDOR: processador no teto, memória no fim ou o próprio programa respondendo devagar.
 *    Também medido aqui, a cada 10 s;
 *  - a INTERNET do assinante: o servidor estava bem e o canal tinha pedaço novo, mas o vídeo
 *    parou no aparelho. Esse é o caso que sobra — e o aparelho manda a velocidade que mediu.
 *
 * O aparelho avisa quando travou (POST /play/travamento, ao destravar ou ao fechar travado) e o
 * servidor cruza o horário do travamento com o que viu no canal e em si mesmo. O resultado fica
 * na tabela `travamentos` (7 dias) e aparece no painel, em Monitoramento.
 *
 * As medidas do servidor e os acontecimentos dos canais ficam em memória: reiniciar o servidor
 * zera o gráfico, mas não os travamentos já classificados.
 */

const fs = require('node:fs');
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

const amostras = [];   // { em, processador, atrasoMs, memoriaLivreMB, discoLivreGB, saidaMbps, conversoes }
const minutos = [];    // { em (início do minuto), processador (máx), atrasoMs (máx), memoriaLivreMB (mín), saidaMbps (máx) }
const eventos = [];    // { canal_id, tipo: 'sinal_parou'|'conversao_caiu', inicio, fim, detalhe }
const abertos = new Map(); // canal_id → evento 'sinal_parou' em andamento
const tentativasVistas = new Map();
let ligado = false;
let atraso = null;
let cpuAntes = null;
let appAntes = null;
let redeAntes = null;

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

/** Megabits por segundo saindo do servidor (o que vai para os assinantes). */
function lerSaida() {
  try {
    const linhas = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
    let bytes = 0;
    for (const l of linhas) {
      const [nome, resto] = l.split(':');
      if (!resto || nome.trim() === 'lo') continue;
      bytes += Number(resto.trim().split(/\s+/)[8] ?? 0);
    }
    const agora = Date.now();
    const antes = redeAntes;
    redeAntes = { bytes, agora };
    if (!antes || agora <= antes.agora || bytes < antes.bytes) return null;
    return Math.round(((bytes - antes.bytes) * 8) / ((agora - antes.agora) / 1000) / 1e5) / 10;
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
  const amostra = {
    em: Date.now(),
    processador: lerProcessador(),
    // O atraso do próprio programa: quanto uma tarefa esperou na fila (p99 dos últimos 10 s).
    atrasoMs: atraso ? Math.round(atraso.percentile(99) / 1e6) : null,
    memoriaLivreMB,
    discoLivreGB: lerDisco(),
    saidaMbps: lerSaida(),
    conversoes: aovivo.idsConvertendo().length,
    appNucleos: lerApp(),
  };
  atraso?.reset();
  amostras.push(amostra);
  if (amostras.length > GUARDA_AMOSTRAS) amostras.splice(0, amostras.length - GUARDA_AMOSTRAS);

  const minuto = Math.floor(amostra.em / 60_000) * 60_000;
  let m = minutos.at(-1);
  if (!m || m.em !== minuto) {
    m = { em: minuto, processador: null, atrasoMs: null, memoriaLivreMB: null, saidaMbps: null };
    minutos.push(m);
    if (minutos.length > GUARDA_MINUTOS) minutos.splice(0, minutos.length - GUARDA_MINUTOS);
  }
  const maior = (a, b) => (b === null ? a : a === null ? b : Math.max(a, b));
  const menor = (a, b) => (b === null ? a : a === null ? b : Math.min(a, b));
  m.processador = maior(m.processador, amostra.processador);
  m.atrasoMs = maior(m.atrasoMs, amostra.atrasoMs);
  m.memoriaLivreMB = menor(m.memoriaLivreMB, amostra.memoriaLivreMB);
  m.saidaMbps = maior(m.saidaMbps, amostra.saidaMbps);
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
  // Canal que parou de converter com o sinal parado: o acontecimento termina aí.
  for (const [id, ev] of abertos) {
    if (!aovivo.idsConvertendo().includes(id)) { ev.fim = agora; abertos.delete(id); }
  }
  const limite = agora - GUARDA_EVENTOS_MS;
  while (eventos.length && (eventos[0].fim ?? agora) < limite) eventos.shift();
}

// ---------------------------------------------------------------- classificar

const CAUSAS = {
  canal: 'Canal (sinal do fornecedor)',
  servidor: 'Servidor',
  internet: 'Internet do assinante',
  origem_externa: 'Internet do assinante ou origem externa',
};

/**
 * De onde veio um travamento que durou de `inicio` a `fim` (ms), num canal (ou sem canal: filme).
 * @returns {{ causa: keyof CAUSAS, detalhe: string }}
 */
function classificar({ inicio, fim, canal, rede }) {
  const janelaIni = inicio - 20_000;
  const janelaFim = fim + 5_000;
  if (canal) {
    const doCanal = eventos.filter((e) => e.canal_id === canal.id && e.inicio <= janelaFim && (e.fim ?? Date.now()) >= janelaIni);
    const parou = doCanal.find((e) => e.tipo === 'sinal_parou');
    if (parou) {
      const s = Math.round(((parou.fim ?? Date.now()) - parou.inicio) / 1000);
      return { causa: 'canal', detalhe: `O sinal do ${canal.nome} parou de chegar do fornecedor${s > 0 ? ` por ${s} s` : ''}.` };
    }
    const caiu = doCanal.find((e) => e.tipo === 'conversao_caiu');
    if (caiu) return { causa: 'canal', detalhe: `A conexão com o fornecedor do ${canal.nome} caiu e reconectou (${caiu.detalhe}).` };
  }
  const pesadas = amostras.filter((a) => a.em >= janelaIni && a.em <= janelaFim + AMOSTRA_MS).map(sobrecarga).filter((m) => m.length);
  if (pesadas.length) return { causa: 'servidor', detalhe: `O servidor estava sobrecarregado: ${pesadas[0].join(', ')}.` };

  const partes = [];
  if (rede?.mbps) partes.push(`velocidade medida no aparelho: ${rede.mbps} Mbps`);
  if (rede?.tipo) partes.push(`conexão ${rede.tipo}`);
  const medida = partes.length ? ` (${partes.join(', ')})` : '';
  if (canal && canal.fonte !== 'rtmp') {
    return { causa: 'origem_externa', detalhe: `O servidor estava bem. Este canal vem de origem externa, que a plataforma não acompanha: pode ter sido ela ou a internet do assinante${medida}.` };
  }
  return { causa: 'internet', detalhe: `O servidor estava bem e o sinal do canal estava chegando: o vídeo parou no aparelho${medida}.` };
}

// ---------------------------------------------------------------- registrar e consultar

/** Grava um travamento já classificado. Apaga os de mais de 7 dias de vez em quando. */
function registrar(db, { sessao, segundos, rede, fechou }) {
  const fim = Date.now();
  const inicio = fim - segundos * 1000;
  const canal = sessao.canal_id ? db.prepare('SELECT id, nome, fonte FROM canais WHERE id = ?').get(sessao.canal_id) : null;
  const { causa, detalhe } = classificar({ inicio, fim, canal, rede });
  db.prepare(`INSERT INTO travamentos (criado_em, inicio, usuario_id, sessao_id, canal_id, titulo_id, dispositivo, segundos, causa, detalhe, mbps, rede, fechou)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(new Date(fim).toISOString(), new Date(inicio).toISOString(), sessao.usuario_id, sessao.id, sessao.canal_id ?? null, sessao.titulo_id ?? null,
      sessao.dispositivo ?? null, segundos, causa, detalhe, rede?.mbps ?? null, rede?.tipo ?? null, fechou ? 1 : 0);
  if (Math.random() < 0.05) {
    db.prepare('DELETE FROM travamentos WHERE criado_em < ?').run(new Date(fim - DIAS_DE_TRAVAMENTO * 86_400_000).toISOString());
  }
  return { causa, detalhe };
}

/** O que a tela de Monitoramento mostra. */
function resumo(db) {
  const agora = Date.now();
  const ultima = amostras.at(-1) ?? null;
  const desde = new Date(agora - 86_400_000).toISOString();
  const porCausa = Object.fromEntries(Object.keys(CAUSAS).map((c) => [c, 0]));
  for (const r of db.prepare('SELECT causa, COUNT(*) AS n FROM travamentos WHERE criado_em >= ? GROUP BY causa').all(desde)) porCausa[r.causa] = r.n;

  const nomes = new Map(db.prepare('SELECT id, nome, numero FROM canais').all().map((c) => [c.id, c]));
  const porCanal = new Map();
  const doCanal = (id) => {
    if (!porCanal.has(id)) porCanal.set(id, { canal_id: id, nome: nomes.get(id)?.nome ?? `Canal ${id}`, numero: nomes.get(id)?.numero ?? null, sinal_parou: 0, segundos_parado: 0, quedas: 0, travamentos: 0 });
    return porCanal.get(id);
  };
  for (const e of eventos) {
    const c = doCanal(e.canal_id);
    if (e.tipo === 'sinal_parou') { c.sinal_parou += 1; c.segundos_parado += Math.round(((e.fim ?? agora) - e.inicio) / 1000); } else c.quedas += 1;
  }
  for (const r of db.prepare('SELECT canal_id, COUNT(*) AS n FROM travamentos WHERE criado_em >= ? AND canal_id IS NOT NULL GROUP BY canal_id').all(desde)) {
    doCanal(r.canal_id).travamentos = r.n;
  }

  const ultimos = db.prepare(`SELECT t.criado_em, t.segundos, t.causa, t.detalhe, t.mbps, t.rede, t.dispositivo, t.fechou,
      c.nome AS canal_nome, c.numero AS canal_numero, ti.nome AS titulo_nome, u.nome AS assinante, u.email
    FROM travamentos t LEFT JOIN canais c ON c.id = t.canal_id LEFT JOIN titulos ti ON ti.id = t.titulo_id LEFT JOIN usuarios u ON u.id = t.usuario_id
    ORDER BY t.criado_em DESC, t.id DESC LIMIT 60`).all();

  // Por hora, para o gráfico das últimas 24 h: o pior minuto de cada hora.
  const horas = [];
  for (const m of minutos) {
    const hora = Math.floor(m.em / 3_600_000) * 3_600_000;
    let h = horas.at(-1);
    if (!h || h.em !== hora) { h = { em: new Date(hora).toISOString(), processador: null, atrasoMs: null, memoriaLivreMB: null, saidaMbps: null, _em: hora }; horas.push(h); }
    for (const k of ['processador', 'atrasoMs', 'saidaMbps']) if (m[k] !== null) h[k] = Math.max(h[k] ?? 0, m[k]);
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
      total: nucleosTotal,
      conversoes: nucleosConversoes,
      app: ultima?.appNucleos ?? null,
      outros: nucleosTotal === null ? null : Math.max(0, Math.round((nucleosTotal - nucleosConversoes - (ultima?.appNucleos ?? 0)) * 100) / 100),
      canais: porConversao.slice(0, 12),
    },
    causas: CAUSAS,
    servidor: ultima ? { ...ultima, em: new Date(ultima.em).toISOString(), nucleos: aovivo.recursos().nucleos, sobrecarga: sobrecarga(ultima) } : null,
    sinal_parado_agora: [...abertos.values()].map((e) => ({
      canal_id: e.canal_id, nome: nomes.get(e.canal_id)?.nome ?? `Canal ${e.canal_id}`, desde: new Date(e.inicio).toISOString(),
      segundos: Math.round((agora - e.inicio) / 1000),
    })),
    travamentos_24h: porCausa,
    canais: [...porCanal.values()].filter((c) => c.sinal_parou || c.quedas || c.travamentos)
      .sort((a, b) => (b.travamentos + b.sinal_parou + b.quedas) - (a.travamentos + a.sinal_parou + a.quedas)).slice(0, 30),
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
  limpar: () => { eventos.length = 0; amostras.length = 0; minutos.length = 0; abertos.clear(); },
};

module.exports = { ligar, registrar, classificar, resumo, CAUSAS, LIMITES, _teste };
