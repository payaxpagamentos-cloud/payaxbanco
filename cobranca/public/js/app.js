/* Manager Cob — login, casca (menu lateral + topo), roteador por hash e paleta de comandos. */
import { api, sessao } from './api.js';
import { html, cru, esc, pintar, $, $$, icone, iniciais, moeda, aviso, erro, agir, modal, fecharGaveta } from './ui.js';

const PLATAFORMA = ['master', 'suporte'];
const GESTAO = ['master', 'suporte', 'gestor'];
const SUPERVISAO = [...GESTAO, 'supervisor'];

/** Estado global da sessão: usuário logado e contexto da empresa aberta. */
export const estado = { usuario: null, ctx: null, eid: null };

/* ------------------------------------------------------------------ Menu */
// Cada item: rota, rótulo, ícone, e a condição para aparecer (perfil, módulo contratado, modalidade da empresa).
const MENU = [
  { grupo: 'Operação' },
  { r: 'painel', t: 'Centro de comando', i: 'painel' },
  { r: 'fila', t: 'Minha fila', i: 'fila' },
  { r: 'carteira', t: 'Carteira', i: 'carteira' },
  { r: 'atendimento', t: 'Atendimento', i: 'chat', mod: 'whatsapp', badge: 'conversas' },
  { r: 'acordos', t: 'Acordos e promessas', i: 'acordo', mod: 'acordos' },
  { r: 'tarefas', t: 'Tarefas', i: 'tarefa', badge: 'tarefas' },
  { grupo: 'Automação' },
  { r: 'disparos', t: 'Disparos em massa', i: 'disparo', mod: 'disparos', perfis: SUPERVISAO },
  { r: 'regua', t: 'Régua de cobrança', i: 'regua', mod: 'regua' },
  { r: 'modelos', t: 'Modelos de mensagem', i: 'modelo' },
  { grupo: 'Birôs e extrajudicial' },
  { r: 'negativacoes', t: 'Negativações', i: 'negativar', mod: 'negativacao' },
  { r: 'ofertas', t: 'Ofertas nos birôs', i: 'oferta', mod: 'ofertas' },
  { r: 'notificacoes', t: 'Notificação extrajudicial', i: 'documento', mod: 'notificacoes' },
  { grupo: 'Modalidade', classe: 'modalidade', modalidades: ['assessoria', 'juridico', 'terceirizada'] },
  { r: 'credores', t: 'Credores', i: 'credor', modalidades: ['assessoria', 'juridico'] },
  { r: 'repasses', t: 'Prestação de contas', i: 'repasse', modalidades: ['assessoria', 'juridico'], perfis: SUPERVISAO },
  { r: 'processos', t: 'Processos e prazos', i: 'juridico', modalidades: ['juridico'] },
  { r: 'parceiros', t: 'Assessorias parceiras', i: 'parceiro', modalidades: ['terceirizada'] },
  { grupo: 'Gestão' },
  { r: 'ranking', t: 'Ranking', i: 'ranking' },
  { r: 'comissoes', t: 'Comissões', i: 'dinheiro', mod: 'comissoes' },
  { r: 'relatorios', t: 'Relatórios', i: 'relatorio', perfis: SUPERVISAO },
  { r: 'equipe', t: 'Equipe', i: 'equipe', perfis: SUPERVISAO },
  { grupo: 'Administração', perfis: GESTAO },
  { r: 'integracoes', t: 'Integrações', i: 'integracao', perfis: GESTAO },
  { r: 'configuracoes', t: 'Configurações', i: 'config', perfis: GESTAO },
  { r: 'auditoria', t: 'Auditoria', i: 'auditoria', perfis: GESTAO },
];
const MENU_MASTER = [
  { grupo: 'Plataforma' },
  { r: 'painel', t: 'Visão geral', i: 'painel' },
  { r: 'empresas', t: 'Empresas clientes', i: 'empresa' },
  { r: 'usuarios', t: 'Usuários', i: 'usuario' },
  { r: 'auditoria', t: 'Auditoria', i: 'auditoria' },
];

