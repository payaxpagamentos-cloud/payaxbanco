import { api, sessao, perfil as perfilGuardado, arte, copia, buscarEGuardar } from './api.js';
import { el, $, limpar, icone, toast, acao, marca, iniciais, corPerfil, etiquetaIdade, atrasar, repetir, hora, diaSemana,
  hojeLocal, somarDias, duracao, modal, CATEGORIAS_CANAL, ORDEM_CATEGORIAS } from './ui.js';
import { telaEntrada, telaPlanos, telaPagamento, telaSemAssinatura } from './entrada.js';
import { appDeLoja } from './loja.js';
import { urlMascote } from './mascotes.js';
import { telaPerfis } from './perfis.js';
import { telaTitulo, modalTitulo } from './titulo.js';
import { telaConta } from './conta.js';
import { cartaz, canalCartao, fileira, grade, vazio, fecharPrevia, avisarIntencao } from './cartoes.js';
import { vitrineDeCanais, faixaDeTemas, canalAtalho, temasComCanal, atalhoVerTodos, tituloDoTema, cartazesEmCartaz } from './inicio-tv.js';
import { tocar } from './player.js';
import { ehTV, ligarControle, focarPrimeiro, nomeDaTV } from './tv.js';
import { escutarOrdens } from './transmitir.js';
import { registrarServiceWorker, botaoInstalar, convidarUmaVez } from './instalar.js';

const raiz = $('#app');
let conta = null;
let pararTela = null;

const ir = (hash) => {
  if (window.location.hash === hash) desenharRota();
  else window.location.hash = hash;
};

window.addEventListener('tv:sair', () => { sessao.limpar(); iniciar(); });
window.addEventListener('tv:assinatura', () => {
  // No app das lojas não existe tela de planos: a assinatura caiu, o app explica e espera.
  if (appDeLoja) { pararTela?.(); pararTela = null; telaSemAssinatura(raiz, { aoTentar: () => iniciar() }); return; }
  if (!window.location.hash.startsWith('#/planos')) ir('#/planos');
});
window.addEventListener('tv:pin', () => { perfilGuardado.limpar(); ir('#/perfis'); });
window.addEventListener('hashchange', () => desenharRota());

// Controle remoto da Smart TV: Voltar fecha o que estiver aberto e, na tela inicial, sai do app.
ligarControle({
  aoVoltar: () => {
    if (window.playtechvipPlayer) { window.playtechvipPlayer.fechar(); return true; }
    if (window.playtechvipModal) { window.playtechvipModal(null); return true; }
    if ((window.location.hash || '#/') !== '#/') { ir('#/'); return true; }
    return false;
  },
  aoMidia: (comando) => window.playtechvipPlayer?.[comando]?.(),
});

// ---------------------------------------------------------------- entrada

async function iniciar() {
  pararTela?.();
  pararTela = null;
  if (!sessao.get()?.token) {
    telaEntrada(raiz, { aoEntrar: () => iniciar() });
    focarPrimeiro(raiz);
    return;
  }
  // Abertura rápida: com a conta guardada da última vez (assinatura ativa e perfil escolhido), a
  // tela aparece na hora e a conta é conferida por trás. Se a conferência disser outra coisa —
  // assinatura vencida, perfil apagado —, o app refaz a entrada pelo caminho normal.
  const guardada = copia.ler('/conta');
  const perfilAtual = perfilGuardado.get();
  if (!conta && guardada?.assinatura?.ativa && perfilAtual?.id && guardada.perfis?.some((p) => p.id === perfilAtual.id)) {
    conta = guardada;
    iniciar2();
    buscarEGuardar('/conta').then((nova) => {
      conta = nova;
      if (!nova.assinatura?.ativa || !nova.perfis?.some((p) => p.id === perfilGuardado.get()?.id)) iniciar();
    }).catch(() => { /* 401 já leva ao login; sem rede, segue com a guardada */ });
    return undefined;
  }
  try {
    conta = await buscarEGuardar('/conta');
  } catch (err) {
    if (err.status === 401) return;
    limpar(raiz, el('div', { class: 'entrada' }, el('div', { class: 'caixa' }, marca(),
      el('div', { class: 'aviso erro', style: 'margin-top:16px' }, err.message),
      el('button', { class: 'btn primario bloco', style: 'margin-top:14px', onclick: () => iniciar() }, 'Tentar de novo'))));
    return;
  }
  if (conta.usuario.perfil !== 'assinante') {
    // A operação entra pelo painel; aqui ela assiste para conferir o sinal.
    if (!conta.perfis.length) {
      await api.post('/conta/perfis', { nome: 'Operação', classificacao_max: 18 });
      conta = await api.get('/conta');
    }
  }
  if (!conta.assinatura.ativa) {
    if (appDeLoja) return telaSemAssinatura(raiz, { aoTentar: () => iniciar() });
    const f = conta.assinatura.fatura_aberta;
    if (f) return telaPagamento(raiz, { fatura: f, pagamentos: conta.pagamentos, aoPagar: () => iniciar(), aoVoltar: () => ir('#/planos') });
    return telaPlanos(raiz, {
      assinatura: conta.assinatura,
      aviso: conta.assinatura.aviso,
      aoAssinar: (r) => (r.fatura
        ? telaPagamento(raiz, { fatura: r.fatura, pagamentos: conta.pagamentos, aoPagar: () => iniciar(), aoVoltar: () => iniciar() })
        : iniciar()),
    });
  }
  if (!perfilGuardado.get()?.id || !conta.perfis.some((p) => p.id === perfilGuardado.get().id)) {
    telaPerfis(raiz, { aoEscolher: () => { ir('#/'); iniciar2(); }, aoSair: () => { sessao.limpar(); iniciar(); } });
    focarPrimeiro(raiz);
    return undefined;
  }
  return iniciar2();
}

