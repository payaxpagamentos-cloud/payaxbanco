'use strict';

const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const v = require('./validacao');

/** Avisa que a grade mudou: o que estiver guardado em memória sobre canais e guia deixa de valer. */
const gradeMudou = () => require('./embed').invalidar();

/**
 * Grade de programação (EPG). A operação cadastra na mão, importa um XMLTV (o formato que as
 * emissoras e os agregadores publicam) ou deixa em branco: sem grade, o canal mostra "Ao vivo".
 */

/** O que está no ar agora em cada canal (um registro por canal). */
function agoraEmTodos(db, canalIds = null) {
  const instante = new Date().toISOString();
  const filtro = canalIds?.length ? `AND canal_id IN (${canalIds.map(() => '?').join(',')})` : '';
  const linhas = db.prepare(`SELECT * FROM programas WHERE inicio <= ? AND fim > ? ${filtro} ORDER BY canal_id, inicio`)
    .all(instante, instante, ...(canalIds ?? []));
  return new Map(linhas.map((p) => [p.canal_id, p]));
}

const noAr = (db, canalId) => {
  const instante = new Date().toISOString();
  return db.prepare('SELECT * FROM programas WHERE canal_id = ? AND inicio <= ? AND fim > ? ORDER BY inicio LIMIT 1').get(Number(canalId), instante, instante) ?? null;
};

const aSeguir = (db, canalId, limite = 4) => db.prepare('SELECT * FROM programas WHERE canal_id = ? AND inicio > ? ORDER BY inicio LIMIT ?')
  .all(Number(canalId), new Date().toISOString(), limite);

/** Grade de um período (para a tela "Guia de canais"). */
/**
 * A grade do guia: colunas CONTADAS, não `p.*`.
 *
 * Medido com a grade real (116 canais, 38 horas, 2.784 programas): com `p.*` a resposta do guia
 * saía com 3,1 MB, e 2,5 MB disso era a DESCRIÇÃO de cada programa — texto que a grade não
 * mostra, só a janela que abre quando alguém toca num programa. Três megabytes para desenhar
 * uma tabela de horários, no celular, no 4G do assinante.
 *
 * A descrição agora vem por `programa(db, id)`, quando a janela abre. Uma consulta de uma linha
 * contra três megabytes que quase ninguém lê.
 *
 * `comDescricao` existe para o PAINEL, e é obrigatório lá: a tela de editar programa preenche o
 * formulário com o que esta consulta devolve. Sem a descrição, o campo viria vazio e salvar
 * APAGARIA o texto que estava lá — sem ninguém perceber até alguém reclamar da grade vazia.
 */
const grade = (db, { canalId = null, de, ate, comDescricao = false }) => db.prepare(`SELECT p.id, p.canal_id, p.titulo, p.subtitulo,
    p.inicio, p.fim, p.categoria, p.classificacao, p.ao_vivo, p.temporada, p.episodio,
    ${comDescricao ? 'p.descricao,' : ''}
    c.nome AS canal_nome, c.numero AS canal_numero FROM programas p JOIN canais c ON c.id = p.canal_id
  WHERE p.fim > ? AND p.inicio < ? ${canalId ? 'AND p.canal_id = ?' : ''} AND c.ativo = 1
  ORDER BY c.ordem, c.numero, p.inicio`).all(de, ate, ...(canalId ? [Number(canalId)] : []));

/** Um programa inteiro, com a descrição — para a janela que abre no guia. */
const programa = (db, id) => db.prepare(`SELECT p.*, c.nome AS canal_nome, c.numero AS canal_numero
  FROM programas p JOIN canais c ON c.id = p.canal_id WHERE p.id = ? AND c.ativo = 1`).get(Number(id)) ?? null;

