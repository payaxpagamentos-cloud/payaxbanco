/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/
import { api, sessao } from './api.js';
import { el, $, limpar, icone, marca, iniciais, toast, acao, lerForm, campo, formModal, PERFIS } from './ui.js';
import { TELAS_MASTER } from './master.js';
import { TELAS_EMPRESA } from './empresa.js';
import { TELAS_SEGURANCA } from './seguranca.js';
import { TELAS_FROTA } from './frota.js';
import { TELAS_AVISOS } from './avisos.js';
import { montarAssistente } from './assistente.js';
import { TELAS_DIARIO } from './diario.js';
import { TELAS_SEGUROS, TELAS_SEGUROS_MASTER } from './seguros.js';
import { TELAS_CLIENTES } from './clientes.js';
import { TELAS_MULTAS, TELAS_MULTAS_MASTER } from './multas.js';
import { TELAS_GESTAO } from './gestao.js';
import { TELAS_FINANCEIRO } from './financeiro.js';
import { TELAS_CONTRATOS } from './contratos.js';
import { iniciarCena } from './cena-entrada.js';
import { efeitosPausados, alternarEfeitos } from './efeitos.js';

const raiz = $('#app');
let pararTela = null;
// O sistema completo é "Gestão de Frota"; "Rastreador" é o nome para a empresa que usa só o rastreamento.
const NOME_COMPLETO = 'Gestão de Frota';
let nomeBase = NOME_COMPLETO;
let nomePlataforma = NOME_COMPLETO;
let versao = '';
const nomesEmpresa = new Map();
// O que cada empresa contratou: rastreamento, Gestão de Frota ou os dois (o menu mostra só o que vale para ela).
const modulosEmpresa = new Map();
/*
 Cada item e cada seção do menu da empresa pode trazer, no fim, o que precisa para aparecer:
   'R'  = só com o rastreamento        'G' = só com a Gestão de Frota        '!G' = só sem a Gestão de Frota
   'oculta' = a tela abre (por um botão), mas não ganha aba.
*/

