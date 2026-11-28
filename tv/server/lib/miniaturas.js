'use strict';

/**
 * Versões menores das imagens (fotos dos programas, logos dos canais).
 *
 * A foto de um programa chega em 1920×1080 e pesa em média 280 KB — há as de mais de 1 MB. Era
 * esse arquivo que ia para o celular, onde ela aparece com 400 pontos de largura; a tela inicial
 * levava segundos para mostrar a primeira foto. Com `?l=960` na rota da arte, o servidor entrega
 * uma versão em WebP com a largura pedida, que pesa uma fração (a de 960 fica perto de 60 KB; um
 * logo em 320, perto de 8 KB).
 *
 * A versão menor é feita uma vez, pelo ffmpeg que já está no servidor, e guardada em disco
 * (midia/miniaturas). Qualquer falha — ffmpeg sem WebP, imagem que ele não lê — e a rota entrega
 * o original, como sempre fez: lento é melhor que quebrado.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const config = require('../config');

/** As larguras que existem. Pedido no meio do caminho sobe para a seguinte: poucas versões, bem aproveitadas. */
const LARGURAS = [160, 320, 480, 960, 1280];
/** Quantas conversões ao mesmo tempo. O processador do servidor é dos canais, não das fotos. */
const SIMULTANEAS = 2;

const pasta = () => path.join(config.midiaDir, 'miniaturas');
const relativo = (id, largura) => path.join('miniaturas', `${Number(id)}-${largura}.webp`);

/** `?l=` do pedido → uma das larguras que existem, ou null (sem pedido, ou pedido torto). */
function larguraPedida(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 16 || n > 4000) return null;
  return LARGURAS.find((l) => l >= n) ?? LARGURAS.at(-1);
}

/** Imagem que não se reduz: SVG já é leve e é desenho; GIF perderia a animação. */
const naoReduz = (m) => /svg|gif/i.test(String(m.mime ?? ''));

const emAndamento = new Map();
let rodando = 0;
const fila = [];

function proxima() {
  while (rodando < SIMULTANEAS && fila.length) {
    const tarefa = fila.shift();
    rodando += 1;
    tarefa().finally(() => { rodando -= 1; proxima(); });
  }
}

function converter(origem, destino, largura) {
  return new Promise((resolver, rejeitar) => {
    const provisorio = `${destino}.${process.pid}.tmp`;
    // scale com min(): nunca AUMENTA a imagem (um logo de 200 px pedido em 320 sai com 200).
    // As aspas simples são do ffmpeg: protegem a vírgula dentro do min().
    const args = ['-v', 'error', '-y', '-i', origem, '-vf', `scale='min(iw,${largura})':-1:flags=lanczos`,
      '-frames:v', '1', '-c:v', 'libwebp', '-quality', '80', '-compression_level', '4', '-f', 'webp', provisorio];
    execFile(config.ffmpeg, args, { timeout: 30_000 }, (erro) => {
      if (erro) { fs.rmSync(provisorio, { force: true }); return rejeitar(erro); }
      try {
        // Arquivo vazio ou maior que o original não serve: fica o original.
        const feito = fs.statSync(provisorio).size;
        if (!feito || feito >= fs.statSync(origem).size) { fs.rmSync(provisorio, { force: true }); return rejeitar(new Error('sem ganho')); }
        fs.renameSync(provisorio, destino);
        return resolver();
      } catch (e) { return rejeitar(e); }
    });
  });
}

/** Imagens em que a versão menor não deu certo: não tenta de novo a cada pedido. */
const semVersao = new Set();

/**
 * A versão desta imagem na largura pedida. Devolve o "registro" a entregar (mesmo formato do
 * registro da mídia, com o arquivo e o tipo da versão menor) ou null para entregar o original.
 */
async function obter(m, largura) {
  if (!largura || naoReduz(m)) return null;
  const chave = `${m.id}-${largura}`;
  if (semVersao.has(chave)) return null;
  const arquivo = relativo(m.id, largura);
  const completo = path.join(config.midiaDir, arquivo);
  const pronto = { ...m, arquivo, mime: 'image/webp' };
  if (fs.existsSync(completo)) return pronto;

  if (!emAndamento.has(chave)) {
    emAndamento.set(chave, new Promise((resolver) => {
      fila.push(async () => {
        try {
          fs.mkdirSync(pasta(), { recursive: true });
          await converter(path.join(config.midiaDir, m.arquivo), completo, largura);
          resolver(true);
        } catch {
          semVersao.add(chave);
          resolver(false);
        }
      });
      proxima();
    }).finally(() => emAndamento.delete(chave)));
  }
  return (await emAndamento.get(chave)) ? pronto : null;
}

const PRAZO = Symbol('prazo');

/**
 * A versão menor, mas sem deixar o pedido esperando: se em `esperaMs` ela não ficou pronta, quem
 * pediu recebe o original agora (`definitivo: false`) e a conversão segue por trás — o próximo
 * pedido já pega a menor.
 *
 * Isto existe porque esperar a conversão trava a TELA, não só a imagem: o navegador abre poucas
 * conexões por servidor, e meia dúzia de imagens esperando conversão ocupam todas — a lista de
 * canais, que vem pela mesma porta, fica na fila atrás delas. E o processador do servidor é dos
 * canais: com ele ocupado, uma conversão que leva 0,1 s pode levar muito mais.
 *
 * @returns {Promise<{ registro: object|null, definitivo: boolean }>}
 *   registro: o que entregar (null = o original); definitivo: pode ser guardado para sempre.
 */
async function obterSemEspera(m, largura, esperaMs = 700) {
  if (!largura) return { registro: null, definitivo: true };
  const prazo = new Promise((resolver) => { setTimeout(() => resolver(PRAZO), esperaMs).unref(); });
  const resultado = await Promise.race([obter(m, largura).catch(() => null), prazo]);
  return resultado === PRAZO ? { registro: null, definitivo: false } : { registro: resultado, definitivo: true };
}

/** Apaga as versões menores de uma imagem (quando ela é excluída do acervo). */
function apagar(id) {
  for (const largura of LARGURAS) fs.rmSync(path.join(config.midiaDir, relativo(id, largura)), { force: true });
}

/**
 * Prepara, em segundo plano e sem pressa, as versões que o app pede: assim o primeiro assinante
 * a abrir a tela não espera a conversão. Uma imagem por vez, com pausa entre elas.
 */
function adiantar(db) {
  const pedidos = [];
  const juntar = (sql, larguras) => {
    for (const m of db.prepare(sql).all()) for (const l of larguras) pedidos.push([m, l]);
  };
  try {
    juntar(`SELECT m.* FROM atracao_artes a JOIN midias m ON m.id = a.midia_id WHERE m.tipo = 'imagem' AND m.status = 'pronta'`, [480, 960, 1280]);
    juntar(`SELECT m.* FROM canais c JOIN midias m ON m.id = c.logo_midia_id WHERE m.tipo = 'imagem' AND m.status = 'pronta'`, [160, 320]);
  } catch {
    return;
  }
  const passo = () => {
    const item = pedidos.shift();
    if (!item) return;
    obter(item[0], item[1]).catch(() => null).finally(() => setTimeout(passo, 120).unref());
  };
  setTimeout(passo, 3_000).unref();
}

module.exports = { larguraPedida, obter, obterSemEspera, apagar, adiantar, LARGURAS };