const visivel = (it) => {
  const u = estado.usuario;
  const c = estado.ctx;
  if (it.perfis && !it.perfis.includes(u.perfil)) return false;
  if (it.mod && !c?.modulos?.[it.mod]) return false;
  if (it.modalidades && !it.modalidades.includes(c?.empresa?.modalidade)) return false;
  return true;
};
function itensMenu() {
  const fonte = estado.eid ? MENU : MENU_MASTER;
  const out = [];
  for (const it of fonte) {
    if (!visivel(it)) continue;
    if (it.grupo && out.length && out[out.length - 1].grupo) out.pop();
    out.push(it);
  }
  if (out.length && out[out.length - 1].grupo) out.pop();
  return out;
}

/* ---------------------------------------------------------------- Telas */
// Carregadas sob demanda: cada módulo exporta funções (el, ctx) => Promise.
const TELAS = {
  painel: ['painel', 'painel'], fila: ['carteira', 'fila'], carteira: ['carteira', 'carteira'], atendimento: ['atendimento', 'atendimento'],
  acordos: ['acordos', 'acordos'], tarefas: ['acordos', 'tarefas'], disparos: ['automacao', 'disparos'], regua: ['automacao', 'regua'], modelos: ['automacao', 'modelos'],
  negativacoes: ['biros', 'negativacoes'], ofertas: ['biros', 'ofertas'], notificacoes: ['biros', 'notificacoes'],
  credores: ['modalidades', 'credores'], repasses: ['modalidades', 'repasses'], processos: ['modalidades', 'processos'], parceiros: ['modalidades', 'parceiros'],
  ranking: ['gestao', 'ranking'], comissoes: ['gestao', 'comissoes'], relatorios: ['gestao', 'relatorios'], equipe: ['gestao', 'equipe'], auditoria: ['gestao', 'auditoria'],
  integracoes: ['configuracao', 'integracoes'], configuracoes: ['configuracao', 'configuracoes'],
};
const TELAS_MASTER = { painel: ['master', 'painel'], empresas: ['master', 'empresas'], usuarios: ['master', 'usuarios'], auditoria: ['master', 'auditoria'] };

/** Lê a rota: #/master/x  ou  #/e/:eid/x?param=1 */
function rotaAtual() {
  const [caminho, busca = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const partes = caminho.split('/').filter(Boolean);
  const params = Object.fromEntries(new URLSearchParams(busca));
  if (partes[0] === 'e' && Number(partes[1])) return { eid: Number(partes[1]), tela: partes[2] || 'painel', arg: partes[3], params };
  if (partes[0] === 'master') return { eid: null, tela: partes[1] || 'painel', arg: partes[2], params };
  return null;
}
export const ir = (tela, params) => { location.hash = `${estado.eid ? `#/e/${estado.eid}` : '#/master'}/${tela}${params ? `?${new URLSearchParams(params)}` : ''}`; };
export const E = (p) => `/empresas/${estado.eid}${p}`;
export const pode = (lista) => lista.includes(estado.usuario?.perfil);
export const PERFIS = { PLATAFORMA, GESTAO, SUPERVISAO };

/* ---------------------------------------------------------------- Login */
function telaLogin() {
  document.title = 'Entrar · Manager Cob';
  pintar($('#app'), html`<div class="login">
    <section class="login-arte">
      <span class="logo"><i>M</i><span>Manager Cob<small>CRM de cobrança</small></span></span>
      <div class="login-texto">
        <h1>Sua cobrança organizada em um só lugar.</h1>
        <p>WhatsApp, régua automática, negativação, acordos e acompanhamento da equipe, com tudo à vista do gestor.</p>
      </div>
      <small class="cinza">© Manager Cob</small>
    </section>
    <section class="login-form">
      <form id="f-login" novalidate>
        <div><h2>Entrar</h2><p class="cinza" style="margin:0">Use o e-mail e a senha que o seu gestor cadastrou.</p></div>
        <label class="campo"><span>E-mail</span><input class="in" name="email" type="email" autocomplete="username" required></label>
        <label class="campo"><span>Senha</span><input class="in" name="senha" type="password" autocomplete="current-password" required></label>
        <button class="btn pri" style="height:44px;justify-content:center">Entrar</button>
        <p class="cinza" style="font-size:12px;margin:0">Demonstração: <b>master@managercob.com.br</b> / master123 · <b>gestor@conectafibra.com.br</b> / demo1234</p>
      </form>
    </section>
  </div>`);
  const f = $('#f-login');
  f.email.focus();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    agir(f.querySelector('button'), async () => {
      const r = await api.post('/auth/login', { email: f.email.value, senha: f.senha.value });
      sessao.set(r);
      estado.usuario = r.usuario;
      location.hash = r.usuario.empresa_id ? `#/e/${r.usuario.empresa_id}/${r.usuario.perfil === 'cobrador' ? 'fila' : 'painel'}` : '#/master/painel';
      iniciar();
    });
  });
}

