/* Utilidades de tela: modelos HTML com escape, formatação, avisos, modais, gaveta e ícones. */
class Cru { constructor(s) { this.s = s; } toString() { return this.s; } }
export const cru = (s) => new Cru(String(s ?? ''));
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v) => (v instanceof Cru ? v.s : Array.isArray(v) ? v.map(fmt).join('') : v === null || v === undefined || v === false ? '' : esc(v));
/** Modelo HTML: tudo o que é interpolado é escapado, exceto cru(...) e outros html`...`. */
export const html = (partes, ...vals) => cru(partes.reduce((a, p, i) => a + p + (i < vals.length ? fmt(vals[i]) : ''), ''));
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export function pintar(el, tpl) { el.innerHTML = tpl instanceof Cru || Array.isArray(tpl) ? fmt(tpl) : String(tpl ?? ''); animarContadores(el); return el; }

/* ------------------------------ Formatação ------------------------------ */
export const moeda = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export function moedaCurta(c) {
  const v = Number(c || 0) / 100;
  if (Math.abs(v) >= 1e6) return `R$ ${(v / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} mi`;
  if (Math.abs(v) >= 1e4) return `R$ ${(v / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return moeda(c);
}
export const num = (n) => Number(n || 0).toLocaleString('pt-BR');
export const pct = (bp, casas = 1) => `${(Number(bp || 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
export const data = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
export const dataHora = (d) => (d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const hora = (d) => (d ? new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');
export function relativo(d) {
  if (!d) return 'nunca';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 86400 * 30) return `há ${Math.floor(s / 86400)} d`;
  return data(d);
}
export const doc = (d) => { const x = String(d ?? '').replace(/\D/g, ''); return x.length === 11 ? x.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : x.length === 14 ? x.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : x; };
export const fone = (t) => { const d = String(t ?? '').replace(/\D/g, '').replace(/^55/, ''); return d.length === 11 ? d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3') : d.length === 10 ? d.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3') : t ?? ''; };
export const hojeISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const iniciais = (n) => String(n ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
export const reais = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',');

/** Contadores animados: <b data-contar="12345" data-formato="moeda|num|pct|curta">. */
export function animarContadores(raiz) {
  const reduzir = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const el of raiz.querySelectorAll('[data-contar]')) {
    const alvo = Number(el.dataset.contar);
    const f = { moeda, num, pct: (v) => pct(v), curta: moedaCurta }[el.dataset.formato || 'num'];
    if (reduzir || !alvo) { el.textContent = f(alvo); continue; }
    const t0 = performance.now();
    const dur = 900;
    const passo = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = f(Math.round(alvo * (1 - (1 - p) ** 3)));
      if (p < 1) requestAnimationFrame(passo);
    };
    requestAnimationFrame(passo);
  }
}

/* -------------------------------- Avisos -------------------------------- */
export function aviso(msg, tipo = 'ok') {
  let box = $('.avisos');
  if (!box) { box = Object.assign(document.createElement('div'), { className: 'avisos' }); box.setAttribute('role', 'status'); document.body.append(box); }
  const el = Object.assign(document.createElement('div'), { className: `aviso ${tipo}`, textContent: msg });
  box.append(el);
  setTimeout(() => el.remove(), tipo === 'erro' ? 6000 : 3500);
}
export const erro = (e) => aviso(e?.message ?? String(e), 'erro');

/** Ação de botão com estado de carregando e aviso de erro. */
export async function agir(btn, fn) {
  btn?.classList.add('carregando');
  try { return await fn(); } catch (e) { erro(e); return undefined; } finally { btn?.classList.remove('carregando'); }
}

/* -------------------------------- Modal --------------------------------- */
/** modal({ titulo, corpo, botoes: [{ texto, classe, acao(dadosDoForm, raiz) }], largo }) → fecha quando a ação devolve algo diferente de false. */
export function modal({ titulo, corpo, botoes = [], largo = false, aoAbrir }) {
  return new Promise((resolver) => {
    const veu = document.createElement('div');
    veu.className = 'veu';
    pintar(veu, html`<form class="modal ${largo ? 'largo' : ''}" novalidate>
      <header><h2>${titulo}</h2><button type="button" class="icone-btn" data-fechar style="margin-left:auto" aria-label="Fechar">${icone('x')}</button></header>
      <div class="corpo">${corpo}</div>
      ${botoes.length ? html`<footer><button type="button" class="btn fantasma" data-fechar>Cancelar</button>${botoes.map((b, i) => html`<button type="${i === botoes.length - 1 ? 'submit' : 'button'}" class="btn ${b.classe ?? (i === botoes.length - 1 ? 'pri' : '')}" data-b="${i}">${b.texto}</button>`)}</footer>` : ''}
    </form>`);
    const form = veu.querySelector('form');
    const fechar = (v) => { veu.remove(); document.removeEventListener('keydown', esc_); resolver(v); };
    const esc_ = (e) => { if (e.key === 'Escape') fechar(null); };
    document.addEventListener('keydown', esc_);
    veu.addEventListener('mousedown', (e) => { if (e.target === veu) fechar(null); });
    veu.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => fechar(null)));
    const executar = async (i, btn) => {
      const b = botoes[i];
      if (!b.acao) return fechar(true);
      const r = await agir(btn, () => b.acao(lerForm(form), form, fechar));
      if (r !== false && r !== undefined) fechar(r);
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); executar(botoes.length - 1, form.querySelector(`[data-b="${botoes.length - 1}"]`)); });
    veu.querySelectorAll('[data-b]').forEach((btn) => btn.type === 'button' && btn.addEventListener('click', () => executar(Number(btn.dataset.b), btn)));
    document.body.append(veu);
    aoAbrir?.(form, fechar);
    form.querySelector('input:not([type=hidden]),select,textarea')?.focus();
  });
}
export const confirmar = (titulo, texto, rotulo = 'Confirmar', classe = 'pri') => modal({ titulo, corpo: html`<p style="margin:0;color:var(--texto-2)">${texto}</p>`, botoes: [{ texto: rotulo, classe, acao: () => true }] });