const PLATAFORMA = ['master', 'suporte'];
// [rota, rótulo, ícone, perfis que veem (vazio = todos), seções]
// Seções: [rota, rótulo, ícone, descrição, perfis que veem]. O item do menu abre a primeira seção permitida, e a página mostra as
// seções em cartões no topo (as rotas de cada seção continuam as mesmas: #/comandos, #/integracoes...).
const MENU_MASTER = [
  ['dashboard', 'Dashboard', 'dashboard'], ['mapa', 'Mapa geral', 'mapa'], ['empresas', 'Empresas', 'empresas'], ['financeiro', 'Financeiro', 'carteira', ['master']],
  ['rastreadores', 'Rastreadores', 'rastreadores'],
  ['usuarios', 'Permissões e usuários', 'usuarios', ['master']],
  ['multas', 'Central de multas', 'multa', ['master', 'suporte'], [
    ['multas', 'Central', 'multa', 'Multas de todas as empresas, prazos e quem dirigia', ['master', 'suporte']],
    ['multas-consultar', 'Consultar débitos', 'lupa', 'Multas, IPVA, licenciamento e restrições de um veículo', ['master', 'suporte']],
    ['multas-creditos', 'Créditos e preços', 'carteira', 'Crédito de cada empresa, preços de venda e recargas PIX', ['master']],
  ]],
  ['seguros', 'Seguros', 'seguro', ['master', 'suporte'], [
    ['seguros-tipos', 'Tipos', 'seguro', 'Catálogo dos seguros oferecidos', ['master', 'suporte']],
    ['seguros-empresas', 'Por empresa', 'empresas', 'O que cada empresa pode ver e contratar', ['master', 'suporte']],
    ['seguros-contratacoes', 'Contratações', 'carteira', 'Pedidos de contratação e apólices', ['master', 'suporte']],
  ]],
  ['configuracoes', 'Configurações', 'configuracoes', null, [
    ['configuracoes', 'Parâmetros', 'configuracoes', 'Nome da plataforma e regras do rastreamento', ['master']],
    ['comandos-gt06', 'Comandos GT06', 'comandos', 'Textos enviados aos rastreadores sem comandos próprios', ['master']],
    ['whatsapp', 'WhatsApp', 'alertas', 'Conexão com a Evolution, teste e contatos da central', ['master', 'suporte']],
    ['assistente-ia', 'Assistente IA', 'pergunta', 'Limite por empresa e o uso do mês', ['master']],
    ['integracoes', 'Integrações', 'integracoes', 'Chaves de API e envio de posições por outros sistemas'],
    ['diagnostico', 'Diagnóstico', 'diagnostico', 'Servidor GT06, recepção e equipamentos com problema'],
    ['atividades', 'Atividades', 'seguranca', 'Registro das ações feitas no painel', ['master']],
    ['sistema', 'Atualizar sistema', 'baixar', 'Subir uma nova versão do sistema (só o master)', ['master']],
  ]],
];
const GESTOR = ['master', 'suporte', 'cliente'];
const MENU_EMPRESA = [
  ['dashboard', 'Dashboard', 'dashboard', null, null, 'R'], ['mapa', 'Mapa ao vivo', 'mapa', null, null, 'R'], ['historico', 'Histórico', 'historico', null, null, 'R'],
  ['alertas', 'Alertas', 'alertas', null, null, 'R'],
  ['seguranca', 'Segurança', 'seguranca', null, [
    ['roubo', 'Roubo', 'seguranca', 'Modo Roubo com bloqueio inteligente e o kit de ocorrência'],
    ['estacionados', 'Estacionados', 'alvo', 'Veículo parado e vigiado: avisa se ligar ou sair'],
    ['bloqueio-programado', 'Bloqueio programado', 'cadeado', 'Horário de bloqueio e o app do motorista'],
    ['liberacoes', 'Liberações', 'aberto', 'Código do motorista para liberar o veículo', GESTOR],
  ], 'R'],
  ['cercas', 'Cercas', 'cercas', null, null, 'R'],
  // Sem a Gestão de Frota, as multas têm o item próprio; com ela, ficam dentro do módulo (uma vez só).
  ['multas', 'Central de multas', 'multa', null, [
    ['multas', 'Central', 'multa', 'Multas, prazos, notificação e quem dirigia'],
    ['multas-consultar', 'Consultar débitos', 'lupa', 'Multas, IPVA, licenciamento e restrições de um veículo'],
  ], '!G'],
  // Gestão de Frota: só para a empresa que contratou. Manutenção, pneus, documentos, multas, Detran e custos num lugar só.
  ['gestao', 'Gestão de frota', 'manutencao', null, [
    ['gestao-painel', 'Painel', 'dashboard', 'O que vence, o que está parado e o custo do mês'],
    ['gestao-os', 'Ordens (OS)', 'manutencao', 'Manutenção corretiva e preventiva, peças e oficina'],
    ['gestao-preventiva', 'Preventiva', 'check', 'Óleo, filtros, freios, suspensão e correias pelo km rodado'],
    ['gestao-pneus', 'Pneus', 'veiculos', 'Posição, rodízio, sulco, recapagem e custo por km'],
    ['gestao-documentos', 'Documentos', 'relatorios', 'IPVA, licenciamento, seguro, tacógrafo e CNH'],
    ['gestao-fornecedores', 'Fornecedores', 'empresas', 'Oficinas, borracharias e autopeças'],
    ['gestao-detran', 'Detran', 'multa', 'IPVA, licenciamento, seguro e multas de cada veículo'],
    ['multas', 'Multas', 'multa', 'Multas, prazos, notificação e quem dirigia'],
    ['multas-consultar', 'Consultar débitos', 'lupa', 'Multas, IPVA, licenciamento e restrições de um veículo', null, 'oculta'],
    ['gestao-custos', 'Custos', 'carteira', 'Custo total e por km de cada veículo'],
  ], 'G'],
  // Financeiro: faz parte da Gestão de Frota (contas a pagar e a receber, contas e caixas, fluxo e resultado).
  ['financeiro', 'Financeiro', 'carteira', null, [
    ['fin-resumo', 'Resumo', 'dashboard', 'Saldo, vencimentos e fluxo de caixa'],
    ['fin-pagar', 'Contas a pagar', 'relatorios', 'Lançar, parcelar e pagar'],
    ['fin-receber', 'Contas a receber', 'check', 'Fretes e serviços a receber'],
    ['fin-contas', 'Contas e caixas', 'carteira', 'Bancos, caixa e transferências'],
    ['fin-resultado', 'Resultado', 'rota', 'Receitas menos despesas'],
    ['fin-categorias', 'Categorias', 'configuracoes', 'Grupos de receita e despesa'],
  ], 'G'],
  // Cadastros (valem para os dois produtos). O que depende do GPS só aparece com o rastreamento.
  ['frota', 'Veículos e motoristas', 'veiculos', null, [
    ['veiculos', 'Veículos', 'veiculos', 'Cadastro, hodômetro e motorista fixo'],
    ['motoristas', 'Motoristas', 'motoristas', 'Cadastro, documentos e caução'],
    ['contratos', 'Contratos', 'relatorios', 'Quem está com cada veículo e até quando'],
    ['checklists', 'Checklists', 'check', 'Saída do veículo, pelo app do motorista'],
    ['ranking', 'Nota e ranking', 'dashboard', 'Nota de 0 a 100 de cada motorista', null, 'R'],
    ['custos', 'Combustível', 'combustivel', 'Gasto estimado pelo GPS: km rodado e motor parado', null, 'R'],
    // A manutenção simples é de quem não tem a Gestão de Frota (com ela, vale o Plano preventivo e as ordens de serviço).
    ['manutencao', 'Manutenção', 'manutencao', 'Planos por km e por data', null, 'R !G'],
    ['equipamentos', 'Equipamentos', 'rastreadores', 'Saúde e funções do J16', null, 'R'],
  ]],
  ['relatorios', 'Relatórios', 'relatorios', null, [
    ['relatorios', 'Relatórios', 'relatorios', 'Por veículo e período, em planilha e PDF'],
    ['programados', 'Programados', 'historico', 'PDF pelo WhatsApp: diário, semanal, quinzenal e mensal'],
  ], 'R'],
  ['seguros', 'Seguros', 'seguro', null, [
    ['seguros', 'Contratar', 'seguro', 'Seguros disponíveis para a sua frota'],
    ['seguros-precos', 'Preços de revenda', 'carteira', 'Margem que a sua empresa cobra por seguro', GESTOR],
    ['seguros-contratacoes', 'Contratações', 'relatorios', 'Pedidos de contratação e apólices'],
    ['seguros-usuarios', 'Quem pode contratar', 'usuarios', 'Libere o que cada operador pode contratar', GESTOR],
  ], 'R'],
  ['app-cliente', 'App do cliente', 'usuarios', GESTOR, [
    ['usuarios-app', 'Usuários', 'usuarios', 'Quem acessa o app do cliente e vê o próprio veículo'],
    ['atendimento', 'Atendimento e plano', 'pergunta', 'Contatos de suporte e o nome do plano'],
  ], 'R'],
  ['configuracoes', 'Configurações', 'configuracoes', null, [
    ['configuracoes', 'Geral', 'configuracoes', 'Alertas, horário de uso, custos, plano e usuários'],
    ['notificacoes', 'Notificações', 'alertas', 'Contatos do WhatsApp e o que cada um recebe'],
    ['comandos', 'Comandos', 'comandos', 'Envio de comandos aos rastreadores e as respostas', null, 'R'],
    ['integracoes', 'Integrações', 'integracoes', 'Chaves de API e envio de posições por outros sistemas', GESTOR, 'R'],
  ]],
];

