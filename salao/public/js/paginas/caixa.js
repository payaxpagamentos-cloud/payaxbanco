import { api } from '../api.js';
import { cabecalho, contexto } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, hhmm, hojeLocal, somarDias, dataLonga, horaIso, FORMAS, paraCentavos, vazio, confirmar, etiqueta } from '../ui.js';
import { abrirAgendamento } from './atendimento.js';

export async function render(raiz) {
  let data = hojeLocal();
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  const sel = el('input', { type: 'date', value: data, style: { width: '160px' }, onchange: (e) => { data = e.target.value; carregar(); } });
  raiz.append(cabecalho('Caixa', 'Entradas das baixas, despesas, sangrias e o fechamento por forma de pagamento.',
    el('button', { class: 'btn', onclick: () => window.print() }, 'Imprimir'),
    el('button', { class: 'btn primario', onclick: async () => { if (await lancar(data)) carregar(); } }, icone('mais'), 'Lançamento')),
  el('div', { class: 'agenda-topo' },
    el('button', { class: 'btn-icone', 'aria-label': 'Dia anterior', onclick: () => { data = somarDias(data, -1); sel.value = data; carregar(); } }, icone('esquerda')),
    el('button', { class: 'btn pequeno', onclick: () => { data = hojeLocal(); sel.value = data; carregar(); } }, 'Hoje'),
    el('button', { class: 'btn-icone', 'aria-label': 'Próximo dia', onclick: () => { data = somarDias(data, 1); sel.value = data; carregar(); } }, icone('direita')), sel), corpo);

  async function carregar() {
    const c = await api.get(`/caixa?data=${data}`);
    const admin = contexto().usuario.perfil === 'admin';
    limpar(corpo,
      el('div', { class: 'grade g4' },
        el('div', { class: 'cartao vidro kpi destaque reflexo' }, el('div', { class: 'rotulo' }, 'Saldo do dia'), el('div', { class: 'valor' }, dinheiro(c.saldo)), el('div', { class: 'det' }, dataLonga(data))),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, icone('dinheiro'), 'Entradas'), el('div', { class: 'valor', style: { color: 'var(--verde)' } }, dinheiro(c.entradas))),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, icone('caixa'), 'Saídas'), el('div', { class: 'valor', style: { color: 'var(--vermelho)' } }, dinheiro(c.saidas))),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, icone('dinheiro'), 'Dinheiro em caixa'),
          el('div', { class: 'valor' }, dinheiro(c.por_forma.dinheiro.entradas - c.por_forma.dinheiro.saidas)), el('div', { class: 'det' }, 'Entradas − saídas em espécie'))),
      el('div', { class: 'grade g-painel' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Movimentos')),
          c.movimentos.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
            el('thead', {}, el('tr', {}, ['Hora', 'Descrição', 'Forma', 'Valor', ''].map((t, i) => el('th', { class: i === 3 ? 'direita' : '' }, t)))),
            el('tbody', {}, c.movimentos.map((m) => el('tr', { style: m.estornado ? { opacity: '.45', textDecoration: 'line-through' } : {} },
              el('td', { class: 'num' }, horaIso(m.criado_em)),
              el('td', {}, m.agendamento_id ? el('a', { href: '#', onclick: (e) => { e.preventDefault(); abrirAgendamento(m.agendamento_id).then((x) => x && carregar()); } }, m.descricao) : m.descricao,
                el('div', { class: 'mudo pequeno' }, m.categoria, m.usuario_nome ? ` · ${m.usuario_nome}` : '')),
              el('td', {}, FORMAS[m.forma]),
              el('td', { class: 'direita num', style: { color: m.tipo === 'entrada' ? 'var(--verde)' : 'var(--vermelho)', fontWeight: 700 } }, `${m.tipo === 'entrada' ? '+' : '−'} ${dinheiro(m.valor_centavos)}`),
              el('td', { class: 'direita' }, admin && !m.agendamento_id && !m.estornado ? el('button', { class: 'btn-icone', title: 'Estornar', 'aria-label': 'Estornar', onclick: async () => {
                if (await confirmar('Estornar lançamento', `Estornar "${m.descricao}"?`, 'Estornar', true)) acao(null, async () => { await api.post(`/caixa/${m.id}/estornar`); carregar(); });
              } }, icone('x')) : null)))))) : vazio('Nenhum movimento neste dia.', 'caixa')),
        el('div', { class: 'pilha', style: { gap: '16px' } },
          el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Por forma de pagamento')),
            el('table', {}, el('tbody', {}, Object.entries(c.por_forma).filter(([, v]) => v.entradas || v.saidas).map(([f, v]) => el('tr', {},
              el('td', {}, FORMAS[f]), el('td', { class: 'direita num' }, dinheiro(v.entradas - v.saidas))))))),
          el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('alerta'), 'Aguardando baixa')),
            c.pendentes.length ? el('div', { class: 'ag-lista' }, c.pendentes.map((a) => el('div', { class: 'ag-item', onclick: async () => { if (await abrirAgendamento(a.id)) carregar(); } },
              el('div', { class: 'h' }, hhmm(a.inicio_min)), el('div', { class: 'quem' }, el('b', {}, a.cliente_nome), el('span', {}, a.profissional_nome)),
              el('div', { class: 'pilha', style: { alignItems: 'flex-end', gap: '4px' } }, etiqueta(a.status), el('span', { class: 'num pequeno' }, dinheiro(a.total_centavos))))))
              : vazio('Tudo com baixa. 👏', 'check')))));
  }
  await carregar();
  return null;
}

function lancar(data) {
  return modal('Lançamento no caixa', (fechar) => {
    const ok = el('button', { class: 'btn primario' }, 'Lançar');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const f = Object.fromEntries(new FormData(form));
        const valor = paraCentavos(f.valor);
        if (!(valor > 0)) throw new Error('Informe o valor.');
        await api.post('/caixa', { ...f, valor_centavos: valor, data });
        toast('Lançamento registrado.');
        fechar(true);
      });
    } },
    el('div', { class: 'duas' },
      campo('Tipo', selecao('tipo', [['saida', 'Saída (despesa, sangria, vale)'], ['entrada', 'Entrada (suprimento, outra receita)']], 'saida')),
      campo('Forma', selecao('forma', Object.entries(FORMAS), 'dinheiro'))),
    el('div', { class: 'duas' }, campo('Valor (R$)', el('input', { name: 'valor', inputmode: 'decimal', required: true, placeholder: '0,00' })),
      campo('Categoria', selecao('categoria', [['despesa', 'Despesa'], ['sangria', 'Sangria'], ['vale', 'Vale de profissional'], ['suprimento', 'Suprimento / troco'], ['produto', 'Compra de produtos'], ['outros', 'Outros']], 'despesa'))),
    campo('Descrição', el('input', { name: 'descricao', required: true, maxlength: 160, placeholder: 'Ex.: Compra de toalhas' })),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  });
}