/** Lê os campos do formulário; checkbox vira boolean, data-num vira número, data-bp (percentual) vira pontos-base. */
export function lerForm(form) {
  const o = {};
  for (const el of form.querySelectorAll('[name]')) {
    if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; continue; }
    if (el.type === 'checkbox') {
      if (el.dataset.lista !== undefined) { (o[el.name] ??= []); if (el.checked) o[el.name].push(el.value); continue; }
      o[el.name] = el.checked; continue;
    }
    let v = el.value;
    if (el.dataset.num !== undefined) v = v === '' ? null : Number(v);
    if (el.dataset.bp !== undefined) v = v === '' ? null : Math.round(Number(String(v).replace(',', '.')) * 100);
    o[el.name] = v;
  }
  return o;
}

/* -------------------------------- Gaveta -------------------------------- */
let gavetaAtual = null;
export function gaveta(conteudo) {
  fecharGaveta();
  const veu = Object.assign(document.createElement('div'), { className: 'gaveta-veu' });
  const g = Object.assign(document.createElement('aside'), { className: 'gaveta' });
  veu.addEventListener('click', fecharGaveta);
  document.body.append(veu, g);
  gavetaAtual = { veu, g };
  if (conteudo) pintar(g, conteudo);
  return g;
}
export function fecharGaveta() { if (gavetaAtual) { gavetaAtual.veu.remove(); gavetaAtual.g.remove(); gavetaAtual = null; } }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && gavetaAtual && !document.querySelector('.veu')) fecharGaveta(); });

/* ------------------------------- Etiquetas ------------------------------ */
const ROTULOS = {
  aberto: ['Em aberto', 'amarelo'], pago: ['Pago', 'verde'], negociado: ['Negociado', 'violeta'], cancelado: ['Cancelado', ''],
  ativo: ['Ativo', 'azul'], quitado: ['Quitado', 'verde'], quebrado: ['Quebrado', 'vermelho'], cancelada: ['Cancelada', ''],
  pendente: ['Pendente', 'amarelo'], cumprida: ['Cumprida', 'verde'], quebrada: ['Quebrada', 'vermelho'],
  aguardando_prazo: ['Aguardando prazo', 'amarelo'], incluida: ['Negativado', 'vermelho'], baixa_pendente: ['Baixa pendente', 'laranja'], baixada: ['Baixado', 'verde'], falha: ['Falha', 'vermelho'],
  publicada: ['Publicada', 'azul'], acordo: ['Acordo fechado', 'violeta'], paga: ['Paga', 'verde'], retirada: ['Retirada', ''],
  fila: ['Na fila', ''], enviando: ['Enviando', 'azul'], enviada: ['Enviada', 'azul'], entregue: ['Entregue', 'verde'], lida: ['Lida', 'verde'], recebida: ['Recebida', 'violeta'],
  rascunho: ['Rascunho', ''], pausada: ['Pausada', 'amarelo'], concluida: ['Concluída', 'verde'],
  aprovada: ['Aprovada', 'azul'], executada: ['Executada', 'verde'], ignorada: ['Ignorada', ''],
  recuperado: ['Recuperado', 'verde'], devolvido: ['Devolvido', ''],
  ativa: ['Ativa', 'verde'], bloqueada: ['Bloqueada', 'vermelho'],
  liberado: ['Liberado', 'verde'], bloqueio_manual: ['Bloqueado', 'vermelho'], bloqueio_automatico: ['Bloqueio automático', 'vermelho'], financeiro_em_atraso: ['Reduzido', 'laranja'], desativado: ['Desativado', ''],
  pre_ajuizamento: ['Pré-ajuizamento', ''], notificado: ['Notificado', 'amarelo'], ajuizado: ['Ajuizado', 'azul'], citacao: ['Citação', 'azul'], audiencia: ['Audiência', 'violeta'], sentenca: ['Sentença', 'violeta'], execucao: ['Execução', 'laranja'], penhora: ['Penhora', 'vermelho'], encerrado: ['Encerrado', 'verde'],
};
export const etiqueta = (st, texto) => { const [t, c] = ROTULOS[st] ?? [st, '']; return html`<span class="bdg ${c}">${texto ?? t}</span>`; };
export const BUREAUS = { spc: 'SPC Brasil', boavista: 'Boa Vista', serasa: 'Serasa' };

