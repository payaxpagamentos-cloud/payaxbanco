'use strict';

const crypto = require('node:crypto');
const config = require('../config');
const { agora, transacao } = require('../db');
const rede = require('../lib/rede');
const osv = require('../lib/osv');
const { CATALOGO, PESO, SEVERIDADES } = require('./catalogo');
const web = require('./verificacoes/web');
const codigo = require('./verificacoes/codigo');
const infra = require('./verificacoes/infra');
const { dependencias } = require('./verificacoes/dependencias');
const { resiliencia } = require('./verificacoes/resiliencia');
const nuclei = require('./nuclei');
const ia = require('./ia');

/*
 * Ordem das etapas. Cada etapa lista as verificações que pode produzir: se a etapa falhar, os achados antigos dessas
 * verificações NÃO são dados como corrigidos (só some o que foi verificado de novo e não apareceu).
 */
const ETAPAS = [
  { nome: 'HTTPS', fn: web.https, produz: ['https_ausente'] },
  { nome: 'Certificado e TLS', fn: web.certificado, produz: ['tls_certificado', 'tls_versao_antiga'] },
  { nome: 'Cabeçalhos de segurança', fn: web.cabecalhos, produz: ['hsts_ausente', 'cabecalhos_ausentes', 'versao_exposta'] },
  { nome: 'Cookies', fn: web.cookies, produz: ['cookie_inseguro'] },
  { nome: 'Código do site (JavaScript)', fn: codigo.coletar, produz: [] },
  { nome: 'Credenciais expostas', fn: codigo.chaves, produz: ['segredo_js', 'supabase_service_role'] },
  { nome: 'Supabase (RLS)', fn: codigo.supabase, produz: ['supabase_rls'] },
  { nome: 'Firebase', fn: codigo.firebase, produz: ['firebase_aberto'] },
  { nome: 'Rotas de API sem login', fn: codigo.apiSemLogin, produz: ['api_sem_login'] },
  { nome: 'Dependências vulneráveis (SCA)', fn: dependencias, produz: ['dependencia_vulneravel'] },
  { nome: 'CORS', fn: web.cors, produz: ['cors_aberto'] },
  { nome: 'Arquivos expostos', fn: web.arquivos, produz: ['arquivo_exposto', 'git_exposto'] },
  { nome: 'Listagem de pastas', fn: web.listagem, produz: ['listagem_diretorio'] },
  { nome: 'Painéis administrativos', fn: web.paineis, produz: ['painel_admin_publico', 'isp_painel_exposto'] },
  { nome: 'Escudo (proxy/WAF)', fn: infra.escudo, produz: ['sem_escudo'] },
  { nome: 'Resiliência a sobrecarga (DoS)', fn: resiliencia, produz: ['dos_sem_rate_limit', 'dos_resposta_pesada'] },
  { nome: 'Subdomínios', fn: infra.subdominios, produz: ['subdominio_exposto'] },
  { nome: 'Tomada de subdomínio (CNAME órfão)', fn: infra.takeover, produz: ['subdominio_takeover'] },
  { nome: 'Servidor real atrás do escudo', fn: infra.origem, produz: ['origem_exposta'] },
  { nome: 'Portas abertas', fn: infra.portas, produz: ['porta_banco_exposta', 'porta_admin_exposta', 'isp_mikrotik_exposto'] },
  { nome: 'E-mail (SPF e DMARC)', fn: infra.email, produz: ['email_spf', 'email_dmarc'] },
];

const impressao = (a) => crypto.createHash('sha256').update(`${a.verificacao}|${a.chave ?? a.local ?? ''}`).digest('hex').slice(0, 32);

