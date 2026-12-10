/** Planos e serviços adicionais vendidos aos salões (valores usados no cadastro do salão). */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, vazio, dinheiro, reais, paraCentavos, selecao } from '../ui.js';

let papel = 'master';
const podeEditar = () => papel !== 'administrador';

export async function render(raiz, contexto) {
  papel = contexto?.usuario?.papel ?? 'master';
  raiz.append(cabecalho('Planos e serviços', 'Mensalidade do sistema e serviços adicionais. O cadastro do salão soma tudo automaticamente.'), el('div', { class: 'planos-corpo' }));
  await planos(raiz);
  return null;
}

async function planos(raiz) {
  const l = await api.get('/master/planos');
  const bloco = (tipo, titulo, ajuda) => el('div', { class: 'cartao vidro' },
    el('div', { class: 'titulo' }, el('div', {}, el('h3', {}, titulo), el('div', { class: 'mudo pequeno' }, ajuda)),
      podeEditar() && el('button', { class: 'btn primario pequeno', onclick: async () => { if (await editarPlano({ tipo })) planos(raiz); } }, icone('mais'), tipo === 'plano' ? 'Novo plano' : 'Novo serviço')),
    l.some((p) => p.tipo === tipo) ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, l.filter((p) => p.tipo === tipo).map((p) => el('tr', { style: { opacity: p.ativo ? 1 : 0.5 } },
      el('td', {}, el('b', {}, p.nome), el('span', { class: 'num', style: { marginLeft: '8px', color: 'var(--menta-escuro, inherit)' } }, el('b', {}, dinheiro(p.valor_centavos)), '/mês'),
        p.descricao ? el('div', { class: 'mudo pequeno' }, p.descricao) : null,
        el('div', { class: 'mudo pequeno' }, p.ativo ? `${p.saloes} ${p.saloes === 1 ? 'salão usa' : 'salões usam'}` : 'Desativado')),
      el('td', { class: 'direita' }, podeEditar() ? el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editarPlano(p)) planos(raiz); } }, icone('editar')) : null)))))) : vazio('Nada cadastrado ainda.'));
  limpar(raiz.querySelector('.planos-corpo'), el('div', { class: 'pilha' },
    bloco('plano', 'Planos (mensalidade do sistema)', 'Escolhido no cadastro do salão.'),
    bloco('adicional', 'Serviços adicionais', 'Somados à mensalidade do salão que contratar (site, redes sociais…).'),
    el('p', { class: 'mudo pequeno' }, 'Mudar um valor aqui vale para os próximos cadastros; a mensalidade de quem já é cliente só muda se você editar o salão.')));
}

function editarPlano(p) {
  return modal(p.id ? 'Editar' : p.tipo === 'plano' ? 'Novo plano' : 'Novo serviço adicional', (fechar) => {
    const ok = el('button', { class: 'btn primario' }, 'Salvar');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const f = Object.fromEntries(new FormData(form));
        const dados = { ...f, valor_centavos: paraCentavos(f.valor) || 0, ativo: form.ativo.checked, ordem: Number(f.ordem) || 0 };
        if (p.id) await api.put(`/master/planos/${p.id}`, dados); else await api.post('/master/planos', dados);
        toast('Salvo.');
        fechar(true);
      });
    } },
    el('div', { class: 'duas' },
      campo('Tipo', selecao('tipo', [['plano', 'Plano'], ['adicional', 'Serviço adicional']], p.tipo)),
      campo('Valor mensal (R$)', el('input', { name: 'valor', inputmode: 'decimal', required: true, value: p.valor_centavos != null ? reais(p.valor_centavos) : '' }))),
    campo('Nome', el('input', { name: 'nome', required: true, maxlength: 60, value: p.nome ?? '' })),
    campo('Descrição (opcional)', el('input', { name: 'descricao', maxlength: 200, value: p.descricao ?? '' })),
    campo('Ordem na lista', el('input', { name: 'ordem', type: 'number', min: 0, value: p.ordem ?? 0 })),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: p.ativo === undefined ? true : Boolean(p.ativo) }), 'Disponível para novos cadastros'),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  });
}

