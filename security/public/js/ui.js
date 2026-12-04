// Helpers de interface: criação de elementos, toasts, modais, formatação e ícones.

export function h(tag, attrs = {}, filhos = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const f of [].concat(filhos)) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f.nodeType ? f : document.createTextNode(String(f)));
  }
  return el;
}

export function limpar(no) { while (no.firstChild) no.removeChild(no.firstChild); return no; }
export const esc = (t) => String(t ?? '');

export function toast(msg, tipo = '') {
  const t = h('div', { class: `toast ${tipo}`, text: msg });
  document.getElementById('toasts').append(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, tipo === 'erro' ? 6000 : 3500);
}

// Modal: devolve { fechar }. conteudo é um nó; rodape um array de botões.
export function modal({ titulo, conteudo, rodape = [], largo = false }) {
  const cortina = h('div', { class: 'cortina' });
  const fechar = () => cortina.remove();
  cortina.addEventListener('mousedown', (e) => { if (e.target === cortina) fechar(); });
  document.addEventListener('keydown', function esc2(e) { if (e.key === 'Escape') { fechar(); document.removeEventListener('keydown', esc2); } });
  const m = h('div', { class: `modal ${largo ? 'largo' : ''}` }, [
    h('header', {}, [h('h3', { text: titulo }), h('button', { class: 'fechar', html: '&times;', onclick: fechar, title: 'Fechar' })]),
    h('div', { class: 'corpo' }, conteudo),
    rodape.length ? h('footer', {}, rodape) : null,
  ]);
  cortina.append(m);
  document.body.append(cortina);
  return { fechar, cortina };
}

export function confirmar({ titulo = 'Confirmar', texto, rotulo = 'Confirmar', perigo = false }) {
  return new Promise((resolve) => {
    let decidido = false;
    const m = modal({
      titulo,
      conteudo: h('p', { text: texto }),
      rodape: [
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => { m.fechar(); resolve(false); } }),
        h('button', { class: `btn ${perigo ? 'perigo' : ''}`, text: rotulo, onclick: () => { decidido = true; m.fechar(); resolve(true); } }),
      ],
    });
    m.cortina.addEventListener('mousedown', (e) => { if (e.target === m.cortina && !decidido) resolve(false); });
  });
}

// ---- Formatação ----
export const fmtData = (iso, fuso) => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—';
export const fmtDataCurta = (iso, fuso) => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, dateStyle: 'short' }).format(new Date(iso)) : '—';
export function haQuanto(iso) {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'agora mesmo';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 2592000) return `há ${Math.floor(s / 86400)} d`;
  return fmtDataCurta(iso);
}

export const SEV_NOME = { critica: 'Crítica', alta: 'Alta', media: 'Média', baixa: 'Baixa', info: 'Info' };
export function seloSeveridade(s) { return h('span', { class: `selo sev-${s}`, text: SEV_NOME[s] || s }); }

export const STATUS_SCAN = {
  na_fila: ['Na fila', 'amarelo'], executando: ['Executando', 'azul'], concluido: ['Concluído', 'verde'],
  falhou: ['Falhou', 'vermelho'], cancelado: ['Cancelado', 'cinza'],
};
export function pontoStatus(status) {
  const [nome, cor] = STATUS_SCAN[status] || [status, 'cinza'];
  return h('span', {}, [h('span', { class: `ponto ${cor}`, style: 'margin-right:7px' }), nome]);
}

// ---- Ícones (traço, herdam cor) ----
const I = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const icones = {
  painel: I('<rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/>'),
  clientes: I('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'),
  alvos: I('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>'),
  autorizacoes: I('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/>'),
  scans: I('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'),
  escudo: I('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>'),
  sair: I('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>'),
  mais: I('<path d="M12 5v14M5 12h14"/>'),
  alerta: I('<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>'),
  ok: I('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m22 4-10 10.01L9 11"/>'),
  raio: I('<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>'),
  lupa: I('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>'),
  doc: I('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>'),
  vazio: I('<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>'),
};