/** Tecnologias aparentes (para a IA adaptar a correção). */
function tecnologias(ctx) {
  const t = new Set();
  const h = ctx.home?.headers;
  const corpo = ctx.home?.corpo ?? '';
  const server = h?.get('server') ?? '';
  if (/nginx/i.test(server)) t.add('nginx');
  if (/apache/i.test(server)) t.add('apache');
  if (/caddy/i.test(server)) t.add('caddy');
  if (/cloudflare/i.test(server)) t.add('cloudflare');
  if (/php/i.test(h?.get('x-powered-by') ?? '')) t.add('php');
  if (/express/i.test(h?.get('x-powered-by') ?? '')) t.add('express');
  if (/__NEXT_DATA__|\/_next\//.test(corpo)) t.add('next.js');
  if (/\/assets\/index-[\w-]+\.js/.test(corpo)) t.add('vite');
  if (/wp-content|wp-includes/.test(corpo)) t.add('wordpress');
  if (/lovable/i.test(corpo)) t.add('lovable');
  if (ctx.baas?.supabase?.size) t.add('supabase');
  if (ctx.baas?.firebase?.size) t.add('firebase');
  return [...t];
}

/**
 * Executa o scan (já liberado: domínio verificado e autorização vigente, conferidos ao enfileirar e de novo aqui).
 * deps: { dns, fetchImpl, conectar, getIp, nucleiExec, iaCriar } para testes.
 */
async function executarScan(db, scanId, deps = {}) {
  const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(scanId);
  const alvo = db.prepare('SELECT * FROM alvos WHERE id = ?').get(scan.alvo_id);
  const org = db.prepare('SELECT * FROM organizacoes WHERE id = ?').get(scan.organizacao_id);
  const autorizacao = db.prepare('SELECT * FROM autorizacoes WHERE id = ?').get(scan.autorizacao_id);
  const escudoCfg = db.prepare('SELECT proxy_ips FROM escudo_config WHERE organizacao_id = ?').get(scan.organizacao_id);
  const inicio = Date.now();
  const registro = [];
  const achados = [];
  const falhas = [];
  const progresso = db.prepare('UPDATE scans SET progresso = ? WHERE id = ?');
  const dns = deps.dns ?? rede.dnsPadrao;
  const fetchImpl = deps.fetchImpl ?? fetch;
  let ultimaReq = 0;

  const ctx = {
    alvo, nivel: scan.nivel, url: alvo.url, hostname: alvo.hostname, dns, config: config.scan,
    proxyIps: String(escudoCfg?.proxy_ips ?? '').split(/[\s,;]+/).filter(Boolean),
    origensComprovadas: [],
    semTls: deps.semTls,
    registrar: (m) => registro.push(`${new Date().toISOString().slice(11, 19)} ${m}`),
    achar: (a) => {
      const cat = CATALOGO[a.verificacao] ?? {};
      achados.push({ ...a, titulo: a.titulo ?? cat.titulo ?? a.verificacao, severidade: a.severidade ?? cat.severidade ?? 'info', fonte: a.fonte ?? 'interno' });
    },
    // Requisições espaçadas (gentileza com o servidor do cliente) e sempre com o mesmo User-Agent identificado.
    get: async (url, o = {}) => {
      const espera = ultimaReq + config.scan.intervaloMs - Date.now();
      if (espera > 0) await rede.esperar(espera);
      ultimaReq = Date.now();
      return rede.requisitar(url, { ...o, fetchImpl });
    },
    getIp: deps.getIp ?? rede.requisitarIp,
    conectar: deps.conectar ?? rede.portaAberta,
    osv: (pacotes) => (deps.osvConsultar ?? osv.consultar)(pacotes, { fetchImpl }),
  };

  try {
    ctx.ips = await rede.resolverPublico(alvo.hostname, dns);
    ctx.registrar(`Alvo ${alvo.url} → ${ctx.ips.join(', ')} · nível ${scan.nivel} · autorização #${autorizacao.id} (${autorizacao.signatario_nome})`);
    progresso.run('Abrindo o site', scanId);
    await web.preparar(ctx);
    const verificadasOk = new Set();
    for (const e of ETAPAS) {
      progresso.run(e.nome, scanId);
      try {
        await e.fn(ctx);
        e.produz.forEach((v) => verificadasOk.add(v));
      } catch (err) {
        falhas.push({ etapa: e.nome, erro: err.message });
        ctx.registrar(`Falha em "${e.nome}": ${err.message}`);
      }
    }
    progresso.run('Nuclei', scanId);
    const n = await (deps.nucleiExec ?? nuclei.executar)(ctx.baseUrl, { nivel: scan.nivel, intensidade: autorizacao.intensidade });
    if (n.executado) { n.achados.forEach((a) => ctx.achar(a)); ctx.registrar(`Nuclei: ${n.achados.length} resultado(s)`); }
    else if (n.erro) { falhas.push({ etapa: 'Nuclei', erro: n.erro }); ctx.registrar(`Nuclei não executado: ${n.erro}`); }

    progresso.run('Gravando resultados', scanId);
    const resultado = gravar(db, scan, achados, { verificadasOk, nucleiOk: n.executado });
    const resumo = {
      ...resultado,
      escudo: ctx.escudo ?? null,
      ips: ctx.ips,
      servidor: ctx.home?.headers?.get('server') ?? null,
      tecnologias: tecnologias(ctx),
      arquivos_js: (ctx.fontes?.length ?? 1) - 1,
      rotas_api: ctx.rotasApi ?? [],
      subdominios: (ctx.subdominios ?? []).map((s) => s.nome),
      nuclei: n.executado ? 'executado' : config.scan.nuclei ? 'falhou' : 'nao_configurado',
      falhas,
      duracao_s: Math.round((Date.now() - inicio) / 1000),
    };
    db.prepare("UPDATE scans SET status = 'concluido', concluido_em = ?, progresso = NULL, resumo = ?, registro = ? WHERE id = ?")
      .run(agora(), JSON.stringify(resumo), registro.join('\n'), scanId);
  } catch (err) {
    ctx.registrar(`Scan interrompido: ${err.message}`);
    db.prepare("UPDATE scans SET status = 'falhou', concluido_em = ?, progresso = NULL, erro = ?, registro = ?, ia_status = 'nao_aplicavel' WHERE id = ?")
      .run(agora(), err.message, registro.join('\n'), scanId);
    return;
  }
  progresso.run('Análise da IA', scanId);
  await ia.analisarScan(db, scanId, { criar: deps.iaCriar });
  progresso.run(null, scanId);
}

/** Grava os achados: novos, persistentes, reabertos e os que sumiram (corrigidos). */
function gravar(db, scan, encontrados, { verificadasOk, nucleiOk }) {
  return transacao(db, () => {
    const quando = agora();
    const porImpressao = new Map();
    for (const a of encontrados) {
      const imp = impressao(a);
      const atual = porImpressao.get(imp);
      if (!atual || PESO[a.severidade] < PESO[atual.severidade]) porImpressao.set(imp, a);
    }
    const buscar = db.prepare('SELECT * FROM achados WHERE alvo_id = ? AND impressao = ?');
    const inserir = db.prepare(`INSERT INTO achados (organizacao_id, alvo_id, impressao, verificacao, fonte, severidade, titulo, local, evidencia, comprovado,
      primeiro_scan_id, ultimo_scan_id, explicacao_motor, correcao_motor, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const ligar = db.prepare('INSERT INTO scan_achados (scan_id, achado_id, situacao, evidencia) VALUES (?, ?, ?, ?)');
    const contagem = Object.fromEntries(SEVERIDADES.map((s) => [s, 0]));
    let novos = 0;
    let reabertos = 0;
    for (const [imp, a] of porImpressao) {
      const ev = JSON.stringify(a.evidencia ?? {});
      const antigo = buscar.get(scan.alvo_id, imp);
      let id;
      let situacao = 'novo';
      if (!antigo) {
        id = Number(inserir.run(scan.organizacao_id, scan.alvo_id, imp, a.verificacao, a.fonte, a.severidade, a.titulo, a.local ?? null, ev, a.comprovado ? 1 : 0,
          scan.id, scan.id, a.explicacao ?? null, a.correcao ?? null, quando).lastInsertRowid);
        novos += 1;
      } else {
        id = antigo.id;
        situacao = antigo.status === 'corrigido' ? 'reaberto' : 'persistente';
        if (situacao === 'reaberto') reabertos += 1;
        db.prepare(`UPDATE achados SET severidade = ?, titulo = ?, local = ?, evidencia = ?, comprovado = ?, ultimo_scan_id = ?,
          explicacao_motor = COALESCE(?, explicacao_motor), correcao_motor = COALESCE(?, correcao_motor),
          status = CASE WHEN status = 'corrigido' THEN 'aberto' ELSE status END,
          status_motivo = CASE WHEN status = 'corrigido' THEN 'Reapareceu no scan #' || ? ELSE status_motivo END,
          corrigido_scan_id = CASE WHEN status = 'corrigido' THEN NULL ELSE corrigido_scan_id END WHERE id = ?`)
          .run(a.severidade, a.titulo, a.local ?? null, ev, a.comprovado ? 1 : 0, scan.id, a.explicacao ?? null, a.correcao ?? null, scan.id, id);
      }
      ligar.run(scan.id, id, situacao, ev);
      contagem[a.severidade] += 1;
    }
    // Sumiu: só conta como corrigido se a verificação rodou com sucesso neste scan.
    const abertos = db.prepare("SELECT id, verificacao, impressao, fonte FROM achados WHERE alvo_id = ? AND status IN ('aberto','risco_aceito')").all(scan.alvo_id);
    const corrigir = db.prepare("UPDATE achados SET status = 'corrigido', status_motivo = ?, status_em = ?, corrigido_scan_id = ? WHERE id = ?");
    let corrigidos = 0;
    for (const a of abertos) {
      if (porImpressao.has(a.impressao)) continue;
      const verificou = a.fonte === 'nuclei' ? nucleiOk : verificadasOk.has(a.verificacao);
      if (!verificou) continue;
      corrigir.run(`Não apareceu no scan #${scan.id} (verificado de novo)`, quando, scan.id, a.id);
      corrigidos += 1;
    }
    return { total: porImpressao.size, por_severidade: contagem, novos, reabertos, corrigidos };
  });
}

module.exports = { executarScan, ETAPAS, impressao };
