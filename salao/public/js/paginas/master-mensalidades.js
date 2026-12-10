/** Mensalidades dos salões (painel master): a receber, recebidas, atrasadas, cobrança avulsa. Pagamento só registrado. */
import { api } from '../api.js';
import { cabecalho, abasFinanceiro } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, dataBr, paraCentavos, vazio, perguntar, confirmar, hojeLocal, somarDias } from '../ui.js';

export const FORMAS_MASTER = { pix: 'PIX', boleto: 'Boleto', cartao: 'Cartão', transferencia: 'Transferência', dinheiro: 'Dinheiro', outro: 'Outro' };
const SITUACAO = { pendente: ['Em aberto', 'info'], paga: ['Paga', 'ok'], cancelada: ['Isenta', ''] };

export function etiquetaFatura(f) {
  if (f.status === 'pendente' && f.dias_atraso) return el('span', { class: 'etiqueta erro' }, `Atrasada ${f.dias_atraso} dia(s)`);
  const [t, c] = SITUACAO[f.status] ?? [f.status, ''];
  return el('span', { class: `etiqueta ${c}` }, t);
}

/** Registrar o recebimento (forma e data). */
export function receberFatura(f) {
  return modal(`Receber — ${f.salao_nome ?? ''}`, (fechar) => {
    let forma = 'pix';
    const formas = el('div', { class: 'formas', style: { gridTemplateColumns: 'repeat(3, 1fr)' } });
    const desenhar = () => limpar(formas, Object.entries(FORMAS_MASTER).map(([k, t]) => el('button', { type: 'button', class: forma === k ? 'ativo' : '', onclick: () => { forma = k; desenhar(); } }, t)));
    desenhar();
    const data = el('input', { type: 'date', value: hojeLocal() });
    const obs = el('input', { maxlength: 300, placeholder: 'Opcional (ex.: identificador do PIX)' });
    const ok = el('button', { class: 'btn verde' }, icone('check'), `Receber ${dinheiro(f.valor_centavos)}`);
    return el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const r = await api.post(`/master/faturas/${f.id}/pagar`, { forma, data: data.value, observacao: obs.value });
        toast(r.reativado ? 'Pagamento registrado. O salão foi reativado automaticamente.' : 'Pagamento registrado.');
        fechar(true);
      });
    } }, el('p', { class: 'mudo', style: { margin: 0 } }, `${f.descricao} · vence ${dataBr(f.vencimento)}`),
    formas, el('div', { class: 'duas' }, campo('Data do pagamento', data), campo('Observação', obs)),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
  });
}

/** Ações de uma linha de cobrança (receber, isentar, estornar, cobrar pelo WhatsApp). */
export function acoesFatura(f, aoMudar) {
  const tel = String(f.salao_telefone ?? '').replace(/\D/g, '');
  const wa = tel.length >= 10 ? `https://wa.me/${tel.length <= 11 ? `55${tel}` : tel}?text=${encodeURIComponent(`Olá! Aqui é do Ficou Marcado. Consta em aberto: ${f.descricao}, no valor de ${dinheiro(f.valor_centavos)}, com vencimento em ${dataBr(f.vencimento)}. Qualquer dúvida, estamos à disposição.`)}` : null;
  return el('div', { class: 'linha', style: { justifyContent: 'flex-end', gap: '6px', flexWrap: 'nowrap' } },
    f.status === 'pendente' ? [
      wa ? el('a', { class: 'btn pequeno', href: wa, target: '_blank', rel: 'noopener', title: 'Enviar cobrança pelo WhatsApp' }, icone('whatsapp')) : null,
      el('button', { class: 'btn pequeno', onclick: async () => {
        const motivo = await perguntar('Isentar cobrança', 'Motivo (ex.: cortesia, acordo)');
        if (motivo) acao(null, async () => { const r = await api.post(`/master/faturas/${f.id}/cancelar`, { motivo }); toast(r.reativado ? 'Cobrança isenta. Salão reativado.' : 'Cobrança isenta.'); aoMudar(); });
      } }, 'Isentar'),
      el('button', { class: 'btn pequeno verde', onclick: async () => { if (await receberFatura(f)) aoMudar(); } }, 'Receber'),
    ] : f.status === 'paga' ? el('button', { class: 'btn pequeno perigo', onclick: async () => {
      if (await confirmar('Estornar pagamento', 'A cobrança volta para "em aberto".', 'Estornar', true)) acao(null, async () => { await api.post(`/master/faturas/${f.id}/estornar`); aoMudar(); });
    } }, 'Estornar') : null);
}