// Linha de apoio embaixo do título (as telas que já têm a própria explicação ficam sem).
const SUBTITULOS_MASTER = {
  dashboard: 'Resumo da plataforma, das empresas e dos equipamentos.', mapa: 'Última posição dos veículos de todas as empresas.',
  empresas: 'Clientes da plataforma, planos e limites.', financeiro: 'Valor mensal de cada cliente: mensalidade por veículo × veículos ativos.', rastreadores: 'Equipamentos cadastrados, estoque e instalação.',
  usuarios: 'Quem acessa a plataforma e o que cada perfil pode fazer.', diagnostico: 'Conexões dos equipamentos e mensagens recebidas.',
  configuracoes: 'Parâmetros, comandos GT06, WhatsApp, assistente, integrações, diagnóstico e atividades.', atividades: 'Registro das ações feitas no painel.',
  seguros: 'Catálogo de seguros, portfólio de cada empresa e as contratações.',
  multas: 'Multas de todas as empresas, com a notificação e quem dirigia.',
};
const SUBTITULOS_EMPRESA = {
  dashboard: 'Resumo da frota, dos deslocamentos e dos alertas.', mapa: 'Última posição de cada veículo.', historico: 'Trajetos, paradas e viagens por período.',
  alertas: 'Ocorrências dos veículos e o que já foi tratado.', cercas: 'Áreas monitoradas: entrada, saída, horário e ação ao sair.',
  seguranca: 'Modo Roubo, estacionados, bloqueio programado e liberações.', frota: 'Cadastro dos veículos e dos motoristas da empresa.', financeiro: 'Contas a pagar e a receber, saldos, fluxo de caixa e resultado.',
  relatorios: 'Relatórios por período e os que chegam sozinhos pelo WhatsApp.', configuracoes: 'Preferências, avisos pelo WhatsApp, comandos e integrações.',
  seguros: 'Seguros disponíveis para a sua frota, contratações e permissões.',
  'app-cliente': 'Usuários do app do cliente e as informações de atendimento.',
  multas: 'Multas dos veículos, a notificação, quem dirigia no horário e a indicação do condutor.',
};

