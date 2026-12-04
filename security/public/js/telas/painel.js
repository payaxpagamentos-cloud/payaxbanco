import { api } from '../api.js';
import { h, limpar, haQuanto, seloSeveridade, pontoStatus, icones } from '../ui.js';
import { estado, irPara } from '../app.js';

export async function telaPainel(root) {
  const d = await api.get('painel');
  limpar(root);

  const kpi = (n, r, destaque) => h('div', { class: `kpi ${destaque ? 'destaque' : ''}` }, [
    h('div', { class: 'n', text: String(n) }), h('div', { class: 'r', text: r }),
  ]);

  const sev = d.abertos;
  const totalAbertos = sev.critica + sev.alta + sev.media + sev.baixa + sev.info;

  root.append(
    h('div', { class: 'cabecalho' }, [
      h('div', {}, [h('h1', { text: `Olá, ${estado.usuario.nome.split(' ')[0]}.` }),
        h('div', { class: 'sub', text: 'Visão geral da sua operação de segurança.' })]),
    ]),

    h('div', { class: 'grade kpis', style: 'margin-bottom:16px' }, [
      kpi(d.clientes, 'Clientes'),
      kpi(`${d.alvos_verificados}/${d.alvos}`, 'Alvos verificados'),
      kpi(d.autorizacoes_vigentes, 'Autorizações vigentes'),
      kpi(d.scans_30d, 'Scans (30 dias)'),
      kpi(d.sites_protegidos, 'Sites no escudo', true),
    ]),

    h('div', { class: 'grade', style: 'grid-template-columns: 1.3fr 1fr; align-items:start' }, [
      // Coluna esquerda: problemas abertos por severidade + achados graves
      h('div', {}, [
        h('div', { class: 'cartao pad', style: 'margin-bottom:16px' }, [
          h('h2', { style: 'font-size:16px; margin-bottom:12px', text: `Problemas abertos (${totalAbertos})` }),
          h('div', { class: 'contagem-sev', style: 'display:flex; gap:8px; flex-wrap:wrap' },
            ['critica', 'alta', 'media', 'baixa', 'info'].map((s) =>
              h('div', { style: 'flex:1; min-width:84px; text-align:center; padding:8px; border:1px solid var(--linha); border-radius:8px' }, [
                h('div', { style: 'font-size:24px; font-weight:700; color:var(--marinho)', text: String(sev[s]) }),
                seloSeveridade(s),
              ]))),
        ]),
        h('div', { class: 'cartao pad' }, [
          h('h2', { style: 'font-size:16px; margin-bottom:10px', text: 'Mais graves agora' }),
          d.graves.length ? h('div', {}, d.graves.map((g) =>
            h('div', { style: 'display:flex; gap:10px; align-items:center; padding:8px 0; border-bottom:1px solid var(--linha)' }, [
              seloSeveridade(g.severidade),
              g.comprovado ? h('span', { class: 'selo prova', text: '✓ Comprovado' }) : h('span', { class: 'selo neutro', text: 'Indício' }),
              h('div', { style: 'flex:1; min-width:0' }, [
                h('div', { style: 'font-weight:550; white-space:nowrap; overflow:hidden; text-overflow:ellipsis', text: g.titulo }),
                h('div', { class: 'org', style: 'font-size:12.5px; color:var(--suave)', text: `${g.cliente_nome} · ${g.url}` }),
              ]),
            ])))
            : h('div', { class: 'vazio', style: 'padding:24px' }, [h('div', { html: icones.ok, style: 'color:var(--ok)' }), h('p', { text: 'Nada crítico ou alto em aberto.' })]),
        ]),
      ]),
      // Coluna direita: últimos scans
      h('div', { class: 'cartao pad' }, [
        h('h2', { style: 'font-size:16px; margin-bottom:10px', text: 'Últimos scans' }),
        d.ultimos_scans.length ? h('div', {}, d.ultimos_scans.map((s) =>
          h('div', {
            class: 'linha-scan', style: 'display:flex; gap:10px; align-items:center; padding:9px 0; border-bottom:1px solid var(--linha); cursor:pointer',
            onclick: () => irPara(`scans/${s.id}`),
          }, [
            h('div', { style: 'flex:1; min-width:0' }, [
              h('div', { style: 'font-weight:550; white-space:nowrap; overflow:hidden; text-overflow:ellipsis', text: s.url }),
              h('div', { style: 'font-size:12.5px; color:var(--suave)', text: `${s.cliente_nome} · ${haQuanto(s.concluido_em || s.solicitado_em)}` }),
            ]),
            pontoStatus(s.status),
          ])))
          : h('div', { class: 'vazio', style: 'padding:24px' }, [h('p', { text: 'Nenhum scan ainda.' }),
            h('button', { class: 'btn pequeno', text: 'Ir para Scans', onclick: () => irPara('scans') })]),
      ]),
    ]),
  );
}
