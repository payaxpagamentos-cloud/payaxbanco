import { api } from '../api.js';
import { h, limpar, toast, modal, confirmar, fmtData, haQuanto, seloSeveridade, pontoStatus, icones } from '../ui.js';
import { pode, irPara, estado } from '../app.js';

const APROFUNDAVEIS = ['supabase_rls', 'supabase_service_role', 'firebase_aberto', 'api_sem_login', 'segredo_js', 'arquivo_exposto', 'git_exposto'];
const fuso = () => estado.usuario?.fuso;

// ======================= LISTA =======================
export async function telaScans(root) {
  const filtroAtual = new URL(location.href).hash.includes('?') ? '' : '';
  const r = await api.get('scans?por_pagina=50');
  limpar(root);
  root.append(
    h('div', { class: 'cabecalho' }, [
      h('div', {}, [h('h1', { text: 'Scans' }), h('div', { class: 'sub', text: 'Histórico de verificações. Clique para ver os achados e o relatório.' })]),
      h('div', { class: 'acoes' }, [pode('scans.executar') ? h('button', { class: 'btn', html: `${icones.raio}<span>Novo scan</span>`, onclick: () => irPara('alvos') }) : null]),
    ]),
  );
  if (!r.itens.length) {
    root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [h('div', { html: icones.scans }),
      h('p', { text: 'Nenhum scan ainda. Vá em Alvos, verifique o domínio e inicie um scan.' }),
      h('button', { class: 'btn', text: 'Ir para Alvos', onclick: () => irPara('alvos') })])]));
    return;
  }
  root.append(h('table', { class: 'tabela' }, [
    h('thead', {}, h('tr', {}, ['#', 'Alvo', 'Nível', 'Resumo', 'Quando', 'Status'].map((t) => h('th', { text: t })))),
    h('tbody', {}, r.itens.map((s) => h('tr', { class: 'clicavel', onclick: () => irPara(`scans/${s.id}`) }, [
      h('td', { class: 'num', text: `#${s.id}` }),
      h('td', {}, [h('div', { style: 'font-weight:550', text: s.url }), h('div', { style: 'font-size:12.5px;color:var(--suave)', text: s.cliente_nome })]),
      h('td', {}, [h('span', { class: `selo ${s.nivel === 'ativo' ? 'sev-alta' : 'baixa'}`, text: s.nivel })]),
      h('td', {}, resumoCurto(s)),
      h('td', { style: 'font-size:13px;color:var(--suave)', text: haQuanto(s.concluido_em || s.solicitado_em) }),
      h('td', {}, estadoScan(s)),
    ]))),
  ]));
}

// Estado visual do scan: "Agendado · 02:00–05:00" quando está esperando a janela; senão o status normal.
function estadoScan(s) {
  if (s.status === 'na_fila' && s.aguardando_janela) {
    return h('span', {}, [h('span', { class: 'ponto amarelo', style: 'margin-right:7px' }),
      s.janela_inicio ? `Agendado · ${s.janela_inicio}–${s.janela_fim}` : 'Agendado']);
  }
  return pontoStatus(s.status);
}

function resumoCurto(s) {
  if (s.status !== 'concluido' || !s.resumo) return h('span', { class: 'org', text: '—' });
  const r = s.resumo;
  const itens = [];
  for (const sev of ['critica', 'alta', 'media']) if (r[sev]) itens.push(h('span', { class: `selo sev-${sev}`, style: 'margin-right:4px', text: `${r[sev]}` }));
  return itens.length ? h('span', {}, itens) : h('span', { class: 'selo ok', text: 'Limpo' });
}

