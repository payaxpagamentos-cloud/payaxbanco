'use strict';

/**
 * As fotos das atrações que os canais anunciam na vitrine ("Chicago Fire", "Jornal Nacional").
 *
 * A foto é da ATRAÇÃO, não do canal: a mesma série em dois canais usa a mesma imagem. Por isso a
 * tabela `atracao_artes` é indexada pelo nome (sem acento, espaço ou caixa) e não pelo canal.
 *
 * Há dois caminhos para a foto chegar:
 *   - a busca automática, que roda sozinha: no TMDB (a base das capas do catálogo) quando há
 *     token, e no TVmaze (base pública de séries, sem cadastro nem chave) quando não há ou
 *     quando o TMDB não tem;
 *   - a operação envia a imagem pelo painel (Destaques e home → Fotos dos programas).
 * O que a operação enviou nunca é trocado pela busca. E foto que a operação TIROU não volta: fica
 * anotado que aquela atração é para ficar sem foto.
 */

const config = require('../config');
const { agora } = require('../db');
const { ErroNegocio } = require('./erros');
const { lerProgramas, chaveDoNome } = require('./programas-canal');
const tmdb = require('./tmdb');
const midia = require('./midia');
const { baixarImagem } = require('./baixar');

/**
 * Canais em que a foto achada pela BUSCA AUTOMÁTICA não vai para o app sem alguém conferir.
 *
 * Programa de TV aberta, de notícias, de esportes e de canal local ou religioso é feito por
 * gente que muda: o apresentador sai, a bancada troca — e a foto que as bases públicas guardam
 * continua sendo a antiga. Foi o que apareceu: o telejornal anunciado com a foto de um
 * apresentador que já não está nele. A plataforma não tem como saber quem está na imagem; então,
 * nesses canais, só vale a foto que a operação enviou ou conferiu no painel (Destaques e home →
 * Fotos dos programas → "Usar esta foto"). Sem foto conferida, o quadro leva o logo do canal.
 *
 * Série, filme, desenho e documentário seguem com a foto automática: é a arte da obra, que não
 * envelhece do mesmo jeito.
 */
const SO_FOTO_CONFERIDA = new Set(['aberta', 'noticias', 'esportes', 'local', 'religioso']);
const pedeFotoConferida = (categoria) => SO_FOTO_CONFERIDA.has(categoria);

/** De quantos em quantos dias vale procurar de novo uma atração que o TMDB não tinha. */
const TENTAR_DE_NOVO_DIAS = 7;

/** Todas as atrações cadastradas, cada uma com os canais em que aparece e a foto (ou null). */
function listar(db) {
  const artes = new Map(db.prepare('SELECT chave, midia_id, origem FROM atracao_artes').all().map((a) => [a.chave, a]));
  const porChave = new Map();
  for (const canal of db.prepare("SELECT nome, categoria, atracoes FROM canais WHERE atracoes IS NOT NULL AND atracoes <> '' ORDER BY ordem, numero").all()) {
    for (const nome of lerProgramas(canal.atracoes)) {
      const chave = chaveDoNome(nome);
      if (!chave) continue;
      if (!porChave.has(chave)) {
        porChave.set(chave, { chave, nome, canais: [], arte: artes.get(chave)?.midia_id ?? null, origem: artes.get(chave)?.origem ?? null, a_conferir: false });
      }
      const a = porChave.get(chave);
      a.canais.push(canal.nome);
      // Foto da busca automática num canal que pede foto conferida: está guardada, mas não vai
      // para o app enquanto a operação não disser "usar esta foto" (ou enviar outra).
      if (a.arte && a.origem !== 'painel' && pedeFotoConferida(canal.categoria)) a.a_conferir = true;
    }
  }
  return [...porChave.values()];
}

/**
 * nome da atração (como está escrito no canal) → id da imagem. Só as que têm foto.
 * Com `soConferidas`, só as que a operação enviou ou conferiu no painel.
 */