export function score(s) {
  const cor = s >= 700 ? 'var(--ok)' : s >= 450 ? 'var(--alerta)' : s >= 250 ? 'var(--serio)' : 'var(--perigo)';
  const faixa = s >= 700 ? 'A' : s >= 450 ? 'B' : s >= 250 ? 'C' : 'D';
  return html`<span class="score" title="Score de recuperação ${s} (faixa ${faixa})">${faixa} <i><b style="width:${Math.round(s / 10)}%;background:${cor}"></b></i> <span class="cinza" style="font-weight:600">${s}</span></span>`;
}

/* -------------------------------- Ícones -------------------------------- */
const P = {
  painel: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  fila: '<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="16" r="3"/><path d="m20.2 18.2 1.8 1.8"/>',
  carteira: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-4-.9L3 20l1.1-4A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/>',
  acordo: '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3M3 4h8"/>',
  tarefa: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18m-12 6 2 2 4-4"/>',
  disparo: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  regua: '<path d="M12 2v20M2 12h4m12 0h4M5 5l2.5 2.5M16.5 16.5 19 19M5 19l2.5-2.5M16.5 7.5 19 5"/><circle cx="12" cy="12" r="3"/>',
  modelo: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  negativar: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  oferta: '<path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.41 0l8.6-8.6a1 1 0 0 0 0-1.41z"/><circle cx="7" cy="7" r="1.5"/>',
  notificacao: '<path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  documento: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5z"/><path d="M14 2v6h6M9 15l2 2 4-4"/>',
  ranking: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0z"/>',
  relatorio: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  equipe: '<path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/>',
  integracao: '<path d="M12 22v-5M9 8V2m6 6V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z"/>',
  config: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  auditoria: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  credor: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6"/>',
  repasse: '<path d="M7 17 17 7M7 7h10v10"/>',
  processo: '<path d="m14 13-8.5 8.5a2.12 2.12 0 0 1-3-3L11 10M16 16l6-6M8 8l6-6M9 7l8 8M21 11l-8-8"/>',
  parceiro: '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  empresa: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
  busca: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  sol: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  lua: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  mais: '<path d="M12 5v14M5 12h14"/>',
  dinheiro: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  alvo: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  alerta: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z"/><path d="M12 9v4M12 17h.01"/>',
  telefone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
  email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  sms: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>',
  bloqueio: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  raio: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  sair: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  play: '<path d="m6 3 14 9-14 9z"/>',
  pausa: '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>',
  enviar: '<path d="m22 2-7 20-4-9-9-4z"/>',
  pix: '<path d="m12 2 4.5 4.5a2 2 0 0 1 0 2.83L12 13.83 7.5 9.33a2 2 0 0 1 0-2.83zM12 10.17l4.5 4.5a2 2 0 0 1 0 2.83L12 22l-4.5-4.5a2 2 0 0 1 0-2.83z"/>',
  usuario: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  juridico: '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1zM2 16l3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1zM7 21h10M12 3v18M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
  departamento: '<path d="M2 12a10 10 0 1 0 10-10"/><path d="M12 7v5l3 3"/>',
  terceirizada: '<path d="M16 3h5v5M8 21H3v-5M21 3l-7 7M3 21l7-7"/>',
  assessoria: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 15h2M10 15h4M2 10h20"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  relogio: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  editar: '<path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  lixo: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  olho: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  sistema: '<circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4"/>',
  copiar: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
};
export const icone = (n) => cru(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] ?? P.sistema}</svg>`);

export const vazio = (texto, ic = 'busca') => html`<div class="vazio">${icone(ic)}${texto}</div>`;

export async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); aviso('Copiado.'); } catch { aviso('Não foi possível copiar.', 'erro'); }
}