export async function render(raiz) {
  let status = 'atrasada';
  let comp = hojeLocal().slice(0, 7);
  const kpis = el('div', { class: 'grade g4' });
  const abas = el('div', { class: 'abas' });
  const tabela = el('div');
  const mes = el('input', { type: 'month', value: comp, style: { width: '170px' }, onchange: (e) => { if (e.target.value) { comp = e.target.value; carregar(); } } });
  raiz.append(cabecalho('Financeiro', 'Mensalidades dos salões. O pagamento é registrado aqui (sem integração bancária).',
    mes, el('button', { class: 'btn primario', onclick: async () => { if (await avulsa()) carregar(); } }, icone('mais'), 'Cobrança avulsa')),
  abasFinanceiro('master-mensalidades'),
  kpis, el('div', { style: { height: '16px' } }), el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, abas), tabela));

  async function carregar() {
    const d = await api.get(`/master/faturas?status=${status}&competencia=${comp}`);
    const r = d.resumo;
    const nomeMes = new Date(`${comp}-15T12:00:00`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    const k = (rot, v, det, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, rot), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null);
    limpar(kpis,
      k('Recebido no mês', dinheiro(r.recebido), `de ${dinheiro(r.previsto)} previstos em ${nomeMes}`, 'destaque'),
      k('A receber no mês', dinheiro(r.a_receber), 'ainda não vencido'),
      k('Em atraso', dinheiro(r.em_atraso), `${r.saloes_em_atraso} salão(ões)`),
      k('Recebido hoje', dinheiro(r.recebido_hoje), ''));
    limpar(abas, [['atrasada', 'Em atraso'], ['pendente', 'Em aberto'], ['paga', 'Pagas no mês'], ['cancelada', 'Isentas no mês'], ['todas', 'Todas do mês']].map(([s, t]) =>
      el('button', { class: status === s ? 'ativo' : '', onclick: () => { status = s; carregar(); } }, t)));
    limpar(tabela, d.faturas.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Salão', 'Cobrança', 'Vencimento', 'Valor', 'Situação', ''].map((t, i) => el('th', { class: i === 3 ? 'direita' : '' }, t)))),
      el('tbody', {}, d.faturas.map((f) => el('tr', {},
        el('td', {}, el('b', {}, f.salao_nome), f.salao_status !== 'ativo' ? el('div', { class: 'pequeno', style: { color: 'var(--amarelo)' } }, `salão ${f.salao_status}`) : null),
        el('td', {}, f.descricao, f.observacao ? el('div', { class: 'mudo pequeno' }, f.observacao) : null),
        el('td', { class: 'num' }, dataBr(f.vencimento), f.status === 'paga' ? el('div', { class: 'mudo pequeno' }, `pago ${dataBr(f.pago_em.slice(0, 10))} · ${FORMAS_MASTER[f.forma] ?? f.forma}`) : null),
        el('td', { class: 'direita num' }, el('b', {}, dinheiro(f.valor_centavos))),
        el('td', {}, etiquetaFatura(f)),
        el('td', { class: 'direita' }, acoesFatura(f, carregar)))))))
      : vazio(status === 'atrasada' ? 'Nenhum salão em atraso. 🎉' : 'Nenhuma cobrança aqui.', 'dinheiro'));
  }

  async function avulsa() {
    const painel = await api.get('/master/painel');
    return modal('Cobrança avulsa', (fechar) => {
      const ok = el('button', { class: 'btn primario' }, 'Lançar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          await api.post('/master/faturas', { ...f, salao_id: Number(f.salao_id), valor_centavos: paraCentavos(f.valor) });
          toast('Cobrança lançada.');
          fechar(true);
        });
      } },
      campo('Salão', selecao('salao_id', painel.saloes.filter((s) => s.status !== 'cancelado').map((s) => [s.id, s.nome]), '')),
      campo('Descrição', el('input', { name: 'descricao', required: true, maxlength: 120, placeholder: 'Ex.: Implantação e treinamento' })),
      el('div', { class: 'duas' }, campo('Valor (R$)', el('input', { name: 'valor', inputmode: 'decimal', required: true })),
        campo('Vencimento', el('input', { name: 'vencimento', type: 'date', required: true, value: somarDias(hojeLocal(), 5) }))),
      campo('Observação', el('input', { name: 'observacao', maxlength: 300 })),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }
  await carregar();
  return null;
}