/** Quanto do programa já passou, em %, ou null quando ele não está no ar agora (a barrinha do guia). */
function andamento(p) {
  if (!p) return null;
  const inicio = Date.parse(p.inicio);
  const fim = Date.parse(p.fim);
  const agoraMs = Date.now();
  if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim <= inicio) return null;
  if (agoraMs < inicio || agoraMs >= fim) return null;
  return Math.min(100, Math.max(0, Math.round(((agoraMs - inicio) / (fim - inicio)) * 100)));
}

/** Grava um programa, recusando sobreposição com outro do mesmo canal. */
function salvarPrograma(db, canalId, d, { id = null } = {}) {
  const inicio = v.instante(d.inicio, 'o início');
  const fim = v.instante(d.fim, 'o fim');
  v.exigir(fim > inicio, 'O fim do programa precisa ser depois do início.');
  v.exigir(Date.parse(fim) - Date.parse(inicio) <= 24 * 3600_000, 'Um programa não pode passar de 24 horas.');
  const conflito = db.prepare(`SELECT id, titulo, inicio FROM programas WHERE canal_id = ? AND id <> ? AND inicio < ? AND fim > ? LIMIT 1`)
    .get(Number(canalId), Number(id) || -1, fim, inicio);
  if (conflito) throw new ErroNegocio(`Choca com "${conflito.titulo}" na grade deste canal.`, 409, { programa_id: conflito.id });
  const campos = [
    v.texto(d.titulo, 'o nome do programa', 200),
    v.opcional(d.subtitulo, 'o subtítulo', 200),
    v.opcional(d.descricao, 'a descrição', 2000),
    inicio,
    fim,
    v.opcional(d.categoria, 'a categoria', 60),
    v.classificacao(d.classificacao),
    v.booleano(d.ao_vivo) ? 1 : 0,
    v.inteiroOpcional(d.temporada, 'a temporada', { min: 1, max: 100 }),
    v.inteiroOpcional(d.episodio, 'o episódio', { min: 1, max: 10_000 }),
  ];
  // Mexeu na grade pelo painel: as telas de canais e o guia guardam o resultado por alguns
  // segundos, e sem este aviso a operação salvaria o programa e não o veria aparecer.
  gradeMudou();
  if (id) {
    db.prepare(`UPDATE programas SET titulo = ?, subtitulo = ?, descricao = ?, inicio = ?, fim = ?, categoria = ?, classificacao = ?, ao_vivo = ?,
      temporada = ?, episodio = ? WHERE id = ? AND canal_id = ?`).run(...campos, Number(id), Number(canalId));
    return db.prepare('SELECT * FROM programas WHERE id = ?').get(Number(id));
  }
  const r = db.prepare(`INSERT INTO programas (titulo, subtitulo, descricao, inicio, fim, categoria, classificacao, ao_vivo, temporada, episodio, canal_id, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...campos, Number(canalId), agora());
  return db.prepare('SELECT * FROM programas WHERE id = ?').get(Number(r.lastInsertRowid));
}

/** Limpa a grade antiga (o guia só precisa de alguns dias para trás). */
const limparAntigos = (db, dias = 7) => db.prepare('DELETE FROM programas WHERE fim < ?')
  .run(new Date(Date.now() - dias * 86_400_000).toISOString()).changes;

/** Data do XMLTV: "20260317203000 -0300" (o fuso é opcional). */
function dataXmltv(valor) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?$/.exec(String(valor ?? '').trim());
  if (!m) return null;
  const [, a, mes, d, h, min, s, fuso] = m;
  const deslocamento = fuso ? `${fuso.slice(0, 3)}:${fuso.slice(3)}` : 'Z';
  const t = Date.parse(`${a}-${mes}-${d}T${h}:${min}:${s ?? '00'}${deslocamento}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const semTags = (t) => String(t ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();

/**
 * Títulos que o provedor de grade põe quando NÃO tem a programação do canal ("Canal não
 * disponível", "Comunicado importante", "Sem informação"…). Não são programas: se entrassem, o
 * guia anunciaria "Canal Não Disponível" num canal que está no ar — e o canal contaria como
 * "tem grade", tirando a vez de outra fonte que tem a programação de verdade.
 */
const TITULO_VAZIO = /^(canal (n[ãa]o|indispon)|comunicado importante|sem (informa|programa)|programa(ç|c)(ã|a)o (n(ã|a)o|indispon)|informa(ç|c)(ã|a)o n(ã|a)o|no (information|programme|program)|to be announced|tba$|a definir)/i;
const tituloVazio = (titulo) => TITULO_VAZIO.test(String(titulo ?? '').trim());

const dentro = (bloco, tag) => {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(bloco);
  return m ? semTags(m[1]) : null;
};

/** Classificação indicativa a partir do texto do XMLTV ("16", "16 anos", "L", "Livre"). */
function classificacaoXmltv(bloco) {
  const r = dentro(bloco, 'rating');
  if (!r) return 0;
  if (/livre|^l$/i.test(r)) return 0;
  const n = Number((/\b(10|12|14|16|18)\b/.exec(r) ?? [])[1]);
  return [10, 12, 14, 16, 18].includes(n) ? n : 0;
}

/**
 * Nome de canal como o provedor de grade escreve, sem a praça e sem os marcadores:
 * "São Paulo/SP  Globo HD" vira "Globo".
 */
const limparNomeDeGrade = (nome) => String(nome ?? '')
  .replace(/^[A-Za-zÀ-ÿ\s]+\/[A-Za-z]{2}\s+/, '')
  // Alguns provedores repetem no nome o sufixo do identificador: "SBT.br", "Globo News HD.br".
  .replace(/\.br\s*$/i, '')
  .replace(/\b(HD|FHD|SD|4K|UHD|espelho|alternativo)\b/gi, '')
  .replace(/[¹²³]/g, '')
  .replace(/\(\s*\)/g, '')
  .trim();

/**
 * Canais que a grade chama por outro nome. A comparação de nomes é rígida de propósito (não deixa
 * "Rede Brasil" virar "TV Brasil"), e por isso não enxerga que "Canal OFF" é o "OFF" da grade nem
 * que "Discovery ID" é o "ID". Aqui ficam só casos conferidos, um a um, nas fontes públicas: a
 * chave é o nome do canal como a operação cadastra, e a lista, como ele aparece na grade.
 */
const OUTROS_NOMES_NA_GRADE = new Map(Object.entries({
  'Canal OFF': ['OFF'],
  'Discovery ID': ['ID', 'Investigação Discovery', 'Investigation Discovery'],
  'Investigação Discovery': ['ID', 'Discovery ID'],
  'USA Network': ['USA'],
  // Os canais de esporte do Paramount+: a operação numera "Paramount", "Paramount 2"…
  Paramount: ['Paramount+ 1'],
}).map(([nome, outros]) => [require('./listas-publicas').chaveDoNome(nome), new Set(outros.map((o) => require('./listas-publicas').chaveDoNome(o)))]));

/**
 * Liga os canais cadastrados aos canais do arquivo de grade PELO NOME, para quem importa pelo
 * painel não precisar preencher o "identificador na grade" canal por canal (são 116).
 *
 * O que a operação preencheu à mão no painel vale e não é trocado enquanto tiver grade. O que
 * uma importação anterior ligou continua ligado, a não ser que apareça uma grade bem mais cheia
 * para o mesmo canal (a fonte boa voltou depois de um dia fora do ar). Canal ligado a
 * um identificador que veio VAZIO (acontece: a coleta do provedor falha para um canal e ele passa
 * dias sem programa nenhum) é ligado de novo, a outro que tenha — senão ficaria sem grade para
 * sempre, preso a um identificador morto. A comparação é a mesma regra da busca de logos, que não
 * deixa "Rede Brasil" virar "TV Brasil"; entre dois candidatos, vence o nome idêntico e, depois,
 * o que traz a grade mais cheia.
 *
 * Roda dentro da transação de quem chama. Devolve quantos canais ligou.
 */
function casarPeloNome(db, texto) {
  const { mesmoCanal, chaveDoNome } = require('./listas-publicas');
  const doArquivo = [];
  for (const m of texto.matchAll(/<channel\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/gi)) {
    const nomes = [...m[2].matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/gi)].map((n) => limparNomeDeGrade(semTags(n[1]))).filter(Boolean);
    if (nomes.length) doArquivo.push({ id: semTags(m[1]), nomes });
  }
  if (!doArquivo.length) return 0;
  // Quantos programas DE VERDADE cada canal do arquivo traz. Aviso de "canal não disponível" e
  // programa com o próprio nome do canal no título (o provedor preenchendo buraco) não contam.
  const nomesDe = new Map(doArquivo.map((c) => [c.id, new Set(c.nomes.map((n) => chaveDoNome(n)))]));
  const programas = new Map();
  for (const m of texto.matchAll(/<programme\b[^>]*\bchannel="([^"]+)"[^>]*>\s*(?:<title\b[^>]*>([\s\S]*?)<\/title>)?/gi)) {
    const id = semTags(m[1]);
    const titulo = m[2] === undefined ? null : semTags(m[2]);
    if (titulo !== null && (tituloVazio(titulo) || nomesDe.get(id)?.has(chaveDoNome(limparNomeDeGrade(titulo))))) continue;
    programas.set(id, (programas.get(id) ?? 0) + 1);
  }
  const porId = new Map(doArquivo.map((c) => [c.id, c]));
  const nossos = db.prepare('SELECT id, nome, slug, numero, id_epg, id_epg_auto FROM canais ORDER BY ordem, numero').all();
  // "Tem grade" é ter programa no arquivo — com ou sem o bloco <channel> (há arquivo que só traz
  // os programas, e o identificador preenchido à mão tem de valer nele também).
  const comGrade = (id) => Boolean(id) && programas.get(id) > 0;
  // Ligado à mão e com grade: não se mexe, e o canal do arquivo é dele.
  const fixo = (c) => comGrade(c.id_epg) && !c.id_epg_auto;
  // Um canal do arquivo serve a um canal nosso só: os que já estão em uso ficam de fora.
  const emUso = new Set(nossos.filter(fixo).map((c) => c.id_epg));
  // Ligado por uma importação anterior: o canal do arquivo fica guardado para ele, mas ele pode
  // trocar por um melhor (ver abaixo).
  const guardados = new Set(nossos.filter((c) => comGrade(c.id_epg) && c.id_epg_auto).map((c) => c.id_epg));
  const gravar = db.prepare('UPDATE canais SET id_epg = ?, id_epg_auto = 1, atualizado_em = ? WHERE id = ?');
  let casados = 0;
  for (const nosso of nossos) {
    if (fixo(nosso)) continue;
    // Já casa sem ajuda (o provedor usa o nosso número ou o nosso endereço como identificador).
    if (comGrade(String(nosso.slug)) || comGrade(String(nosso.numero))) continue;
    const atual = comGrade(nosso.id_epg) ? (porId.get(nosso.id_epg) ?? { id: nosso.id_epg, nomes: [] }) : null;
    const alvo = chaveDoNome(nosso.nome);
    const outros = OUTROS_NOMES_NA_GRADE.get(alvo);
    const identico = (c) => c.nomes.some((n) => chaveDoNome(n) === alvo);
    const serve = (n) => mesmoCanal(n, nosso.nome) || Boolean(outros?.has(chaveDoNome(n)));
    const melhor = doArquivo
      .concat(atual && !porId.has(atual.id) ? [atual] : [])
      .filter((c) => c === atual || (!emUso.has(c.id) && !guardados.has(c.id) && programas.get(c.id) && c.nomes.some(serve)))
      .sort((a, b) => identico(b) - identico(a) || programas.get(b.id) - programas.get(a.id) || a.id.localeCompare(b.id))[0];
    if (!melhor) continue;
    // Quem já está ligado só troca por uma grade bem mais cheia (ou pelo canal de nome idêntico).
    // É o que traz o canal de volta à fonte boa depois de um dia em que ela caiu e ele foi parar
    // numa mais curta — sem ficar pulando de fonte a cada importação por dois programas a mais.
    const vale = !atual || melhor === atual || identico(melhor) > identico(atual) || programas.get(melhor.id) >= programas.get(atual.id) * 1.5;
    const escolhido = vale ? melhor : atual;
    emUso.add(escolhido.id);
    if (atual && escolhido !== atual) guardados.delete(atual.id);
    if (escolhido.id === nosso.id_epg) continue;
    gravar.run(escolhido.id.slice(0, 120), agora(), nosso.id);
    casados += 1;
  }
  return casados;
}

/**
 * Importa um XMLTV. Os canais são casados pelo atributo `channel` do programa: a operação
 * informa de qual canal é a grade (um arquivo por canal) ou deixa o mapa `porIdExterno`
 * ligando o id do XMLTV ao canal cadastrado. Canal que ainda não tem o identificador da grade
 * é ligado pelo nome antes (ver casarPeloNome).
 */
function importarXmltv(db, xml, { canalId = null, porIdExterno = {}, substituir = true, casarNomes = true } = {}) {
  const texto = String(xml ?? '');
  v.exigir(/<tv\b/i.test(texto) && /<programme\b/i.test(texto), 'Arquivo XMLTV inválido (não encontrei <tv> com <programme>).');
  const blocos = texto.match(/<programme\b[\s\S]*?<\/programme>/gi) ?? [];
  v.exigir(blocos.length, 'O arquivo não tem programas.');
  const resultado = { importados: 0, ignorados: 0, removidos: 0, casados: 0, canais: new Set(), avisos: [] };
  const semCanal = new Set();

  transacao(db, () => {
    // Se a importação falhar adiante, a transação desfaz também as ligações feitas aqui.
    if (!canalId && casarNomes) resultado.casados = casarPeloNome(db, texto);
    const cadastrados = db.prepare('SELECT id, numero, slug, nome, id_epg FROM canais').all();
    const porNumero = new Map(cadastrados.map((c) => [String(c.numero), c]));
    const porSlug = new Map(cadastrados.map((c) => [c.slug, c]));
    // Cada canal pode guardar o identificador que o provedor de grade usa para ele.
    const porEpg = new Map(cadastrados.filter((c) => c.id_epg).map((c) => [c.id_epg, c]));
    const alvos = new Map();

    const programas = [];
    for (const bloco of blocos) {
      const atributos = /<programme\b([^>]*)>/i.exec(bloco)?.[1] ?? '';
      const attr = (nome) => (new RegExp(`${nome}="([^"]*)"`, 'i').exec(atributos) ?? [])[1];
      const canalExterno = attr('channel');
      // O canal primeiro: num arquivo com a grade do país inteiro, nove em cada dez programas
      // são de canais que a operação não tem, e não vale abrir data e título de nenhum deles.
      const canal = canalId ? { id: Number(canalId) }
        : porIdExterno[canalExterno] ? { id: Number(porIdExterno[canalExterno]) }
          // O identificador pode trazer "&amp;" no arquivo ("A&amp;E.br") e estar guardado sem
          // ele no canal ("A&E.br", como a operação digita e como a ligação pelo nome grava).
          : porEpg.get(canalExterno) ?? porEpg.get(semTags(canalExterno))
          ?? porSlug.get(String(canalExterno ?? '').toLowerCase()) ?? porNumero.get(String(canalExterno));
      if (!canal) {
        resultado.ignorados += 1;
        if (canalExterno) semCanal.add(canalExterno);
        continue;
      }
      const inicio = dataXmltv(attr('start'));
      const fim = dataXmltv(attr('stop'));
      const titulo = dentro(bloco, 'title');
      if (!inicio || !fim || fim <= inicio || !titulo || tituloVazio(titulo)) { resultado.ignorados += 1; continue; }
      const epNum = /<episode-num[^>]*>([\s\S]*?)<\/episode-num>/i.exec(bloco)?.[1];
      const xmltvNs = epNum && /\./.test(epNum) ? epNum.split('.').map((x) => Number(String(x).split('/')[0].trim())) : null;
      programas.push({
        canal_id: canal.id,
        titulo,
        subtitulo: dentro(bloco, 'sub-title'),
        descricao: dentro(bloco, 'desc'),
        inicio,
        fim,
        categoria: dentro(bloco, 'category'),
        classificacao: classificacaoXmltv(bloco),
        ao_vivo: /<live\b|\blive\b/i.test(dentro(bloco, 'category') ?? '') ? 1 : 0,
        temporada: xmltvNs && Number.isFinite(xmltvNs[0]) ? xmltvNs[0] + 1 : null,
        episodio: xmltvNs && Number.isFinite(xmltvNs[1]) ? xmltvNs[1] + 1 : null,
      });
      alvos.set(canal.id, true);
      resultado.canais.add(canal.id);
    }
    v.exigir(programas.length, 'Nenhum programa do arquivo pôde ser ligado a um canal cadastrado.');

    if (substituir) {
      // Troca a grade do período que o arquivo cobre, canal por canal.
      for (const cid of alvos.keys()) {
        const doCanal = programas.filter((p) => p.canal_id === cid);
        const de = doCanal.reduce((min, p) => (p.inicio < min ? p.inicio : min), doCanal[0].inicio);
        const ate = doCanal.reduce((max, p) => (p.fim > max ? p.fim : max), doCanal[0].fim);
        // Apaga tudo que ENCOSTA na janela do arquivo, não só o que começa dentro dela. Um
        // programa que começou antes do início e termina depois continuava no banco, sobreposto
        // à grade nova — e `noAr` podia escolher justamente ele, mostrando ao assinante um
        // programa que já acabou.
        resultado.removidos += db.prepare('DELETE FROM programas WHERE canal_id = ? AND fim > ? AND inicio < ?').run(cid, de, ate).changes;
      }
    }
    const inserir = db.prepare(`INSERT OR REPLACE INTO programas (canal_id, titulo, subtitulo, descricao, inicio, fim, categoria, classificacao, ao_vivo, temporada, episodio, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const p of programas) {
      inserir.run(p.canal_id, p.titulo.slice(0, 200), p.subtitulo?.slice(0, 200) ?? null, p.descricao?.slice(0, 2000) ?? null, p.inicio, p.fim,
        p.categoria?.slice(0, 60) ?? null, p.classificacao, p.ao_vivo, p.temporada, p.episodio, agora());
      resultado.importados += 1;
    }
  });
  gradeMudou();
  return { ...resultado, canais: resultado.canais.size, avisos: [...semCanal] };
}

/** Quantos endereços de grade a operação pode cadastrar (um completa o outro). */
const MAXIMO_DE_FONTES = 8;

/**
 * Os endereços de grade cadastrados: um ou vários, separados por espaço, vírgula ou linha.
 * @returns {string[]}
 */
function enderecosDaGrade(texto) {
  const lista = String(texto ?? '').split(/[\s,;]+/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
  return [...new Set(lista)].slice(0, MAXIMO_DE_FONTES);
}

/**
 * Junta vários arquivos XMLTV num só, na ordem dada.
 *
 * Nenhuma fonte pública cobre todos os canais: uma tem a TV aberta, outra os canais de filme.
 * Juntas, cada canal nosso é ligado ao canal de mesmo nome que tiver a grade mais cheia, venha
 * de que arquivo vier (casarPeloNome). Um identificador que se repete em dois arquivos vale só
 * no primeiro — senão os programas dele entrariam duas vezes, sobrepostos.
 */
function juntarXmltv(textos) {
  if (textos.length === 1) return textos[0];
  const vistos = new Set();
  const partes = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv>'];
  const programas = [];
  for (const texto of textos) {
    const deste = new Set();
    for (const m of texto.matchAll(/<channel\b[^>]*\bid="([^"]+)"[^>]*>[\s\S]*?<\/channel>/gi)) {
      if (vistos.has(m[1]) || deste.has(m[1])) continue;
      deste.add(m[1]);
      partes.push(m[0]);
    }
    for (const m of texto.matchAll(/<programme\b[^>]*\bchannel="([^"]+)"[^>]*>[\s\S]*?<\/programme>/gi)) {
      if (vistos.has(m[1])) continue;
      deste.add(m[1]);
      programas.push(m[0]);
    }
    for (const id of deste) vistos.add(id);
  }
  return [...partes, ...programas, '</tv>'].join('\n');
}

const GRADE_MAX_BYTES = 96 * 1024 * 1024;          // como chega (comprimida ou não)
const GRADE_ABERTA_MAX_BYTES = 384 * 1024 * 1024;  // depois de descompactada

/**
 * Busca um XMLTV num endereço e importa. Serve para a grade dos canais abertos: a operação
 * cadastra o endereço do provedor que ela escolheu e a plataforma atualiza sozinha, uma vez por dia.
 * Aceita arquivo .xml e .xml.gz (o formato que a maioria dos provedores publica).
 */
async function importarDeUrl(db, alvo, opcoes = {}) {
  const { substituir = true } = opcoes;
  const urls = enderecosDaGrade(alvo);
  // Um endereço só (o caso de sempre, e o de quem tem a grade oficial do fornecedor): como era.
  if (urls.length <= 1) {
    const { xml, comprimido, tamanho } = await baixarGrade(urls[0] ?? String(alvo ?? ''), opcoes);
    const saida = importarXmltv(db, xml, { substituir });
    const { gravarConfig } = require('../db');
    gravarConfig(db, { epg_importado_em: agora() });
    return { ...saida, url: urls[0] ?? String(alvo ?? ''), comprimido, tamanho };
  }
  // Vários: baixa todos, junta e importa de uma vez. Fonte que falhou não derruba as outras —
  // a grade fica com o que as demais trouxeram, e o painel mostra qual não respondeu.
  const fontes = [];
  const textos = [];
  let primeiroErro = null;
  for (const url of urls) {
    try {
      const { xml, tamanho } = await baixarGrade(url, opcoes);
      if (!/<programme\b/i.test(xml)) throw new ErroNegocio('O arquivo não tem programas.', 502);
      textos.push(xml);
      fontes.push({ url, ok: true, tamanho });
    } catch (err) {
      primeiroErro ??= err;
      fontes.push({ url, ok: false, erro: err.message });
    }
  }
  if (!textos.length) throw primeiroErro;
  const saida = importarXmltv(db, juntarXmltv(textos), { substituir });
  const { gravarConfig } = require('../db');
  gravarConfig(db, { epg_importado_em: agora() });
  return { ...saida, url: urls.join(' '), fontes, comprimido: true, tamanho: fontes.reduce((t, f) => t + (f.tamanho ?? 0), 0) };
}

/** Baixa um arquivo de grade (.xml ou .xml.gz) e devolve o XML aberto. */
async function baixarGrade(url, { timeoutMs = 60_000, maxBytes = GRADE_MAX_BYTES, maxAbertoBytes = GRADE_ABERTA_MAX_BYTES } = {}) {
  const { buscarSeguro, lerCorpoLimitado } = require('./relay');
  let resp;
  try {
    resp = await buscarSeguro(url, { headers: { 'User-Agent': 'PLAYTECHVIP/1.0', Accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err instanceof ErroNegocio) throw err;
    throw new ErroNegocio(`Não foi possível buscar a grade (${err.name === 'TimeoutError' ? 'tempo esgotado' : 'falha de rede'}).`, 504);
  }
  if (!resp.ok) throw new ErroNegocio(`O provedor da grade respondeu ${resp.status}.`, 502);
  // Dois tetos, porque são dois jeitos de derrubar o servidor com um arquivo de grade: mandar
  // muito, ou mandar pouco que vira muito. Um .gz de 1 MB pode abrir em vários GB ("bomba de
  // compressão") — e isto roda sozinho todo dia, no mesmo processo que mantém os canais no ar.
  // A grade de uma operadora inteira fica em dezenas de MB; os tetos passam bem longe disso.
  const bruto = await lerCorpoLimitado(resp, maxBytes, 'O arquivo da grade');
  const comprimido = bruto[0] === 0x1f && bruto[1] === 0x8b;
  let aberto = bruto;
  if (comprimido) {
    try {
      aberto = require('node:zlib').gunzipSync(bruto, { maxOutputLength: maxAbertoBytes });
    } catch (err) {
      if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new ErroNegocio('O arquivo da grade passa do tamanho permitido depois de descompactado.', 413);
      throw new ErroNegocio('O arquivo da grade está corrompido (não deu para descompactar).', 502);
    }
  }
  return { xml: aberto.toString('utf8'), comprimido, tamanho: bruto.length };
}

/**
 * Servidor que ainda não tem endereço de grade nenhum: cadastra as fontes públicas (config.grade),
 * uma vez só. Ficam à vista em Configurações, onde a operação pode trocar pela grade oficial do
 * fornecedor ou apagar — e, apagadas, não voltam sozinhas.
 * @returns {boolean} se cadastrou agora
 */
function aplicarFontesPadrao(db) {
  const { lerConfig, gravarConfig } = require('../db');
  const fontes = require('../config').grade.fontesPadrao;
  if (!fontes.length) return false;
  const atual = lerConfig(db);
  if (atual.epg_url || atual.epg_padrao_aplicado) return false;
  gravarConfig(db, { epg_url: fontes.join(' '), epg_padrao_aplicado: '1' });
  return true;
}

/**
 * Fonte pública que mudou de endereço. A open-epg.com juntou a grade do Brasil num arquivo só
 * (brazil.xml.gz) e tirou do ar os quatro antigos (brazil1…4), que passaram a responder 404 —
 * e o servidor que os tem cadastrados fica com dezenas de canais sem grade no Guia.
 * Troca os antigos pelo atual, mantendo a ordem e o resto da lista (inclusive a grade oficial
 * do fornecedor, se houver). Não mexe em lista que não tem os endereços antigos.
 * @returns {boolean} se trocou agora
 */
const FONTE_APOSENTADA = /^https?:\/\/(www\.)?open-epg\.com\/files\/brazil\d+\.xml(\.gz)?$/i;
const FONTE_NO_LUGAR = 'https://www.open-epg.com/files/brazil.xml.gz';
function atualizarFontesAposentadas(db) {
  const { lerConfig, gravarConfig } = require('../db');
  const antes = enderecosDaGrade(lerConfig(db).epg_url);
  if (!antes.some((u) => FONTE_APOSENTADA.test(u))) return false;
  const depois = [...new Set(antes.map((u) => (FONTE_APOSENTADA.test(u) ? FONTE_NO_LUGAR : u)))];
  gravarConfig(db, { epg_url: depois.join(' ') });
  return true;
}

/** Atualização diária da grade (roda sozinha quando há endereço cadastrado). */
async function atualizarGradeAutomatica(db) {
  const { lerConfig } = require('../db');
  const { epg_url: url } = lerConfig(db);
  if (!url) return null;
  return importarDeUrl(db, url);
}

module.exports = { agoraEmTodos, noAr, aSeguir, grade, andamento, salvarPrograma, limparAntigos, dataXmltv, importarXmltv, casarPeloNome,
  importarDeUrl, atualizarGradeAutomatica, programa, gradeMudou, enderecosDaGrade, juntarXmltv, aplicarFontesPadrao, atualizarFontesAposentadas };
