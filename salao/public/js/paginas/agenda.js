/** Agenda geral do dia: uma coluna por profissional, com linha do "agora", bloqueios e intervalos. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, dinheiro, hhmm, dataLonga, somarDias, hojeLocal, etiqueta, repetir, vazio, modal, campo, selecao, acao, toast, confirmar } from '../ui.js';
import { novoAgendamento, abrirAgendamento, encaixe } from './atendimento.js';

const PX = 1.7; // pixels por minuto
const PASSO = 30;

export async function render(raiz, ctx) {
  const equipe = ['admin', 'recepcao'].includes(ctx.usuario.perfil);
  let data = ctx.params.get('data') || hojeLocal();
  let modo = (() => { try { return localStorage.getItem('salao.agenda.modo') || (innerWidth < 700 ? 'lista' : 'grade'); } catch { return 'grade'; } })();
  let dados = null;
  const corpo = el('div');
  const titulo = el('span', { class: 'data' });
  const resumo = el('div', { class: 'agenda-resumo' });
  const seletor = el('input', { type: 'date', value: data, style: { width: '150px' }, onchange: (e) => { if (e.target.value) { data = e.target.value; carregar(); } } });
  const abasModo = el('div', { class: 'abas' });

  const ir = (n) => { data = n === 0 ? hojeLocal() : somarDias(data, n); seletor.value = data; carregar(); };
  const desenharAbas = () => limpar(abasModo, [['grade', 'Grade'], ['lista', 'Lista']].map(([k, t]) => el('button', { class: modo === k ? 'ativo' : '', onclick: () => {
    modo = k; try { localStorage.setItem('salao.agenda.modo', k); } catch { /* */ } desenharAbas(); desenhar();
  } }, t)));
  desenharAbas();

  raiz.append(
    cabecalho('Agenda do dia', 'Todos os profissionais lado a lado. Clique num horário vago para agendar.',
      equipe ? el('button', { class: 'btn', onclick: async () => { if (await bloquear(dados)) carregar(); } }, icone('bloqueio'), 'Bloquear horário') : null,
      equipe ? el('button', { class: 'btn', onclick: async () => { if (await encaixe()) carregar(); } }, icone('play'), 'Encaixe') : null,
      equipe ? el('button', { class: 'btn primario', onclick: async () => { if (await novoAgendamento({ data })) carregar(); } }, icone('mais'), 'Agendar') : null),
    el('div', { class: 'agenda-topo' },
      el('button', { class: 'btn-icone', 'aria-label': 'Dia anterior', onclick: () => ir(-1) }, icone('esquerda')),
      el('button', { class: 'btn pequeno', onclick: () => ir(0) }, 'Hoje'),
      el('button', { class: 'btn-icone', 'aria-label': 'Próximo dia', onclick: () => ir(1) }, icone('direita')),
      seletor, titulo, el('span', { class: 'espaco' }), abasModo),
    resumo, el('div', { style: { height: '12px' } }), corpo);

  async function carregar() {
    dados = await api.get(`/agenda/dia?data=${data}`);
    history.replaceState(null, '', `#/agenda?data=${data}`);
    desenhar();
  }

  function desenhar() {
    if (!dados) return;
    titulo.textContent = dataLonga(data);
    const r = dados.resumo;
    limpar(resumo,
      el('span', { class: 'etiqueta' }, icone('calendario'), `${r.total} agendamento(s)`),
      el('span', { class: 'etiqueta roxo' }, `${r.em_atendimento} em atendimento`),
      el('span', { class: 'etiqueta ok' }, `${r.concluidos} concluído(s)`),
      equipe ? el('span', { class: 'etiqueta' }, `Previsto ${dinheiro(r.previsto_centavos)}`) : null,
      equipe ? el('span', { class: 'etiqueta verde' }, `Faturado ${dinheiro(r.faturado_centavos)}`) : null);
    if (!dados.profissionais.length) { limpar(corpo, el('div', { class: 'cartao vidro' }, vazio('Nenhum profissional ativo. Cadastre a equipe em Profissionais.', 'usuarios'))); return; }
    if (modo === 'lista') return desenharLista();
    desenharGrade();
  }

  function desenharLista() {
    const lista = dados.agendamentos;
    const cores = Object.fromEntries(dados.profissionais.map((p) => [p.id, p.cor]));
    limpar(corpo, el('div', { class: 'cartao vidro' }, lista.length ? el('div', { class: 'ag-lista' }, lista.map((a) => el('div', {
      class: 'ag-item', style: { '--cor': cores[a.profissional_id] ?? a.profissional_cor }, onclick: async () => { if (await abrirAgendamento(a.id)) carregar(); },
    }, el('div', { class: 'h' }, hhmm(a.inicio_min), el('small', {}, hhmm(a.fim_min))),
    el('div', { class: 'quem' }, el('b', {}, a.cliente_nome, a.origem === 'whatsapp' ? ' 💬' : ''), el('span', {}, `${a.servicos ?? ''} · ${a.profissional_nome}`)),
    el('div', { class: 'pilha', style: { alignItems: 'flex-end', gap: '4px' } }, etiqueta(a.status), equipe ? el('span', { class: 'mudo pequeno num' }, dinheiro(a.total_centavos)) : null))))
      : vazio('Nenhum agendamento neste dia.')));
  }

  function desenharGrade() {
    const exps = dados.profissionais.map((p) => p.expediente).filter(Boolean);
    const ags = dados.agendamentos;
    let ini = Math.min(...exps.map((e) => e.inicio), ...ags.map((a) => a.inicio_min), 8 * 60);
    let fim = Math.max(...exps.map((e) => e.fim), ...ags.map((a) => a.fim_min), 19 * 60);
    ini = Math.floor(ini / 60) * 60;
    fim = Math.ceil(fim / 60) * 60;
    const altura = (fim - ini) * PX;
    const y = (m) => (m - ini) * PX;
    const n = dados.profissionais.length;
    const grade = el('div', { class: 'agenda-grade', style: { gridTemplateColumns: `64px repeat(${n}, minmax(${n > 4 ? 170 : 200}px, 1fr))` } });
    grade.append(el('div', { class: 'agenda-cab canto' }));
    for (const p of dados.profissionais) {
      const qtd = ags.filter((a) => a.profissional_id === p.id && !['cancelado', 'faltou'].includes(a.status)).length;
      grade.append(el('div', { class: 'agenda-cab' }, el('span', { class: 'avatar', style: { background: p.cor, width: '32px', height: '32px', fontSize: '12px' } }, p.nome.split(' ').map((x) => x[0]).slice(0, 2).join('')),
        el('div', { style: { minWidth: 0 } }, el('b', {}, p.nome), el('small', {}, p.expediente ? `${hhmm(p.expediente.inicio)}–${hhmm(p.expediente.fim)} · ${qtd} atend.` : 'Folga'))));
    }
    const horas = el('div', { class: 'agenda-horas', style: { height: `${altura}px` } });
    for (let m = ini; m <= fim; m += 60) horas.append(el('span', { style: { top: `${y(m)}px` } }, hhmm(m)));
    grade.append(horas);
    const ehHoje = data === dados.agora.data;
    for (const p of dados.profissionais) {
      const col = el('div', { class: 'agenda-col', style: { height: `${altura}px` }, dataset: { prof: p.id } });
      for (let m = ini; m < fim; m += PASSO) col.append(el('div', { class: `linha-h${m % 60 ? ' meia' : ''}`, style: { top: `${y(m)}px` } }));
      const e = p.expediente;
      if (!e) col.append(el('div', { class: 'fora', style: { top: 0, height: `${altura}px` } }));
      else {
        if (e.inicio > ini) col.append(el('div', { class: 'fora', style: { top: 0, height: `${y(e.inicio)}px` } }));
        if (e.fim < fim) col.append(el('div', { class: 'fora', style: { top: `${y(e.fim)}px`, height: `${y(fim) - y(e.fim)}px` } }));
        if (e.pausa) col.append(el('div', { class: 'pausa', style: { top: `${y(e.pausa[0])}px`, height: `${(e.pausa[1] - e.pausa[0]) * PX}px` } }, 'Intervalo'));
      }
      for (const b of dados.bloqueios.filter((x) => x.profissional_id === null || x.profissional_id === p.id)) {
        const bi = Math.max(b.inicio_min, ini);
        const bf = Math.min(b.fim_min, fim);
        if (bf <= bi) continue;
        col.append(el('div', { class: 'bloq', style: { top: `${y(bi)}px`, height: `${(bf - bi) * PX}px` }, title: 'Clique para remover o bloqueio',
          onclick: async (ev) => {
            ev.stopPropagation();
            if (!equipe) return;
            if (await confirmar('Remover bloqueio', `Liberar ${hhmm(b.inicio_min)}–${hhmm(Math.min(b.fim_min, 1439))}${b.motivo ? ` (${b.motivo})` : ''}?`, 'Remover')) {
              acao(null, async () => { await api.del(`/bloqueios/${b.id}`); toast('Bloqueio removido.'); carregar(); });
            }
          } }, icone('bloqueio'), b.motivo || 'Bloqueado'));
      }
      // Agendamentos sobrepostos (encaixes) dividem a largura da coluna.
      const doProf = ags.filter((a) => a.profissional_id === p.id).sort((a, b) => a.inicio_min - b.inicio_min || (a.status === 'cancelado') - (b.status === 'cancelado'));
      const pistas = [];
      for (const a of doProf) {
        let k = pistas.findIndex((fimPista) => fimPista <= a.inicio_min);
        if (k < 0) { k = pistas.length; pistas.push(0); }
        pistas[k] = a.fim_min;
        a._pista = k;
      }
      for (const a of doProf) {
        const sobre = doProf.filter((o) => o.inicio_min < a.fim_min && a.inicio_min < o.fim_min);
        const total = Math.max(...sobre.map((o) => o._pista)) + 1;
        const h = Math.max((a.fim_min - a.inicio_min) * PX - 3, 22);
        col.append(el('div', {
          class: `ag-bloco ${a.status}`, style: { '--cor': p.cor, top: `${y(a.inicio_min) + 1}px`, height: `${h}px`,
            left: `calc(${(a._pista / total) * 100}% + 4px)`, right: 'auto', width: `calc(${100 / total}% - 8px)` },
          title: `${a.cliente_nome} · ${a.servicos ?? ''}`,
          onclick: async (ev) => { ev.stopPropagation(); if (await abrirAgendamento(a.id)) carregar(); },
        },
        el('span', { class: 'hora' }, `${hhmm(a.inicio_min)}–${hhmm(a.fim_min)}`, a.origem === 'whatsapp' ? el('span', { class: 'wpp', title: 'Agendado pelo WhatsApp' }, icone('whatsapp')) : null),
        h > 34 ? el('b', {}, a.cliente_nome) : null,
        h > 52 ? el('span', { class: 'serv' }, a.servicos ?? '') : null));
      }
      if (ehHoje && dados.agora.minutos >= ini && dados.agora.minutos <= fim) col.append(el('div', { class: 'agora-linha', style: { top: `${y(dados.agora.minutos)}px` } }));
      if (equipe) {
        col.addEventListener('click', async (ev) => {
          if (ev.target !== col && !ev.target.classList.contains('linha-h') && !ev.target.classList.contains('fora')) return;
          const rect = col.getBoundingClientRect();
          const m = Math.floor(((ev.clientY - rect.top) / PX + ini) / 15) * 15;
          if (await novoAgendamento({ data, profissional_id: p.id, inicio_min: m })) carregar();
        });
      }
      grade.append(col);
    }
    const rolagem = el('div', { class: 'agenda-rolagem' }, grade);
    limpar(corpo, el('div', { class: 'cartao vidro agenda-caixa' }, rolagem,
      el('div', { class: 'agenda-legenda' },
        ['agendado', 'confirmado', 'em_atendimento', 'concluido', 'faltou', 'cancelado'].map((s) => el('span', {}, etiqueta(s))),
        el('span', {}, el('span', { class: 'wpp', style: { color: '#25d366', display: 'inline-flex' } }, icone('whatsapp')), 'pelo WhatsApp'))));
    // Começa perto de agora (ou do primeiro horário).
    requestAnimationFrame(() => { rolagem.scrollTop = Math.max(0, y(ehHoje ? dados.agora.minutos : (ags[0]?.inicio_min ?? ini)) - 120); });
  }

  await carregar();
  return repetir(async () => { if (!document.querySelector('.modal-fundo')) await carregar(); }, 30_000);
}