function iniciar2() {
  montarCasca();
  desenharRota();
  // Convite para instalar no celular: aparece uma vez, depois que o assinante já está dentro.
  if (!ehTV) setTimeout(convidarUmaVez, 2500);
  // Na TV: fica à espera do "Assistir na TV" do celular (mesma conta). Chegou a ordem, toca —
  // fechando antes o que estiver tocando, como faz a TV com o YouTube.
  if (ehTV) {
    escutarOrdens({
      nome: nomeDaTV(),
      ativo: () => Boolean(sessao.get()?.token),
      aoReceber: async (ordem) => {
        await window.playtechvipPlayer?.fechar?.();
        window.playtechvipModal?.();
        if (ordem.tipo === 'canal') await tocarCanal({ id: ordem.canal_id });
        else await tocar({ ...ordem, aoFechar: () => desenharRota() }).catch(avisarFalhaAoTocar);
      },
    });
  }
}

// ---------------------------------------------------------------- casca (topo e navegação)

const NAV = [
  ['#/', 'Início'],
  ['#/canais', 'Canais ao vivo'],
  ['#/guia', 'Guia'],
  ['#/filmes', 'Filmes'],
  ['#/series', 'Séries'],
  ['#/lista', 'Minha lista'],
];

let conteudo = null;
let nav = null;

function montarCasca() {
  const p = perfilGuardado.get();
  const campoBusca = el('input', { type: 'search', placeholder: 'Buscar título, canal ou programa', 'aria-label': 'Buscar' });
  campoBusca.addEventListener('input', atrasar(() => {
    const q = campoBusca.value.trim();
    if (q.length >= 2) ir(`#/busca?q=${encodeURIComponent(q)}`);
    else if (window.location.hash.startsWith('#/busca')) ir('#/');
  }, 400));

  nav = el('nav', {}, NAV.map(([hash, rotulo]) => el('button', { onclick: () => ir(hash), dataset: { hash } }, rotulo)));

  // O mascote do perfil também na barra do topo: é o mesmo rosto que a pessoa escolheu.
  const avatar = p?.avatar
    ? el('button', { class: 'avatar com-foto', title: p.nome ?? 'Perfil' }, el('img', { src: urlMascote(p.avatar), alt: '' }))
    : el('button', { class: 'avatar', style: `background:${corPerfil(p?.nome, p?.cor)}`, title: p?.nome ?? 'Perfil' }, iniciais(p?.nome));
  avatar.addEventListener('click', () => modal('Sua conta', (fechar) => [
    el('div', { class: 'linha', style: 'gap:12px;margin-bottom:14px' },
      el('span', { class: 'avatar g', style: `background:${corPerfil(p?.nome, p?.cor)}` }, iniciais(p?.nome)),
      el('div', {}, el('strong', {}, p?.nome), el('div', { class: 'pequeno mudo' }, conta.usuario.email),
        el('div', { class: 'pequeno mudo' }, `Plano ${conta.assinatura.plano?.nome ?? '—'}`))),
    el('div', { class: 'coluna' },
      el('button', { class: 'btn bloco vazio', onclick: () => { fechar(); perfilGuardado.limpar(); iniciar(); } }, 'Trocar de perfil'),
      el('button', { class: 'btn bloco vazio', onclick: () => { fechar(); ir('#/conta'); } }, appDeLoja ? 'Minha conta' : 'Minha conta e assinatura'),
      botaoInstalar(fechar),
      // O painel é do navegador: dentro dos apps das lojas não há caminho para ele, nem para
      // quem é da operação.
      !appDeLoja && conta.usuario.perfil !== 'assinante'
        ? el('a', { class: 'btn bloco vazio', href: './admin/' }, 'Painel da operação')
        : null,
      el('button', { class: 'btn bloco perigo', onclick: () => { fechar(); sessao.limpar(); iniciar(); } }, 'Sair da conta')),
  ]));

  const topo = el('header', { class: 'topo' },
    el('button', { class: 'btn vazio', style: 'border:0;padding:0;background:none', onclick: () => ir('#/') }, marca()),
    nav,
    el('div', { class: 'espaco' }),
    el('div', { class: 'acoes' },
      el('div', { class: 'busca-topo' }, icone('busca'), campoBusca),
      avatar));

  conteudo = el('main', { class: 'conteudo' });
  limpar(raiz, topo, conteudo);
  const marcarTopo = () => topo.classList.toggle('solto', window.scrollY < 40);
  marcarTopo();
  window.addEventListener('scroll', marcarTopo, { passive: true });
}

function marcarNav(hash) {
  for (const b of nav?.children ?? []) b.classList.toggle('on', b.dataset.hash === hash);
}

// ---------------------------------------------------------------- rotas

function rotaAtual() {
  const bruto = window.location.hash || '#/';
  const [caminho, consulta] = bruto.split('?');
  return { caminho, params: new URLSearchParams(consulta ?? '') };
}

