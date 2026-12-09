'use strict';

const config = require('./config');
const { abrir, lerConfig } = require('./db');
const { criarApp } = require('./app');
const { encerrarSessoesMortas } = require('./lib/player');
const { rodarCobranca } = require('./lib/assinaturas');
const { verificarSinais } = require('./lib/relay');
const aovivo = require('./lib/aovivo');
const { atualizarGradeAutomatica, limparAntigos, aplicarFontesPadrao, atualizarFontesAposentadas } = require('./lib/epg');
const transcodificar = require('./lib/transcodificar');

const db = abrir();
// As fotos das atrações da vitrine: usa o token do TMDB guardado pelo painel (se o .env não tem
// um) e procura, sem segurar a subida, as fotos que ainda faltam.
const atracaoArtes = require('./lib/atracao-artes');
atracaoArtes.carregarToken(db);
// Canal que a importação da lista do fornecedor deixou com o nome errado: corrige, uma vez.
try {
  const corrigidos = require('./lib/correcoes-canais').aplicar(db);
  if (corrigidos.length) console.log(`[${config.marca}] Canais corrigidos: ${corrigidos.join(', ')}.`);
} catch (err) { console.error(`[${config.marca}] Falha ao corrigir o cadastro dos canais:`, err.message); }
// Logos salvos antes de a medição reconhecer "fundo branco próprio": mede de novo, uma vez.
require('./lib/logos').medirDeNovoSeARegraMudou(db);
// As versões menores das fotos e dos logos (o que o app pede para a tela inicial) ficam prontas
// em segundo plano, para o primeiro assinante não esperar a conversão.
require('./lib/miniaturas').adiantar(db);
// Monitoramento: mede o servidor e o sinal de cada canal, para explicar os travamentos.
require('./lib/monitoramento').ligar();
setTimeout(() => atracaoArtes.buscarEmSegundoPlano(db), 15_000).unref();
const servidor = criarApp(db).listen(config.port, () => {
  const url = `http://localhost:${config.port}${config.basePath}`;
  console.log(`[${config.marca}] Assinante: ${url}/  ·  Operação: ${url}/admin/`);
});
// Envio de vídeo grande e canal ao vivo são conexões longas: o proxy à frente controla o tempo.
servidor.requestTimeout = 0;
servidor.headersTimeout = 65_000;
servidor.keepAliveTimeout = 61_000;

const cada = (ms, nome, fn) => setInterval(() => {
  try { fn(); } catch (err) { console.error(`[${config.marca}] Falha em ${nome}:`, err.message); }
}, ms).unref();

// Telas que pararam de dar sinal de vida liberam a vaga do plano.
cada(30_000, 'sessões do player', () => encerrarSessoesMortas(db));
// Faturas do próximo ciclo e suspensão de quem passou da carência.
cada(60 * 60_000, 'cobrança', () => rodarCobranca(db));
// Sinal dos canais: o painel mostra quem está fora do ar.
cada(15 * 60_000, 'verificação de sinal', () => { verificarSinais(db).catch(() => {}); });
// Conversão dos canais em RTMP/SRT. Sob demanda, o canal entra no ar quando o assinante abre;
// esta volta de 30 em 30 segundos é quem desliga o que ninguém está mais assistindo e quem
// derruba a conversão de um canal que a operação tirou do ar.
cada(30_000, 'canais ao vivo', () => aovivo.sincronizar(db));
// Grade de programação: busca os XMLTV cadastrados e limpa o que passou há mais de uma semana.
// De poucas em poucas horas, e não uma vez por dia: as fontes públicas têm dia em que um canal
// vem vazio de manhã e cheio à tarde, e a importação seguinte é quem conserta. Importação que
// falha não apaga nada — a grade fica como estava.
const cuidarDaGrade = () => {
  const removidos = limparAntigos(db, 7);
  if (removidos) console.log(`[${config.marca}] Grade: ${removidos} programa(s) antigo(s) removido(s).`);
  return atualizarGradeAutomatica(db)
    .then((r) => {
      if (!r) return;
      console.log(`[${config.marca}] Grade atualizada: ${r.importados} programa(s) em ${r.canais} canal(is).`);
      for (const f of r.fontes ?? []) if (!f.ok) console.warn(`[${config.marca}] Grade: a fonte ${f.url} não respondeu (${f.erro}).`);
    })
    .catch((err) => console.error(`[${config.marca}] Falha ao atualizar a grade:`, err.message));
};
cada(config.grade.atualizarHoras * 60 * 60_000, 'atualização da grade', cuidarDaGrade);