window.addEventListener('rastreador:sair', () => desenhar());
window.addEventListener('hashchange', () => desenhar());
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-usuario, .usuario')) document.querySelector('.menu-usuario')?.classList.add('oculto'); });

/** Rota atual: { empresaId, tela } a partir de #/tela ou #/empresa/ID/tela. */
function rota() {
  const partes = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (partes[0] === 'empresa' && /^\d+$/.test(partes[1] ?? '')) return { empresaId: Number(partes[1]), tela: partes[2] || 'dashboard' };
  return { empresaId: null, tela: partes[0] || 'dashboard' };
}
const link = (empresaId, tela) => (empresaId ? `#/empresa/${empresaId}/${tela}` : `#/${tela}`);
const ir = (empresaId, tela) => { location.hash = link(empresaId, tela); };

async function desenhar() {
  pararTela?.();
  pararTela = null;
  // Janela aberta numa tela não fica por cima da próxima.
  for (const m of document.querySelectorAll('.modal-fundo')) (m.fechar ?? (() => m.remove()))();
  const s = sessao.get();
  if (!s?.token) return telaEntrada();
  const u = s.usuario;
  // Acesso "Somente Gestão de Frota": o menu tem só o módulo e a página inicial é o painel dele.
  const soFrota = !PLATAFORMA.includes(u.perfil) && u.acesso === 'frota';
  let { empresaId, tela } = rota();
  // Usuário de empresa sempre fica no painel da própria empresa.
  if (!PLATAFORMA.includes(u.perfil) && empresaId !== u.empresa_id) {
    history.replaceState(null, '', link(u.empresa_id, empresaId ? tela : 'dashboard'));
    ({ empresaId, tela } = rota());
  }
  const menu = empresaId ? MENU_EMPRESA : MENU_MASTER;
  const telas = empresaId
    ? { ...TELAS_EMPRESA, ...TELAS_SEGURANCA, ...TELAS_FROTA, ...TELAS_AVISOS, ...TELAS_DIARIO, ...TELAS_SEGUROS, ...TELAS_CLIENTES, ...TELAS_MULTAS, ...TELAS_GESTAO, ...TELAS_FINANCEIRO, ...TELAS_CONTRATOS }
    : { ...TELAS_MASTER, ...TELAS_SEGUROS_MASTER, ...TELAS_MULTAS_MASTER };
  // Dados da empresa (nome e módulos contratados) antes do menu: um módulo não contratado não aparece nem abre.
  if (empresaId && !modulosEmpresa.has(empresaId)) {
    try {
      const e = await api.get(`/empresas/${empresaId}`);
      nomesEmpresa.set(empresaId, e.nome);
      modulosEmpresa.set(empresaId, e.modulos ?? {});
    } catch { /* o erro aparece logo abaixo, na busca do nome */ }
  }
  const modulos = empresaId ? modulosEmpresa.get(empresaId) ?? {} : {};
  // Empresa sem o módulo Gestão de Frota usa só o rastreamento: para ela o sistema se chama Rastreador.
  nomePlataforma = empresaId && nomeBase === NOME_COMPLETO && modulosEmpresa.has(empresaId) && !modulos.gestao_frota ? 'Rastreador' : nomeBase;
  // Produtos da empresa: rastreamento (padrão) e Gestão de Frota. A página inicial de quem não tem o rastreamento (ou do
  // usuário "Somente Gestão de Frota") é o painel da gestão.
  const R = !empresaId || modulos.rastreamento !== false;
  const G = Boolean(modulos.gestao_frota);
  const inicio = empresaId && (soFrota || !R) ? 'gestao-painel' : 'dashboard';
  if (tela === 'dashboard' && inicio !== 'dashboard') { tela = inicio; history.replaceState(null, '', link(empresaId, inicio)); }
  const permitido = (perfis) => !perfis || perfis.includes(u.perfil);
  const atende = (req) => String(req ?? '').split(' ').every((x) => (x === 'R' ? R : x === 'G' ? G : x === '!G' ? !G : true));
  // O usuário "Somente Gestão de Frota" vê o módulo e o financeiro dele.
  const contratado = (k, req) => (soFrota ? ['gestao', 'financeiro'].includes(k) : true) && atende(req);
  if (soFrota && empresaId && !modulos.gestao_frota) {
    return limpar(raiz, el('div', { class: 'cartao', style: 'max-width:520px;margin:15vh auto;padding:28px;text-align:center' },
      el('h2', {}, 'Gestão de Frota indisponível'),
      el('p', { class: 'mudo' }, 'Seu acesso é somente à Gestão de Frota, e o módulo não está ativo para a sua empresa. Fale com o administrador.'),
      el('button', { class: 'btn', onclick: () => { sessao.limpar(); nomesEmpresa.clear(); modulosEmpresa.clear(); location.hash = ''; desenhar(); } }, 'Sair')));
  }
  const secoesDe = (subs) => (subs ?? []).filter(([, , , , sp, sreq]) => permitido(sp) && atende(sreq));
  const item = menu.find(([k, , , perfis, subs, req]) => permitido(perfis) && contratado(k, req) && (subs ? secoesDe(subs).some(([sk]) => sk === tela) : k === tela));
  if (!item || !telas[tela]) return tela === inicio ? undefined : ir(empresaId, inicio);
  const secoes = secoesDe(item[4]);
  const secao = secoes.find(([sk]) => sk === tela);

  let nomeEmpresa = null;
  if (empresaId) {
    nomeEmpresa = nomesEmpresa.get(empresaId);
    if (!nomeEmpresa) {
      try {
        nomeEmpresa = (await api.get(`/empresas/${empresaId}`)).nome;
        nomesEmpresa.set(empresaId, nomeEmpresa);
      } catch (err) {
        toast(err.message, true);
        return PLATAFORMA.includes(u.perfil) ? ir(null, 'empresas') : undefined;
      }
    }
  }

  const titulo = item[1];
  const conteudo = el('main', { class: 'conteudo' });
  let recolhida = false;
  try { recolhida = localStorage.getItem('rastreador.menu') === 'recolhido'; } catch { /* padrão */ }
  const casca = el('div', { class: `casca${recolhida ? ' recolhida' : ''}` });

  const itens = menu.filter(([k, , , perfis, subs, req]) => permitido(perfis) && contratado(k, req) && (!subs || secoesDe(subs).length)).map(([k, rotulo, ic, , subs]) => {
    const ativo = subs ? secoesDe(subs).some(([sk]) => sk === tela) : k === tela;
    return el('a', { class: `item${ativo ? ' on' : ''}`, href: link(empresaId, subs ? secoesDe(subs)[0][0] : k), title: rotulo, 'aria-current': ativo ? 'page' : null },
      icone(ic), el('span', { class: 'rotulo' }, rotulo));
  });
  // No celular, o menu vira um botão que abre a lista inteira por cima da página (a tira que rolava escondia metade dos itens).
  const menuCel = el('button', { class: 'menu-celular', type: 'button', 'aria-label': 'Abrir o menu', 'aria-expanded': 'false' }, icone('menu'));
  menuCel.addEventListener('click', () => {
    const aberto = casca.classList.toggle('menu-aberto');
    menuCel.replaceChildren(icone(aberto ? 'fechar' : 'menu'));
    menuCel.setAttribute('aria-expanded', String(aberto));
    menuCel.setAttribute('aria-label', aberto ? 'Fechar o menu' : 'Abrir o menu');
  });
  const lateral = el('nav', { class: 'lateral', 'aria-label': 'Menu' },
    el('div', { class: 'topo-lateral' }, marca(nomePlataforma), el('button', { class: 'recolher', title: 'Recolher menu', onclick: () => {
      casca.classList.toggle('recolhida');
      try { localStorage.setItem('rastreador.menu', casca.classList.contains('recolhida') ? 'recolhido' : 'aberto'); } catch { /* ignora */ }
    } }, icone('seta')), menuCel),
    itens,
    empresaId && PLATAFORMA.includes(u.perfil) ? el('a', { class: 'item voltar', href: '#/empresas', title: 'Voltar ao master' }, icone('entrar'), el('span', { class: 'rotulo' }, 'Voltar ao master')) : null,
    el('div', { class: 'rodape-lateral' }, el('strong', {}, nomeEmpresa ?? nomePlataforma), `${PERFIS[u.perfil] ?? ''}${soFrota ? ' · só Gestão de Frota' : ''}`,
      versao ? el('span', { class: 'versao', title: 'Versão instalada' }, `Versão ${versao}`) : null));
  lateral.children[0].after(el('div', { class: 'rotulo-secao' }, empresaId ? 'Painel da empresa' : 'Plataforma'));

  const trilha = el('nav', { class: 'trilha', 'aria-label': 'Você está em' });
  if (empresaId) {
    if (PLATAFORMA.includes(u.perfil)) trilha.append(el('a', { href: '#/empresas' }, 'Empresas'), el('span', { class: 'sep' }, '/'));
    trilha.append(el('a', { href: link(empresaId, inicio) }, nomeEmpresa), el('span', { class: 'sep' }, '/'));
  } else {
    trilha.append(nomePlataforma, el('span', { class: 'sep', 'aria-hidden': 'true' }, '/'));
  }
  // Nas páginas com seções (Configurações), a trilha termina na seção: ".../ Configurações / Comandos".
  if (secao) trilha.append(el('a', { href: link(empresaId, secoes[0][0]) }, titulo), el('span', { class: 'sep', 'aria-hidden': 'true' }, '/'), el('strong', {}, secao[1]));
  else trilha.append(el('strong', {}, titulo));

  const subtitulo = (empresaId ? SUBTITULOS_EMPRESA : SUBTITULOS_MASTER)[secao ? item[0] : tela];
  const topo = el('header', { class: 'topo' }, el('div', {}, trilha,
    el('h1', { style: 'margin:0' }, titulo), subtitulo ? el('p', { class: 'subtitulo' }, subtitulo) : null), ferramentas(u));
  // Seções em cartões no topo da página (ficam fora do conteúdo, que cada tela redesenha).
  // Aba para cada seção, menos as que só abrem por um botão (a tela dela acende a aba "de casa", a anterior na lista).
  const oculta = (x) => String(x?.[5] ?? '').includes('oculta');
  const comAba = secoes.filter((x) => !oculta(x));
  const abaDaTela = oculta(secao) ? secoes[secoes.indexOf(secao) - 1]?.[0] : tela;
  const abas = comAba.length > 1 ? el('nav', { class: 'abas-config', 'aria-label': `Seções de ${titulo}` }, comAba.map(([sk, sr, sic, sd]) => {
    const on = sk === abaDaTela;
    return el('a', { class: `aba-config${on ? ' on' : ''}`, href: link(empresaId, sk), 'aria-current': on ? 'page' : null },
      el('span', { class: 'aba-icone' }, icone(sic)), el('span', { class: 'aba-texto' }, el('strong', {}, sr), el('small', {}, sd)));
  })) : null;
  // Faixa invisível na borda esquerda: no mapa, o menu recolhe e volta quando o cursor chega aqui.
  const puxadorMenu = el('div', { class: 'puxador-menu', 'aria-hidden': 'true' });
  casca.append(puxadorMenu, lateral, el('div', { class: 'principal' }, topo, abas, conteudo));
  limpar(raiz, casca);
  // Com as seções em fila (celular e telas médias), a seção aberta fica à vista.
  const abaAtiva = abas?.querySelector('.aba-config.on');
  if (abaAtiva && abas.scrollWidth > abas.clientWidth) abas.scrollLeft = abaAtiva.offsetLeft - (abas.clientWidth - abaAtiva.offsetWidth) / 2;
  document.title = `${secao ? `${secao[1]} · ` : ''}${titulo} · ${nomeEmpresa ? `${nomeEmpresa} · ` : ''}${nomePlataforma}`;

  const ctx = {
    usuario: u, empresaId, nomeEmpresa, conteudo,
    // O que a empresa contratou (as telas escondem o que é do rastreamento quando ele não foi contratado).
    modulos: { rastreamento: R, gestao_frota: G },
    master: PLATAFORMA.includes(u.perfil), soMaster: u.perfil === 'master', somenteLeitura: u.perfil === 'operador',
    telaCheia: () => { conteudo.classList.add('cheio'); casca.classList.add('com-mapa'); },
    // Uma tela que termina de montar depois de o usuário já ter trocado de página não pode registrar a parada no lugar da tela nova.
    parar: (fn) => { if (conteudo.isConnected) pararTela = fn; else fn(); },
    ir: (tela2, eid = empresaId) => ir(eid, tela2),
    renomearEmpresa: (id, nome) => nomesEmpresa.set(id, nome),
    esquecerModulos: (id) => modulosEmpresa.delete(id),
  };
  // Assistente com IA: botão fixo no canto, em todas as telas da empresa (só aparece se a plataforma ligou).
  if (empresaId && !soFrota && R) montarAssistente(casca, ctx);
  try {
    await telas[tela](ctx);
  } catch (err) {
    toast(err.message, true);
  }
}