function fotosPorChave(db, { soConferidas = false } = {}) {
  return new Map(db.prepare(`SELECT chave, midia_id FROM atracao_artes WHERE midia_id IS NOT NULL${soConferidas ? " AND origem = 'painel'" : ''}`)
    .all().map((a) => [a.chave, a.midia_id]));
}

/**
 * As fotos que valem para cada canal, conforme o tema dele (ver SO_FOTO_CONFERIDA).
 * @returns {(categoria: string) => Map<string, number>}
 */
function fotosPorCategoria(db) {
  const todas = fotosPorChave(db);
  const conferidas = fotosPorChave(db, { soConferidas: true });
  return (categoria) => (pedeFotoConferida(categoria) ? conferidas : todas);
}

/** Para a lista de canais do app: { 'Chicago Fire': 12 } com as atrações deste canal que têm foto. */
function fotosDoCanal(fotos, atracoes) {
  const saida = {};
  for (const nome of atracoes) {
    const id = fotos.get(chaveDoNome(nome));
    if (id) saida[nome] = id;
  }
  return saida;
}

/**
 * A foto do programa que está NO AR (o título vem da grade), para o quadro "no ar agora" da
 * vitrine. É a mesma foto da atração de mesmo nome — em qualquer canal: a foto é do programa.
 *
 * A grade costuma escrever mais do que o nome: "Chicago Fire: Heróis Contra o Fogo", "MasterChef
 * Brasil - Reprise", "Jornal Nacional (ao vivo)". Então vale o título inteiro e, não achando, o
 * que vem antes do primeiro separador. Nada de "parecido": foto de outro programa é pior que
 * foto nenhuma, e sem foto o quadro mostra o logo do canal.
 */
