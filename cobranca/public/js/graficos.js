/* Gráficos em SVG desenhados na largura real do contêiner (redesenham ao redimensionar), com dica ao passar o mouse. */
import { cru, esc, moeda, moedaCurta, num, pct, data } from './ui.js';

const FORMATOS = { moeda, curta: moedaCurta, num, pct: (v) => pct(v) };
const observados = new WeakMap();
function aoRedimensionar(el, desenhar) {
  desenhar();
  observados.get(el)?.disconnect();
  let w = el.clientWidth;
  const ro = new ResizeObserver(() => { if (Math.abs(el.clientWidth - w) > 4) { w = el.clientWidth; desenhar(); } });
  ro.observe(el);
  observados.set(el, ro);
}
function escala(max) {
  if (max <= 0) return { topo: 1, passos: [0, 1] };
  const bruto = max / 4;
  const p10 = 10 ** Math.floor(Math.log10(bruto));
  const passo = [1, 2, 2.5, 5, 10].map((m) => m * p10).find((s) => s >= bruto);
  const topo = Math.ceil(max / passo) * passo;
  return { topo, passos: Array.from({ length: Math.round(topo / passo) + 1 }, (_, i) => i * passo) };
}
const dica = (el) => {
  let d = el.querySelector('.dica');
  if (!d) { d = Object.assign(document.createElement('div'), { className: 'dica' }); el.append(d); }
  return d;
};