/* ---------------------------------------------------------------- Casca */
let cascaDe = null; // chave do que está desenhado (master ou empresa N) para não redesenhar o menu à toa
function desenharCasca() {
  const chave = estado.eid ? `e${estado.eid}` : 'master';
  if (cascaDe === chave && $('.shell')) return;
  cascaDe = chave;
  const u = estado.usuario;
  const c = estado.ctx;
  const plataforma = PLATAFORMA.includes(u.perfil);
  pintar($('#app'), html`<div class="shell">
    <nav class="lateral" aria-label="Menu">
      <a class="logo" href="${estado.eid ? `#/e/${estado.eid}/painel` : '#/master/painel'}"><i>M</i><span>Manager Cob<small>${estado.eid ? 'CRM de cobrança' : 'Master'}</small></span></a>
      ${estado.eid ? html`<div class="empresa-chip"><b title="${c.empresa.nome}">${c.empresa.nome}</b><span>${c.empresa.modalidade_nome}</span>${plataforma ? html`<br><a href="#/master/empresas">← Voltar ao painel master</a>` : ''}</div>` : ''}
      <div id="menu"></div>
    </nav>
    <div class="principal">
      <header class="topo">
        <button class="icone-btn menu-movel" id="b-menu" aria-label="Abrir menu">${icone('menu')}</button>
        <div class="trilha" id="trilha"></div>
        <button class="busca-btn" id="b-busca">${icone('busca')} <span>${estado.eid ? 'Buscar cliente, CPF, ação…' : 'Buscar empresa ou ação…'}</span><kbd>Ctrl K</kbd></button>
        <span class="vivo" title="Régua e fila de envio rodando no servidor">Ao vivo</span>
        <button class="icone-btn" id="b-tema" aria-label="Alternar tema claro/escuro">${icone(document.documentElement.dataset.tema === 'claro' ? 'lua' : 'sol')}</button>
        <button class="avatar" id="b-perfil" title="${u.nome} (${u.perfil})">${iniciais(u.nome)}</button>
      </header>
      <main class="conteudo" id="conteudo"></main>
    </div>
  </div>`);
  $('#b-menu').onclick = () => $('.lateral').classList.toggle('aberta');
  $('#b-busca').onclick = abrirPaleta;
  $('#b-tema').onclick = alternarTema;
  $('#b-perfil').onclick = menuPerfil;
}

function desenharMenu(tela) {
  const base = estado.eid ? `#/e/${estado.eid}` : '#/master';
  const b = estado.ctx?.badges ?? {};
  pintar($('#menu'), itensMenu().map((it) => (it.grupo
    ? html`<div class="grupo ${it.classe ?? ''}">${it.grupo === 'Modalidade' ? estado.ctx.empresa.modalidade_nome : it.grupo}</div>`
    : html`<a class="item ${it.r === tela ? 'ativo' : ''}" href="${base}/${it.r}">${icone(it.i)}<span>${it.t}</span>${it.badge && b[it.badge] ? html`<span class="cont">${b[it.badge] > 99 ? '99+' : b[it.badge]}</span>` : ''}</a>`)));
  const item = itensMenu().find((x) => x.r === tela);
  pintar($('#trilha'), html`<span>${estado.eid ? estado.ctx.empresa.nome : 'Plataforma'}</span><span>/</span><b>${item?.t ?? tela}</b>`);
  document.title = `${item?.t ?? 'Início'} · Manager Cob`;
}

export async function atualizarBadges() {
  if (!estado.eid) return;
  try {
    const c = await api.get(E('/contexto'));
    estado.ctx.badges = c.badges;
    const r = rotaAtual();
    if (r) desenharMenu(r.tela);
  } catch { /* silencioso */ }
}

function alternarTema() {
  const claro = document.documentElement.dataset.tema !== 'claro';
  if (claro) document.documentElement.dataset.tema = 'claro'; else delete document.documentElement.dataset.tema;
  try { localStorage.setItem('managercob.tema', claro ? 'claro' : 'escuro'); } catch { /* ignora */ }
  pintar($('#b-tema'), icone(claro ? 'lua' : 'sol'));
  window.dispatchEvent(new CustomEvent('cob:tema'));
  const r = rotaAtual();
  if (r) navegar(); // redesenha gráficos com as cores do tema
}

function menuPerfil() {
  const u = estado.usuario;
  modal({
    titulo: u.nome,
    corpo: html`<dl class="kv"><dt>E-mail</dt><dd>${u.email}</dd><dt>Perfil</dt><dd>${u.perfil}</dd>${estado.ctx ? html`<dt>Empresa</dt><dd>${estado.ctx.empresa.nome}</dd>` : ''}</dl>
      <div class="separador" style="margin:16px 0"></div>
      <div class="form"><b>Trocar senha</b><div class="linha"><label class="campo"><span>Senha atual</span><input class="in" type="password" name="atual" autocomplete="current-password"></label>
      <label class="campo"><span>Nova senha</span><input class="in" type="password" name="nova" autocomplete="new-password"><small>Mínimo de 8 caracteres.</small></label></div></div>`,
    botoes: [
      { texto: 'Sair', classe: 'perigo', acao: () => { sair(); return true; } },
      { texto: 'Salvar senha', acao: async (d) => { await api.post('/auth/senha', d); aviso('Senha alterada.'); return true; } },
    ],
  });
}

function sair() {
  sessao.limpar();
  estado.usuario = null; estado.ctx = null; estado.eid = null; cascaDe = null;
  fecharGaveta();
  location.hash = '';
  telaLogin();
}
window.addEventListener('cob:sair', () => { if (estado.usuario) { aviso('Sessão expirada. Entre de novo.', 'erro'); sair(); } });

/* ------------------------------------------------------ Paleta (Ctrl+K) */
function comandos() {
  const lista = itensMenu().filter((x) => x.r).map((x) => ({ t: x.t, i: x.i, sub: 'Ir para', fazer: () => ir(x.r) }));
  lista.push({ t: 'Alternar tema claro/escuro', i: 'sol', sub: 'Ação', fazer: alternarTema });
  if (estado.eid) {
    lista.push({ t: 'Novo cliente', i: 'mais', sub: 'Ação', fazer: () => import('./telas/carteira.js').then((m) => m.novoCliente()) });
    if (estado.ctx.modulos.disparos && pode(SUPERVISAO)) lista.push({ t: 'Nova campanha de disparo', i: 'disparo', sub: 'Ação', fazer: () => ir('disparos', { nova: 1 }) });
  }
  lista.push({ t: 'Sair', i: 'sair', sub: 'Ação', fazer: sair });
  return lista;
}
function abrirPaleta() {
  if ($('.paleta')) return;
  const veu = Object.assign(document.createElement('div'), { className: 'veu' });
  veu.style.alignItems = 'flex-start';
  veu.style.paddingTop = '12vh';
  pintar(veu, html`<div class="paleta" role="dialog" aria-label="Paleta de comandos"><input placeholder="${estado.eid ? 'Nome, CPF/CNPJ, WhatsApp ou comando…' : 'Comando…'}" aria-label="Buscar"><ul></ul></div>`);
  document.body.append(veu);
  const inp = $('input', veu);
  const ul = $('ul', veu);
  let itens = [];
  let foco = 0;
  let seq = 0;
  const fechar = () => veu.remove();
  const desenhar = () => {
    pintar(ul, itens.length ? itens.map((x, i) => html`<li class="${i === foco ? 'foco' : ''}" data-i="${i}">${icone(x.i)}<span>${x.t}</span><small>${x.sub}</small></li>`) : html`<li style="cursor:default;color:var(--texto-3)">Nada encontrado.</li>`);
    $$('li[data-i]', ul).forEach((li) => li.addEventListener('click', () => { fechar(); itens[li.dataset.i].fazer(); }));
  };
  const filtrar = async () => {
    const q = inp.value.trim().toLowerCase();
    const n = ++seq;
    const cmd = comandos().filter((x) => !q || x.t.toLowerCase().includes(q));
    itens = cmd.slice(0, 8);
    foco = 0;
    desenhar();
    if (estado.eid && q.length >= 2) {
      try {
        const cs = await api.get(E(`/busca?q=${encodeURIComponent(q)}`));
        if (n !== seq) return;
        itens = [...cs.map((c) => ({ t: c.nome, i: 'usuario', sub: `${c.cidade ?? ''} · ${moeda(c.aberto)}`, fazer: () => import('./telas/cliente.js').then((m) => m.abrirCliente(c.id)) })), ...cmd.slice(0, 5)];
        desenhar();
      } catch { /* ignora */ }
    }
  };
  inp.addEventListener('input', filtrar);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { foco = Math.min(itens.length - 1, foco + 1); desenhar(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { foco = Math.max(0, foco - 1); desenhar(); e.preventDefault(); }
    if (e.key === 'Enter' && itens[foco]) { fechar(); itens[foco].fazer(); }
    if (e.key === 'Escape') fechar();
  });
  veu.addEventListener('mousedown', (e) => { if (e.target === veu) fechar(); });
  filtrar();
  inp.focus();
}
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && estado.usuario) { e.preventDefault(); abrirPaleta(); }
});

