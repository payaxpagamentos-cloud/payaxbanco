import { api, sessao } from './api.js';
import { h, modal, formulario, toast, carregando, erroTela } from './ui.js';
import * as cliente from './cliente.js';
import * as agencia from './agencia.js';
import { telaSala, SETORES } from './sala.js';

const app = document.getElementById('app');
let nomeAgencia = 'Konquiste Soluções';
let salaAberta = false; // submenu da Sala de Operação aberto pelo clique

window.addEventListener('agencia:sair', () => telaLogin('Sua sessão expirou. Entre novamente.'));
window.addEventListener('hashchange', () => desenhar());

function alternarTema() {
  const novo = document.documentElement.dataset.tema === 'escuro' ? 'claro' : 'escuro';
  document.documentElement.dataset.tema = novo;
  try { localStorage.setItem('agencia.tema', novo); } catch { /* ignora */ }
}

function telaLogin(aviso) {
  document.title = nomeAgencia;
  app.replaceChildren(h('main', { class: 'login' }, h('div', { class: 'login-caixa' },
    h('img', { src: 'img/logo.png', alt: nomeAgencia, class: 'logo-login logo-claro', width: 520, height: 212 }),
    h('img', { src: 'img/logo-escuro.png', alt: nomeAgencia, class: 'logo-login logo-escuro', width: 520, height: 212 }),
    h('h1', { class: 'sr-only' }, nomeAgencia),
    h('p', { class: 'sub' }, 'Acompanhe suas campanhas, faça recargas e veja o saldo de cada campanha.'),
    aviso ? h('p', { class: 'aviso-faixa' }, aviso) : null,
    formulario([
      { nome: 'email', rotulo: 'E-mail', tipo: 'email', autocomplete: 'username', obrigatorio: true },
      { nome: 'senha', rotulo: 'Senha', tipo: 'password', autocomplete: 'current-password', obrigatorio: true },
    ], async (d) => {
      const r = await api.post('/auth/login', d);
      sessao.set(r);
      location.hash = r.usuario.perfil === 'cliente' ? '#/painel' : '#/sala';
      desenhar();
    }, { botao: 'Entrar' }))));
}

function trocarSenha() {
  modal('Trocar senha', (fechar) => formulario([
    { nome: 'atual', rotulo: 'Senha atual', tipo: 'password', autocomplete: 'current-password' },
    { nome: 'nova', rotulo: 'Nova senha (mín. 8)', tipo: 'password', autocomplete: 'new-password' },
  ], async (d) => { await api.post('/auth/senha', d); fechar(); toast('Senha alterada.'); }, { cancelar: fechar }));
}

const MENU_CLIENTE = [['painel', 'Painel'], ['campanhas', 'Campanhas'], ['recargas', 'Recargas'], ['saldos', 'Saldo das campanhas'], ['extrato', 'Extrato']];

/** Rotas: cliente em #/<tela>; agência em #/<tela-da-agência> e #/c/<id>/<tela-do-cliente>. */
function resolver(usuario) {
  const partes = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const daAgencia = usuario.perfil !== 'cliente';
  if (!daAgencia) return { tipo: 'cliente', cid: usuario.cliente_id, rota: '#/', partes };
  if (partes[0] === 'c' && /^\d+$/.test(partes[1] ?? '')) return { tipo: 'cliente', cid: Number(partes[1]), rota: `#/c/${partes[1]}/`, partes: partes.slice(2) };
  return { tipo: 'agencia', partes };
}