// ======================= DETALHE =======================
let polling = null;
export async function telaScanDetalhe(root, id) {
  clearInterval(polling);
  await desenhar();

  async function desenhar() {
    let s;
    try { s = await api.get(`scans/${id}`); } catch (e) { limpar(root); root.append(h('div', { class: 'vazio', text: e.message })); return; }
    limpar(root);
    const emCurso = ['na_fila', 'executando'].includes(s.status);

    root.append(h('div', { class: 'cabecalho' }, [
      h('div', {}, [
        h('div', { style: 'font-size:13px' }, [h('a', { href: '#/scans', text: '← Scans' })]),
        h('h1', { text: `Scan #${s.id} — ${s.alvo_nome || s.hostname}` }),
        h('div', { class: 'sub', text: `${s.cliente_nome} · ${s.url}` }),
      ]),
      h('div', { class: 'acoes' }, [
        s.status === 'concluido' ? h('button', { class: 'btn fantasma', html: `${icones.doc}<span>Relatório</span>`, onclick: () => abrirRelatorio(s.id) }) : null,
        (s.status === 'na_fila' && pode('scans.executar')) ? h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => cancelar(s.id) }) : null,
      ]),
    ]));

    const agendado = s.status === 'na_fila' && s.aguardando_janela;
    // Barra de status
    const statusCartao = h('div', { class: 'cartao pad', style: 'margin-bottom:16px' }, [
      h('div', { style: 'display:flex; gap:14px; align-items:center; flex-wrap:wrap' }, [
        h('div', { style: 'font-size:16px; font-weight:600' }, estadoScan(s)),
        h('div', { class: 'linha-info', style: 'flex:1' }, [
          h('div', {}, [h('span', { text: 'Nível' }), h('b', { text: s.nivel === 'ativo' ? 'Ativo' : 'Passivo' })]),
          h('div', {}, [h('span', { text: 'Autorização' }), h('b', { text: `#${s.autorizacao_id} · ${s.signatario_nome || '—'}` })]),
          h('div', {}, [h('span', { text: 'Solicitado' }), h('b', { text: fmtData(s.solicitado_em, fuso()) })]),
          s.concluido_em ? h('div', {}, [h('span', { text: 'Concluído' }), h('b', { text: fmtData(s.concluido_em, fuso()) })]) : null,
        ]),
      ]),
      agendado ? h('div', { class: 'aviso-legal', style: 'margin-top:10px; background:var(--media-bg); border-color:#ecd9a6; color:#6f5713' }, [
        h('div', { html: icones.alerta }),
        h('div', { text: `Agendado. O scan ${s.nivel === 'ativo' ? 'ativo ' : ''}roda sozinho dentro da janela autorizada (${s.janela_inicio}–${s.janela_fim}, fuso do cliente). Você pode cancelar enquanto ele espera.` }),
      ]) : null,
      (emCurso && !agendado) ? h('div', { class: 'barra' }, [h('i', { style: `width:${s.status === 'executando' ? (s.progresso || 30) : 8}%` })]) : null,
      (emCurso && !agendado) ? h('p', { style: 'color:var(--suave); font-size:13px; margin:8px 0 0', text: 'O scan está rodando. Esta página atualiza sozinha.' }) : null,
      s.erro ? h('div', { class: 'aviso-legal', style: 'margin-top:10px', text: s.erro }) : null,
    ]);
    root.append(statusCartao);

    if (emCurso) { polling = setInterval(() => { if (location.hash.includes(`scans/${id}`)) desenhar(); else clearInterval(polling); }, agendado ? 30000 : 2800); return; }
    clearInterval(polling);
    if (s.status !== 'concluido') return;

    // Resumo IA
    if (s.ia_resumo) root.append(h('div', { class: 'cartao pad', style: 'margin-bottom:16px; border-left:4px solid var(--dourado)' }, [
      h('div', { style: 'display:flex; gap:8px; align-items:center; margin-bottom:6px' }, [h('b', { style: 'color:var(--marinho)', text: 'Análise da IA' }), h('span', { class: 'pilula', text: 'em português claro' })]),
      h('p', { style: 'margin:0', text: s.ia_resumo }),
    ]));

    const abertos = s.achados.filter((a) => a.status === 'aberto' || a.status === 'risco_aceito');
    const descartados = s.achados.filter((a) => a.status === 'falso_positivo');

    root.append(h('h2', { style: 'font-size:18px; margin:6px 0 12px', text: `Problemas encontrados (${abertos.length})` }));
    if (!abertos.length) root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [h('div', { html: icones.ok, style: 'color:var(--ok)' }), h('p', { text: 'Nenhum problema aberto neste nível. 🎉' })])]));
    abertos.forEach((a) => root.append(cartaoAchado(a, id)));

    if (s.corrigidos?.length) {
      root.append(h('h2', { style: 'font-size:16px; margin:20px 0 10px', text: `Corrigidos desde o último scan (${s.corrigidos.length})` }));
      root.append(h('div', { class: 'cartao pad' }, s.corrigidos.map((c) => h('div', { style: 'display:flex; gap:10px; padding:6px 0; align-items:center' }, [seloSeveridade(c.severidade), h('span', { text: c.titulo }), h('span', { class: 'org', style: 'font-size:12.5px; color:var(--suave)', text: c.local })]))));
    }
    if (descartados.length) root.append(h('p', { style: 'color:var(--suave); font-size:13px; margin-top:14px', text: `${descartados.length} achado(s) marcado(s) como falso positivo (ocultos).` }));
  }

  // --- cartão de achado ---
  function cartaoAchado(a, scanId) {
    const corpo = h('div', { class: 'achado-cartao' }, [
      h('div', { class: 'cab' }, [
        seloSeveridade(a.severidade),
        a.comprovado ? h('span', { class: 'selo prova', text: '✓ Comprovado' }) : h('span', { class: 'selo neutro', text: 'Indício — confirmar' }),
        a.situacao === 'novo' ? h('span', { class: 'selo ouro', text: 'Novo' }) : a.situacao === 'reaberto' ? h('span', { class: 'selo ouro', text: 'Voltou' }) : null,
        a.status === 'risco_aceito' ? h('span', { class: 'selo neutro', text: 'Risco aceito' }) : null,
        a.texto_da_ia ? h('span', { class: 'pilula', text: 'texto da IA' }) : null,
      ]),
      h('h3', { text: a.titulo }),
      a.local ? h('div', { class: 'local', text: a.local }) : null,
      a.evidencia?.resumo ? h('p', {}, [h('b', { text: 'Evidência: ' }), a.evidencia.resumo]) : null,
      a.explicacao ? h('p', {}, [h('b', { text: 'O que é: ' }), a.explicacao]) : null,
      a.risco ? h('p', {}, [h('b', { text: 'Risco: ' }), a.risco]) : null,
      a.correcao ? h('div', {}, [h('b', { text: 'Como corrigir:' }), h('pre', { text: a.correcao })]) : null,
    ]);

    if (a.laudo) corpo.append(blocoLaudo(a.laudo));

    // Ações
    const acoes = h('div', { style: 'display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; border-top:1px solid var(--linha); padding-top:12px' });
    if (pode('scans.executar') && APROFUNDAVEIS.includes(a.verificacao) && !a.laudo)
      acoes.append(h('button', { class: 'btn ouro pequeno', html: `${icones.lupa}<span>Analisar a fundo</span>`, onclick: () => aprofundar(a) }));
    if (pode('achados.triar')) {
      if (a.status !== 'falso_positivo') acoes.append(h('button', { class: 'btn fantasma pequeno', text: 'Falso positivo', onclick: () => triar(a, 'falso_positivo') }));
      if (a.status === 'aberto') acoes.append(h('button', { class: 'btn fantasma pequeno', text: 'Aceitar risco', onclick: () => triar(a, 'risco_aceito') }));
      if (a.status !== 'aberto') acoes.append(h('button', { class: 'btn fantasma pequeno', text: 'Reabrir', onclick: () => triar(a, 'aberto') }));
    }
    if (pode('scans.executar')) acoes.append(h('button', { class: 'btn fantasma pequeno', text: 'Retestar', onclick: () => retestar(a) }));
    if (acoes.children.length) corpo.append(acoes);
    return corpo;
  }

  function blocoLaudo(l) {
    return h('div', { class: 'laudo-bloco' }, [
      h('h4', {}, [h('span', { html: icones.lupa, style: 'display:inline-flex; width:15px; height:15px; vertical-align:-2px; margin-right:5px' }), 'Análise profunda — laudo para o cliente']),
      l.gravidade ? h('div', { style: 'margin-bottom:6px' }, [seloSeveridade(l.gravidade)]) : null,
      par('O que examinamos', l.o_que_examinamos), par('O que está errado', l.o_que_esta_errado),
      par('Impacto', l.impacto), par('Dados em risco', l.dados_em_risco), par('Causa no código', l.causa_no_codigo),
      Array.isArray(l.passos_correcao) && l.passos_correcao.length ? h('div', {}, [h('b', { text: 'Passos de correção:' }), h('ol', { style: 'margin:4px 0; padding-left:18px' }, l.passos_correcao.map((x) => h('li', {}, [h('pre', { style: 'margin:4px 0', text: x })])))]) : null,
      l.resumo_cliente ? h('p', { style: 'background:#fff; border-radius:6px; padding:8px 10px; margin-top:8px' }, [h('b', { text: 'Resumo para o cliente: ' }), l.resumo_cliente]) : null,
    ]);
  }
  function par(r, v) { return v ? h('p', { style: 'margin:4px 0' }, [h('b', { text: r + ': ' }), v]) : null; }

  // --- ações ---
  async function triar(a, status) {
    let motivo = '';
    if (status !== 'aberto') { motivo = prompt(status === 'falso_positivo' ? 'Por que é falso positivo?' : 'Por que aceitar o risco?'); if (motivo === null) return; }
    try { await api.post(`achados/${a.id}/status`, { status, motivo: motivo || undefined }); toast('Achado atualizado.', 'ok'); desenhar(); }
    catch (e) { toast(e.message, 'erro'); }
  }
  async function retestar(a) {
    if (!await confirmar({ titulo: 'Retestar', texto: 'Roda um novo scan passivo deste alvo. Se o problema não aparecer, o achado vira "corrigido". Continuar?', rotulo: 'Retestar' })) return;
    try { const r = await api.post(`achados/${a.id}/retestar`, {}); toast('Reteste na fila.', 'ok'); irPara(`scans/${r.scan_id}`); }
    catch (e) { toast(e.message, 'erro'); }
  }
  async function cancelar(sid) {
    if (!await confirmar({ titulo: 'Cancelar scan', texto: 'Cancelar este scan que está na fila?', rotulo: 'Cancelar scan', perigo: true })) return;
    try { await api.post(`scans/${sid}/cancelar`, {}); toast('Scan cancelado.'); desenhar(); } catch (e) { toast(e.message, 'erro'); }
  }

  // Análise profunda: dispara e acompanha até o laudo ficar pronto.
  async function aprofundar(a) {
    const nivel = h('select', {}, [h('option', { value: 'passivo', text: 'Passivo — só leitura do banco/código' }), h('option', { value: 'ativo', text: 'Ativo — inclui teste de escrita (exige contrato)' })]);
    const m = modal({
      titulo: `Analisar a fundo: ${a.titulo}`,
      conteudo: [
        h('p', { style: 'color:var(--suave); font-size:13.5px', text: 'Vamos "entrar" nesta vulnerabilidade, examinar o banco e o código do sistema e gerar um laudo pronto para enviar ao cliente.' }),
        h('label', { class: 'campo' }, ['Nível', nivel]),
      ],
      rodape: [h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn ouro', html: `${icones.lupa}<span>Analisar</span>`, onclick: async (ev) => {
          ev.target.disabled = true;
          try {
            const r = await api.post(`achados/${a.id}/aprofundar`, { nivel: nivel.value });
            m.fechar(); acompanharAnalise(r.analise_id);
          } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } })],
    });
  }

  function acompanharAnalise(analiseId) {
    const estadoTxt = h('p', { style: 'text-align:center; color:var(--suave)', text: 'Examinando o banco e o código…' });
    const corpoM = h('div', {}, [h('div', { class: 'barra', style: 'margin-bottom:12px' }, [h('i', { style: 'width:40%; animation: none' })]), estadoTxt]);
    const m = modal({ titulo: 'Análise profunda em andamento', conteudo: corpoM });
    const t = setInterval(async () => {
      let an;
      try { an = await api.get(`analises/${analiseId}`); } catch { return; }
      if (['falhou', 'cancelada'].includes(an.status)) {
        clearInterval(t); m.fechar(); toast(`Análise ${an.status}: ${an.erro || ''}`, 'erro'); desenhar();
      } else if (an.ia_status === 'concluida') {
        clearInterval(t); m.fechar(); toast('Laudo gerado.', 'ok'); desenhar();
      } else if (['nao_aplicavel', 'falhou'].includes(an.ia_status) && an.status === 'concluida') {
        clearInterval(t); m.fechar(); toast('Exame concluído, mas o laudo da IA não foi gerado (configure a chave da IA).', 'erro'); desenhar();
      } else { estadoTxt.textContent = an.status === 'concluida' ? 'A IA está redigindo o laudo…' : 'Examinando o banco e o código…'; }
    }, 2500);
    m.cortina.addEventListener('mousedown', (e) => { if (e.target === m.cortina) clearInterval(t); });
  }

  async function abrirRelatorio(sid) {
    try {
      const url = await api.baixarHtml(`scans/${sid}/relatorio`);
      const w = window.open(url, '_blank');
      if (!w) toast('Permita pop-ups para abrir o relatório.', 'erro');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast(e.message, 'erro'); }
  }
}