async function desenharRota() {
  if (!conteudo) return;
  pararTela?.();
  pararTela = null;
  const { caminho, params } = rotaAtual();
  conteudo.classList.remove('home-tv');
  marcarNav(caminho);
  window.scrollTo({ top: 0 });
  const recarregar = () => desenharRota();
  try {
    if (caminho === '#/' || caminho === '') await telaHome();
    else if (caminho === '#/canais') await telaCanais(params);
    else if (caminho === '#/guia') await telaGuia(params.get('dia'));
    else if (caminho === '#/filmes') await telaCatalogo('filme', 'Filmes', params);
    else if (caminho === '#/series') await telaCatalogo('serie', 'Séries', params);
    else if (caminho === '#/lista') await telaMinhaLista();
    else if (caminho === '#/busca') await telaBusca(params.get('q'));
    else if (caminho.startsWith('#/titulo/')) await telaTitulo(conteudo, decodeURIComponent(caminho.slice('#/titulo/'.length)), { ir, aoAtualizar: () => {} });
    else if (caminho === '#/conta') await telaConta(conteudo, { ir, aoMudar: () => iniciar() });
    else if (caminho === '#/planos' && appDeLoja) ir('#/conta'); // no app das lojas não há planos
    else if (caminho === '#/planos') {
      telaPlanos(conteudo, {
        assinatura: conta.assinatura,
        titulo: 'Planos',
        aoVoltar: () => ir('#/conta'),
        aoAssinar: async (r) => {
          toast(r.aviso ?? 'Plano atualizado!');
          if (r.fatura) telaPagamento(raiz, { fatura: r.fatura, pagamentos: conta.pagamentos, aoPagar: () => iniciar(), aoVoltar: () => iniciar() });
          else { conta = await api.get('/conta'); ir('#/conta'); }
        },
      });
    } else if (caminho === '#/perfis') {
      telaPerfis(raiz, { aoEscolher: () => { montarCasca(); ir('#/'); }, aoSair: () => { sessao.limpar(); iniciar(); } });
    } else ir('#/');
    void recarregar;
    focarPrimeiro(conteudo);
  } catch (err) {
    if (err.status === 402 || err.status === 423) return;
    limpar(conteudo, el('div', { class: 'secao' }, el('div', { class: 'aviso erro' }, err.message),
      el('button', { class: 'btn', style: 'margin-top:12px', onclick: () => desenharRota() }, 'Tentar de novo')));
    focarPrimeiro(conteudo);
  }
}

/** Abre a janela do título sobre a tela atual, como nas grandes plataformas. */
const abrirTitulo = (t) => {
  fecharPrevia();
  modalTitulo(t.slug ?? t.id, { ir, aoAtualizar: () => desenharRota() }).catch((err) => toast(err.message, true));
};

/** Liga ou desliga "minha lista" direto do cartão. */
const alternarLista = async (item, ligado) => {
  try {
    if (ligado) await api.post(`/tv/minha-lista/${item.id}`);
    else await api.del(`/tv/minha-lista/${item.id}`);
    toast(ligado ? 'Adicionado à sua lista.' : 'Removido da sua lista.');
  } catch (err) {
    toast(err.message, true);
  }
};

const opcoesCartaz = () => ({ aoAbrir: abrirTitulo, aoTocar: tocarItem, aoAlternarLista: alternarLista });

/** Toca o que o cartaz pede: filme direto, série no próximo episódio, canal ao vivo. */
async function tocarItem(item) {
  if (item.bloqueado) {
    toast(`"${item.nome}" faz parte do plano ${item.plano_nome ?? 'superior'}.`, true);
    return;
  }
  if (item.tipo === 'serie') {
    abrirTitulo(item);
    return;
  }
  const alvo = item.retomar?.episodio_id
    ? { tipo: 'episodio', titulo_id: item.id, episodio_id: item.retomar.episodio_id }
    : { tipo: 'filme', titulo_id: item.id };
  await tocar({ ...alvo, aoFechar: () => desenharRota() }).catch(avisarFalhaAoTocar);
}

async function tocarCanal(canal) {
  if (canal.bloqueado) {
    toast(canal.plano_nome ? `Este canal faz parte do plano ${canal.plano_nome}.` : 'Seu plano não inclui os canais ao vivo.', true);
    return;
  }
  await tocar({ tipo: 'canal', canal_id: canal.id, aoFechar: () => desenharRota() }).catch(avisarFalhaAoTocar);
}

/**
 * O canal (ou o filme) não abriu: diz o porquê. Antes o erro se perdia — a espera sumia e a
 * tela voltava como se nada tivesse acontecido, e quem assiste não sabia se tocava de novo.
 */
function avisarFalhaAoTocar(err) {
  if (err?.status === 402 || err?.status === 423) return; // assinatura e PIN têm tela própria
  toast(err?.message || 'Não foi possível abrir agora. Tente de novo.', true);
}

// ---------------------------------------------------------------- Início

/**
 * O que, na resposta da tela inicial, muda o desenho. A comparação ignora o resto (a barra de
 * andamento do programa, por exemplo, muda a cada segundo e não justifica redesenhar).
 */
const feicao = (home, canais) => JSON.stringify([
  (home?.destaques ?? []).map((d) => d.id),
  (home?.fileiras ?? []).map((f) => [f.nome, f.tipo, (f.itens ?? []).map((x) => x.id)]),
  (canais ?? []).map((c) => [c.id, c.nome, c.numero, c.logo, c.logo_luz, c.categoria, c.bloqueado, c.atracoes, c.atracoes_arte, c.agora?.titulo]),
]);

