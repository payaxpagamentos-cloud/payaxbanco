/** Financeiro da plataforma (painel master): mensalidades recebidas, outras receitas e despesas, por mês. */
import { api } from '../api.js';
import { cabecalho, abasFinanceiro } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, dataBr, paraCentavos, reais, vazio, confirmar, hojeLocal } from '../ui.js';
import { FORMAS_MASTER } from './master-mensalidades.js';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeMes = (m) => `${((x) => x[0].toUpperCase() + x.slice(1))(MESES[Number(m.slice(5, 7)) - 1])} de ${m.slice(0, 4)}`;
const somarMes = (m, n) => { const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

export async function render(raiz) {
  let mes = hojeLocal().slice(0, 7);
  let filtro = 'todos';
  let dados = null;
  const kpis = el('div', { class: 'grade g4' });
  const rotuloMes = el('b', { style: { minWidth: '170px', textAlign: 'center' } });
  const abas = el('div', { class: 'abas' });
  const lista = el('div');
  const categorias = el('div');
  raiz.append(cabecalho('Financeiro', 'Tudo o que entra e sai da plataforma: mensalidades, outras receitas e despesas.',
    el('button', { class: 'btn', onclick: async () => { if (await lancar('despesa')) carregar(); } }, icone('mais'), 'Despesa'),
    el('button', { class: 'btn primario', onclick: async () => { if (await lancar('receita')) carregar(); } }, icone('mais'), 'Receita')),
  abasFinanceiro('master-financeiro'),
  el('div', { class: 'linha', style: { gap: '8px', marginBottom: '14px' } },
    el('button', { class: 'btn-icone', 'aria-label': 'Mês anterior', onclick: () => { mes = somarMes(mes, -1); carregar(); } }, icone('esquerda')),
    rotuloMes,
    el('button', { class: 'btn-icone', 'aria-label': 'Próximo mês', onclick: () => { mes = somarMes(mes, 1); carregar(); } }, icone('direita'))),
  kpis, el('div', { style: { height: '16px' } }),
  el('div', { class: 'grade', style: { gridTemplateColumns: 'minmax(0, 2.2fr) minmax(260px, 1fr)', gap: '16px', alignItems: 'start' }, 'data-fin': '' },
    el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, abas), lista),
    el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('grafico'), 'Despesas por categoria')), categorias)));

  const k = (rot, v, det, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, rot), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null);

  function linhas() {
    const l = [
      ...dados.mensalidades.map((f) => ({ origem: 'mensalidade', tipo: 'receita', id: f.id, data: f.status === 'paga' ? f.pago_em.slice(0, 10) : f.vencimento, descricao: f.descricao,
        detalhe: f.salao_nome, categoria: 'Mensalidade', valor_centavos: f.valor_centavos, pago: f.status === 'paga', forma: f.forma })),
      ...dados.lancamentos.map((x) => ({ origem: 'lancamento', ...x, detalhe: x.salao_nome ?? x.observacao ?? '', pago: x.status === 'pago' })),
    ].sort((a, b) => a.data.localeCompare(b.data));
    return l.filter((x) => filtro === 'todos' || (filtro === 'receitas' && x.tipo === 'receita') || (filtro === 'despesas' && x.tipo === 'despesa') || (filtro === 'abertos' && !x.pago));
  }

  function desenhar() {
    const r = dados.resumo;
    rotuloMes.textContent = nomeMes(mes);
    limpar(kpis,
      k('Recebido no mês', dinheiro(r.recebido_centavos), `${dinheiro(r.recebido_mensalidades_centavos)} de mensalidades · ${dinheiro(r.recebido_outras_centavos)} de outras receitas`, 'destaque'),
      k('Despesas pagas', dinheiro(r.pago_centavos), `${dinheiro(r.a_pagar_centavos)} ainda a pagar`),
      k('Saldo do mês', el('span', { style: { color: r.saldo_centavos < 0 ? 'var(--vermelho)' : '' } }, dinheiro(r.saldo_centavos)), 'Recebido menos despesas pagas'),
      k('A receber', dinheiro(r.a_receber_centavos), 'Mensalidades e receitas em aberto no mês'));
    limpar(abas, [['todos', 'Tudo'], ['receitas', 'Receitas'], ['despesas', 'Despesas'], ['abertos', 'Em aberto']].map(([c, t]) =>
      el('button', { class: filtro === c ? 'ativo' : '', onclick: () => { filtro = c; desenhar(); } }, t)));
    const l = linhas();
    limpar(lista, l.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Data'), el('th', {}, 'Descrição'), el('th', {}, 'Categoria'),
      el('th', { class: 'direita' }, 'Valor'), el('th', {}, 'Situação'), el('th', {}))),
    el('tbody', {}, l.map((x) => el('tr', {},
      el('td', { class: 'num mudo pequeno' }, dataBr(x.data)),
      el('td', {}, el('b', {}, x.descricao), x.detalhe ? el('div', { class: 'mudo pequeno' }, x.detalhe) : null),
      el('td', { class: 'pequeno' }, x.categoria),
      el('td', { class: 'direita num', style: { fontWeight: 800, color: x.tipo === 'despesa' ? 'var(--vermelho)' : 'var(--verde)' } }, `${x.tipo === 'despesa' ? '−' : '+'} ${dinheiro(x.valor_centavos)}`),
      el('td', {}, x.pago ? el('span', { class: 'etiqueta ok' }, x.tipo === 'despesa' ? 'Paga' : 'Recebida') : el('span', { class: 'etiqueta info' }, 'Em aberto')),
      el('td', { class: 'direita' }, x.origem === 'mensalidade' ? el('a', { class: 'btn pequeno', href: '#/master-mensalidades' }, 'Ver cobrança') : el('div', { class: 'linha', style: { gap: '6px', justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        x.pago ? el('button', { class: 'btn pequeno', onclick: (e) => acao(e.currentTarget, async () => { await api.post(`/master/financeiro/${x.id}/reabrir`); carregar(); }) }, 'Reabrir')
          : el('button', { class: 'btn pequeno verde', onclick: (e) => acao(e.currentTarget, async () => { await api.post(`/master/financeiro/${x.id}/pagar`, { forma: 'pix' }); toast(x.tipo === 'despesa' ? 'Despesa paga.' : 'Receita recebida.'); carregar(); }) }, x.tipo === 'despesa' ? 'Pagar' : 'Receber'),
        el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await lancar(x.tipo, x)) carregar(); } }, icone('editar')),
        el('button', { class: 'btn-icone', 'aria-label': 'Excluir', onclick: async () => {
          if (await confirmar('Excluir lançamento', `${x.descricao} · ${dinheiro(x.valor_centavos)}`, 'Excluir', true)) acao(null, async () => { await api.del(`/master/financeiro/${x.id}`); carregar(); });
        } }, icone('lixo')))))))))
      : vazio('Nada lançado neste mês.', 'dinheiro'));
    const cats = r.despesas_por_categoria;
    const maior = Math.max(1, ...cats.map((c) => c.valor_centavos));
    limpar(categorias, cats.length ? el('div', { class: 'pilha', style: { gap: '12px' } }, cats.map((c) => el('div', {},
      el('div', { class: 'linha entre pequeno' }, el('span', {}, c.categoria), el('b', { class: 'num' }, dinheiro(c.valor_centavos))),
      el('div', { class: 'trilha', style: { marginTop: '6px' } }, el('i', { style: { width: `${(c.valor_centavos / maior) * 100}%`, background: 'var(--vermelho)' } })))))
      : vazio('Nenhuma despesa neste mês.', 'grafico'));
  }

  function lancar(tipo, x = null) {
    return modal(x ? `Editar ${tipo}` : tipo === 'despesa' ? 'Nova despesa' : 'Nova receita', (fechar) => {
      const pago = el('input', { type: 'checkbox', checked: x ? x.status === 'pago' : true });
      const forma = selecao('forma', Object.entries(FORMAS_MASTER), x?.forma ?? 'pix');
      const ok = el('button', { class: 'btn primario' }, icone('check'), 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = { tipo, descricao: f.descricao, categoria: f.categoria, valor_centavos: paraCentavos(f.valor), data: f.data, status: pago.checked ? 'pago' : 'pendente',
            forma: forma.value, observacao: f.observacao };
          if (x) await api.put(`/master/financeiro/${x.id}`, corpo); else await api.post('/master/financeiro', corpo);
          toast('Lançamento salvo.');
          fechar(true);
        });
      } },
      campo('Descrição', el('input', { name: 'descricao', required: true, maxlength: 120, value: x?.descricao ?? '', placeholder: tipo === 'despesa' ? 'Ex.: Servidor VPS' : 'Ex.: Identidade visual — Studio Bella' })),
      el('div', { class: 'duas' },
        campo('Valor (R$)', el('input', { name: 'valor', required: true, inputmode: 'decimal', value: x ? reais(x.valor_centavos) : '', placeholder: '0,00' })),
        campo('Data', el('input', { name: 'data', type: 'date', required: true, value: x?.data ?? hojeLocal() }))),
      campo('Categoria', selecao('categoria', dados.categorias[tipo].map((c) => [c, c]), x?.categoria ?? dados.categorias[tipo][0])),
      el('label', { class: 'check' }, pago, tipo === 'despesa' ? 'Já está paga' : 'Já foi recebida'),
      campo('Forma de pagamento', forma),
      campo('Observação', el('input', { name: 'observacao', maxlength: 300, value: x?.observacao ?? '' })),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }

  async function carregar() {
    dados = await api.get(`/master/financeiro?mes=${mes}`);
    desenhar();
  }
  await carregar();
  return null;
}