function ferramentas(u) {
  const tema = document.documentElement.dataset.tema || 'claro';
  const trocar = (t) => {
    document.documentElement.dataset.tema = t;
    try { localStorage.setItem('rastreador.tema', t); } catch { /* ignora */ }
    for (const b of document.querySelectorAll('[data-tema-btn]')) b.classList.toggle('on', b.dataset.temaBtn === t);
  };
  const menu = el('div', { class: 'menu-usuario oculto' },
    el('div', { class: 'quem' }, el('strong', {}, u.nome), el('div', { class: 'pequeno mudo' }, u.email), el('div', { class: 'pequeno mudo' }, PERFIS[u.perfil])),
    el('button', { onclick: () => { menu.classList.add('oculto'); alterarSenha(); } }, 'Alterar senha'),
    el('button', { onclick: () => { sessao.limpar(); nomesEmpresa.clear(); modulosEmpresa.clear(); location.hash = ''; desenhar(); } }, 'Sair'));
  // Pausar / ativar os efeitos contínuos (gradiente, órbita, pulsos).
  const efeitos = el('button', { class: 'controle-efeitos', type: 'button' });
  const desenharEfeitos = () => {
    const p = efeitosPausados();
    efeitos.replaceChildren(icone(p ? 'play' : 'pausa'), el('span', {}, p ? 'Ativar efeitos' : 'Pausar efeitos'));
    efeitos.setAttribute('aria-pressed', String(p));
    efeitos.title = p ? 'Ativar os efeitos de movimento' : 'Pausar os efeitos de movimento';
  };
  efeitos.addEventListener('click', () => { alternarEfeitos(); desenharEfeitos(); });
  desenharEfeitos();
  return el('div', { class: 'ferramentas' },
    efeitos,
    el('button', { class: tema === 'claro' ? 'on' : '', title: 'Tema claro', 'aria-label': 'Tema claro', dataset: { temaBtn: 'claro' }, onclick: () => trocar('claro') }, icone('sol')),
    el('button', { class: tema === 'escuro' ? 'on' : '', title: 'Tema escuro', 'aria-label': 'Tema escuro', dataset: { temaBtn: 'escuro' }, onclick: () => trocar('escuro') }, icone('lua')),
    el('button', { class: 'usuario', title: u.nome, onclick: () => menu.classList.toggle('oculto') }, el('span', { class: 'avatar' }, iniciais(u.nome)), el('span', { class: 'nome' }, u.nome)),
    menu);
}

