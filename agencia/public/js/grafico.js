import { fmt } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...filhos) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const f of filhos) el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  return el;
};

/**
 * Barras (gasto por dia) com linha (receita), em SVG. Cada dia tem uma dica com os números.
 * serie: [{ data, gasto_centavos, receita_centavos, cliques, conversoes }]
 */
export function graficoDiario(serie) {
  const L = 760, A = 220, m = { e: 64, d: 12, t: 12, b: 28 };
  const w = L - m.e - m.d, alt = A - m.t - m.b;
  const max = Math.max(1, ...serie.map((p) => Math.max(p.gasto_centavos, p.receita_centavos)));
  const passo = w / Math.max(1, serie.length);
  const y = (v) => m.t + alt - (v / max) * alt;
  const svg = s('svg', { viewBox: `0 0 ${L} ${A}`, class: 'grafico', role: 'img', 'aria-label': 'Gasto e receita por dia' });
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    svg.append(s('line', { x1: m.e, x2: L - m.d, y1: y(v), y2: y(v), class: 'g-grade' }), s('text', { x: m.e - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'g-eixo' }, fmt.reais(v).replace(/,\d\d$/, '')));
  }
  const rotulos = Math.max(1, Math.ceil(serie.length / 8));
  serie.forEach((p, i) => {
    const x = m.e + i * passo;
    const g = s('g', { class: 'g-dia' }, s('title', {}, `${fmt.data(p.data)}\nGasto: ${fmt.reais(p.gasto_centavos)}\nReceita: ${fmt.reais(p.receita_centavos)}\nCliques: ${fmt.num(p.cliques)}\nConversões: ${fmt.num(p.conversoes)}`));
    g.append(s('rect', { x: x, y: m.t, width: passo, height: alt, class: 'g-alvo' }));
    const bw = Math.max(2, passo * 0.62);
    if (p.gasto_centavos) g.append(s('rect', { x: x + (passo - bw) / 2, y: y(p.gasto_centavos), width: bw, height: Math.max(1, m.t + alt - y(p.gasto_centavos)), rx: Math.min(3, bw / 3), class: 'g-barra' }));
    svg.append(g);
    if (i % rotulos === 0) svg.append(s('text', { x: x + passo / 2, y: A - 8, 'text-anchor': 'middle', class: 'g-eixo' }, fmt.data(p.data).slice(0, 5)));
  });
  const pontos = serie.map((p, i) => `${m.e + i * passo + passo / 2},${y(p.receita_centavos)}`).join(' ');
  if (serie.some((p) => p.receita_centavos)) svg.append(s('polyline', { points: pontos, class: 'g-linha' }));
  const legenda = document.createElement('div');
  legenda.className = 'g-legenda';
  legenda.innerHTML = '<span><i class="lg-barra"></i>Gasto</span><span><i class="lg-linha"></i>Receita / comissão</span>';
  const caixa = document.createElement('div');
  caixa.append(svg, legenda);
  return caixa;
}

/** Barra de progresso do saldo de uma campanha (quanto do alocado já foi gasto). */
export function barraSaldo(alocado, gasto) {
  const p = alocado > 0 ? Math.min(1, gasto / alocado) : gasto > 0 ? 1 : 0;
  const div = document.createElement('div');
  div.className = `barra-saldo ${p >= 0.9 ? 'critico' : p >= 0.75 ? 'atencao' : ''}`;
  div.setAttribute('role', 'progressbar');
  div.setAttribute('aria-valuenow', String(Math.round(p * 100)));
  div.setAttribute('aria-valuemin', '0');
  div.setAttribute('aria-valuemax', '100');
  div.title = `${Math.round(p * 100)}% do saldo alocado já foi gasto`;
  const i = document.createElement('i');
  i.style.width = `${p * 100}%`;
  div.append(i);
  return div;
}
