import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, hhmm, paraMin, SEMANA, iniciais, vazio, telefone } from '../ui.js';
import { limparCache } from './atendimento.js';

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const corpo = el('div', { class: 'grade g3' });
  raiz.append(cabecalho('Profissionais', 'Equipe, expediente semanal, intervalo, serviços que cada um faz e comissão.',
    admin ? el('button', { class: 'btn primario', onclick: async () => { if (await editar()) carregar(); } }, icone('mais'), 'Novo profissional') : null), corpo);

  async function carregar() {
    const [profs, servicos] = await Promise.all([api.get('/profissionais?todos=1'), api.get('/servicos')]);
    const nomes = Object.fromEntries(servicos.map((s) => [s.id, s.nome]));
    limpar(corpo, profs.length ? profs.map((p) => el('div', { class: 'cartao vidro reflexo', style: { opacity: p.ativo ? 1 : 0.55 } },
      el('div', { class: 'linha', style: { marginBottom: '12px' } },
        el('span', { class: 'avatar', style: { background: p.cor, width: '46px', height: '46px', fontSize: '16px' } }, iniciais(p.nome)),
        el('div', { class: 'espaco' }, el('h3', {}, p.nome), el('span', { class: 'mudo pequeno' }, p.especialidade || '—', p.telefone ? ` · ${telefone(p.telefone)}` : '')),
        admin ? el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editar(p, servicos)) carregar(); } }, icone('editar')) : null),
      el('div', { class: 'chips', style: { marginBottom: '10px' } },
        el('span', { class: 'etiqueta roxo' }, `Comissão ${p.comissao_pct}%`),
        p.agenda_online ? el('span', { class: 'etiqueta ok' }, icone('whatsapp'), 'Agenda no WhatsApp') : el('span', { class: 'etiqueta' }, 'Fora do WhatsApp'),
        p.ativo ? null : el('span', { class: 'etiqueta erro' }, 'Inativo')),
      el('div', { class: 'mudo pequeno', style: { marginBottom: '8px' } }, p.servicos.map((id) => nomes[id]).filter(Boolean).join(' · ') || 'Nenhum serviço vinculado'),
      el('div', { class: 'pequeno' }, [1, 2, 3, 4, 5, 6, 0].map((d) => {
        const e = p.expedientes.find((x) => x.dia_semana === d);
        return el('div', { class: 'linha entre', style: { padding: '2px 0' } }, el('span', { class: 'mudo' }, SEMANA[d].split('-')[0]),
          el('span', { class: 'num' }, e ? `${hhmm(e.inicio_min)}–${hhmm(e.fim_min)}${e.pausa_inicio_min != null ? ` (pausa ${hhmm(e.pausa_inicio_min)}–${hhmm(e.pausa_fim_min)})` : ''}` : el('span', { class: 'sutil' }, 'folga')));
      })))) : el('div', { class: 'cartao vidro' }, vazio('Nenhum profissional cadastrado.', 'usuarios')));
  }

  async function editar(p = null, servicos = null) {
    servicos ??= await api.get('/servicos');
    const r = await modal(p ? `Editar ${p.nome}` : 'Novo profissional', (fechar) => {
      const sel = new Set(p?.servicos ?? []);
      const chips = el('div', { class: 'chips' });
      const desenharChips = () => limpar(chips, servicos.map((s) => el('button', { type: 'button', class: `chip${sel.has(s.id) ? ' ativo' : ''}`, onclick: () => { if (sel.has(s.id)) sel.delete(s.id); else sel.add(s.id); desenharChips(); } }, s.nome)));
      desenharChips();
      const linhas = [1, 2, 3, 4, 5, 6, 0].map((d) => {
        const e = p ? p.expedientes.find((x) => x.dia_semana === d) : (d >= 1 && d <= 6 ? { inicio_min: 540, fim_min: 1080, pausa_inicio_min: 720, pausa_fim_min: 780 } : null);
        const ativo = el('input', { type: 'checkbox', checked: Boolean(e) });
        const t = (m) => el('input', { type: 'time', value: m != null ? hhmm(m) : '', style: { height: '34px' } });
        const ini = t(e?.inicio_min ?? 540); const fim = t(e?.fim_min ?? 1080); const pi = t(e?.pausa_inicio_min); const pf = t(e?.pausa_fim_min);
        return { d, ativo, ini, fim, pi, pf, linha: el('tr', {}, el('td', {}, el('label', { class: 'check' }, ativo, SEMANA[d].split('-')[0])), el('td', {}, ini), el('td', {}, fim), el('td', {}, pi), el('td', {}, pf)) };
      });
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (ev) => {
        ev.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = {
            nome: f.nome, especialidade: f.especialidade, telefone: f.telefone, cor: f.cor, comissao_pct: Number(String(f.comissao_pct).replace(',', '.')),
            agenda_online: form.agenda_online.checked, ativo: form.ativo.checked, ordem: Number(f.ordem) || 0, servicos: [...sel],
            expedientes: linhas.filter((l) => l.ativo.checked).map((l) => ({ dia_semana: l.d, inicio_min: paraMin(l.ini.value), fim_min: paraMin(l.fim.value),
              pausa_inicio_min: l.pi.value && l.pf.value ? paraMin(l.pi.value) : null, pausa_fim_min: l.pi.value && l.pf.value ? paraMin(l.pf.value) : null })),
          };
          if (p) await api.put(`/profissionais/${p.id}`, corpo); else await api.post('/profissionais', corpo);
          limparCache();
          toast('Profissional salvo.');
          fechar(true);
        });
      } },
      el('div', { class: 'duas' }, campo('Nome', el('input', { name: 'nome', required: true, maxlength: 80, value: p?.nome ?? '' })),
        campo('Especialidade', el('input', { name: 'especialidade', maxlength: 80, placeholder: 'Barbeiro, Cabeleireira…', value: p?.especialidade ?? '' }))),
      el('div', { class: 'tres' }, campo('Comissão (%)', el('input', { name: 'comissao_pct', inputmode: 'decimal', value: p?.comissao_pct ?? 40 })),
        campo('Cor na agenda', el('input', { name: 'cor', type: 'color', value: p?.cor ?? '#a78bfa' })),
        campo('Ordem', el('input', { name: 'ordem', type: 'number', min: 0, value: p?.ordem ?? 0 }))),
      campo('WhatsApp do profissional', el('input', { name: 'telefone', inputmode: 'tel', value: p?.telefone ? telefone(p.telefone) : '' })),
      el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Serviços que faz'), chips),
      el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Expediente'), el('div', { class: 'tabela-rolagem' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Dia', 'Início', 'Fim', 'Pausa de', 'Pausa até'].map((x) => el('th', {}, x)))), el('tbody', {}, linhas.map((l) => l.linha))))),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'agenda_online', checked: p ? Boolean(p.agenda_online) : true }), 'Aparece no agendamento pelo WhatsApp'),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: p ? Boolean(p.ativo) : true }), 'Ativo'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    }, { largura: 'largo' });
    return r;
  }

  await carregar();
  return null;
}
