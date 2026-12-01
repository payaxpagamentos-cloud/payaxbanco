import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, dataBr, hojeLocal, paraCentavos, reais, FORMAS, vazio, dataHora } from '../ui.js';

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const proprio = ctx.usuario.perfil === 'profissional';
  const hoje = hojeLocal();
  const de = el('input', { type: 'date', value: `${hoje.slice(0, 8)}01`, style: { width: '160px' } });
  const ate = el('input', { type: 'date', value: hoje, style: { width: '160px' } });
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  let detalheDe = null;
  raiz.append(cabecalho(proprio ? 'Minhas comissões' : 'Comissões', 'Calculadas na baixa de cada atendimento, sobre o valor cobrado (já com desconto).'),
    el('div', { class: 'agenda-topo' }, campo('De', de), campo('Até', ate), el('button', { class: 'btn', style: { alignSelf: 'end' }, onclick: () => carregar() }, icone('atualizar'), 'Atualizar')), corpo);

  async function carregar() {
    const q = `de=${de.value}&ate=${ate.value}${detalheDe ? `&profissional_id=${detalheDe}` : ''}`;
    const r = await api.get(`/relatorios/comissoes?${q}`);
    const total = r.profissionais.reduce((t, p) => t + p.comissao_centavos, 0);
    limpar(corpo,
      el('div', { class: 'grade g3' },
        el('div', { class: 'cartao vidro kpi destaque reflexo' }, el('div', { class: 'rotulo' }, 'Comissões no período'), el('div', { class: 'valor' }, dinheiro(total))),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, 'Serviços'), el('div', { class: 'valor' }, dinheiro(r.profissionais.reduce((t, p) => t + p.servicos_centavos, 0)))),
        el('div', { class: 'cartao vidro kpi' }, el('div', { class: 'rotulo' }, 'Produtos'), el('div', { class: 'valor' }, dinheiro(r.profissionais.reduce((t, p) => t + p.produtos_centavos, 0))))),
      el('div', { class: 'cartao vidro' }, el('div', { class: 'tabela-rolagem' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Profissional', 'Atend.', 'Serviços', 'Produtos', 'Comissão', 'Pago', 'A pagar', ''].map((t, i) => el('th', { class: i > 0 && i < 7 ? 'direita' : '' }, t)))),
        el('tbody', {}, r.profissionais.map((p) => el('tr', { class: 'clicavel', onclick: () => { detalheDe = detalheDe === p.id ? null : p.id; carregar(); } },
          el('td', {}, el('span', { class: 'linha', style: { gap: '8px' } }, el('span', { class: 'ponto', style: { background: p.cor } }), el('b', {}, p.nome))),
          el('td', { class: 'direita num' }, p.atendimentos), el('td', { class: 'direita num' }, dinheiro(p.servicos_centavos)), el('td', { class: 'direita num' }, dinheiro(p.produtos_centavos)),
          el('td', { class: 'direita num' }, el('b', {}, dinheiro(p.comissao_centavos))), el('td', { class: 'direita num mudo' }, dinheiro(p.pago_centavos)),
          el('td', { class: 'direita num' }, dinheiro(Math.max(0, p.comissao_centavos - p.pago_centavos))),
          el('td', { class: 'direita' }, admin && p.comissao_centavos - p.pago_centavos > 0 ? el('button', { class: 'btn pequeno verde', onclick: async (e) => {
            e.stopPropagation(); if (await pagar(p, r)) carregar();
          } }, 'Pagar') : null))))))),
      r.detalhes.length || detalheDe || proprio ? el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Atendimentos do período')),
        r.detalhes.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
          el('thead', {}, el('tr', {}, ['Data', 'Cliente', 'Item', 'Valor', '%', 'Comissão'].map((t, i) => el('th', { class: i >= 3 ? 'direita' : '' }, t)))),
          el('tbody', {}, r.detalhes.map((d) => el('tr', {}, el('td', { class: 'num' }, dataBr(d.data)), el('td', {}, d.cliente_nome), el('td', {}, d.descricao, d.quantidade > 1 ? ` ×${d.quantidade}` : ''),
            el('td', { class: 'direita num' }, dinheiro(d.preco_centavos * d.quantidade)), el('td', { class: 'direita num' }, `${d.comissao_pct}%`),
            el('td', { class: 'direita num' }, el('b', {}, dinheiro(d.comissao_centavos)))))))) : vazio('Nenhum atendimento com baixa no período.')) : null,
      r.historico.length ? el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Pagamentos de comissão')),
        el('table', {}, el('tbody', {}, r.historico.map((h) => el('tr', {}, el('td', {}, dataHora(h.pago_em)), el('td', {}, h.profissional_nome),
          el('td', { class: 'mudo' }, `${dataBr(h.de)} a ${dataBr(h.ate)}`), el('td', { class: 'mudo' }, h.observacao ?? ''), el('td', { class: 'direita num' }, dinheiro(h.valor_centavos))))))) : null);
  }

  function pagar(p, r) {
    return modal(`Pagar comissão — ${p.nome}`, (fechar) => {
      const valor = el('input', { inputmode: 'decimal', value: reais(p.comissao_centavos - p.pago_centavos) });
      const forma = selecao('forma', Object.entries(FORMAS), 'pix');
      const obs = el('input', { maxlength: 200, placeholder: 'Opcional' });
      const caixa = el('input', { type: 'checkbox', checked: true });
      const ok = el('button', { class: 'btn verde' }, 'Registrar pagamento');
      return el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          await api.post('/relatorios/comissoes/pagar', { profissional_id: p.id, de: r.de, ate: r.ate, valor_centavos: paraCentavos(valor.value), forma: forma.value, observacao: obs.value, lancar_caixa: caixa.checked });
          toast('Pagamento registrado.');
          fechar(true);
        });
      } }, el('p', { class: 'mudo' }, `Período ${dataBr(r.de)} a ${dataBr(r.ate)}.`),
      el('div', { class: 'duas' }, campo('Valor (R$)', valor), campo('Forma', forma)), campo('Observação', obs),
      el('label', { class: 'check' }, caixa, 'Lançar como saída no caixa de hoje'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    });
  }
  await carregar();
  return null;
}