/* ------------------------------------------------------------- Roteador */
let navegacao = 0;
async function navegar() {
  const u = estado.usuario;
  let r = rotaAtual();
  const plataforma = PLATAFORMA.includes(u.perfil);
  if (!r || (!r.eid && !plataforma) || (r.eid && !plataforma && r.eid !== u.empresa_id)) {
    location.replace(u.empresa_id ? `#/e/${u.empresa_id}/${u.perfil === 'cobrador' ? 'fila' : 'painel'}` : '#/master/painel');
    return;
  }
  const n = ++navegacao;
  if (r.eid !== estado.eid || (r.eid && !estado.ctx)) {
    estado.eid = r.eid;
    estado.ctx = null;
    if (r.eid) {
      try { estado.ctx = await api.get(`/empresas/${r.eid}/contexto`); } catch (e) { erro(e); if (plataforma) location.replace('#/master/empresas'); return; }
    }
  }
  if (n !== navegacao) return;
  r = rotaAtual();
  const mapa = r.eid ? TELAS : TELAS_MASTER;
  let tela = r.tela;
  if (!mapa[tela] || !itensMenu().some((x) => x.r === tela)) tela = r.eid ? 'painel' : 'painel';
  desenharCasca();
  desenharMenu(tela);
  $('.lateral')?.classList.remove('aberta');
  const el = $('#conteudo');
  el.innerHTML = '<div class="carregando-tela" aria-busy="true"></div>';
  const [arquivo, fn] = mapa[tela];
  try {
    const m = await import(`./telas/${arquivo}.js`);
    if (n !== navegacao) return;
    el.innerHTML = '';
    el.className = 'conteudo';
    await m[fn](el, { ...r, tela });
  } catch (e) {
    if (n !== navegacao) return;
    console.error(e);
    pintar(el, html`<div class="vazio">${icone('alerta')}Não foi possível abrir esta tela: ${e.message}</div>`);
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => { fecharGaveta(); if (estado.usuario) navegar(); });

async function iniciar() {
  const s = sessao.get();
  if (!s?.token) return telaLogin();
  try {
    estado.usuario = (await api.get('/auth/me')).usuario;
  } catch {
    sessao.limpar();
    return telaLogin();
  }
  await navegar();
  if (!iniciar.relogio) iniciar.relogio = setInterval(atualizarBadges, 60_000);
}
iniciar();

export { cru, esc };
