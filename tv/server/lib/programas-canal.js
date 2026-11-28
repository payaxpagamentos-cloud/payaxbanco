'use strict';

/**
 * Os programas que cada canal anuncia na vitrine da tela inicial ("Chicago Fire, no Universal TV").
 *
 * Não é a grade. A grade (XMLTV) diz o que passa em cada horário e depende do fornecedor mandar o
 * arquivo; isto aqui é só a lista das atrações pelas quais o canal é conhecido, escrita à mão no
 * cadastro do canal. É o que dá para anunciar com segurança sem grade: "essa série passa nesse
 * canal", sem prometer horário.
 *
 * Fica guardado em `canais.atracoes`, um nome por linha ("programas", no banco, é a tabela da grade).
 */

const { ErroNegocio } = require('./erros');

const MAXIMO_DE_PROGRAMAS = 8;
const MAXIMO_DE_LETRAS = 60;

/** A coluna do banco (texto, um por linha) como lista. */
function lerProgramas(texto) {
  if (!texto) return [];
  return String(texto).split('\n').map((p) => p.trim()).filter(Boolean).slice(0, MAXIMO_DE_PROGRAMAS);
}

/**
 * Confere o que veio do painel (texto com um nome por linha, ou lista) e devolve o texto a gravar.
 * Nome repetido entra uma vez só; linha em branco é ignorada.
 */
function conferirProgramas(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  const linhas = (Array.isArray(valor) ? valor : String(valor).split(/\r?\n/))
    .map((p) => String(p ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Fica a primeira grafia de cada nome (quem digitou "Chicago Fire" e depois "chicago fire" quis a primeira).
  const vistos = new Set();
  const unicos = linhas.filter((p) => !vistos.has(p.toLowerCase()) && vistos.add(p.toLowerCase()));
  if (unicos.length > MAXIMO_DE_PROGRAMAS) {
    throw new ErroNegocio(`Cadastre até ${MAXIMO_DE_PROGRAMAS} programas por canal: a vitrine mostra um de cada vez.`, 422);
  }
  const comprido = unicos.find((p) => p.length > MAXIMO_DE_LETRAS);
  if (comprido) throw new ErroNegocio(`O nome "${comprido.slice(0, 30)}…" passa de ${MAXIMO_DE_LETRAS} letras. Escreva só o nome do programa.`, 422);
  return unicos.length ? unicos.join('\n') : null;
}

/**
 * Sugestões para começar: atrações de longa data, das mais associadas a cada canal.
 *
 * É ponto de partida, não verdade eterna — a programação dos canais muda e este arquivo não
 * acompanha. Por isso só preenche canal que está com a lista VAZIA (nunca passa por cima do que a
 * operação escreveu) e o painel deixa trocar ou apagar canal por canal.
 *
 * A chave é o nome do canal sem espaço, acento ou pontuação, em minúsculas.
 */
const SUGESTOES = {
  universaltv: ['Chicago Fire', 'Chicago P.D.', 'Chicago Med', 'Lei & Ordem: SVU'],
  warnerchannel: ['The Big Bang Theory', 'Young Sheldon', 'Friends', 'Two and a Half Men'],
  sonychannel: ['Grey\'s Anatomy', 'The Good Doctor', 'Shark Tank Brasil'],
  axn: ['NCIS', 'CSI: Investigação Criminal', 'Hawaii Five-0'],
  hbo: ['A Casa do Dragão', 'The Last of Us', 'Game of Thrones'],
  amc: ['The Walking Dead', 'Better Call Saul'],
  history: ['Trato Feito', 'Alienígenas do Passado', 'Caçadores de Relíquias'],
  discoverychannel: ['Largados e Pelados', 'Pesca Mortal'],
  tlc: ['90 Dias para Casar', 'Quilos Mortais', 'Cake Boss'],
  multishow: ['Vai que Cola', 'TVZ'],
  comedycentral: ['A Culpa é do Cabral', 'South Park'],
  mtv: ['De Férias com o Ex'],
  cartoonnetwork: ['O Incrível Mundo de Gumball', 'Hora de Aventura', 'Ben 10'],
  nickelodeon: ['Bob Esponja', 'Henry Danger'],
  gloob: ['Detetives do Prédio Azul', 'Miraculous: As Aventuras de Ladybug'],
  globo: ['Jornal Nacional', 'Fantástico', 'Domingão com Huck'],
  sbt: ['Programa do Ratinho', 'The Noite', 'Domingo Legal'],
  record: ['Domingo Espetacular', 'Cidade Alerta', 'A Fazenda'],
  band: ['MasterChef Brasil', 'Jogo Aberto', 'Brasil Urgente'],
};

const chaveDoNome = (nome) => String(nome ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Preenche a lista dos canais conhecidos que ainda estão sem nenhuma. Devolve quantos preencheu. */
function sugerirProgramas(db) {
  const gravar = db.prepare("UPDATE canais SET atracoes = ? WHERE id = ? AND (atracoes IS NULL OR atracoes = '')");
  let feitos = 0;
  for (const canal of db.prepare("SELECT id, nome FROM canais WHERE atracoes IS NULL OR atracoes = ''").all()) {
    const lista = SUGESTOES[chaveDoNome(canal.nome)];
    if (!lista) continue;
    feitos += Number(gravar.run(lista.join('\n'), canal.id).changes);
  }
  return feitos;
}

module.exports = { lerProgramas, conferirProgramas, sugerirProgramas, SUGESTOES, MAXIMO_DE_PROGRAMAS, chaveDoNome };
