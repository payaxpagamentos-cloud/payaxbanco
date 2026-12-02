import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, campo, dinheiro, dataBr, hojeLocal, somarDias, FORMAS, vazio } from '../ui.js';

export async function render(raiz) {
  const hoje = hojeLocal();
  const de = el('input', { type: 'date', value: `${hoje.slice(0, 8)}01`, style: { width: '160px' } });
  const ate = el('input', { type: 'date', value: hoje, style: { width: '160px' } });
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  const atalho = (rotulo, a, b) => el('button', { class: 'btn pequeno', style: { alignSelf: 'end' }, onclick: () => { de.value = a; ate.value = b; carregar(); } }, rotulo);
  const mesPassado = somarDias(`${hoje.slice(0, 8)}01`, -1);
  raiz.append(cabecalho('Relatórios', 'Faturamento, formas de pagamento, serviços mais vendidos e melhores clientes.', el('button', { class: 'btn', onclick: () => window.print() }, 'Imprimir')),
    el('div', { class: 'agenda-topo' }, campo('De', de), campo('Até', ate), el('button', { class: 'btn primario', style: { alignSelf: 'end' }, onclick: () => carregar() }, icone('atualizar'), 'Gerar'),
      atalho('Este mês', `${hoje.slice(0, 8)}01`, hoje), atalho('Mês passado', `${mesPassado.slice(0, 8)}01`, mesPassado), atalho('Últimos 30 dias', somarDias(hoje, -29), hoje)), corpo);

  async function carregar() {
    const r = await api.get(`/relatorios/geral?de=${de.value}&ate=${ate.value}`);
    const s = r.resumo;
    const k = (rot, v, det, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, rot), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null);
    const max = Math.max(...r.por_dia.map((d) => d.faturado), 1);
    const totalFormas = r.por_forma.reduce((t, f) => t + f.total, 0) || 1;
    limpar(corpo,
      el('div', { class: 'grade g4' },
        k('Faturamento', dinheiro(s.faturado), `${s.atendimentos} atendimentos`, 'destaque reflexo'),
        k('Ticket médio', dinheiro(s.ticket_medio), `${s.clientes} clientes atendidos`),
        k('Comissões', dinheiro(s.comissoes), `Descontos concedidos ${dinheiro(s.descontos)}`),
        k('Resultado', dinheiro(s.faturado - s.comissoes - s.despesas), `Despesas do caixa ${dinheiro(s.despesas)}`)),
      el('div', { class: 'grade g4' },
        k('Pelo WhatsApp', s.pelo_whatsapp, 'agendamentos feitos pelo robô'), k('Faltas', s.faltas, 'clientes que não vieram'),
        k('Cancelamentos', s.cancelados, ''), k('Taxa de falta', `${s.atendimentos + s.faltas ? Math.round((s.faltas / (s.atendimentos + s.faltas)) * 100) : 0}%`, '')),
      el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('grafico'), 'Faturamento por dia')),
        r.por_dia.length ? el('div', { class: 'barras', style: { height: '200px', overflowX: 'auto' } }, r.por_dia.map((d) => el('div', { class: 'b', style: { minWidth: '22px' } },
          el('i', { style: { height: `${Math.max(3, (d.faturado / max) * 100)}%` }, 'data-v': `${dataBr(d.data)}: ${dinheiro(d.faturado)}` }), el('small', {}, d.data.slice(8, 10)))))
          : vazio('Sem atendimentos no período.', 'grafico')),
      el('div', { class: 'grade g3' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Formas de pagamento')),
          r.por_forma.length ? el('div', { class: 'pilha' }, r.por_forma.map((f) => el('div', { class: 'ocup' }, el('b', {}, FORMAS[f.forma]), el('span', { class: 'num' }, dinheiro(f.total)),
            el('div', { class: 'trilha' }, el('i', { style: { width: `${(f.total / totalFormas) * 100}%`, background: 'var(--grad)' } }))))) : vazio('—', 'caixa')),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Mais vendidos')),
          r.servicos.length ? el('table', {}, el('tbody', {}, r.servicos.map((x) => el('tr', {}, el('td', {}, x.descricao, x.tipo === 'produto' ? el('span', { class: 'etiqueta', style: { marginLeft: '6px' } }, 'produto') : null),
            el('td', { class: 'direita num mudo' }, `${x.quantidade}×`), el('td', { class: 'direita num' }, dinheiro(x.total)))))) : vazio('—', 'tesoura')),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, 'Melhores clientes')),
          r.clientes.length ? el('table', {}, el('tbody', {}, r.clientes.map((c) => el('tr', {}, el('td', {}, c.nome), el('td', { class: 'direita num mudo' }, `${c.visitas} visita(s)`),
            el('td', { class: 'direita num' }, dinheiro(c.total)))))) : vazio('—', 'usuarios'))));
  }
  await carregar();
  return null;
}
