import { api, sessao } from './api.js';
import { el, limpar, icone, toast, acao, iniciais, modal, campo, lerForm, dinheiro, dataBr } from './ui.js';


const PAGINAS = {
  painel: { titulo: 'Painel', icone: 'painel', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/painel.js') },
  atendimento: { titulo: 'Atendimento', icone: 'balcao', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/atendimento-balcao.js') },
  agenda: { titulo: 'Agenda do dia', icone: 'calendario', perfis: ['admin', 'recepcao', 'profissional'], mod: () => import('./paginas/agenda.js') },
  profissional: { titulo: 'Agenda por profissional', icone: 'agenda', perfis: ['admin', 'recepcao', 'profissional'], mod: () => import('./paginas/semana.js') },
  clientes: { titulo: 'Clientes', icone: 'usuarios', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/clientes.js') },
  caixa: { titulo: 'Caixa', icone: 'caixa', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/caixa.js') },
  comissoes: { titulo: 'Comissões', icone: 'dinheiro', perfis: ['admin', 'recepcao', 'profissional'], mod: () => import('./paginas/comissoes.js') },
  relatorios: { titulo: 'Relatórios', icone: 'grafico', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/relatorios.js') },
  whatsapp: { titulo: 'WhatsApp', icone: 'whatsapp', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/whatsapp.js') },
  servicos: { titulo: 'Serviços', icone: 'tesoura', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/servicos.js') },
  equipe: { titulo: 'Profissionais', icone: 'usuario', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/equipe.js') },
  produtos: { titulo: 'Produtos', icone: 'produto', perfis: ['admin', 'recepcao'], mod: () => import('./paginas/produtos.js') },
  fidelidade: { titulo: 'Fidelidade', icone: 'estrela', perfis: ['admin', 'recepcao'], modulo: 'fidelidade', mod: () => import('./paginas/fidelidade.js') },
  assinaturas: { titulo: 'Planos de assinatura', icone: 'diamante', perfis: ['admin', 'recepcao'], modulo: 'assinatura', mod: () => import('./paginas/assinaturas.js') },
  config: { titulo: 'Configurações', icone: 'config', perfis: ['admin'], mod: () => import('./paginas/config.js') },
  master: { titulo: 'Salões', icone: 'balcao', perfis: ['master'], mod: () => import('./paginas/master.js') },
  'master-mensalidades': { titulo: 'Mensalidades', menu: 'master-financeiro', icone: 'dinheiro', perfis: ['master'], mod: () => import('./paginas/master-mensalidades.js') },
  'master-planos': { titulo: 'Planos e serviços', icone: 'etiqueta', perfis: ['master'], mod: () => import('./paginas/master-planos.js') },
  'master-servidor': { titulo: 'Segurança', menu: 'master-config', icone: 'cadeado', perfis: ['master'], somenteMaster: true, mod: () => import('./paginas/master-servidor.js') },
  'master-financeiro': { titulo: 'Financeiro', icone: 'grafico', perfis: ['master'], mod: () => import('./paginas/master-financeiro.js') },
  'master-config': { titulo: 'Configuração', icone: 'config', perfis: ['master'], somenteMaster: true, mod: () => import('./paginas/master-config.js') },
};
const MENU = [
  [null, ['master', 'master-financeiro', 'master-planos', 'master-config', 'atendimento', 'painel', 'agenda', 'profissional']],
  ['Atendimento', ['clientes', 'whatsapp', 'caixa']],
  ['Gestão', ['comissoes', 'relatorios']],
  ['Cadastros', ['equipe', 'servicos', 'produtos', 'fidelidade', 'assinaturas', 'config']],
];
const PERFIS = { admin: 'Administrador', recepcao: 'Recepção', profissional: 'Profissional', master: 'Painel master' };

// Tema: escolha salva, senão o do sistema.
const temaSalvo = (() => { try { return localStorage.getItem('salao.tema'); } catch { return null; } })();
document.documentElement.dataset.tema = temaSalvo || 'claro';
const trocarTema = () => {
  const novo = document.documentElement.dataset.tema === 'claro' ? 'escuro' : 'claro';
  document.documentElement.dataset.tema = novo;
  try { localStorage.setItem('salao.tema', novo); } catch { /* sem armazenamento */ }
};

const raiz = document.getElementById('app');
let ctx = { usuario: null, salao: 'Salão', parar: null, modulos: {} };
const permitida = (k) => PAGINAS[k]?.perfis.includes(ctx.usuario.perfil) && (!PAGINAS[k].modulo || ctx.modulos[PAGINAS[k].modulo])
  && (!PAGINAS[k].somenteMaster || ctx.usuario.papel !== 'administrador');

window.addEventListener('salao:sair', () => { if (ctx.usuario) { ctx.usuario = null; toast('Sua sessão expirou. Entre novamente.', true); telaLogin(); } });

/** Logotipo Ficou Marcado: símbolo FM + nome. `salao` aparece embaixo, no menu. */
function logo(salao) {
  return el('div', { class: 'logo' }, el('img', { src: 'img/logo-fm.png', alt: '' }),
    el('div', {}, el('div', { class: 'palavra' }, 'ficou', el('br'), 'marcado'), salao ? el('span', { class: 'salao' }, salao) : null));
}

async function telaLogin() {
  ctx.parar?.();
  const pub = await api.get('/publico').catch(() => ({}));
  const lembrado = (() => { try { return localStorage.getItem('salao.ultimo_email') || ''; } catch { return ''; } })();
  const email = el('input', { name: 'email', type: 'email', autocomplete: 'username', required: true, placeholder: 'seu@email.com', value: lembrado });
  const senha = el('input', { name: 'senha', type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Digite sua senha' });
  const lembrar = el('input', { type: 'checkbox', checked: Boolean(lembrado) });
  const olho = el('button', { type: 'button', class: 'olho', 'aria-label': 'Mostrar senha', onclick: () => {
    const ver = senha.type === 'password';
    senha.type = ver ? 'text' : 'password';
    olho.setAttribute('aria-label', ver ? 'Esconder senha' : 'Mostrar senha');
    limpar(olho, icone(ver ? 'olho-fechado' : 'olho'));
  } }, icone('olho'));
  const entrar = el('button', { class: 'btn-entrar' }, 'Entrar', icone('seta'));
  const comIcone = (ic, input, extra) => el('div', { class: 'campo-icone' }, icone(ic), input, extra);
  const form = el('form', { class: 'login-form', onsubmit: (e) => {
    e.preventDefault();
    acao(entrar, async () => {
      const r = await api.post('/auth/login', { email: email.value.trim(), senha: senha.value });
      sessao.set(r, lembrar.checked);
      try { if (lembrar.checked) localStorage.setItem('salao.ultimo_email', email.value.trim()); else localStorage.removeItem('salao.ultimo_email'); } catch { /* */ }
      iniciar();
    });
  } },
  el('label', { class: 'rotulo' }, 'E-mail'), comIcone('email', email),
  el('label', { class: 'rotulo' }, 'Senha'), comIcone('cadeado', senha, olho),
  el('div', { class: 'linha entre login-opcoes' },
    el('label', { class: 'check' }, lembrar, 'Lembrar de mim'),
    el('a', { href: '#', onclick: (e) => { e.preventDefault(); ajudaLogin('senha', pub); } }, 'Esqueci minha senha')),
  entrar,
  el('a', { href: '#', class: 'ajuda', onclick: (e) => { e.preventDefault(); ajudaLogin('ajuda', pub); } }, 'Precisa de ajuda?'));
  limpar(raiz, el('div', { class: 'login-tela' },
    // Foto do salão ao fundo (alta resolução) e textos de verdade por cima: nítidos em qualquer tela.
    el('img', { class: 'login-fundo', src: 'img/login-fundo.webp', alt: '' }),
    el('section', { class: 'login-arte' },
      el('div', { class: 'login-marca' }, el('img', { src: 'img/logo-fm.png', alt: '' }), el('span', {}, 'ficou', el('br'), 'marcado')),
      el('span', { class: 'login-pilula' }, 'Para salões e barbearias'),
      el('h1', {}, 'Seu próximo sucesso já tem ', el('em', {}, 'horário.')),
      el('i', { class: 'login-traco' }),
      el('p', {}, 'Mais organização para você.', el('br'), 'Mais cuidado para seus clientes.'),
      el('div', { class: 'login-proximo', 'aria-hidden': 'true' }, el('span', { class: 'ic-cal' }, icone('calendario')),
        el('div', {}, el('b', {}, 'Próximo atendimento'), el('small', {}, '14:30 · Corte e finalização'), el('em', {}, icone('check'), 'Confirmado')))),
    el('section', { class: 'login-lado' },
      el('div', { class: 'login-cartao' },
        el('img', { class: 'simbolo', src: 'img/logo-fm.png', alt: 'Ficou Marcado' }),
        el('h2', {}, 'Bem-vindo'),
        el('p', { class: 'sub' }, pub.salao_nome && pub.salao_nome !== 'Ficou Marcado' ? `Acesse sua conta do ${pub.salao_nome}.` : 'Acesse sua conta para continuar.'),
        form),
      el('small', { class: 'copy' }, `© ${new Date().getFullYear()} Ficou Marcado`))));
  (lembrado ? senha : email).focus();
}

/** "Esqueci minha senha" e "Precisa de ajuda?": sem e-mail automático, orienta quem procurar. */
function ajudaLogin(tipo, pub) {
  const contato = pub.suporte_contato;
  modal(tipo === 'senha' ? 'Esqueci minha senha' : 'Precisa de ajuda?', (fechar) => [
    el('p', { class: 'mudo' }, tipo === 'senha'
      ? 'Peça ao administrador do seu salão para criar uma nova senha em Configurações › Usuários. Se você é o administrador, fale com o suporte do Ficou Marcado.'
      : 'Fale com o administrador do seu salão ou com o suporte do Ficou Marcado.'),
    contato ? el('p', {}, el('b', {}, 'Suporte: '), contato) : null,
    el('div', { class: 'acoes' }, el('button', { class: 'btn primario', onclick: () => fechar() }, 'Entendi')),
  ]);
}

function shell() {
  const nav = el('nav', { class: 'nav' });
  for (const [grupo, itens] of MENU) {
    const visiveis = itens.filter(permitida);
    if (!visiveis.length) continue;
    if (grupo) nav.append(el('div', { class: 'grupo' }, grupo));
    for (const k of visiveis) nav.append(el('a', { href: `#/${k}`, dataset: { pagina: k } }, icone(PAGINAS[k].icone), el('span', {}, PAGINAS[k].titulo)));
  }
  const lateral = el('aside', { class: 'lateral vidro' },
    logo(ctx.salao),
    nav,
    el('div', { class: 'rodape' },
      ctx.usuario.suporte ? el('button', { class: 'btn voltar-master', title: `Suporte no ${ctx.salao} (${ctx.usuario.suporte.nome})`, onclick: voltarAoMaster }, icone('esquerda'), 'Voltar ao painel master') : null,
      el('div', { class: 'linha', style: { flexWrap: 'nowrap', width: '100%' } },
        el('span', { class: 'avatar' }, iniciais(ctx.usuario.nome)),
        el('div', { class: 'quem' }, el('b', {}, ctx.usuario.nome), el('small', {}, ctx.usuario.papel === 'administrador' ? 'Administrador da plataforma' : PERFIS[ctx.usuario.perfil]))),
      el('div', { class: 'linha', style: { gap: '6px' } },
      el('button', { class: 'btn-icone', title: 'Tema claro/escuro', 'aria-label': 'Trocar tema', onclick: trocarTema }, icone('lua')),
      el('button', { class: 'btn-icone', title: 'Trocar senha', 'aria-label': 'Trocar senha', onclick: trocarSenha }, icone('config')),
      el('button', { class: 'btn-icone', title: 'Sair', 'aria-label': 'Sair', onclick: () => { sessao.limpar(); ctx.usuario = null; telaLogin(); } }, icone('sair')))));
  const principal = el('main', { class: 'principal', id: 'conteudo' });
  // Modo suporte: o master entrou no salão como administrador.
  const faixa = null; // modo suporte: o botão "Voltar ao painel master" fica no fim do menu
  // Mensalidade do Ficou Marcado vencendo ou em atraso (só o administrador do salão vê).
  const cob = ctx.usuario.aviso_cobranca;
  const faixaCobranca = cob ? el('div', { class: `faixa-cobranca ${cob.tipo}` }, icone('alerta'),
    el('span', {}, cob.tipo === 'atraso'
      ? [`Sua mensalidade do ${cob.plataforma || 'Ficou Marcado'} de `, el('b', {}, dinheiro(cob.valor_centavos)), ` está em atraso desde ${dataBr(cob.vencimento)}.`,
        cob.suspensao_em ? ` O acesso será suspenso em ${dataBr(cob.suspensao_em)}.` : '']
      : [`Sua mensalidade do ${cob.plataforma || 'Ficou Marcado'} de `, el('b', {}, dinheiro(cob.valor_centavos)), ` vence em ${dataBr(cob.vencimento)}.`]),
    el('button', { class: 'btn pequeno', onclick: () => modal('Como pagar', (fechar) => [
      el('p', {}, cob.instrucoes || 'Fale com o suporte do Ficou Marcado para receber os dados de pagamento.'),
      el('p', { class: 'mudo pequeno' }, 'Depois do pagamento, a confirmação é feita pela equipe do Ficou Marcado.'),
      el('div', { class: 'acoes' }, el('button', { class: 'btn primario', onclick: () => fechar() }, 'Entendi')),
    ]) }, 'Como pagar')) : null;
  lateral.addEventListener('click', (e) => { if (e.target.closest('a')) lateral.classList.remove('aberta'); });
  limpar(raiz, el('div', { class: 'shell' }, lateral, el('div', { class: 'coluna-principal' }, faixa, faixaCobranca, principal)));
  ctx.abrirMenu = () => lateral.classList.toggle('aberta');
  atualizarContador();
}

async function atualizarContador() {
  if (!['admin', 'recepcao'].includes(ctx.usuario?.perfil)) return;
  try {
    const conv = await api.get('/whatsapp/conversas');
    const n = conv.filter((c) => c.nao_lidas > 0 || c.humano).length;
    const a = document.querySelector('.nav a[data-pagina="whatsapp"]');
    a?.querySelector('.contador')?.remove();
    if (n && a) a.append(el('span', { class: 'contador' }, n));
  } catch { /* ignora */ }
}

function trocarSenha() {
  modal('Trocar senha', (fechar) => {
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(form.querySelector('.primario'), async () => { await api.post('/auth/senha', lerForm(form)); toast('Senha alterada.'); fechar(); });
    } },
    campo('Senha atual', el('input', { name: 'atual', type: 'password', required: true, autocomplete: 'current-password' })),
    campo('Nova senha', el('input', { name: 'nova', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }), 'Pelo menos 8 caracteres.'),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), el('button', { class: 'btn primario' }, 'Salvar')));
    return form;
  });
}

/** Cabeçalho padrão das páginas, com o botão do menu no celular. */
/** Abas do Financeiro do master: visão geral (entradas e saídas) e mensalidades dos salões. */
export function abasFinanceiro(atual) {
  return el('div', { class: 'abas', style: { marginBottom: '14px', width: 'fit-content', maxWidth: '100%' } },
    [['master-financeiro', 'Visão geral'], ['master-mensalidades', 'Mensalidades dos salões']].map(([k, t]) =>
      el('a', { href: `#/${k}`, class: atual === k ? 'ativo' : '', style: { textDecoration: 'none' } }, t)));
}

export function cabecalho(titulo, subtitulo, ...ferramentas) {
  return el('header', { class: 'topo' },
    el('button', { class: 'btn-icone menu-movel', 'aria-label': 'Menu', onclick: () => ctx.abrirMenu?.() }, icone('menu')),
    el('div', { class: 'titulos' }, el('h1', {}, titulo), subtitulo ? el('p', {}, subtitulo) : null),
    el('div', { class: 'ferramentas' }, ...ferramentas));
}

async function navegar() {
  if (!ctx.usuario) return;
  const [nome, ...resto] = location.hash.replace(/^#\/?/, '').split('/');
  const padrao = { profissional: 'profissional', recepcao: 'atendimento', master: 'master' }[ctx.usuario.perfil] ?? 'painel';
  const chave = permitida(nome) ? nome : padrao;
  if (chave !== nome) { location.hash = `#/${chave}`; return; }
  ctx.parar?.();
  ctx.parar = null;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('ativo', a.dataset.pagina === (PAGINAS[chave]?.menu ?? chave)));
  const alvo = document.getElementById('conteudo');
  limpar(alvo, el('div', { class: 'carregando' }, el('span', { class: 'spinner' }), 'Carregando…'));
  document.title = `${PAGINAS[chave].titulo} · Ficou Marcado`;
  try {
    const mod = await PAGINAS[chave].mod();
    const pagina = el('div', { class: 'pagina' });
    limpar(alvo, pagina);
    ctx.parar = (await mod.render(pagina, { ...ctx, args: resto, params: new URLSearchParams(location.hash.split('?')[1] ?? '') })) ?? null;
  } catch (err) {
    limpar(alvo, el('div', { class: 'cartao vidro' }, el('h3', {}, 'Não foi possível abrir esta página'), el('p', { class: 'mudo' }, err.message)));
  }
  atualizarContador();
}

const CHAVE_MASTER = 'salao.sessao.master';
/** Suporte: guarda a sessão do master e entra no salão com o token de suporte. */
export function entrarComoSuporte(token) {
  try { localStorage.setItem(CHAVE_MASTER, JSON.stringify(sessao.get())); } catch { /* */ }
  sessao.set({ token });
  ctx.parar?.();
  ctx.usuario = null; // evita que a página atual recarregue com o token novo antes da troca
  location.hash = '#/painel';
  iniciar();
}
function voltarAoMaster() {
  let master = null;
  try { master = JSON.parse(localStorage.getItem(CHAVE_MASTER)); localStorage.removeItem(CHAVE_MASTER); } catch { /* */ }
  if (master?.token) sessao.set(master); else sessao.limpar();
  ctx.parar?.();
  ctx.usuario = null;
  location.hash = '#/master';
  iniciar();
}

async function iniciar() {
  const s = sessao.get();
  if (!s?.token) return telaLogin();
  try {
    ctx.usuario = await api.get('/auth/eu');
    if (ctx.usuario.perfil === 'master') {
      ctx.salao = 'Painel master';
      ctx.modulos = {};
    } else {
      const cfg = await api.get('/configuracoes');
      ctx.salao = cfg.salao_nome || ctx.usuario.salao?.nome || 'Salão';
      ctx.modulos = { fidelidade: cfg.modulo_fidelidade === '1', assinatura: cfg.modulo_assinatura === '1' };
    }
  } catch {
    sessao.limpar();
    return telaLogin();
  }
  shell();
  navegar();
}

window.addEventListener('hashchange', navegar);
export const contexto = () => ctx;
export const recarregar = () => navegar();
iniciar();
