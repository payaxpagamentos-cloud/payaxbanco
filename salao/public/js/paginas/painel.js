import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, dinheiro, hhmm, dataLonga, SEM, diaSemana, etiqueta, telefone, repetir, vazio } from '../ui.js';
import { novoAgendamento, abrirAgendamento, encaixe } from './atendimento.js';

export async function render(raiz, ctx) {
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  const saudacao = (() => { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; })();
  raiz.append(cabecalho(`${saudacao}, ${ctx.usuario.nome.split(' ')[0]}! ✨`, '',
    el('button', { class: 'btn', onclick: async () => { if (await encaixe()) carregar(); } }, icone('play'), 'Encaixe'),
    el('button', { class: 'btn primario', onclick: async () => { if (await novoAgendamento()) carregar(); } }, icone('mais'), 'Novo agendamento')), corpo);
  const sub = raiz.querySelector('.titulos');

  const kpi = (rotulo, ic, valor, det, classe = '') => el('div', { class: `cartao vidro kpi reflexo ${classe}` },
    el('div', { class: 'rotulo' }, el('span', { class: 'bolha' }, icone(ic)), rotulo), el('div', { class: 'valor' }, valor), el('div', { class: 'det' }, det));

  async function carregar() {
    const d = await api.get('/painel');
    limpar(sub, el('h1', {}, sub.querySelector('h1').textContent), el('p', {}, dataLonga(d.agora.data)));
    const maxSemana = Math.max(...d.semana.map((s) => s.faturado), 1);
    limpar(corpo,
      el('div', { class: 'grade g4' },
        kpi('Faturado hoje', 'dinheiro', dinheiro(d.dia.faturado), `Previsto ${dinheiro(d.dia.previsto)}`, 'destaque'),
        kpi('Agendamentos hoje', 'calendario', d.dia.agendados, `${d.dia.concluidos} concluídos · ${d.dia.em_atendimento} em atendimento`),
        kpi('Faturado no mês', 'grafico', dinheiro(d.mes.faturado), `${d.mes.atendimentos} atendimentos · ticket ${dinheiro(d.mes.atendimentos ? Math.round(d.mes.faturado / d.mes.atendimentos) : 0)}`),
        kpi('Pelo WhatsApp hoje', 'whatsapp', d.dia.whatsapp, d.conversas_pendentes ? `${d.conversas_pendentes} conversa(s) aguardando` : 'Nenhuma conversa pendente')),
      el('div', { class: 'grade g-painel' },
        el('div', { class: 'cartao vidro' },
          el('div', { class: 'titulo' }, el('h3', {}, icone('relogio'), 'Próximos atendimentos'), el('a', { class: 'btn pequeno', href: '#/agenda' }, 'Agenda do dia')),
          d.proximos.length ? el('div', { class: 'ag-lista' }, d.proximos.map((a) => el('div', { class: 'ag-item', style: { '--cor': a.profissional_cor }, onclick: async () => { if (await abrirAgendamento(a.id)) carregar(); } },
            el('div', { class: 'h' }, hhmm(a.inicio_min), el('small', {}, hhmm(a.fim_min))),
            el('div', { class: 'quem' }, el('b', {}, a.cliente_nome, a.origem === 'whatsapp' ? ' 💬' : ''), el('span', {}, `${a.servicos ?? ''} · ${a.profissional_nome}`)),
            etiqueta(a.status)))) : vazio('Sem mais atendimentos hoje.')),
        el('div', { class: 'pilha', style: { gap: '16px' } },
          el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('grafico'), 'Últimos 7 dias')),
            el('div', { class: 'barras' }, d.semana.map((s) => el('div', { class: 'b' },
              el('i', { style: { height: `${Math.max(3, (s.faturado / maxSemana) * 100)}%` }, 'data-v': `${dinheiro(s.faturado)} · ${s.atendimentos} atend.` }),
              el('small', {}, SEM[diaSemana(s.data)]))))),
          el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('usuarios'), 'Ocupação da equipe hoje')),
            d.ocupacao.length ? el('div', { class: 'pilha' }, d.ocupacao.map((o) => el('div', { class: 'ocup' },
              el('span', { class: 'linha', style: { gap: '8px' } }, el('span', { class: 'ponto', style: { background: o.cor } }), o.nome),
              el('span', { class: 'mudo pequeno' }, o.ocupacao_pct === null ? 'folga' : `${o.atendimentos} · ${o.ocupacao_pct}%`),
              el('div', { class: 'trilha' }, el('i', { style: { width: `${o.ocupacao_pct ?? 0}%`, background: o.cor } }))))) : vazio('Sem profissionais.', 'usuarios')))),
      el('div', { class: 'grade g2' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('bolo'), 'Aniversariantes da semana')),
          d.aniversariantes.length ? el('div', { class: 'pilha' }, d.aniversariantes.map((c) => el('div', { class: 'linha entre' },
            el('span', {}, el('b', {}, c.nome), el('span', { class: 'mudo' }, ` · ${c.nascimento.slice(8, 10)}/${c.nascimento.slice(5, 7)}`)),
            c.telefone ? el('a', { class: 'btn pequeno', href: `#/whatsapp?tel=${c.telefone}` }, icone('whatsapp'), telefone(c.telefone)) : null))) : vazio('Nenhum aniversário nos próximos 7 dias.', 'bolo')),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('produto'), 'Estoque baixo')),
          d.estoque_baixo.length ? el('div', { class: 'pilha' }, d.estoque_baixo.map((p) => el('div', { class: 'linha entre' }, el('b', {}, p.nome),
            el('span', { class: `etiqueta ${p.estoque <= 0 ? 'erro' : 'aviso'}` }, `${p.estoque} un. (mín. ${p.estoque_minimo})`)))) : vazio('Estoque em dia.', 'produto'))));
  }
  await carregar();
  return repetir(async () => { if (!document.querySelector('.modal-fundo')) await carregar(); }, 45_000);
}