function fotoDoPrograma(fotos, titulo) {
  const inteiro = String(titulo ?? '').trim();
  if (!inteiro) return null;
  const cabeca = inteiro.split(/\s[-–—|]\s|[:(|]/)[0];
  for (const nome of [inteiro, cabeca]) {
    const chave = chaveDoNome(nome);
    // Chave curta demais ("A", "Jô") casaria com qualquer coisa parecida: fica sem foto.
    if (chave.length >= 4 && fotos.has(chave)) return fotos.get(chave);
  }
  return null;
}

function gravar(db, nome, midiaId, origem) {
  const chave = chaveDoNome(nome);
  if (!chave) throw new ErroNegocio('Diga de qual programa é a foto.', 422);
  db.prepare(`INSERT INTO atracao_artes (chave, nome, midia_id, origem, tentado_em, criado_em) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(chave) DO UPDATE SET nome = excluded.nome, midia_id = excluded.midia_id, origem = excluded.origem, tentado_em = excluded.tentado_em`)
    .run(chave, String(nome).slice(0, 80), midiaId, origem, agora(), agora());
}

/** A operação escolheu a foto (ou tirou: midiaId null). Vale sobre a busca automática. */
const definir = (db, nome, midiaId) => gravar(db, nome, midiaId, midiaId ? 'painel' : 'removida');

/**
 * O resultado do TMDB é mesmo esta atração? A busca sempre devolve ALGUMA coisa, e foto de outra
 * série é pior que foto nenhuma. Aceita quando um nome contém o outro, ou quando começam iguais
 * por um bom trecho ("Lei & Ordem: SVU" × "Lei & Ordem: Unidade de Vítimas Especiais").
 */
function parecido(procurado, achado) {
  const a = chaveDoNome(procurado);
  const b = chaveDoNome(achado);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  let iguais = 0;
  while (iguais < a.length && iguais < b.length && a[iguais] === b[iguais]) iguais += 1;
  return iguais >= Math.min(8, a.length, b.length);
}

// ---------------------------------------------------------------- onde procurar

/**
 * O nome ORIGINAL das atrações que aqui têm título traduzido. As bases de séries respondem bem
 * pelo nome original e mal pelo brasileiro ("Trato Feito" não acha nada; "Pawn Stars" acha).
 * Atração que não está aqui é procurada pelo nome que a operação escreveu.
 */
const NOME_ORIGINAL = {
  leiordemsvu: 'Law & Order: Special Victims Unit',
  leieordemsvu: 'Law & Order: Special Victims Unit',
  leiordem: 'Law & Order',
  acasadodragao: 'House of the Dragon',
  tratofeito: 'Pawn Stars',
  alienigenasdopassado: 'Ancient Aliens',
  cacadoresdereliquias: 'American Pickers',
  largadosepelados: 'Naked and Afraid',
  pescamortal: 'Deadliest Catch',
  '90diasparacasar': '90 Day Fiancé',
  quilosmortais: 'My 600-lb Life',
  oincrivelmundodegumball: 'The Amazing World of Gumball',
  horadeaventura: 'Adventure Time',
  bobesponja: 'SpongeBob SquarePants',
  miraculousasaventurasdeladybug: 'Miraculous: Tales of Ladybug & Cat Noir',
  csiinvestigacaocriminal: 'CSI: Crime Scene Investigation',
};

const TVMAZE = 'https://api.tvmaze.com';
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function pedirAoTvmaze(caminho) {
  const resp = await fetch(`${TVMAZE}${caminho}`, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`o TVmaze respondeu ${resp.status}`);
  return resp.json();
}

/** Endereço da foto de uma série no TVmaze: a imagem de fundo (deitada); sem ela, o cartaz. */
async function fotoNoTvmaze(termo) {
  const achados = (await pedirAoTvmaze(`/search/shows?q=${encodeURIComponent(termo)}`)) ?? [];
  const serie = achados.map((a) => a.show).find((s) => s && parecido(termo, s.name));
  if (!serie) return null;
  // A base pede no máximo 20 pedidos a cada 10 s; com a pausa ficamos bem abaixo.
  await pausa(400);
  const imagens = (await pedirAoTvmaze(`/shows/${serie.id}/images`)) ?? [];
  const fundos = imagens.filter((i) => i.type === 'background' && i.resolutions?.original?.url)
    .sort((a, b) => Number(Boolean(b.main)) - Number(Boolean(a.main)));
  return fundos[0]?.resolutions.original.url ?? serie.image?.original ?? null;
}

/** Endereço da foto no TMDB (só com token): o banner da série ou do filme. */
async function fotoNoTmdb(nomes) {
  for (const termo of nomes) {
    for (const tipo of ['serie', 'filme']) {
      const resultados = await tmdb.buscar(termo, { tipo, limite: 5 });
      const certo = resultados.find((r) => r.banner && (parecido(termo, r.nome) || parecido(termo, r.nome_original)));
      // A busca devolve o banner em 780 px; a vitrine ocupa a tela, então vai o de 1280.
      if (certo) return certo.banner.replace('/w780/', '/w1280/');
    }
  }
  return null;
}

/** Procura a foto de uma atração nas bases disponíveis. Devolve o endereço da imagem ou null. */
async function procurarFoto(nome) {
  const original = NOME_ORIGINAL[chaveDoNome(nome)];
  const nomes = original ? [original, nome] : [nome];
  if (tmdb.ligado()) {
    const doTmdb = await fotoNoTmdb(nomes).catch(() => null);
    if (doTmdb) return doTmdb;
  }
  for (const termo of nomes) {
    const doTvmaze = await fotoNoTvmaze(termo);
    if (doTvmaze) return doTvmaze;
    await pausa(400);
  }
  return null;
}

/** A busca automática está valendo? (TV_FOTOS_AUTO=0 desliga; nos testes vem desligada.) */
const buscaLigada = () => Boolean(config.fotosAutomaticas);

let buscando = null;

/**
 * Procura a foto das atrações que ainda não têm nenhuma. Uma busca por vez: chamada enquanto
 * outra roda devolve a mesma promessa.
 *
 * @returns {Promise<{ ligado: boolean, achadas: number, sem_foto: string[] }>}
 */
function buscarQueFaltam(db, { por = null } = {}) {
  if (!buscaLigada()) return Promise.resolve({ ligado: false, achadas: 0, sem_foto: [] });
  if (buscando) return buscando;
  buscando = (async () => {
    const dono = por ?? db.prepare("SELECT id FROM usuarios WHERE perfil = 'admin' AND ativo = 1 ORDER BY id LIMIT 1").get();
    if (!dono) return { ligado: true, achadas: 0, sem_foto: [] };
    const tentadas = new Map(db.prepare('SELECT chave, tentado_em FROM atracao_artes').all().map((a) => [a.chave, a.tentado_em]));
    const limite = Date.now() - TENTAR_DE_NOVO_DIAS * 86_400_000;
    let achadas = 0;
    const semFoto = [];
    for (const a of listar(db)) {
      // Já tem foto, foi tirada pela operação, ou foi procurada há pouco: não mexe.
      if (a.arte || a.origem === 'painel' || a.origem === 'removida') continue;
      if (tentadas.has(a.chave) && Date.parse(tentadas.get(a.chave)) > limite) { semFoto.push(a.nome); continue; }
      try {
        const endereco = await procurarFoto(a.nome);
        if (!endereco) { gravar(db, a.nome, null, 'busca'); semFoto.push(a.nome); continue; }
        const conteudo = await baixarImagem(endereco, { tentativas: 2 });
        const m = midia.salvarImagem(db, dono, conteudo, { nome: `atracao-${a.chave}` });
        gravar(db, a.nome, m.id, 'busca');
        achadas += 1;
      } catch (err) {
        // Uma atração que falhou não derruba as outras; fica para a próxima rodada.
        console.error(`[${config.marca}] Foto de "${a.nome}" não veio:`, err.message);
        semFoto.push(a.nome);
      }
    }
    // As versões menores das fotos novas ficam prontas antes de alguém pedir.
    if (achadas) require('./miniaturas').adiantar(db);
    return { ligado: true, achadas, sem_foto: semFoto };
  })().finally(() => { buscando = null; });
  return buscando;
}

/** Dispara a busca sem esperar nem deixar erro escapar (início do servidor, canal salvo). */
function buscarEmSegundoPlano(db) {
  buscarQueFaltam(db).catch((err) => console.error(`[${config.marca}] Busca de fotos das atrações:`, err.message));
}

// ---------------------------------------------------------------- token do TMDB pelo painel
//
// O token sempre pôde vir do .env (TV_TMDB_TOKEN). Mas mexer no .env pede terminal no servidor, e
// a operação trabalha do celular; então ele também pode ser digitado no painel. Fica na tabela de
// configurações, que NÃO é devolvida por rota nenhuma (lerConfig lista as chaves que entrega, e
// esta não está lá): o painel só fica sabendo se há token ou não.

const CHAVE_DO_TOKEN = 'tmdb_token';

/** No início do servidor: sem token no .env, usa o que foi guardado pelo painel. */
function carregarToken(db) {
  if (config.tmdb.token) return;
  const guardado = db.prepare('SELECT valor FROM configuracoes WHERE chave = ?').get(CHAVE_DO_TOKEN);
  if (guardado?.valor) config.tmdb.token = guardado.valor;
}

/** Confere o token no próprio TMDB antes de guardar: token errado não entra. */
async function guardarToken(db, token) {
  const novo = String(token ?? '').trim();
  if (novo.length < 20 || novo.length > 400 || /\s/.test(novo)) throw new ErroNegocio('Cole o token do TMDB inteiro, sem espaços.', 422);
  const anterior = config.tmdb.token;
  config.tmdb.token = novo;
  try {
    await tmdb.buscar('Chicago Fire', { tipo: 'serie', limite: 1 });
  } catch (err) {
    config.tmdb.token = anterior;
    throw new ErroNegocio(`O TMDB não aceitou este token (${err.message}). Confira se copiou o "Token de leitura da API" inteiro.`, 422);
  }
  db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').run(CHAVE_DO_TOKEN, novo);
}

module.exports = { listar, fotosPorChave, fotosPorCategoria, pedeFotoConferida, fotosDoCanal, fotoDoPrograma, definir, buscarQueFaltam, buscarEmSegundoPlano, buscaLigada, parecido, carregarToken, guardarToken };