function alterarSenha() {
  formModal('Alterar senha', () => [
    campo('Senha atual', { name: 'atual', type: 'password', required: true, autocomplete: 'current-password' }),
    campo('Nova senha (mínimo 8 caracteres)', { name: 'nova', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }),
  ], async (d) => {
    const r = await api.post('/auth/senha', d);
    // As outras sessões caem com a troca; esta continua com o token novo.
    if (r?.token) sessao.set({ ...sessao.get(), token: r.token });
    toast('Senha alterada. Os outros aparelhos em que você estava logado precisam entrar de novo.');
  });
}

function telaEntrada() {
  const f = el('form', { class: 'form' },
    campo('E-mail', { name: 'email', type: 'email', autocomplete: 'username', required: true }),
    campo('Senha', { name: 'senha', type: 'password', autocomplete: 'current-password', required: true }),
    el('button', { class: 'btn primario entrar' }, 'Entrar', icone('entrar')));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    acao(f.querySelector('button'), async () => {
      const r = await api.post('/auth/login', lerForm(f));
      sessao.set(r);
      desenhar();
    });
  });
  const rodape = el('div', { class: 'rodape-entrada', 'aria-live': 'polite' }, el('span', { class: 'ponto-vivo parado' }), 'Verificando o servidor…');
  // Cidade em 3D ao fundo, com os veículos sendo localizados; o login num cartão de vidro por cima.
  const cena = el('canvas', { class: 'cena', 'aria-hidden': 'true' });
  const recursos = ['Localização em tempo real', 'Bloqueio remoto', 'Cercas virtuais', 'Alertas no celular'];
  limpar(raiz, el('div', { class: 'entrada-3d' }, cena, el('div', { class: 'brilho' }),
    el('div', { class: 'entrada-conteudo' },
      el('section', { class: 'chamada' },
        marca(nomePlataforma),
        el('h1', {}, 'Sua frota,', el('br'), el('span', {}, 'ao vivo.')),
        el('p', {}, 'Acompanhe cada veículo no mapa, receba alertas na hora e bloqueie à distância, tudo em um só painel.'),
        el('ul', {}, recursos.map((r) => el('li', {}, el('i'), r)))),
      el('section', { class: 'cartao-vidro' },
        el('h2', {}, 'Entrar no painel'),
        el('p', { class: 'sub' }, 'Use o e-mail e a senha que você recebeu.'), f,
        rodape))));
  // O estado do servidor vem de uma consulta real (não fica "online" por padrão).
  api.get('/saude').then(() => {
    rodape.replaceChildren(el('span', { class: 'ponto-vivo' }), 'Servidor de rastreamento online');
  }).catch(() => {
    rodape.replaceChildren(el('span', { class: 'ponto-vivo erro' }), 'Sem resposta do servidor agora');
  });
  pararTela = iniciarCena(cena);
  f.querySelector('input').focus();
}

// Ao abrir, os dados do usuário vêm do servidor (o acesso pode ter mudado desde o login).
const atualizarUsuario = async () => {
  const s = sessao.get();
  if (!s?.token) return;
  try { const { usuario } = await api.get('/auth/me'); sessao.set({ ...s, usuario }); } catch { /* sessão vencida: o desenho manda para o login */ }
};
Promise.all([api.get('/publico').then((p) => { nomeBase = p.nome || NOME_COMPLETO; nomePlataforma = nomeBase; versao = p.versao || ''; }).catch(() => {}), atualizarUsuario()]).finally(desenhar);
