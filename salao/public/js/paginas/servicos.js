import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dinheiro, paraCentavos, reais, vazio } from '../ui.js';
import { limparCache } from './atendimento.js';

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const corpo = el('div', { class: 'cartao vidro' });
  raiz.append(cabecalho('Serviços', 'Tabela de serviços com duração, preço e quem faz cada um.',
    admin ? el('button', { class: 'btn primario', onclick: async () => { if (await editar()) carregar(); } }, icone('mais'), 'Novo serviço') : null), corpo);
  let profs = [];

  async function carregar() {
    const servicos = await api.get('/servicos?todos=1');
    profs = await api.get('/profissionais');
    const nomes = Object.fromEntries(profs.map((p) => [p.id, p]));
    let cat = null;
    const linhas = [];
    for (const s of servicos) {
      if (s.categoria !== cat) { cat = s.categoria; linhas.push(el('tr', {}, el('td', { colspan: 6, style: { paddingTop: '18px' } }, el('b', { style: { color: 'var(--primaria)' } }, cat)))); }
      linhas.push(el('tr', { class: admin ? 'clicavel' : '', style: { opacity: s.ativo ? 1 : 0.5 }, onclick: async () => { if (admin && await editar(s)) carregar(); } },
        el('td', {}, el('b', {}, s.nome), s.descricao ? el('div', { class: 'mudo pequeno' }, s.descricao) : null),
        el('td', { class: 'num' }, `${s.duracao_min} min`), el('td', { class: 'direita num' }, dinheiro(s.preco_centavos)),
        el('td', { class: 'direita num mudo' }, s.comissao_pct != null ? `${s.comissao_pct}%` : 'do profissional'),
        el('td', {}, el('div', { class: 'linha', style: { gap: '4px' } }, s.profissionais.map((id) => nomes[id] ? el('span', { class: 'ponto', title: nomes[id].nome, style: { background: nomes[id].cor, width: '12px', height: '12px' } }) : null))),
        el('td', {}, s.agenda_online ? el('span', { class: 'etiqueta ok' }, 'WhatsApp') : el('span', { class: 'etiqueta' }, 'Só balcão'), s.ativo ? null : el('span', { class: 'etiqueta erro' }, 'Inativo'))));
    }
    limpar(corpo, servicos.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Serviço', 'Duração', 'Preço', 'Comissão', 'Quem faz', ''].map((t, i) => el('th', { class: i === 2 || i === 3 ? 'direita' : '' }, t)))),
      el('tbody', {}, linhas))) : vazio('Nenhum serviço cadastrado.', 'tesoura'));
  }

  function editar(s = null) {
    return modal(s ? 'Editar serviço' : 'Novo serviço', (fechar) => {
      const sel = new Set(s?.profissionais ?? []);
      const chips = el('div', { class: 'chips' });
      const desenhar = () => limpar(chips, profs.map((p) => el('button', { type: 'button', class: `chip${sel.has(p.id) ? ' ativo' : ''}`, onclick: () => { if (sel.has(p.id)) sel.delete(p.id); else sel.add(p.id); desenhar(); } }, p.nome)));
      desenhar();
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = { nome: f.nome, categoria: f.categoria, descricao: f.descricao, duracao_min: Number(f.duracao_min), preco_centavos: paraCentavos(f.preco),
            comissao_pct: f.comissao_pct === '' ? null : Number(f.comissao_pct.replace(',', '.')), agenda_online: form.agenda_online.checked, ativo: form.ativo.checked, profissionais: [...sel] };
          if (Number.isNaN(corpo.preco_centavos)) throw new Error('Preço inválido.');
          if (s) await api.put(`/servicos/${s.id}`, corpo); else await api.post('/servicos', corpo);
          limparCache();
          toast('Serviço salvo.');
          fechar(true);
        });
      } },
      el('div', { class: 'duas' }, campo('Nome', el('input', { name: 'nome', required: true, maxlength: 80, value: s?.nome ?? '' })),
        campo('Categoria', el('input', { name: 'categoria', maxlength: 40, list: 'categorias', value: s?.categoria ?? '', placeholder: 'Cabelo, Barbearia, Unhas…' }))),
      el('div', { class: 'tres' }, campo('Duração (min)', el('input', { name: 'duracao_min', type: 'number', min: 5, max: 600, step: 5, required: true, value: s?.duracao_min ?? 30 })),
        campo('Preço (R$)', el('input', { name: 'preco', inputmode: 'decimal', required: true, value: s ? reais(s.preco_centavos) : '' })),
        campo('Comissão (%)', el('input', { name: 'comissao_pct', inputmode: 'decimal', value: s?.comissao_pct ?? '', placeholder: 'do profissional' }))),
      campo('Descrição', el('input', { name: 'descricao', maxlength: 300, value: s?.descricao ?? '' })),
      el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Profissionais que fazem'), chips),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'agenda_online', checked: s ? Boolean(s.agenda_online) : true }), 'Disponível para agendar pelo WhatsApp'),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: s ? Boolean(s.ativo) : true }), 'Ativo'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }
  await carregar();
  return null;
}