setTimeout(() => {
  try { rodarCobranca(db); } catch (err) { console.error(`[${config.marca}] Falha na cobrança:`, err.message); }
  verificarSinais(db).catch(() => {});
  // Canais em RTMP/SRT. Sob demanda, sobem agora só os de TV aberta (ficam sempre ligados);
  // os demais entram no ar quando alguém abrir o app ou o canal.
  try {
    const { ligados, limitados, sob_demanda: sobDemanda } = aovivo.sincronizar(db);
    if (sobDemanda) console.log(`[${config.marca}] Ao vivo: conversão sob demanda (canal entra no ar ao ser assistido, sai após ${config.aoVivo.ociosoSegundos}s ocioso).`);
    else if (ligados) console.log(`[${config.marca}] Ao vivo: ${ligados} canal(is) convertendo para HLS.`);
    if (limitados) console.warn(`[${config.marca}] Ao vivo: ${limitados} canal(is) além do teto de ${config.aoVivo.maxCanais}.`);
  } catch (err) { console.error(`[${config.marca}] Falha ao ligar os canais ao vivo:`, err.message); }
  // Conversões que ficaram pela metade num reinício voltam para a fila.
  const retomadas = transcodificar.retomar(db);
  if (retomadas) console.log(`[${config.marca}] ${retomadas} conversão(ões) retomada(s).`);
  // Num servidor que reinicia todo dia, a atualização periódica nunca chegaria a rodar: ao subir,
  // põe a grade em dia se a última importação já passou do intervalo. Servidor que nunca teve
  // endereço de grade ganha antes as fontes públicas — é o que faz o guia aparecer preenchido
  // sem ninguém precisar cadastrar nada.
  try {
    if (aplicarFontesPadrao(db)) console.log(`[${config.marca}] Grade: fontes públicas cadastradas (${config.grade.fontesPadrao.length}). Dá para trocar em Configurações.`);
    // Fonte pública que mudou de endereço: troca e busca de novo já, sem esperar o intervalo —
    // a última importação, feita com o endereço antigo, veio faltando canal.
    const trocou = atualizarFontesAposentadas(db);
    if (trocou) console.log(`[${config.marca}] Grade: uma fonte pública mudou de endereço; a lista foi corrigida e a grade será buscada de novo.`);
    const { epg_importado_em: ultima } = lerConfig(db);
    const velha = !ultima || Date.now() - new Date(ultima).getTime() > config.grade.atualizarHoras * 60 * 60_000;
    if (velha || trocou) cuidarDaGrade();
  } catch (err) { console.error(`[${config.marca}] Falha ao conferir a grade:`, err.message); }
}, 3000).unref();

// Erro solto em tarefa de fundo não derruba a plataforma: fica registrado e o serviço continua.
process.on('unhandledRejection', (motivo) => console.error(`[${config.marca}] Promessa rejeitada sem tratamento:`, motivo));
process.on('uncaughtException', (err) => console.error(`[${config.marca}] Exceção não tratada:`, err));

/** Parada limpa: para de aceitar conexões, deixa as em curso terminarem e fecha o banco. */
let encerrando = false;
const encerrar = async (sinal) => {
  if (encerrando) return;
  encerrando = true;
  console.log(`[${config.marca}] ${sinal} recebido: encerrando…`);
  const prazo = setTimeout(() => { console.log(`[${config.marca}] Encerrando à força.`); process.exit(0); }, 15_000);
  prazo.unref();
  // Os ffmpeg do ao vivo são filhos deste processo: sem isto ficariam órfãos escrevendo em disco.
  // Espera os ffmpeg morrerem antes de o processo sair: filho vivo escrevendo em disco na
  // hora em que o contêiner é derrubado é pedaço pela metade na pasta do canal.
  try { await aovivo.desligarTudo(); } catch { /* nada convertendo */ }
  servidor.close(() => {
    try { db.close(); } catch { /* já fechado */ }
    clearTimeout(prazo);
    console.log(`[${config.marca}] Encerrado.`);
    process.exit(0);
  });
};
for (const sinal of ['SIGTERM', 'SIGINT']) process.on(sinal, () => encerrar(sinal));