/** A lista de canais buscada de novo (a vitrine pede quando um programa "no ar agora" termina). */
const canaisDeNovo = () => buscarEGuardar('/tv/canais').then((r) => r.canais ?? []);

/**
 * Tela inicial: desenha na hora com a cópia guardada (quando há) e busca a atual por trás. Se a
 * atual trouxer novidade, redesenha — mas só se a pessoa ainda estiver no topo da tela inicial;
 * no meio da rolagem, a novidade fica para a próxima vez que ela abrir a tela.
 */
async function telaHome() {
  const guardadaHome = copia.ler('/tv/home');
  const guardadosCanais = copia.ler('/tv/canais');
  const buscar = Promise.all([buscarEGuardar('/tv/home'), buscarEGuardar('/tv/canais').catch(() => ({ canais: [] }))]);
  if (guardadaHome && guardadosCanais) {
    desenharHome(guardadaHome, guardadosCanais.canais ?? []);
    buscar.then(([home, todos]) => {
      if (feicao(home, todos.canais) === feicao(guardadaHome, guardadosCanais.canais)) return;
      const aindaAqui = rotaAtual().caminho.replace(/^#\/?$/, '') === '' && window.scrollY < 80;
      if (!aindaAqui) return;
      pararTela?.();
      pararTela = null;
      desenharHome(home, todos.canais ?? []);
      focarPrimeiro(conteudo); // na TV, o controle remoto não pode ficar sem foco
    }).catch(() => { /* fica a guardada */ });
    return;
  }
  limpar(conteudo, el('div', { class: 'secao' }, el('div', { class: 'cartao vazio' }, 'Carregando sua TV…')));
  const [home, todos] = await buscar;
  desenharHome(home, todos.canais ?? []);
}

function desenharHome(home, canais) {
  const partes = [];
  const temFilme = home.fileiras.some((f) => f.tipo !== 'canais' && f.itens?.some((x) => x.tipo === 'filme'));
  const temSerie = home.fileiras.some((f) => f.tipo !== 'canais' && f.itens?.some((x) => x.tipo === 'serie'));
  const verTema = (tema) => ir(tema === 'todos' ? '#/canais' : `#/canais?tema=${tema}`);

  // 1. A vitrine dos canais e dos programas deles (ver inicio-tv.js). Ela vale SEMPRE que há
  //    canal. A primeira versão dava prioridade aos "destaques do topo" do painel — e o servidor
  //    do cliente tinha os destaques de demonstração da instalação cadastrados: a tela nova
  //    subiu com o destaque velho em cima. Os destaques do painel só entram quando não há canal.
  const vitrineNova = vitrineDeCanais(canais, { aoAssistir: tocarCanal, aoVerTema: verTema, registrarParada: (parar) => { pararTela = parar; }, renovar: canaisDeNovo });
  const vitrine = vitrineNova ?? (home.destaques?.length ? heroEl(home.destaques) : null);
  if (vitrine) partes.push(vitrine);

  // 2. As categorias. "Filmes" e "Séries" levam ao catálogo quando ele existe; enquanto não
  //    existe, levam aos canais de filmes e de séries — o botão nunca dá em tela vazia.
  const temas = temasComCanal(canais);
  const itensDeTema = [...new Set([...(temFilme ? ['filmes'] : []), ...(temSerie ? ['series'] : []), ...temas])]
    .sort((a, b) => ORDEM_DOS_TEMAS.indexOf(a) - ORDEM_DOS_TEMAS.indexOf(b))
    .map((chave) => ({
      chave,
      rotulo: CATEGORIAS_CANAL[chave] ?? chave,
      // Tocar numa categoria abre os canais dela. (Antes, "Filmes" e "Séries" iam para o catálogo
      // quando ele tinha algum título — e o servidor do cliente tinha os de demonstração.)
      // Só vai para o catálogo a categoria que não tem canal nenhum.
      aoAbrir: () => (temas.includes(chave) ? verTema(chave) : ir(chave === 'filmes' ? '#/filmes' : '#/series')),
    }));
  const faixa = faixaDeTemas(itensDeTema);
  if (faixa) partes.push(faixa);

  // 3. Os canais como atalhos, feito os apps na tela inicial de uma TV.
  if (canais.length) {
    const MOSTRAR = 40;
    const atalhos = canais.slice(0, MOSTRAR).map((c) => canalAtalho(c, { aoAbrir: tocarCanal, aoParar: avisarIntencao }));
    if (canais.length > MOSTRAR) atalhos.push(atalhoVerTodos(canais.length - MOSTRAR, () => ir('#/canais')));
    partes.push(fileira('Canais ao vivo', atalhos, { atalhos: true, verTudo: () => ir('#/canais') }));
    // Os programas dos canais que têm foto, um cartaz para cada: é a prateleira "em cartaz".
    const emCartaz = cartazesEmCartaz(canais, { aoAssistir: tocarCanal, aoParar: avisarIntencao });
    if (emCartaz.length >= 3) partes.push(fileira('Em cartaz nos canais', emCartaz, { classe: 'em-cartaz' }));
  }

  // 4. As prateleiras de sempre.
  for (const f of home.fileiras) {
    if (f.tipo === 'canais') {
      // Com os atalhos em cima, a prateleira de canais só se justifica quando há grade: aí ela
      // mostra o que cada canal está passando, que é informação que o atalho não tem.
      if (!f.itens.some((c) => c.agora?.titulo)) continue;
      partes.push(fileira('No ar agora', f.itens.map((c) => canalCartao(c, { aoAbrir: tocarCanal })), { larga: true, verTudo: () => ir('#/guia') }));
    } else if (f.tipo === 'em_alta') {
      // Os dez mais assistidos ganham o numeral gigante ao lado do cartaz.
      partes.push(fileira('Top 10 de hoje na PLAY TECH VIP',
        f.itens.slice(0, 10).map((t, i) => cartaz(t, { posicao: i + 1, ...opcoesCartaz() })), { cartazes: true }));
    } else {
      partes.push(fileira(f.nome, f.itens.map((t) => cartaz(t, opcoesCartaz())),
        { larga: f.tipo === 'continuar', verTudo: f.tipo === 'minha_lista' ? () => ir('#/lista') : null }));
    }
  }
  // 5. Uma fileira por tema, com todos os canais dele: a pessoa que desce a tela encontra
  //    "Esportes", "Filmes", "Kids" já abertos, sem precisar entrar em lugar nenhum.
  for (const tema of temas) {
    const doTema = canais.filter((c) => c.categoria === tema);
    if (doTema.length < 2) continue;
    partes.push(fileira(tituloDoTema(tema, doTema.length),
      doTema.map((c) => canalAtalho(c, { aoAbrir: tocarCanal, aoParar: avisarIntencao })), { atalhos: true, verTudo: () => verTema(tema) }));
  }
  if (!home.fileiras.length && !canais.length) {
    partes.push(el('div', { class: 'secao' }, vazio('A programação está sendo montada. Volte em instantes.')));
  }
  partes.push(rodape());
  // A home nova tem a vitrine DENTRO da página (não mais colada no topo, por baixo da barra):
  // a classe dá o recuo da barra e avisa o resto do estilo.
  conteudo.classList.toggle('home-tv', Boolean(vitrineNova));
  limpar(conteudo, partes);
}

// A ordem das categorias na faixa da home: primeiro o que a operação pediu em destaque.
const ORDEM_DOS_TEMAS = ['esportes', 'filmes', 'series', 'noticias', 'infantil', 'aberta', 'documentarios', 'variedades', 'musica', 'religioso', 'local'];

/** Rodapé da home. */
function rodape() {
  const link = (texto, aoClicar) => el('button', { onclick: aoClicar }, texto);
  return el('footer', { class: 'rodape-app' },
    el('div', { class: 'colunas' },
      el('div', {}, link('Canais ao vivo', () => ir('#/canais')), link('Guia de programação', () => ir('#/guia')), link('Filmes', () => ir('#/filmes'))),
      el('div', {}, link('Séries', () => ir('#/series')), link('Minha lista', () => ir('#/lista')), link('Minha conta', () => ir('#/conta'))),
      el('div', {}, appDeLoja ? null : link('Planos e assinatura', () => ir('#/planos')), link('Perfis de visualização', () => ir('#/perfis')),
        link('Telas em uso', () => ir('#/conta'))),
      el('div', {}, el('span', {}, `Plano ${conta?.assinatura?.plano?.nome ?? '—'}`), el('span', {}, conta?.usuario?.email ?? ''))),
    el('div', { class: 'mini' }, '© PLAY TECH VIP'));
}

/** Destaque do topo que troca sozinho. */
function heroEl(destaques) {
  let i = 0;
  const caixa = el('section', { class: 'hero' });
  const pontos = el('div', { class: 'pontos' });

  const pintar = () => {
    const d = destaques[i];
    const alvo = d.tipo === 'titulo' ? d.titulo : d.canal;
    const imagem = arte(d.arte);
    const botaoAssistir = el('button', { class: 'btn claro grande' }, icone('tocar'), d.tipo === 'canal' ? 'Assistir ao vivo' : 'Assistir');
    botaoAssistir.addEventListener('click', () => acao(botaoAssistir, () => (d.tipo === 'canal'
      ? tocarCanal({ ...d.canal, bloqueado: d.bloqueado })
      : tocarItem({ ...d.titulo, tipo: d.titulo.tipo }))));

    limpar(caixa,
      el('div', { class: 'arte' }, imagem ? el('img', { src: imagem, alt: '' }) : null),
      el('div', { class: 'texto' },
        d.chamada ? el('div', { class: 'chamada' }, d.chamada) : null,
        el('h1', {}, alvo.nome),
        el('div', { class: 'linha', style: 'gap:8px' },
          d.tipo === 'canal' ? el('span', { class: 'etiqueta vivo' }, 'AO VIVO') : null,
          etiquetaIdade(alvo.classificacao ?? 0),
          d.tipo === 'canal' && d.canal.agora ? el('span', { class: 'pequeno mudo' }, `${d.canal.agora.titulo} · até ${hora(d.canal.agora.fim)}`)
            : el('span', { class: 'pequeno mudo' }, [alvo.ano, duracao(alvo.duracao_s)].filter(Boolean).join(' · '))),
        d.descricao ? el('p', { class: 'sinopse tres-linhas' }, d.descricao) : null,
        el('div', { class: 'linha' },
          botaoAssistir,
          d.tipo === 'titulo' ? el('button', { class: 'btn grande', onclick: () => abrirTitulo(d.titulo) }, icone('info'), 'Mais informações') : null,
          d.tipo === 'canal' ? el('button', { class: 'btn vazio grande', onclick: () => ir('#/guia') }, icone('tv'), 'Ver a programação') : null)),
      destaques.length > 1 ? pontos : null);

    limpar(pontos, destaques.map((_, j) => el('button', {
      class: j === i ? 'on' : '', 'aria-label': `Destaque ${j + 1}`, onclick: () => { i = j; pintar(); },
    })));
  };
  pintar();
  if (destaques.length > 1) pararTela = repetir(() => { i = (i + 1) % destaques.length; pintar(); }, 9000);
  return caixa;
}

// ---------------------------------------------------------------- Canais ao vivo

async function telaCanais(params) {
  // A lista guardada (a tela inicial já a buscou) desenha na hora; a atual chega por trás e
  // entra na próxima atualização automática da tela, logo abaixo.
  const guardados = copia.ler('/tv/canais')?.canais;
  const atual = buscarEGuardar('/tv/canais');
  const { canais } = guardados ? { canais: [...guardados] } : await atual;
  // Separado por tema. Com mais de cem canais, uma lista só vira uma parede de cartões em que
  // ninguém acha nada; por tema, a pessoa vai direto em Esportes ou Kids e pronto.
  const temas = ORDEM_CATEGORIAS.filter((c) => canais.some((x) => x.categoria === c))
    .concat([...new Set(canais.map((c) => c.categoria))].filter((c) => !ORDEM_CATEGORIAS.includes(c)));
  // A faixa de categorias da home traz o tema no endereço (#/canais?tema=esportes).
  let filtro = temas.includes(params?.get('tema')) ? params.get('tema') : 'todas';
  const corpo = el('div', { class: 'coluna', style: 'gap:26px' });

  const grade = (lista) => el('div', { class: 'grade', style: 'grid-template-columns:repeat(auto-fill,minmax(300px,1fr))' },
    lista.map((c) => canalCartao(c, { aoAbrir: tocarCanal })));

  // Os botões coloridos das categorias, os mesmos da tela inicial: dentro de uma categoria aparecem
  // as OUTRAS (em Esportes: Filmes, Séries, Notícias…), para a pessoa passar de uma para outra sem
  // voltar ao início. (Antes eram pílulas cinzas de filtro, com título e botão do guia em cima.)
  const ordem = (c) => (ORDEM_DOS_TEMAS.includes(c) ? ORDEM_DOS_TEMAS.indexOf(c) : 99);
  const faixa = faixaDeTemas(temas.filter((c) => c !== filtro).sort((a, b) => ordem(a) - ordem(b))
    .map((chave) => ({ chave, rotulo: CATEGORIAS_CANAL[chave] ?? chave, aoAbrir: () => ir(`#/canais?tema=${chave}`) })));

  const pintar = () => {
    const mostrar = filtro === 'todas' ? temas : [filtro];
    const secoes = mostrar.map((tema) => {
      const doTema = canais.filter((c) => c.categoria === tema);
      if (!doTema.length) return null;
      return el('section', { class: 'tema' },
        el('header', { class: 'linha entre' },
          el('h2', {}, CATEGORIAS_CANAL[tema] ?? tema),
          el('span', { class: 'mudo pequeno' }, doTema.length > 1 ? `${doTema.length} canais` : '1 canal')),
        grade(doTema));
    }).filter(Boolean);
    limpar(corpo, secoes.length ? secoes : vazio('Nenhum canal neste tema.'));
  };
  pintar();

  // A página de um tema (Esportes, Filmes, Séries…) abre com a vitrine dele em cima, igual à tela
  // inicial: os programas dos canais do tema e a foto de fundo. "Todos" segue sem vitrine.
  const paradas = [];
  const vitrine = filtro === 'todas' ? null : vitrineDeCanais(canais, {
    tema: filtro,
    aoAssistir: tocarCanal,
    aoVerTema: () => corpo.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    registrarParada: (parar) => paradas.push(parar),
    renovar: canaisDeNovo,
  });
  conteudo.classList.toggle('home-tv', Boolean(vitrine));
  // Na página de uma categoria: vitrine, botões das outras categorias e os canais. Em "todos os
  // canais" (o "Canais ao vivo" do menu): título, guia, botões de todas as categorias e os canais.
  const cabeca = vitrine ? null : el('div', { class: 'secao' },
    el('div', { class: 'linha entre' },
      el('h1', {}, 'Canais ao vivo'),
      el('button', { class: 'btn pequeno', onclick: () => ir('#/guia') }, icone('tv'), 'Guia de programação')));
  limpar(conteudo, vitrine, cabeca, faixa, el('div', { class: 'secao sem-topo' }, corpo));
  // O "no ar agora" muda sozinho: recarrega de 2 em 2 minutos. (Desenhada da cópia guardada, a
  // lista é trocada pela atual assim que ela chega.)
  const trocar = (r) => { canais.splice(0, canais.length, ...r.canais); pintar(); };
  if (guardados) atual.then(trocar).catch(() => {});
  else atual.catch(() => {});
  let primeira = true;
  paradas.push(repetir(async () => {
    if (primeira) { primeira = false; return; }
    trocar(await buscarEGuardar('/tv/canais'));
  }, 120_000));
  pararTela = () => paradas.forEach((parar) => parar());
}

// ---------------------------------------------------------------- Guia (EPG)

async function telaGuia(diaPedido) {
  // Sem dia escolhido, o servidor devolve a partir de agora (independe do fuso do aparelho).
  const guia = await api.get(diaPedido ? `/tv/guia?dia=${diaPedido}` : '/tv/guia');
  const { canais, dia } = guia;
  const hojeDoServidor = guia.hoje ?? dia;
  // Só os dias que têm grade (o servidor diz quais): os que já passaram e os que vêm.
  const dias = guia.dias?.length ? guia.dias : Array.from({ length: 7 }, (_, i) => somarDias(dia, i));
  const nomeDoDia = (d) => (d === hojeDoServidor ? 'Hoje'
    : d === somarDias(hojeDoServidor, -1) ? 'Ontem'
      : d === somarDias(hojeDoServidor, 1) ? 'Amanhã' : diaSemana(d));
  const ehHoje = dia === hojeDoServidor;
  // Hoje, todo canal aparece: o que não tem grade divulgada continua no ar e a fileira leva a
  // ele. Nos outros dias a tela é só a programação — canal que ainda não tem a grade daquele dia
  // não ganha uma fileira em branco; um aviso no fim diz quantos ficaram de fora.
  // (Programa que só termina nesse dia — o filme da véspera que passa da meia-noite — não conta.)
  const daTela = ehHoje ? canais : canais.filter((c) => c.programas.some((p) => !guia.de || p.inicio >= guia.de));
  const semGradeNoDia = canais.length - daTela.length;

  const linhas = daTela.map((c) => el('div', { class: 'guia-linha' },
    (() => {
      const b = el('button', { class: 'guia-canal' },
        el('div', { class: 'logo' }, arte(c.logo) ? el('img', { src: arte(c.logo, 160), alt: '', loading: 'lazy' }) : String(c.numero)),
        el('div', { class: 'meio' }, el('strong', { class: 'cortar' }, c.nome), el('div', { class: 'mini apagado' }, `canal ${c.numero}`)));
      b.addEventListener('click', () => tocarCanal(c));
      return b;
    })(),
    el('div', { class: 'guia-programas' }, c.programas.length
      ? c.programas.map((p) => {
        const noAr = p.andamento !== null && p.andamento !== undefined;
        const b = el('button', { class: `guia-programa${noAr ? ' agora' : ''}` },
          el('div', { class: 'hora' }, `${hora(p.inicio)} – ${hora(p.fim)}${noAr ? ' · agora' : ''}`),
          el('div', { class: 'duas-linhas', style: 'font-weight:700;font-size:13.5px' }, p.titulo),
          p.classificacao ? el('div', { style: 'margin-top:5px' }, etiquetaIdade(p.classificacao)) : null,
          noAr ? el('div', { class: 'barra-progresso vivo', style: 'margin-top:6px' }, el('span', { style: `width:${p.andamento}%` })) : null);
        b.addEventListener('click', () => modal(p.titulo, (fechar) => [
          el('div', { class: 'linha', style: 'gap:8px;margin-bottom:8px' },
            el('span', { class: 'etiqueta' }, `${c.nome} · canal ${c.numero}`),
            el('span', { class: 'etiqueta info' }, `${hora(p.inicio)} – ${hora(p.fim)}`),
            etiquetaIdade(p.classificacao),
            noAr ? el('span', { class: 'etiqueta vivo' }, 'AO VIVO') : null),
          p.subtitulo ? el('p', { class: 'forte', style: 'margin:0' }, p.subtitulo) : null,
          // A descrição vem agora, não junto com a grade inteira: ela sozinha respondia por
          // 2,5 MB dos 3,1 MB do guia — texto que ninguém vê até tocar num programa.
          (() => {
            const alvo = el('p', { class: 'mudo' }, 'Carregando a descrição…');
            api.get(`/tv/programa/${p.id}`)
              .then((r) => { alvo.textContent = r.programa?.descricao || 'Sem descrição na grade.'; })
              .catch(() => { alvo.textContent = 'Sem descrição na grade.'; });
            return alvo;
          })(),
          el('div', { class: 'linha fim' },
            el('button', { class: 'btn vazio', onclick: () => fechar() }, 'Fechar'),
            noAr ? el('button', { class: 'btn primario', onclick: () => { fechar(); tocarCanal(c); } }, icone('tocar'), 'Assistir agora') : null),
        ]));
        return b;
      })
      // Canal sem grade divulgada: continua no ar, 24 horas — a fileira diz isso e leva ao canal,
      // em vez de um aviso que parece defeito.
      : ehHoje
        ? (() => {
          const b = el('button', { class: 'guia-programa agora sem-grade' },
            el('div', { class: 'hora' }, 'No ar agora'),
            el('div', { style: 'font-weight:700;font-size:13.5px' }, 'Programação ao vivo, 24 horas'),
            el('div', { class: 'mini apagado', style: 'margin-top:4px' }, 'Toque para assistir. A grade deste canal não é divulgada.'));
          b.addEventListener('click', () => tocarCanal(c));
          return b;
        })()
        : null)));

  limpar(conteudo, el('div', { class: 'secao' },
    el('h1', {}, 'Guia de programação'),
    el('div', { class: 'guia-dias' }, dias.map((d) => el('button', {
      class: `btn pequeno${d === dia ? ' primario' : ' vazio'}`,
      onclick: () => ir(d === hojeDoServidor ? '#/guia' : `#/guia?dia=${d}`),
    }, nomeDoDia(d)))),
    el('div', { class: 'guia' }, linhas.length ? linhas
      : vazio(canais.length ? 'A grade deste dia ainda não foi divulgada.' : 'Nenhum canal disponível.')),
    semGradeNoDia && linhas.length ? el('p', { class: 'pequeno mudo guia-nota' },
      `${semGradeNoDia === 1 ? '1 canal ainda não tem' : `${semGradeNoDia} canais ainda não têm`} a grade deste dia divulgada.`) : null));
  // Cada fileira começa no programa que está no ar (ou no começo do dia, se for outro dia).
  for (const faixa of conteudo.querySelectorAll('.guia-programas')) {
    const noAr = faixa.querySelector('.guia-programa.agora');
    if (noAr) faixa.scrollLeft = Math.max(0, noAr.offsetLeft - faixa.offsetLeft - 8);
  }
  // Com dias para trás na fila, o dia escolhido pode ficar fora da tela no celular.
  const escolhido = conteudo.querySelector('.guia-dias .btn.primario');
  const fila = escolhido?.parentElement;
  if (fila) fila.scrollLeft = Math.max(0, escolhido.offsetLeft - fila.offsetLeft - 8);
}

// ---------------------------------------------------------------- Catálogo

async function telaCatalogo(tipo, titulo, params) {
  const genero = params.get('genero') ?? '';
  const ordem = params.get('ordem') ?? 'recentes';
  const [{ generos }, dados] = await Promise.all([
    api.get('/tv/generos'),
    api.get(`/tv/catalogo?tipo=${tipo}&ordem=${ordem}${genero ? `&genero=${encodeURIComponent(genero)}` : ''}&por_pagina=60`),
  ]);
  const trocar = (chave, valor) => {
    const p = new URLSearchParams({ ordem, ...(genero ? { genero } : {}) });
    if (valor) p.set(chave, valor); else p.delete(chave);
    ir(`#/${tipo === 'filme' ? 'filmes' : 'series'}?${p}`);
  };

  limpar(conteudo, el('div', { class: 'secao' },
    el('h1', {}, titulo),
    el('div', { class: 'filtros' },
      el('label', { class: 'campo' }, 'Gênero', el('select', { onchange: (e) => trocar('genero', e.target.value) },
        el('option', { value: '' }, 'Todos'),
        generos.filter((g) => g.titulos_n > 0).map((g) => el('option', { value: g.slug, ...(g.slug === genero ? { selected: true } : {}) }, `${g.nome} (${g.titulos_n})`)))),
      el('label', { class: 'campo' }, 'Ordenar por', el('select', { onchange: (e) => trocar('ordem', e.target.value) },
        [['recentes', 'Mais recentes'], ['populares', 'Mais assistidos'], ['nome', 'Nome (A–Z)'], ['ano', 'Ano']].map(([val, rot]) => el('option', {
          value: val, ...(val === ordem ? { selected: true } : {}),
        }, rot)))),
      el('div', { class: 'pequeno mudo', style: 'margin-left:auto' }, `${dados.total} ${dados.total === 1 ? 'título' : 'títulos'}`)),
    dados.itens.length
      ? grade(dados.itens.map((t) => cartaz(t, opcoesCartaz())))
      : vazio('Nada por aqui ainda com esses filtros.')));
}

async function telaMinhaLista() {
  const { itens } = await api.get('/tv/minha-lista');
  limpar(conteudo, el('div', { class: 'secao' },
    el('h1', {}, 'Minha lista'),
    itens.length
      ? grade(itens.map((t) => cartaz(t, opcoesCartaz())))
      : vazio('Sua lista está vazia. Toque em "Minha lista" na página de um filme ou série.',
        el('button', { class: 'btn primario', onclick: () => ir('#/') }, 'Ver o catálogo'))));
}

async function telaBusca(q) {
  if (!q || q.length < 2) return ir('#/');
  const r = await api.get(`/tv/busca?q=${encodeURIComponent(q)}`);
  const partes = [el('h1', {}, `Resultados para "${r.termo}"`)];
  if (r.titulos.length) partes.push(el('h2', { style: 'margin-top:18px' }, 'Filmes e séries'), grade(r.titulos.map((t) => cartaz(t, opcoesCartaz()))));
  if (r.canais.length) {
    partes.push(el('h2', { style: 'margin-top:26px' }, 'Canais'),
      el('div', { class: 'grade', style: 'grid-template-columns:repeat(auto-fill,minmax(300px,1fr))' },
        r.canais.map((c) => canalCartao({ ...c, agora: null }, { aoAbrir: tocarCanal }))));
  }
  if (r.programas.length) {
    partes.push(el('h2', { style: 'margin-top:26px' }, 'Na programação'),
      el('div', { class: 'coluna' }, r.programas.map((p) => el('button', {
        class: 'cartao fundo linha entre',
        style: 'text-align:left;cursor:pointer',
        onclick: () => ir('#/guia'),
      },
      el('div', {}, el('strong', {}, p.titulo), el('div', { class: 'pequeno mudo' }, `${p.canal_nome} · canal ${p.canal_numero} · ${hora(p.inicio)}`)),
      icone('seta')))));
  }
  if (!r.titulos.length && !r.canais.length && !r.programas.length) partes.push(vazio('Não encontramos nada com esse nome.'));
  limpar(conteudo, el('div', { class: 'secao' }, partes));
  return undefined;
}

// Guarda os arquivos do app (abre rápido e aguenta a rede oscilar); sem https, o navegador ignora.
registrarServiceWorker();

iniciar();
