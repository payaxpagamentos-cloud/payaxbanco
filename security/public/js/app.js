// Manager Security — app (SPA com rotas por hash). Estado do usuário em memória + token no localStorage.
import { api, getToken, setToken } from './api.js';
import { h, limpar, toast, icones } from './ui.js';
import { telaLogin } from './telas/login.js';
import { telaPainel } from './telas/painel.js';
import { telaClientes } from './telas/clientes.js';
import { telaAlvos } from './telas/alvos.js';
import { telaAutorizacoes } from './telas/autorizacoes.js';
import { telaScans, telaScanDetalhe } from './telas/scans.js';
import { telaEscudo } from './telas/escudo.js';

export const estado = { usuario: null };
export const pode = (perm) => estado.usuario?.permissoes?.includes(perm);

const MENU = [
  { rota: 'painel', titulo: 'Painel', icone: 'painel' },
  { rota: 'clientes', titulo: 'Clientes', icone: 'clientes' },
  { rota: 'alvos', titulo: 'Alvos', icone: 'alvos' },
  { rota: 'autorizacoes', titulo: 'Autorizações', icone: 'autorizacoes' },
  { rota: 'scans', titulo: 'Scans', icone: 'scans' },
  { rota: 'escudo', titulo: 'Escudo', icone: 'escudo' },
];

const ROTAS = {
  painel: telaPainel, clientes: telaClientes, alvos: telaAlvos,
  autorizacoes: telaAutorizacoes, scans: telaScans, escudo: telaEscudo,
};

function partesHash() {
  const limpo = (location.hash || '#/painel').replace(/^#\/?/, '');
  return limpo.split('/').filter(Boolean); // ex.: ['scans','5']
}

export function irPara(rota) { location.hash = `#/${rota}`; }

function montarShell() {
  const raiz = document.getElementById('raiz');
  limpar(raiz);
  const u = estado.usuario;
  const nav = h('nav', {}, MENU.map((m) => h('a', {
    href: `#/${m.rota}`, dataset: { rota: m.rota },
    html: `${icones[m.icone]}<span>${m.titulo}</span>`,
  })));
  const conteudo = h('main', { class: 'conteudo', id: 'conteudo' });
  const lateral = h('aside', { class: 'lateral' }, [
    h('div', { class: 'topo' }, [
      h('img', { src: 'img/logo.svg', alt: '' }),
      h('div', {}, [h('b', { text: 'Manager' }), h('small', { text: 'SECURITY' })]),
    ]),
    nav,
    h('div', { class: 'rodape' }, [
      h('div', { class: 'usuario', text: u.nome }),
      h('div', { class: 'org', text: `${u.organizacao_nome} · ${u.perfil_nome}` }),
      h('button', { class: 'btn fantasma pequeno', html: `${icones.sair}<span>Sair</span>`, onclick: sair }),
    ]),
  ]);
  raiz.append(h('div', { class: 'app' }, [lateral, conteudo]));
}

function marcarMenu(rota) {
  document.querySelectorAll('.lateral nav a').forEach((a) => a.classList.toggle('ativo', a.dataset.rota === rota));
}

async function render() {
  if (!estado.usuario) {
    if (!getToken()) return telaLogin(iniciar);
    try { estado.usuario = (await api.get('auth/me')).usuario; } catch { setToken(''); return telaLogin(iniciar); }
  }
  if (!document.querySelector('.app')) montarShell();
  const [rota = 'painel', ...resto] = partesHash();
  const conteudo = document.getElementById('conteudo');
  if (!ROTAS[rota] && rota !== 'scans') { irPara('painel'); return; }
  marcarMenu(rota === 'scans' && resto.length ? 'scans' : rota);
  limpar(conteudo);
  conteudo.append(h('div', { class: 'carregando', text: 'Carregando…' }));
  try {
    if (rota === 'scans' && resto.length) await telaScanDetalhe(conteudo, Number(resto[0]));
    else await ROTAS[rota](conteudo);
  } catch (e) {
    limpar(conteudo);
    conteudo.append(h('div', { class: 'vazio' }, [h('p', { text: e.message || 'Não foi possível carregar.' })]));
  }
}

export async function iniciar(usuario) {
  estado.usuario = usuario;
  if (!location.hash || location.hash === '#/entrar') location.hash = '#/painel';
  montarShell();
  render();
}

function sair() {
  setToken('');
  estado.usuario = null;
  location.hash = '#/entrar';
  location.reload();
}

window.addEventListener('hashchange', render);
render();
