'use strict';

const config = require('../config');
const { agora } = require('../db');
const { avaliarLiberacao } = require('../lib/autorizacao');
const { executarScan } = require('./index');

/*
 * Fila de scans no banco (status na_fila). Controla a carga: no máximo N scans no servidor e M por organização.
 * Antes de começar, confere de novo a verificação do domínio e a autorização (pode ter sido revogada enquanto esperava).
 * Scan agendado para uma janela horária (ex.: madrugada) fica esperando com aguardando_janela = 1 e dispara sozinho
 * quando a janela abre — a fila reavalia a cada ciclo do setInterval.
 */
class Fila {
  constructor(db, deps = {}) {
    this.db = db;
    this.deps = deps;
    this.rodando = new Map();
    this.promessas = new Set();
    this.timer = null;
    // Relógio injetável (os testes fixam a hora para exercitar a janela sem esperar a madrugada).
    this.relogio = deps.relogio || (() => new Date());
  }

  iniciar(intervaloMs = 2000) {
    // Scans interrompidos por reinício voltam para a fila.
    this.db.prepare("UPDATE scans SET status = 'na_fila', progresso = NULL WHERE status = 'executando'").run();
    this.timer = setInterval(() => this.processar(), intervaloMs);
    this.timer.unref();
    this.processar();
  }

  parar() { clearInterval(this.timer); }

  /** Inicia os scans que cabem agora. Devolve as promessas dos que começaram (os testes aguardam). */
  processar() {
    const iniciados = [];
    const livres = config.scan.simultaneos - this.rodando.size;
    if (livres <= 0) return Promise.all(iniciados);
    const quando = this.relogio();
    const fila = this.db.prepare("SELECT * FROM scans WHERE status = 'na_fila' ORDER BY id LIMIT 50").all();
    for (const s of fila) {
      if (iniciados.length >= livres) break;
      const daOrg = [...this.rodando.values()].filter((o) => o === s.organizacao_id).length;
      if (daOrg >= config.scan.porOrganizacao) continue;
      const alvo = this.db.prepare('SELECT * FROM alvos WHERE id = ?').get(s.alvo_id);
      const org = this.db.prepare('SELECT fuso FROM organizacoes WHERE id = ?').get(s.organizacao_id);
      let aval;
      try {
        aval = avaliarLiberacao(this.db, { alvo, nivel: s.nivel, fuso: org.fuso, quando });
      } catch (err) {
        // Deixou de ser elegível (ex.: autorização revogada, verificação venceu): cancela.
        this.db.prepare("UPDATE scans SET status = 'cancelado', erro = ?, concluido_em = ?, ia_status = 'nao_aplicavel' WHERE id = ?").run(`Não iniciado: ${err.message}`, agora(), s.id);
        continue;
      }
      if (!aval.naJanela) {
        // Elegível, mas ainda fora da janela autorizada: continua esperando (dispara sozinho quando a janela abrir).
        this.db.prepare("UPDATE scans SET aguardando_janela = 1, janela_inicio = ?, janela_fim = ?, autorizacao_id = ? WHERE id = ? AND status = 'na_fila'")
          .run(aval.janela?.inicio ?? null, aval.janela?.fim ?? null, aval.autorizacao.id, s.id);
        continue;
      }
      this.db.prepare('UPDATE scans SET autorizacao_id = ?, aguardando_janela = 0 WHERE id = ?').run(aval.autorizacao.id, s.id);
      const ok = this.db.prepare("UPDATE scans SET status = 'executando', iniciado_em = ? WHERE id = ? AND status = 'na_fila'").run(agora(), s.id).changes;
      if (!ok) continue;
      this.rodando.set(s.id, s.organizacao_id);
      const pr = executarScan(this.db, s.id, this.deps)
        .catch((err) => {
          console.error(`[Security] scan ${s.id}`, err);
          this.db.prepare("UPDATE scans SET status = 'falhou', erro = ?, concluido_em = ? WHERE id = ? AND status = 'executando'").run(err.message, agora(), s.id);
        })
        .finally(() => { this.rodando.delete(s.id); this.promessas.delete(pr); });
      this.promessas.add(pr);
      iniciados.push(pr);
    }
    return Promise.all(iniciados);
  }

  /** Para os testes: processa até a fila esvaziar. */
  async esvaziar() {
    for (let i = 0; i < 40; i++) {
      await this.processar();
      await Promise.all([...this.promessas]);
      if (!this.db.prepare("SELECT 1 FROM scans WHERE status IN ('na_fila','executando') LIMIT 1").get()) return;
    }
  }
}

module.exports = { Fila };
