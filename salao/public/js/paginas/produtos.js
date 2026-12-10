import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dinheiro, paraCentavos, reais, vazio, perguntar } from '../ui.js';
import { limparCache } from './atendimento.js';

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const corpo = el('div', { class: 'cartao vidro' });
  raiz.append(cabecalho('Produtos', 'Produtos para venda no atendimento, com estoque e comissão.',
    admin ? el('button', { class: 'btn primario', onclick: async () => { if (await editar()) carregar(); } }, icone('mais'), 'Novo produto') : null), corpo);

  async function carregar() {
    const lista = await api.get('/produtos?todos=1');
    limpar(corpo, lista.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Produto', 'Preço', 'Custo', 'Margem', 'Estoque', 'Comissão', ''].map((t, i) => el('th', { class: i && i < 6 ? 'direita' : '' }, t)))),
      el('tbody', {}, lista.map((p) => el('tr', { style: { opacity: p.ativo ? 1 : 0.5 } },
        el('td', {}, el('b', {}, p.nome), p.marca ? el('div', { class: 'mudo pequeno' }, p.marca) : null),
        el('td', { class: 'direita num' }, dinheiro(p.preco_centavos)), el('td', { class: 'direita num mudo' }, dinheiro(p.custo_centavos)),
        el('td', { class: 'direita num' }, p.preco_centavos ? `${Math.round(((p.preco_centavos - p.custo_centavos) / p.preco_centavos) * 100)}%` : '—'),
        el('td', { class: 'direita' }, el('span', { class: `etiqueta ${p.estoque <= 0 ? 'erro' : p.estoque <= p.estoque_minimo ? 'aviso' : 'ok'}` }, `${p.estoque} un.`)),
        el('td', { class: 'direita num' }, `${p.comissao_pct}%`),
        el('td', { class: 'direita' }, el('div', { class: 'linha', style: { justifyContent: 'flex-end', gap: '6px' } },
          el('button', { class: 'btn pequeno', onclick: async () => {
            const q = await perguntar(`Estoque — ${p.nome}`, 'Quantidade (positivo = entrada, negativo = saída)');
            if (q) acao(null, async () => { await api.post(`/produtos/${p.id}/estoque`, { ajuste: Number(q) }); toast('Estoque atualizado.'); carregar(); });
          } }, 'Estoque'),
          admin ? el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editar(p)) carregar(); } }, icone('editar')) : null))))))) : vazio('Nenhum produto cadastrado.', 'produto'));
  }

  function editar(p = null) {
    return modal(p ? 'Editar produto' : 'Novo produto', (fechar) => {
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = { nome: f.nome, marca: f.marca, preco_centavos: paraCentavos(f.preco), custo_centavos: paraCentavos(f.custo) || 0, estoque: Number(f.estoque) || 0,
            estoque_minimo: Number(f.estoque_minimo) || 0, comissao_pct: Number(String(f.comissao_pct).replace(',', '.')) || 0, ativo: form.ativo.checked };
          if (p) await api.put(`/produtos/${p.id}`, corpo); else await api.post('/produtos', corpo);
          limparCache();
          toast('Produto salvo.');
          fechar(true);
        });
      } },
      el('div', { class: 'duas' }, campo('Nome', el('input', { name: 'nome', required: true, maxlength: 80, value: p?.nome ?? '' })), campo('Marca', el('input', { name: 'marca', maxlength: 60, value: p?.marca ?? '' }))),
      el('div', { class: 'tres' }, campo('Preço (R$)', el('input', { name: 'preco', inputmode: 'decimal', required: true, value: p ? reais(p.preco_centavos) : '' })),
        campo('Custo (R$)', el('input', { name: 'custo', inputmode: 'decimal', value: p ? reais(p.custo_centavos) : '' })),
        campo('Comissão (%)', el('input', { name: 'comissao_pct', inputmode: 'decimal', value: p?.comissao_pct ?? 10 }))),
      el('div', { class: 'duas' }, p ? null : campo('Estoque inicial', el('input', { name: 'estoque', type: 'number', value: 0 })),
        campo('Estoque mínimo', el('input', { name: 'estoque_minimo', type: 'number', min: 0, value: p?.estoque_minimo ?? 0 }))),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: p ? Boolean(p.ativo) : true }), 'Ativo'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }
  await carregar();
  return null;
}