/** Área + linha (uma série), com cursor vertical e dica. Opcional: linha de referência (média/meta). */
export function linha(el, pontos, { formato = 'moeda', cor = 'var(--s3)', altura = 240, rotulo = '', referencia = null, rotuloX = (x) => data(x).slice(0, 5) } = {}) {
  const f = FORMATOS[formato];
  aoRedimensionar(el, () => {
    const W = el.clientWidth || 600;
    const H = altura;
    const m = { e: 64, d: 14, t: 12, b: 26 };
    const iw = W - m.e - m.d;
    const ih = H - m.t - m.b;
    const max = Math.max(...pontos.map((p) => p.y), referencia?.valor ?? 0, 1);
    const { topo, passos } = escala(max);
    const x = (i) => m.e + (pontos.length <= 1 ? iw / 2 : (i * iw) / (pontos.length - 1));
    const y = (v) => m.t + ih - (v / topo) * ih;
    const d = pontos.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
    const area = `${d}L${x(pontos.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
    const cadaX = Math.max(1, Math.ceil(pontos.length / Math.max(2, Math.floor(iw / 70))));
    const id = `g${Math.random().toString(36).slice(2, 8)}`;
    const ultimo = pontos.length - 1;
    el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc(rotulo)}">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${cor}" stop-opacity=".28"/><stop offset="1" stop-color="${cor}" stop-opacity="0"/></linearGradient></defs>
      <g class="eixo">${passos.map((v) => `<line class="grade-l" x1="${m.e}" x2="${W - m.d}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.e - 8}" y="${y(v) + 4}" text-anchor="end">${esc(moedaCurta === f || formato === 'moeda' ? moedaCurta(v) : num(v))}</text>`).join('')}
      ${pontos.map((p, i) => (i % cadaX === 0 || i === ultimo ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(rotuloX(p.x))}</text>` : '')).join('')}</g>
      <path d="${area}" fill="url(#${id})"/>
      ${referencia ? `<line x1="${m.e}" x2="${W - m.d}" y1="${y(referencia.valor)}" y2="${y(referencia.valor)}" stroke="var(--texto-2)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${W - m.d}" y="${y(referencia.valor) - 6}" text-anchor="end" fill="var(--texto-2)" font-size="11">${esc(referencia.rotulo)} ${esc(f(referencia.valor))}</text>` : ''}
      <path d="${d}" fill="none" stroke="${cor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${pontos.length ? `<circle cx="${x(ultimo)}" cy="${y(pontos[ultimo].y)}" r="4.5" fill="${cor}" stroke="var(--superficie)" stroke-width="2"/>` : ''}
      <line class="cursor" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" stroke="var(--texto-3)" stroke-width="1" opacity="0"/>
      <circle class="ponto" r="5" fill="${cor}" stroke="var(--superficie)" stroke-width="2" opacity="0"/>
      <rect x="${m.e}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent" class="alvo"/>
    </svg>`;
    const svg = el.querySelector('svg');
    const cur = svg.querySelector('.cursor');
    const pt = svg.querySelector('.ponto');
    const dc = dica(el);
    svg.querySelector('.alvo').addEventListener('mousemove', (ev) => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(ultimo, Math.round(((ev.clientX - r.left - m.e) / iw) * ultimo)));
      const p = pontos[i];
      cur.setAttribute('x1', x(i)); cur.setAttribute('x2', x(i)); cur.setAttribute('opacity', 1);
      pt.setAttribute('cx', x(i)); pt.setAttribute('cy', y(p.y)); pt.setAttribute('opacity', 1);
      dc.innerHTML = `<span>${esc(data(p.x))}</span><b>${esc(f(p.y))}</b>${p.extra ? `<span>${esc(p.extra)}</span>` : ''}`;
      dc.style.left = `${x(i)}px`; dc.style.top = `${y(p.y)}px`; dc.classList.add('on');
    });
    svg.querySelector('.alvo').addEventListener('mouseleave', () => { cur.setAttribute('opacity', 0); pt.setAttribute('opacity', 0); dc.classList.remove('on'); });
  });
}

/** Colunas (uma série), com dica por coluna. */
export function colunas(el, itens, { formato = 'moeda', cor = 'var(--s1)', altura = 220, destaqueUltimo = true } = {}) {
  const f = FORMATOS[formato];
  aoRedimensionar(el, () => {
    const W = el.clientWidth || 500;
    const H = altura;
    const m = { e: 60, d: 8, t: 18, b: 26 };
    const bandaPrevia = (W - m.e - m.d) / Math.max(1, itens.length);
    const girar = itens.some((i) => String(i.rotulo).length * 6.2 > bandaPrevia - 4);
    if (girar) m.b = 18 + Math.min(60, Math.max(...itens.map((i) => String(i.rotulo).length)) * 5);
    const iw = W - m.e - m.d;
    const ih = H - m.t - m.b;
    const { topo, passos } = escala(Math.max(...itens.map((i) => i.valor), 1));
    const banda = iw / Math.max(1, itens.length);
    const bw = Math.min(28, banda * 0.6);
    const y = (v) => m.t + ih - (v / topo) * ih;
    el.innerHTML = `<svg width="${W}" height="${H}" role="img">
      <g class="eixo">${passos.map((v) => `<line class="grade-l" x1="${m.e}" x2="${W - m.d}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.e - 8}" y="${y(v) + 4}" text-anchor="end">${esc(formato === 'num' ? num(v) : moedaCurta(v))}</text>`).join('')}
      ${itens.map((it, i) => (girar
        ? `<text transform="translate(${m.e + banda * i + banda / 2},${H - m.b + 14}) rotate(-35)" text-anchor="end">${esc(it.rotulo)}</text>`
        : `<text x="${m.e + banda * i + banda / 2}" y="${H - 6}" text-anchor="middle">${esc(it.rotulo)}</text>`)).join('')}</g>
      ${itens.map((it, i) => {
        const x0 = m.e + banda * i + (banda - bw) / 2;
        const h = Math.max(0, y(0) - y(it.valor));
        const r = Math.min(4, h);
        const c = it.cor ?? (destaqueUltimo && i === itens.length - 1 ? 'var(--marca)' : cor);
        return `<path d="M${x0},${y(0)}V${y(0) - h + r}Q${x0},${y(0) - h} ${x0 + r},${y(0) - h}H${x0 + bw - r}Q${x0 + bw},${y(0) - h} ${x0 + bw},${y(0) - h + r}V${y(0)}Z" fill="${c}"/>
          <rect x="${m.e + banda * i}" y="${m.t}" width="${banda}" height="${ih}" fill="transparent" data-i="${i}"/>`;
      }).join('')}
    </svg>`;
    const dc = dica(el);
    el.querySelectorAll('rect[data-i]').forEach((r) => {
      r.addEventListener('mouseenter', () => {
        const it = itens[r.dataset.i];
        dc.innerHTML = `<span>${esc(it.titulo ?? it.rotulo)}</span><b>${esc(f(it.valor))}</b>${it.extra ? `<span>${esc(it.extra)}</span>` : ''}`;
        dc.style.left = `${Number(r.getAttribute('x')) + banda / 2}px`; dc.style.top = `${y(it.valor)}px`; dc.classList.add('on');
      });
      r.addEventListener('mouseleave', () => dc.classList.remove('on'));
    });
  });
}

/** Barras horizontais em HTML (rótulo, barra, valor). */
export function barrasH(itens, { formato = 'moeda', cor = 'var(--s1)', extra } = {}) {
  const f = FORMATOS[formato];
  const max = Math.max(...itens.map((i) => i.valor), 1);
  return cru(`<div class="hbar">${itens.map((i) => `<div class="hbar-l" title="${esc(i.rotulo)}: ${esc(f(i.valor))}${i.extra ? ` · ${esc(i.extra)}` : ''}">
    <span>${esc(i.rotulo)}</span><div class="tr"><i style="width:${(i.valor / max) * 100}%;background:${i.cor ?? cor}"></i></div><b>${esc(f(i.valor))}${extra ? ` <small class="cinza">${esc(extra(i))}</small>` : ''}</b></div>`).join('')}</div>`);
}

/** Rosca (parte de um todo, até 4 fatias) com legenda e o total no centro. */
export function rosca(el, fatias, { formato = 'num', centro = 'Total', tamanho = 170 } = {}) {
  const f = FORMATOS[formato];
  const total = fatias.reduce((s, x) => s + x.valor, 0) || 1;
  const cores = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
  const R = tamanho / 2;
  const r = R - 22;
  let a0 = -Math.PI / 2;
  const arcos = fatias.map((x, i) => {
    const ang = (x.valor / total) * Math.PI * 2;
    const a1 = a0 + Math.max(0, ang - (fatias.length > 1 ? 0.03 : 0));
    const p = (a, rr) => `${R + rr * Math.cos(a)},${R + rr * Math.sin(a)}`;
    const grande = a1 - a0 > Math.PI ? 1 : 0;
    const d = ang >= Math.PI * 2 - 0.001 ? `M${p(0, R)}A${R},${R} 0 1 1 ${p(Math.PI, R)}A${R},${R} 0 1 1 ${p(0, R)}M${p(0, r)}A${r},${r} 0 1 0 ${p(Math.PI, r)}A${r},${r} 0 1 0 ${p(0, r)}Z`
      : `M${p(a0, R)}A${R},${R} 0 ${grande} 1 ${p(a1, R)}L${p(a1, r)}A${r},${r} 0 ${grande} 0 ${p(a0, r)}Z`;
    a0 += ang;
    return `<path d="${d}" fill="${x.cor ?? cores[i]}" fill-rule="evenodd" data-i="${i}"><title>${esc(x.rotulo)}: ${esc(f(x.valor))} (${Math.round((x.valor / total) * 100)}%)</title></path>`;
  }).join('');
  el.innerHTML = `<div style="display:flex;gap:20px;align-items:center;flex-wrap:wrap">
    <div style="position:relative;width:${tamanho}px;height:${tamanho}px;flex:none"><svg width="${tamanho}" height="${tamanho}">${arcos}</svg>
      <div style="position:absolute;inset:0;display:grid;place-content:center;text-align:center"><b style="font-size:22px;letter-spacing:-.03em">${esc(f(total === 1 && !fatias.some((x) => x.valor) ? 0 : total))}</b><small class="cinza">${esc(centro)}</small></div></div>
    <div style="display:grid;gap:8px;min-width:140px">${fatias.map((x, i) => `<div style="display:flex;gap:10px;align-items:center;font-size:12.5px"><i style="width:10px;height:10px;border-radius:3px;background:${x.cor ?? cores[i]}"></i><span style="color:var(--texto-2)">${esc(x.rotulo)}</span><b style="margin-left:auto;padding-left:12px">${esc(f(x.valor))}</b><span class="cinza" style="width:38px;text-align:right">${Math.round((x.valor / total) * 100)}%</span></div>`).join('')}</div></div>`;
}

/** Minilinha (sem eixos) para cartões. */
export function sparkline(valores, { cor = 'var(--marca)', w = 120, h = 34 } = {}) {
  if (!valores.length) return '';
  const max = Math.max(...valores, 1);
  const pts = valores.map((v, i) => `${(i * w) / Math.max(1, valores.length - 1)},${h - 2 - (v / max) * (h - 4)}`).join(' ');
  return cru(`<svg width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${cor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`);
}