async function desenhar() {
  const s = sessao.get();
  if (!s?.token) return telaLogin();
  const u = s.usuario;
  const r = resolver(u);
  const admin = u.perfil === 'admin';
  const conteudo = h('main', { class: 'conteudo', id: 'conteudo', tabindex: -1 }, carregando());
  const ctx = { cid: r.cid, rota: r.rota, agencia: u.perfil !== 'cliente', admin, usuario: u, recarregar: () => desenhar() };

  let itens;
  let clienteAberto = null;
  if (u.perfil === 'cliente') {
    itens = MENU_CLIENTE.map(([k, t]) => [`#/${k}`, t, (r.partes[0] ?? 'painel') === k]);
  } else {
    itens = [['#/visao', 'Visão geral'], ['#/sala', 'Sala de Operação'], ['#/aprovacoes', 'Aprovações do portal'], ['#/clientes', 'Clientes'], ['#/usuarios', 'Usuários'],
      ...(admin ? [['#/config', 'Configurações'], ['#/auditoria', 'Atividades']] : [])].map(([k, t]) => [k, t, r.tipo === 'agencia' && `#/${r.partes[0] ?? 'visao'}` === k]);
    if (r.tipo === 'cliente') clienteAberto = MENU_CLIENTE.map(([k, t]) => [`${r.rota}${k}`, t, (r.partes[0] ?? 'painel') === k]);
  }
  const link = ([href, t, ativo, cor]) => h('a', { href, class: [ativo ? 'ativo' : null, cor ? 'submenu' : null].filter(Boolean).join(' ') || null, style: cor ? `--cor:${cor}` : null, 'aria-current': ativo ? 'page' : null }, t);
  // Sala de Operação como menu que abre e fecha: Visão geral + um item por setor.
  // Fica fechada; abre ao clicar (e já aberta quando se está numa página da sala).
  const naSala = r.tipo === 'agencia' && r.partes[0] === 'sala';
  const itensMenu = itens.map((it) => {
    if (u.perfil === 'cliente' || it[0] !== '#/sala') return link(it);
    const aberta = naSala || salaAberta;
    const sub = h('div', { class: 'submenu-lista', hidden: !aberta },
      link(['#/sala', 'Todos os setores', naSala && !r.partes[1], '#F5C400']),
      SETORES.map(([k, nome, cor]) => link([`#/sala/${k}`, nome, naSala && r.partes[1] === k, cor])));
    const botao = h('button', { type: 'button', class: `menu-grupo${naSala ? ' ativo' : ''}`, 'aria-expanded': String(aberta),
      onclick: () => {
        const abrir = sub.hidden;
        sub.hidden = !abrir;
        salaAberta = abrir;
        botao.setAttribute('aria-expanded', String(abrir));
      } }, h('span', {}, 'Sala de Operação'), h('span', { class: 'seta', 'aria-hidden': 'true' }, '›'));
    return [botao, sub];
  });
  const menu = h('nav', { class: 'lateral', 'aria-label': 'Menu' },
    h('div', { class: 'marca' }, h('img', { src: 'img/logo-escuro.png', alt: nomeAgencia, width: 520, height: 212 })),
    h('div', { class: 'menu' }, itensMenu),
    clienteAberto ? h('div', { class: 'menu menu-cliente' }, h('span', { class: 'menu-titulo', id: 'menu-cliente-nome' }, 'Cliente'), clienteAberto.map(link)) : null,
    h('div', { class: 'menu-rodape' },
      h('span', { class: 'quem' }, u.nome, h('small', {}, u.perfil === 'cliente' ? u.cliente_nome : u.perfil === 'admin' ? 'Administração' : 'Equipe')),
      h('button', { class: 'btn-texto', onclick: alternarTema }, 'Tema claro/escuro'),
      h('button', { class: 'btn-texto', onclick: trocarSenha }, 'Trocar senha'),
      h('button', { class: 'btn-texto', onclick: () => { sessao.limpar(); location.hash = ''; telaLogin(); } }, 'Sair')));
  const abrirMenu = h('button', { class: 'abrir-menu', 'aria-label': 'Abrir menu', onclick: () => document.body.classList.toggle('menu-aberto') }, '☰');
  app.replaceChildren(h('div', { class: 'layout' }, menu, h('div', { class: 'principal' }, h('header', { class: 'topo-movel' }, abrirMenu, h('span', {}, nomeAgencia)), conteudo)));
  document.body.classList.remove('menu-aberto');

  try {
    let tela;
    if (r.tipo === 'cliente') {
      const [t, id] = r.partes;
      if (ctx.agencia) {
        const { clientes } = await api.get('/agencia/clientes');
        const c = clientes.find((x) => x.id === r.cid);
        const titulo = document.getElementById('menu-cliente-nome');
        if (titulo && c) titulo.textContent = c.nome;
      }
      tela = t === 'campanhas' && id ? await cliente.telaCampanha(ctx, id)
        : t === 'campanhas' ? await cliente.telaCampanhas(ctx)
          : t === 'recargas' ? await cliente.telaRecargas(ctx)
            : t === 'saldos' ? await cliente.telaSaldos(ctx)
              : t === 'extrato' ? await cliente.telaExtrato(ctx)
                : await cliente.telaPainel(ctx);
    } else {
      const t = r.partes[0];
      tela = t === 'sala' ? await telaSala(ctx, r.partes[1] ?? null)
        : t === 'aprovacoes' ? await agencia.telaAprovacoes(ctx)
        : t === 'clientes' ? await agencia.telaClientes(ctx)
          : t === 'usuarios' ? await agencia.telaUsuarios(ctx)
            : t === 'config' && admin ? await agencia.telaConfig(ctx)
              : t === 'auditoria' && admin ? await agencia.telaAuditoria(ctx)
                : await agencia.telaVisao(ctx);
    }
    conteudo.replaceChildren(tela);
    document.title = `${document.querySelector('.conteudo h1')?.textContent ?? 'Portal'} · ${nomeAgencia}`;
  } catch (e) {
    conteudo.replaceChildren(erroTela(e));
  }
}

api.get('/publico').then((p) => { nomeAgencia = p.nome || nomeAgencia; }).catch(() => {}).finally(desenhar);
