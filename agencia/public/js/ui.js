/** Utilitários de tela: criação de elementos (sempre com textContent, nunca HTML do usuário), formatos, avisos e janelas. */

export function h(tag, attrs = {}, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') throw new Error('Use filhos, não HTML.');
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat(Infinity)) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  }
  return el;
}

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const inteiro = new Intl.NumberFormat('pt-BR');
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

export const fmt = {
  reais: (c) => (c === null || c === undefined ? '—' : moeda.format(c / 100)),
  num: (n) => (n === null || n === undefined ? '—' : inteiro.format(Math.round(n))),
  pct: (f) => (f === null || f === undefined ? '—' : `${decimal.format(f * 100)}%`),
  vezes: (f) => (f === null || f === undefined ? '—' : `${decimal.format(f)}x`),
  data: (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—'),
  dataHora: (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—'),
  /** "1.234,56" para campos de valor. */
  campo: (c) => (c === null || c === undefined ? '' : decimal.format(c / 100)),
};

export const PLATAFORMAS = { meta: 'Meta (Facebook/Instagram)', google: 'Google Ads', tiktok: 'TikTok Ads', pinterest: 'Pinterest Ads', linkedin: 'LinkedIn Ads', outra: 'Outra' };
export const STATUS_CAMPANHA = { rascunho: 'Rascunho', ativa: 'Ativa', pausada: 'Pausada', encerrada: 'Encerrada' };
export const STATUS_PEDIDO = { pendente: 'Aguardando', confirmada: 'Confirmada', aprovada: 'Aprovada', recusada: 'Recusada', cancelada: 'Cancelada' };
export const ALERTAS = { acabando: 'Saldo acabando', sem_saldo: 'Sem saldo', excedido: 'Gasto acima do saldo' };

export function selo(texto, tipo = 'neutro') {
  return h('span', { class: `selo selo-${tipo}` }, texto);
}
export const seloStatus = (s) => selo(STATUS_CAMPANHA[s] ?? STATUS_PEDIDO[s] ?? s,
  { ativa: 'ok', confirmada: 'ok', aprovada: 'ok', pausada: 'aviso', pendente: 'aviso', recusada: 'erro', cancelada: 'neutro', encerrada: 'neutro', rascunho: 'neutro' }[s] ?? 'neutro');

export function toast(msg, tipo = 'ok') {
  let area = document.querySelector('.toasts');
  if (!area) document.body.append(area = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast toast-${tipo}` }, msg);
  area.append(t);
  setTimeout(() => t.remove(), 4500);
}

/** Janela modal. conteudo: elemento ou função (fechar) => elemento. */
export function modal(titulo, conteudo, { largura = 520, classe = '' } = {}) {
  const anterior = document.activeElement;
  const fundo = h('div', { class: 'modal-fundo' });
  const fechar = () => { fundo.remove(); document.removeEventListener('keydown', esc); anterior?.focus?.(); };
  // Esc fecha só a janela de cima (ex.: o vídeo aberto por cima da entrega).
  const esc = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-fundo')].pop() === fundo) fechar(); };
  const caixa = h('div', { class: `modal ${classe}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-label': titulo, style: `max-width:${largura}px` },
    h('div', { class: 'modal-topo' }, h('h2', {}, titulo), h('button', { class: 'btn-icone', 'aria-label': 'Fechar', onclick: fechar }, '✕')),
    h('div', { class: 'modal-corpo' }, typeof conteudo === 'function' ? conteudo(fechar) : conteudo));
  fundo.append(caixa);
  // Clique fora NÃO fecha (a barra de rolagem conta como "fora" em alguns navegadores e o texto digitado se perderia).
  // Fecha pelo X, pela tecla Esc ou por Cancelar.
  document.addEventListener('keydown', esc);
  document.body.append(fundo);
  caixa.querySelector('input, select, textarea, button:not(.btn-icone)')?.focus();
  return fechar;
}

/**
 * Escolha de arquivos com botão próprio (o do navegador vem em inglês em alguns aparelhos) e a lista do que foi escolhido.
 * Devolve { el, entrada }; dentro de um formulario() os arquivos vão em dados[nome] (lista de File).
 */
export function escolherArquivos({ id, nome, aceitar, multiplo = true, texto = '📎 Escolher arquivos', solto = false } = {}) {
  const entrada = h('input', { id, name: nome, type: 'file', multiple: multiplo, accept: aceitar, 'data-arquivo': '1', class: 'arquivo-oculto' });
  const lista = h('span', { class: 'arquivo-lista' }, 'Nenhum arquivo escolhido');
  entrada.addEventListener('change', () => {
    const nomes = [...entrada.files].map((f) => `${f.name} (${f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`})`);
    lista.textContent = nomes.length ? nomes.join(' · ') : 'Nenhum arquivo escolhido';
  });
  // Dentro de um <label> do formulário vira <span> (label dentro de label não vale); "solto" é o próprio <label>.
  return { entrada, el: h(solto ? 'label' : 'span', { class: 'arquivo-escolha' }, entrada, h('span', { class: 'btn btn-pequeno', 'aria-hidden': 'true' }, texto), lista) };
}

/**
 * Formulário simples. campos: [{ nome, rotulo, tipo, opcoes, valor, ajuda, obrigatorio }].
 * enviar(dados) pode lançar erro: a mensagem aparece no formulário.
 */
export function formulario(campos, enviar, { botao = 'Salvar', cancelar } = {}) {
  const erro = h('p', { class: 'form-erro', role: 'alert' });
  const form = h('form', { class: 'form', novalidate: true });
  for (const c of campos) {
    const id = `f-${c.nome}-${Math.random().toString(36).slice(2, 7)}`;
    let campo;
    if (c.tipo === 'select') {
      campo = h('select', { id, name: c.nome }, Object.entries(c.opcoes).map(([v, t]) => h('option', { value: v, selected: String(c.valor ?? '') === v }, t)));
    } else if (c.tipo === 'textarea') {
      campo = h('textarea', { id, name: c.nome, rows: c.linhas ?? 4, placeholder: c.placeholder }, c.valor ?? '');
    } else if (c.tipo === 'arquivo') {
      campo = escolherArquivos({ id, nome: c.nome, aceitar: c.aceitar }).el;
    } else {
      campo = h('input', { id, name: c.nome, type: c.tipo ?? 'text', value: c.valor ?? '', placeholder: c.placeholder, inputmode: c.inputmode, autocomplete: c.autocomplete ?? 'off', required: c.obrigatorio, step: c.step, min: c.min });
    }
    form.append(h('label', { class: c.meia ? 'campo meia' : 'campo', for: id }, h('span', {}, c.rotulo), campo, c.ajuda ? h('small', {}, c.ajuda) : null));
  }
  const btn = h('button', { class: 'btn btn-primario', type: 'submit' }, botao);
  form.append(erro, h('div', { class: 'form-acoes' }, cancelar ? h('button', { class: 'btn', type: 'button', onclick: cancelar }, 'Cancelar') : null, btn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    erro.textContent = '';
    const dados = Object.fromEntries([...new FormData(form)].filter(([, v]) => typeof v === 'string'));
    for (const inp of form.querySelectorAll('input[data-arquivo]')) dados[inp.name] = [...inp.files];
    btn.disabled = true;
    try {
      await enviar(dados);
    } catch (err) {
      erro.textContent = err.message + (err.detalhes?.erros ? `\n${err.detalhes.erros.join('\n')}` : '');
    } finally {
      btn.disabled = false;
    }
  });
  return form;
}

/** Tabela a partir de colunas [{ titulo, valor: (linha) => conteúdo, classe }]. */
export function tabela(colunas, linhas, { vazio = 'Nada por aqui ainda.', aoClicar } = {}) {
  if (!linhas.length) return h('p', { class: 'vazio' }, vazio);
  return h('div', { class: 'tabela-rolagem' }, h('table', { class: 'tabela' },
    h('thead', {}, h('tr', {}, colunas.map((c) => h('th', { class: c.classe }, c.titulo)))),
    h('tbody', {}, linhas.map((l) => h('tr', aoClicar ? { class: 'clicavel', tabindex: 0, onclick: () => aoClicar(l), onkeydown: (e) => { if (e.key === 'Enter') aoClicar(l); } } : {},
      colunas.map((c) => h('td', { class: c.classe, 'data-rotulo': c.titulo }, c.valor(l))))))));
}

export function cartao(titulo, ...filhos) {
  return h('section', { class: 'cartao' }, titulo ? h('h3', { class: 'cartao-titulo' }, titulo) : null, ...filhos);
}

/** Indicador com variação em relação ao período anterior. melhorSobe=false para custos (CPC, CPA). */
export function kpi(rotulo, valor, atual, anterior, { melhorSobe = true, dica } = {}) {
  let variacao = null;
  if (atual !== null && atual !== undefined && anterior) {
    const v = (atual - anterior) / anterior;
    const bom = melhorSobe ? v >= 0 : v <= 0;
    variacao = h('span', { class: `kpi-var ${Math.abs(v) < 0.005 ? '' : bom ? 'bom' : 'ruim'}` }, `${v >= 0 ? '▲' : '▼'} ${Math.abs(v * 100).toFixed(1).replace('.', ',')}%`);
  }
  return h('div', { class: 'kpi', title: dica }, h('span', { class: 'kpi-rotulo' }, rotulo), h('strong', { class: 'kpi-valor' }, valor), variacao);
}

export const carregando = () => h('p', { class: 'carregando' }, 'Carregando…');
export const erroTela = (err) => h('div', { class: 'cartao erro-tela' }, h('strong', {}, 'Não foi possível carregar.'), h('p', {}, err.message));

export async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); toast('Copiado.'); } catch { toast('Não foi possível copiar: selecione e copie manualmente.', 'erro'); }
}

/** Data de hoje e de N dias atrás, 'AAAA-MM-DD', no fuso do navegador. */
export function diasAtras(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
