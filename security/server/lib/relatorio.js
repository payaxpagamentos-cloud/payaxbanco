'use strict';

/*
 * Relatório do scan em HTML autocontido, com a identidade do Manager Security
 * (azul-marinho #14263D, dourado #C6A66B, bege #DCD5C9, off-white #FAF9F6). Imprimir → "Salvar como PDF" gera o laudo.
 * Tudo que vem do site analisado ou do banco passa por escapar(): nada entra como HTML.
 */
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SEV = { critica: ['Crítica', '#9F1D1D', '#FBE9E7'], alta: ['Alta', '#B4530A', '#FDF0E1'], media: ['Média', '#8A6D1F', '#FBF5E4'], baixa: ['Baixa', '#2F5A7A', '#E8F0F6'], info: ['Informativo', '#5B6472', '#EFF1F3'] };

const LOGO = `<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true"><path d="M13 9c-4 13-2 30 19 47 21-17 23-34 19-47" fill="none" stroke="#C6A66B" stroke-width="6" stroke-linecap="round"/><path d="m22 31 8 8 14-16" fill="none" stroke="#C6A66B" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function dataHora(iso, fuso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
}

function relatorioHtml({ scan, org }) {
  const fuso = org.fuso;
  const r = scan.resumo ?? {};
  const abertos = scan.achados.filter((a) => a.status === 'aberto' || a.status === 'risco_aceito');
  const descartados = scan.achados.filter((a) => a.status === 'falso_positivo');
  const cartao = (s) => `<div class="cont" style="border-color:${SEV[s][1]}"><b style="color:${SEV[s][1]}">${abertos.filter((a) => a.severidade === s).length}</b><span>${SEV[s][0]}</span></div>`;
  const achado = (a, i) => `
  <article class="achado">
    <header><span class="sev" style="background:${SEV[a.severidade][2]};color:${SEV[a.severidade][1]}">${SEV[a.severidade][0]}</span>
      ${a.comprovado ? '<span class="prova">✓ Comprovado</span>' : '<span class="indicio">Indício (confirmar)</span>'}
      ${a.situacao === 'novo' ? '<span class="novo">Novo</span>' : a.situacao === 'reaberto' ? '<span class="novo">Voltou a aparecer</span>' : ''}
      ${a.status === 'risco_aceito' ? '<span class="indicio">Risco aceito</span>' : ''}</header>
    <h3>${i + 1}. ${esc(a.titulo)}</h3>
    ${a.local ? `<p class="local">${esc(a.local)}</p>` : ''}
    ${a.evidencia?.resumo ? `<p><strong>Evidência:</strong> ${esc(a.evidencia.resumo)}</p>` : ''}
    ${a.explicacao ? `<p><strong>O que é:</strong> ${esc(a.explicacao)}</p>` : ''}
    ${a.risco ? `<p><strong>Risco:</strong> ${esc(a.risco)}</p>` : ''}
    ${a.correcao ? `<p><strong>Como corrigir:</strong></p><pre>${esc(a.correcao)}</pre>` : ''}
    ${a.laudo ? laudo(a.laudo) : ''}
  </article>`;

  const laudo = (l) => `<div class="laudo"><h4>Análise profunda</h4>
    ${l.o_que_examinamos ? `<p><strong>O que examinamos:</strong> ${esc(l.o_que_examinamos)}</p>` : ''}
    ${l.o_que_esta_errado ? `<p><strong>O que está errado:</strong> ${esc(l.o_que_esta_errado)}</p>` : ''}
    ${l.impacto ? `<p><strong>Impacto:</strong> ${esc(l.impacto)}</p>` : ''}
    ${l.dados_em_risco ? `<p><strong>Dados em risco:</strong> ${esc(l.dados_em_risco)}</p>` : ''}
    ${l.causa_no_codigo ? `<p><strong>Causa no código:</strong> ${esc(l.causa_no_codigo)}</p>` : ''}
    ${Array.isArray(l.passos_correcao) && l.passos_correcao.length ? `<p><strong>Correção:</strong></p><ol>${l.passos_correcao.map((x) => `<li><pre>${esc(x)}</pre></li>`).join('')}</ol>` : ''}
  </div>`;

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Relatório de segurança — ${esc(scan.url)} — scan #${scan.id}</title>
<style>
  :root { --marinho:#14263D; --dourado:#C6A66B; --bege:#DCD5C9; --fundo:#FAF9F6; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--fundo); color:#1d2633; font:15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .pagina { max-width: 900px; margin: 0 auto; padding: 32px 28px 60px; }
  .topo { background:var(--marinho); color:#fff; padding:26px 28px; display:flex; gap:16px; align-items:center; }
  .marca b { display:block; font-size:24px; letter-spacing:.3px; } .marca small { letter-spacing:.45em; font-size:11px; color:var(--dourado); }
  .topo .direita { margin-left:auto; text-align:right; font-size:13px; color:#cfd6df; }
  h1 { font-size:22px; color:var(--marinho); margin:28px 0 4px; } h2 { color:var(--marinho); font-size:18px; margin:32px 0 10px; padding-bottom:6px; border-bottom:2px solid var(--bege); }
  .meta { display:grid; grid-template-columns: repeat(auto-fit, minmax(200px,1fr)); gap:10px 22px; margin:14px 0; font-size:14px; }
  .meta div span { display:block; color:#6b7380; font-size:12px; text-transform:uppercase; letter-spacing:.06em; }
  .contagem { display:flex; flex-wrap:wrap; gap:10px; margin:14px 0; }
  .cont { border-left:4px solid; background:#fff; padding:10px 16px; min-width:110px; border-radius:6px; box-shadow:0 1px 2px rgba(20,38,61,.08); }
  .cont b { font-size:26px; display:block; line-height:1.1; } .cont span { font-size:12px; color:#5b6472; }
  .resumo-ia { background:#fff; border:1px solid var(--bege); border-left:4px solid var(--dourado); padding:14px 18px; border-radius:6px; }
  .achado { background:#fff; border:1px solid var(--bege); border-radius:8px; padding:16px 18px; margin:14px 0; break-inside: avoid; }
  .achado header { display:flex; gap:8px; flex-wrap:wrap; } .achado h3 { margin:8px 0 4px; font-size:16px; color:var(--marinho); }
  .sev, .prova, .indicio, .novo { font-size:12px; font-weight:600; padding:2px 9px; border-radius:20px; }
  .prova { background:#14263D; color:var(--dourado); } .indicio { background:#EFF1F3; color:#5B6472; } .novo { background:#FBF5E4; color:#8A6D1F; }
  .local { font-family: ui-monospace, Menlo, Consolas, monospace; font-size:13px; color:#3b4a5e; word-break:break-all; margin:2px 0 8px; }
  pre { background:#0f1d2f; color:#e9edf2; padding:12px 14px; border-radius:6px; overflow:auto; font-size:12.5px; white-space:pre-wrap; word-break:break-word; }
  table { width:100%; border-collapse:collapse; font-size:14px; } td, th { text-align:left; padding:6px 8px; border-bottom:1px solid var(--bege); }
  .laudo { margin-top:12px; padding:12px 14px; background:#FBF8F1; border:1px solid var(--bege); border-radius:6px; } .laudo h4 { margin:0 0 8px; color:var(--marinho); font-size:14px; } .laudo ol { margin:4px 0; padding-left:18px; } .laudo li { margin:6px 0; }
  .nota { font-size:13px; color:#5b6472; }
  @media print { body { background:#fff; } .pagina { padding:0 0 20px; } .topo { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    .cont, .achado, .resumo-ia { box-shadow:none; } pre { -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
</style></head><body>
<div class="topo">${LOGO}<div class="marca"><b>Manager</b><small>SECURITY</small></div>
  <div class="direita">Relatório de segurança<br>Scan #${scan.id} · ${esc(dataHora(scan.concluido_em, fuso))}</div></div>
<div class="pagina">
  <h1>${esc(scan.cliente_nome)} — ${esc(scan.alvo_nome || scan.hostname)}</h1>
  <div class="meta">
    <div><span>Alvo</span>${esc(scan.url)}</div>
    <div><span>Nível do teste</span>${scan.nivel === 'ativo' ? 'Ativo (autorizado em contrato)' : 'Passivo (leitura, seguro em produção)'}</div>
    <div><span>Escudo detectado</span>${esc({ cloudflare: 'Cloudflare', manager: 'Escudo Manager Security', outro: 'Outro proxy/CDN', nenhum: 'Nenhum' }[r.escudo] ?? '—')}</div>
    <div><span>Duração</span>${r.duracao_s ?? '—'} s</div>
    <div><span>Autorizado por</span>${esc(scan.signatario_nome)} (${scan.autorizacao_tipo === 'contrato' ? 'contrato' : 'aceite eletrônico'})</div>
    <div><span>Vigência da autorização</span>${esc(dataHora(scan.autorizacao_inicio, fuso))} a ${esc(dataHora(scan.autorizacao_fim, fuso))}</div>
  </div>

  <h2>Resumo</h2>
  <div class="contagem">${['critica', 'alta', 'media', 'baixa', 'info'].map(cartao).join('')}</div>
  <p class="nota">${r.novos ?? 0} novo(s) neste scan · ${r.corrigidos ?? 0} corrigido(s) desde o scan anterior · ${descartados.length} descartado(s) como falso positivo.</p>
  ${scan.ia_resumo ? `<div class="resumo-ia"><strong>Análise:</strong> ${esc(scan.ia_resumo)}</div>` : ''}

  <h2>Problemas encontrados (${abertos.length})</h2>
  ${abertos.length ? abertos.map(achado).join('') : '<p>Nenhum problema aberto encontrado nas verificações deste nível. 🎉</p>'}

  ${scan.corrigidos.length ? `<h2>Corrigidos desde o scan anterior (${scan.corrigidos.length})</h2>
  <table><tr><th>Severidade</th><th>Problema</th><th>Local</th></tr>${scan.corrigidos.map((c) => `<tr><td>${SEV[c.severidade][0]}</td><td>${esc(c.titulo)}</td><td class="local">${esc(c.local)}</td></tr>`).join('')}</table>` : ''}

  <h2>Como este teste foi feito</h2>
  <p class="nota">Teste ${scan.nivel === 'ativo' ? 'ativo, dentro da janela e da intensidade autorizadas' : 'passivo: só leitura (requisições GET identificadas como "ManagerSecurity/1.0"), sem tentativas de login, sem injeções e sem carga sobre o servidor'}.
  O domínio foi verificado como sendo do cliente antes do teste e a autorização registrada está guardada com data, signatário e alvos.
  Segredos encontrados aparecem mascarados neste relatório e não foram guardados por inteiro.
  "Comprovado" significa que a falha foi confirmada com evidência (ex.: o arquivo foi baixado, a tabela devolveu registro); "Indício" precisa de confirmação.
  Este relatório cobre as verificações automáticas listadas; não substitui um pentest manual completo.
  ${r.nuclei === 'executado' ? 'Também foram usados os modelos do Nuclei (ProjectDiscovery).' : ''}</p>
  <p class="nota">Gerado por ${esc(org.nome)} com o Manager Security.</p>
</div></body></html>`;
}

module.exports = { relatorioHtml, LOGO };