/** Bloqueio de horário, dia inteiro ou período (folga, férias, feriado). */
async function bloquear(dados) {
  const profs = dados?.profissionais ?? [];
  return modal('Bloquear agenda', (fechar) => {
    const inteiro = el('input', { type: 'checkbox', name: 'dia_inteiro' });
    const horas = el('div', { class: 'duas' }, campo('Das', el('input', { type: 'time', name: 'inicio', value: '12:00' })), campo('Até', el('input', { type: 'time', name: 'fim', value: '13:00' })));
    inteiro.addEventListener('change', () => { horas.hidden = inteiro.checked; });
    const ok = el('button', { class: 'btn primario' }, 'Bloquear');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const f = Object.fromEntries(new FormData(form));
        const r = await api.post('/bloqueios', { ...f, dia_inteiro: inteiro.checked, profissional_id: f.profissional_id || null });
        toast(`${r.criados} dia(s) bloqueado(s).`);
        fechar(true);
      });
    } },
    campo('Profissional', selecao('profissional_id', [['', 'Salão inteiro (todos)'], ...profs.map((p) => [p.id, p.nome])], '')),
    el('div', { class: 'duas' }, campo('De', el('input', { type: 'date', name: 'de', value: dados?.data ?? hojeLocal(), required: true })), campo('Até', el('input', { type: 'date', name: 'ate', value: dados?.data ?? hojeLocal() }))),
    el('label', { class: 'check' }, inteiro, 'Dia inteiro (folga, férias, feriado)'), horas,
    campo('Motivo', el('input', { name: 'motivo', maxlength: 120, placeholder: 'Ex.: Almoço, curso, médico' })),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  });
}
