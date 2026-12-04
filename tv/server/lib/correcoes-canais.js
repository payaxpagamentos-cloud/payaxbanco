'use strict';

/**
 * Correções de cadastro que vão junto com a plataforma e se aplicam sozinhas, uma vez, quando o
 * servidor sobe.
 *
 * Existe porque o nome de um canal, na importação da lista do fornecedor, sai do identificador
 * que ELE usa na origem — e esse identificador nem sempre diz qual é o canal. O sinal "REALITY",
 * por exemplo, é o GNT. Quem opera pelo celular atualiza a plataforma enviando o pacote pelo
 * painel; uma correção dessas tem de chegar junto, sem linha de comando.
 *
 * Cada correção só vale para o canal que ainda está como a importação deixou (mesmo nome e mesmo
 * identificador na origem) e fica anotada na configuração: canal que a operação já renomeou não
 * é tocado, e nada é refeito no reinício seguinte.
 */

const fs = require('node:fs');
const path = require('node:path');
const { agora, transacao, lerConfig, gravarConfig } = require('../db');

const PASTA_DOS_LOGOS = path.join(__dirname, '..', '..', 'logos-canais');

const CORRECOES = [
  // O sinal que o fornecedor chama de REALITY é o GNT (confirmado pela operação).
  // `luz` é a claridade do logo (ver lib/logos.js), medida uma vez e anotada aqui: a medição
  // chama o ffmpeg e espera por ele, e isto roda com o servidor subindo — não é hora de esperar
  // por programa de fora.
  { id: 'reality-e-o-gnt', origem: 'REALITY', de: 'Reality', nome: 'GNT', logo: '16-gnt.png', luz: 0.98 },
];

/** O identificador do canal na origem do fornecedor: srt://…?streamid=#!::r=REALITY,m=request */
const origemDe = (url) => /[#!:,]r=([^,&]+)/.exec(String(url ?? ''))?.[1] ?? null;

/**
 * Aplica as correções que ainda não foram aplicadas neste banco.
 * @returns {string[]} os nomes novos dos canais corrigidos agora
 */
function aplicar(db, { pasta = PASTA_DOS_LOGOS, correcoes = CORRECOES } = {}) {
  const feitas = new Set(String(lerConfig(db).correcoes_canais ?? '').split(',').filter(Boolean));
  const corrigidos = [];
  for (const c of correcoes) {
    if (feitas.has(c.id)) continue;
    const canal = db.prepare('SELECT id, slug, url_hls FROM canais WHERE nome = ?').all(c.de)
      .find((x) => origemDe(x.url_hls) === c.origem);
    if (canal && !db.prepare('SELECT 1 FROM canais WHERE nome = ? AND id <> ?').get(c.nome, canal.id)) {
      transacao(db, () => {
        // O identificador da grade vai junto: o que estava era o do nome errado (ou nenhum), e
        // a próxima importação liga o canal à grade certa pelo nome novo.
        db.prepare('UPDATE canais SET nome = ?, id_epg = NULL, id_epg_auto = 0, atualizado_em = ? WHERE id = ?').run(c.nome, agora(), canal.id);
        db.prepare('DELETE FROM programas WHERE canal_id = ?').run(canal.id);
        const arquivo = c.logo ? path.join(pasta, c.logo) : null;
        if (arquivo && fs.existsSync(arquivo)) {
          const imagem = require('./midia').salvarImagem(db, { id: null, nome: 'logos' }, fs.readFileSync(arquivo), { nome: `logo-${canal.slug}` });
          db.prepare('UPDATE canais SET logo_midia_id = ?, logo_luz = ? WHERE id = ?').run(imagem.id, c.luz ?? null, canal.id);
        }
      });
      corrigidos.push(c.nome);
    }
    // Anotada mesmo sem canal para corrigir: um canal criado depois com o nome antigo é escolha
    // da operação, não o caso que esta correção conhece.
    feitas.add(c.id);
  }
  gravarConfig(db, { correcoes_canais: [...feitas].join(',') });
  if (corrigidos.length) require('./embed').invalidar();
  return corrigidos;
}

module.exports = { aplicar, origemDe, CORRECOES };
