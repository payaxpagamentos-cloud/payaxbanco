/** Agenda por profissional: a semana inteira de uma pessoa da equipe. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, hhmm, somarDias, hojeLocal, dataCurta, dinheiro, selecao, vazio, repetir, diaSemana } from '../ui.js';
import { novoAgendamento, abrirAgendamento } from './atendimento.js';

const inicioSemana = (d) => somarDias(d, -((diaSemana(d) + 6) % 7)); // segunda-feira

export async function render(raiz, ctx) {
  const equipe = ['admin', 'recepcao'].includes(ctx.usuario.perfil);
  const profs = ctx.usuario.perfil === 'profissional' ? [] : await api.get('/profissionais');
  let pid = ctx.usuario.perfil === 'profissional' ? ctx.usuario.profissional_id : Number(ctx.params.get('p')) || profs[0]?.id;
  let inicio = inicioSemana(hojeLocal());
  const corpo = el('div');
  const periodo = el('b', { class: 'num' });
  const totais = el('div', { class: 'agenda-resumo' });
  if (!pid) { raiz.append(cabecalho('Agenda por profissional'), el('div', { class: 'cartao vidro' }, vazio('Cadastre um profissional primeiro.', 'usuarios'))); return null; }
  const sel = profs.length ? selecao('p', profs.map((p) => [p.id, p.nome]), pid, { style: { width: '220px' }, onchange: (e) => { pid = Number(e.target.value); carregar(); } }) : null;

  raiz.append(
    cabecalho('Agenda por profissional', 'A semana de cada profissional, com totais e horários.',
      equipe ? el('button', { class: 'btn primario', onclick: async () => { if (await novoAgendamento({ profissional_id: pid, data: hojeLocal() })) carregar(); } }, icone('mais'), 'Agendar') : null),
    el('div', { class: 'agenda-topo' }, sel,
      el('button', { class: 'btn-icone', 'aria-label': 'Semana anterior', onclick: () => { inicio = somarDias(inicio, -7); carregar(); } }, icone('esquerda')),
      el('button', { class: 'btn pequeno', onclick: () => { inicio = inicioSemana(hojeLocal()); carregar(); } }, 'Esta semana'),
      el('button', { class: 'btn-icone', 'aria-label': 'Próxima semana', onclick: () => { inicio = somarDias(inicio, 7); carregar(); } }, icone('direita')),
      periodo),
    totais, el('div', { style: { height: '12px' } }), corpo);

  async function carregar() {
    const d = await api.get(`/agenda/profissional/${pid}?inicio=${inicio}`);
    const hoje = hojeLocal();
    periodo.textContent = `${dataCurta(d.dias[0].data)} a ${dataCurta(d.dias[6].data)}`;
    const ativos = d.agendamentos.filter((a) => !['cancelado', 'faltou'].includes(a.status));
    const concluidos = ativos.filter((a) => a.status === 'concluido');
    limpar(totais,
      el('span', { class: 'etiqueta', style: { borderColor: d.profissional.cor } }, el('span', { class: 'ponto', style: { background: d.profissional.cor } }), d.profissional.nome),
      el('span', { class: 'etiqueta' }, `${ativos.length} agendamento(s)`),
      el('span', { class: 'etiqueta ok' }, `${concluidos.length} concluído(s)`),
      el('span', { class: 'etiqueta verde' }, `Faturado ${dinheiro(concluidos.reduce((t, a) => t + a.total_centavos, 0))}`),
      el('span', { class: 'etiqueta' }, `Horas agendadas ${Math.round(ativos.reduce((t, a) => t + a.fim_min - a.inicio_min, 0) / 6) / 10} h`));
    limpar(corpo, el('div', { class: 'semana' }, d.dias.map((dia) => {
      const doDia = d.agendamentos.filter((a) => a.data === dia.data);
      const bloq = d.bloqueios.filter((b) => b.data === dia.data);
      return el('div', { class: `dia cartao vidro${dia.data === hoje ? ' hoje' : ''}` },
        el('h4', {}, el('span', {}, dataCurta(dia.data)), el('span', { class: 'sutil pequeno' }, dia.expediente ? `${hhmm(dia.expediente.inicio)}–${hhmm(dia.expediente.fim)}` : 'folga')),
        bloq.map((b) => el('div', { class: 'etiqueta erro' }, icone('bloqueio'), b.inicio_min === 0 && b.fim_min === 1440 ? 'Dia bloqueado' : `${hhmm(b.inicio_min)}–${hhmm(b.fim_min)}`, b.motivo ? ` ${b.motivo}` : '')),
        doDia.length ? doDia.map((a) => el('div', { class: `slot ${a.status}`, style: { '--cor': d.profissional.cor }, onclick: async () => { if (await abrirAgendamento(a.id)) carregar(); } },
          el('b', { class: 'num' }, `${hhmm(a.inicio_min)} ${a.cliente_nome}`), el('span', { class: 'mudo' }, a.servicos ?? '')))
          : el('span', { class: 'sutil pequeno' }, dia.expediente ? 'Livre' : ''),
        equipe && dia.expediente && dia.data >= hoje ? el('button', { class: 'btn pequeno', style: { marginTop: 'auto' }, onclick: async () => { if (await novoAgendamento({ profissional_id: pid, data: dia.data })) carregar(); } }, icone('mais'), 'Agendar') : null);
    })));
  }
  await carregar();
  return repetir(async () => { if (!document.querySelector('.modal-fundo')) await carregar(); }, 60_000);
}
