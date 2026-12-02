'use strict';

/**
 * Guarda da atualização: se a versão recém-instalada não ficar de pé, o portal volta sozinho para a anterior.
 *
 * Ao aplicar um pacote, o atualizador deixa uma marca ("pendente") com o backup da versão anterior. A cada partida, antes
 * de carregar qualquer outra coisa, esta guarda conta a tentativa. Se o portal ficar no ar por alguns segundos, a marca some
 * (deu certo). Se cair antes disso por duas partidas seguidas, a terceira restaura o backup e sai: o PM2 sobe de novo já na
 * versão anterior, e Configurações mostra o que aconteceu. Ninguém precisa entrar no servidor.
 *
 * Só usa módulos do próprio Node e não lê a configuração: tem de funcionar mesmo quando o resto da versão nova não carrega.
 */
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = process.env.AGENCIA_RAIZ_ATUALIZACAO || path.join(__dirname, '..', '..');
const DIR = path.join(RAIZ, 'data', 'atualizacoes');
const PENDENTE = path.join(DIR, 'pendente.json');
const FALHA = path.join(DIR, 'ultima-falha.json');
const TENTATIVAS = 2;        // partidas que podem falhar antes de voltar a versão
const DE_PE_MS = 15_000;     // no ar por este tempo = atualização confirmada

const ler = (arq) => { try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch { return null; } };
const gravar = (arq, dados) => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(arq, JSON.stringify(dados)); } catch { /* disco cheio: segue */ } };
const apagar = (arq) => { try { fs.rmSync(arq, { force: true }); } catch { /* ignora */ } };

/** Chamado pelo atualizador logo depois de copiar a versão nova. */
function marcar({ backup, de, para }) {
  apagar(FALHA);
  gravar(PENDENTE, { backup, de, para, tentativas: 0, em: new Date().toISOString() });
}

/** Volta os arquivos do backup e registra a falha. Devolve true se restaurou. */
function restaurar(p) {
  const pasta = path.join(DIR, path.basename(String(p.backup ?? '')));
  if (!p.backup || !fs.existsSync(path.join(pasta, 'server', 'index.js'))) return false;
  fs.rmSync(path.join(RAIZ, 'server'), { recursive: true, force: true });
  fs.rmSync(path.join(RAIZ, 'public'), { recursive: true, force: true });
  fs.cpSync(path.join(pasta, 'server'), path.join(RAIZ, 'server'), { recursive: true });
  fs.cpSync(path.join(pasta, 'public'), path.join(RAIZ, 'public'), { recursive: true });
  gravar(FALHA, { versao: p.para ?? null, voltou_para: p.de ?? null, erro: String(p.erro ?? '').slice(0, 600) || null, em: new Date().toISOString() });
  return true;
}

/** Primeira coisa na partida do portal. */
function aoIniciar() {
  const p = ler(PENDENTE);
  if (!p) return;
  if ((p.tentativas ?? 0) >= TENTATIVAS) {
    apagar(PENDENTE);
    let ok = false;
    try { ok = restaurar(p); } catch (err) { console.error('[Agência] Não consegui restaurar a versão anterior:', err.message); }
    if (ok) {
      console.error(`[Agência] A versão ${p.para} não iniciou. Versão anterior (${p.de}) restaurada; reiniciando.`);
      process.exit(1);
    }
    return;
  }
  gravar(PENDENTE, { ...p, tentativas: (p.tentativas ?? 0) + 1 });
  const anotar = (err) => {
    const atual = ler(PENDENTE);
    if (atual) gravar(PENDENTE, { ...atual, erro: String(err?.message ?? err).slice(0, 600) });
  };
  process.on('uncaughtException', (err) => { anotar(err); console.error(err); process.exit(1); });
  process.on('unhandledRejection', (err) => { anotar(err); console.error(err); process.exit(1); });
}

/** Chamado quando o portal já está atendendo: depois de alguns segundos de pé, a atualização está confirmada. */
function aoAtender() {
  if (!fs.existsSync(PENDENTE)) return;
  setTimeout(() => apagar(PENDENTE), DE_PE_MS).unref();
}

const ultimaFalha = () => ler(FALHA);
const pendente = () => ler(PENDENTE);

module.exports = { marcar, aoIniciar, aoAtender, ultimaFalha, pendente, restaurar, PENDENTE, FALHA };
