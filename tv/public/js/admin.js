import { api, sessao, arte, BASE } from './api.js';
import { el, $, limpar, icone, toast, acao, marca, modal, lerForm, dataHora, hora, duracao, numero, atrasar, repetir,
  etiquetaIdade, CATEGORIAS_CANAL, dataBR, confirmar } from './ui.js';
import { cabeca, indicador, tabela, td, botao, campo, area, escolha, caixaSim, CLASSIFICACOES_OPCOES } from './admin-ui.js';
import { enviarImagem, lerTexto } from './envio.js';
import { telaCatalogo, telaTituloEditor } from './admin-catalogo.js';
import { TELAS_NEGOCIO } from './admin-negocio.js';
// O painel também precisa registrar o service worker. Sem isto ele era CONTROLADO por um
// service worker registrado pelo app do assinante, mas nunca pedia atualização nem recarregava
// quando uma versão nova entrava — e ficava com os arquivos antigos.
import { registrarServiceWorker } from './instalar.js';

const raiz = $('#app');
let usuario = null;
let tela = 'painel';
let pararTela = null;
let contadores = {};

window.addEventListener('tv:sair', () => iniciar());

// ---------------------------------------------------------------- entrada da equipe

function telaLogin(mensagem) {
  const f = el('form', { class: 'form' },
    campo('E-mail', { name: 'email', type: 'email', required: true, autocomplete: 'username' }),
    campo('Senha', { name: 'senha', type: 'password', required: true, autocomplete: 'current-password' }),
    el('button', { class: 'btn primario grande bloco' }, 'Entrar no painel'));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    acao(f.querySelector('button'), async () => {
      const r = await api.post('/auth/login', lerForm(f));
      if (r.usuario.perfil === 'assinante') throw new Error('Esta conta é de assinante. Use o app em /.');
      sessao.set({ token: r.token, usuario: r.usuario });
      iniciar();
    });
  });
  limpar(raiz, el('div', { class: 'entrada' }, el('div', { class: 'caixa' },
    marca('Operação'),
    el('h1', { style: 'margin:18px 0 4px' }, 'Painel da operação'),
    el('p', { class: 'mudo', style: 'margin:0 0 16px' }, 'Canais, grade, catálogo, assinantes e audiência.'),
    mensagem ? el('div', { class: 'aviso erro', style: 'margin-bottom:12px' }, mensagem) : null,
    f)));
}

async function iniciar() {
  pararTela?.();
  pararTela = null;
  const s = sessao.get();
  if (!s?.token) return telaLogin();
  try {
    const r = await api.get('/auth/me');
    if (r.usuario.perfil === 'assinante') {
      sessao.limpar();
      return telaLogin('Esta conta é de assinante. Use o app em /.');
    }
    usuario = r.usuario;
  } catch (err) {
    sessao.limpar();
    return telaLogin(err.status === 401 ? null : err.message);
  }
  try { tela = sessionStorage.getItem('playtechvip.admin.tela') || 'painel'; } catch { /* padrão */ }
  return ir(tela);
}

// ---------------------------------------------------------------- menu

const TELAS = {
  painel: ['Painel', telaPainel, 'conteudo'],
  assistindo: ['Assistindo agora', telaAssistindo, 'conteudo'],
  monitoramento: ['Monitoramento', telaMonitoramento, 'conteudo'],
  canais: ['Canais', telaCanais, 'conteudo'],
  grade: ['Grade (EPG)', telaGrade, 'conteudo'],
  catalogo: ['Catálogo', (c) => telaCatalogo(c, { ir, abrirTitulo }), 'conteudo'],
  home: ['Destaques e home', telaHome, 'conteudo'],
  ...TELAS_NEGOCIO,
};

const GRUPOS = [['Conteúdo', 'conteudo'], ['Negócio', 'negocio'], ['Plataforma', 'plataforma']];

function ir(novaTela, dados = null) {
  pararTela?.();
  pararTela = null;
  const def = TELAS[novaTela];
  if (!def || (def[3] && usuario.perfil !== def[3])) novaTela = 'painel';
  tela = novaTela;
  try { sessionStorage.setItem('playtechvip.admin.tela', tela); } catch { /* ignora */ }
  const principal = el('main');
  // A gaveta trava a rolagem do fundo enquanto está aberta. Toda troca de tela desmonta a
  // casca e monta outra, então a trava precisa ser solta aqui: sem isto, escolher um item do
  // menu deixava a página seguinte sem rolagem — a tela parecia travada.
  document.body.classList.remove('menu-aberto');

  // No celular o menu é uma gaveta: abre por cima do conteúdo e fecha ao escolher, ao tocar
  // fora ou com Esc. No computador ele continua fixo na lateral, e nada disso aparece.
  const menu = el('nav', { class: 'menu', id: 'menu-painel' });
  const fundo = el('div', { class: 'menu-fundo', 'aria-hidden': 'true' });
  const botaoMenu = el('button', { class: 'menu-botao', type: 'button', 'aria-label': 'Abrir o menu',
    'aria-controls': 'menu-painel', 'aria-expanded': 'false' }, icone('menu'));
  const fecharMenu = () => {
    menu.classList.remove('aberto');
    fundo.classList.remove('aberto');
    botaoMenu.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('menu-aberto');
  };
  const abrirMenu = () => {
    menu.classList.add('aberto');
    fundo.classList.add('aberto');
    botaoMenu.setAttribute('aria-expanded', 'true');
    document.body.classList.add('menu-aberto');
    menu.querySelector('button.on, button')?.focus({ preventScroll: true });
  };
  botaoMenu.addEventListener('click', () => (menu.classList.contains('aberto') ? fecharMenu() : abrirMenu()));
  fundo.addEventListener('click', fecharMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharMenu(); });

  limpar(raiz, el('div', { class: 'painel' },
    el('header', { class: 'painel-topo' },
      botaoMenu,
      marca('Operação'),
      el('span', { class: 'topo-tela' }, TELAS[novaTela]?.[0] ?? '')),
    fundo,
    limpar(menu,
      marca('Operação'),
      GRUPOS.map(([nomeGrupo, chave]) => {
        const itens = Object.entries(TELAS).filter(([, t]) => t[2] === chave && (!t[3] || usuario.perfil === t[3]));
        if (!itens.length) return null;
        return [el('div', { class: 'grupo' }, nomeGrupo), itens.map(([k, [rotulo]]) => el('button', {
          class: k === tela ? 'on' : '',
          onclick: () => { fecharMenu(); ir(k); },
        }, rotulo, contadores[k] ? el('span', { class: 'contador' }, contadores[k]) : null))];
      }),
      el('div', { class: 'rodape' },
        el('div', {}, usuario.nome),
        el('div', { class: 'mini apagado' }, usuario.perfil === 'admin' ? 'Administrador' : 'Curadoria'),
        el('div', { class: 'linha', style: 'margin-top:8px;gap:6px' },
          el('a', { class: 'btn pequeno vazio', href: '../' }, 'Ver o app'),
          el('button', { class: 'btn pequeno vazio', onclick: () => { sessao.limpar(); iniciar(); } }, 'Sair')))),
    principal));
  Promise.resolve(TELAS[tela][1](principal, dados)).catch((err) => {
    limpar(principal, cabeca(TELAS[tela][0]), el('div', { class: 'aviso erro' }, err.message),
      el('button', { class: 'btn', style: 'margin-top:12px', onclick: () => ir(tela, dados) }, 'Tentar de novo'));
  });
}

const abrirTitulo = (id) => ir('titulo', id);
TELAS.titulo = ['Catálogo', (c, id) => telaTituloEditor(c, id, { voltar: () => ir('catalogo') }), 'oculto'];

// ---------------------------------------------------------------- Painel

async function telaPainel(c) {
  const corpo = el('div', { class: 'coluna' });
  limpar(c, cabeca('Painel', el('span', { class: 'pequeno mudo' }, 'Atualiza sozinho')), corpo);
  pararTela = repetir(async () => {
    const p = await api.get('/admin/painel');
    contadores = {
      faturas: p.receita?.vencidas_n || 0,
      canais: p.canais_com_falha.length,
      catalogo: p.conteudo.titulos_rascunho,
    };
    limpar(corpo,
      el('div', { class: 'indicadores' },
        indicador('Assistindo agora', p.audiencia.telas_agora, `${p.audiencia.sessoes_hoje} sessões hoje`, true),
        indicador('Minutos assistidos hoje', numero(p.audiencia.minutos_hoje)),
        indicador('Assinantes ativos', numero(p.assinantes.ativos), p.assinantes.novos_no_mes !== undefined ? `${p.assinantes.novos_no_mes} novos no mês` : null),
        p.receita ? indicador('Receita recorrente (MRR)', (p.receita.mrr_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
          `recebido no mês ${(p.receita.recebido_no_mes_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`) : null,
        p.receita ? indicador('A receber', (p.receita.a_receber_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
          `${p.receita.faturas_abertas} fatura(s) · ${p.receita.vencidas_n} vencida(s)`) : null,
        indicador('Canais no ar', `${p.conteudo.canais - p.conteudo.canais_fora_do_ar}/${p.conteudo.canais}`,
          p.conteudo.canais_fora_do_ar ? `${p.conteudo.canais_fora_do_ar} com falha de sinal` : 'todos respondendo'),
        indicador('Catálogo publicado', numero(p.conteudo.titulos_publicados), `${p.conteudo.episodios} episódios · ${p.conteudo.titulos_rascunho} rascunho(s)`),
        indicador('Programas na grade', numero(p.conteudo.programas_na_grade), 'daqui para a frente')),
      p.canais_com_falha.length ? el('div', { class: 'cartao' },
        el('h3', {}, 'Canais fora do ar'),
        el('div', { class: 'coluna' }, p.canais_com_falha.map((x) => el('div', { class: 'linha entre' },
          el('div', {}, el('strong', {}, `${x.numero} · ${x.nome}`), el('div', { class: 'pequeno mudo' }, x.sinal_detalhe ?? 'sem detalhe')),
          el('div', { class: 'linha' }, el('span', { class: 'mini apagado' }, dataHora(x.sinal_em)),
            botao('Abrir canais', 'vazio', async () => ir('canais'))))))) : null,
      p.enviando.length ? el('div', { class: 'cartao' }, el('h3', {}, 'Envios em andamento'),
        el('div', { class: 'coluna' }, p.enviando.map((m) => el('div', { class: 'envio' },
          el('div', { class: 'meio' }, el('strong', { class: 'cortar' }, m.nome_original),
            el('div', { class: 'barra-progresso', style: 'margin-top:6px' }, el('span', { style: `width:${Math.round((m.recebido / m.tamanho) * 100)}%` }))),
          el('span', { class: 'etiqueta aviso' }, `${Math.round((m.recebido / m.tamanho) * 100)}%`))))) : null);
    // Atualiza os contadores do menu sem redesenhar a tela toda.
    for (const b of document.querySelectorAll('.menu button')) {
      const chave = Object.entries(TELAS).find(([, t]) => t[0] === b.textContent.replace(/\d+$/, '').trim())?.[0];
      if (chave && contadores[chave]) {
        if (!b.querySelector('.contador')) b.append(el('span', { class: 'contador' }, contadores[chave]));
        else b.querySelector('.contador').textContent = contadores[chave];
      } else b.querySelector('.contador')?.remove();
    }
  }, 15_000);
}

async function telaAssistindo(c) {
  const corpo = el('div');
  limpar(c, cabeca('Assistindo agora', el('span', { class: 'pequeno mudo' }, 'Atualiza a cada 10 segundos')), corpo);
  pararTela = repetir(async () => {
    const { telas } = await api.get('/admin/assistindo');
    limpar(corpo,
      el('div', { class: 'indicadores', style: 'margin-bottom:16px' },
        indicador('Telas abertas', telas.length, null, true),
        indicador('Ao vivo', telas.filter((t) => t.tipo === 'canal').length, 'canais'),
        indicador('Sob demanda', telas.filter((t) => t.tipo !== 'canal').length, 'filmes e episódios')),
      tabela(['Assinante', 'Perfil', 'O que está assistindo', 'Aparelho', 'Desde', '>Tempo'],
        telas.map((t) => el('tr', {},
          td(t.assinante), td(t.perfil),
          td(el('div', {}, el('strong', {}, t.o_que), el('div', { class: 'mini apagado' }, t.tipo === 'canal' ? 'ao vivo' : 'sob demanda'))),
          td(t.dispositivo ?? '—'), td(hora(t.iniciada_em)), td(duracao(t.segundos), true))),
        'Ninguém assistindo neste instante.'));
  }, 10_000);
}

// ---------------------------------------------------------------- Monitoramento

/**
 * Quando um vídeo trava, de onde veio — com as provas. O servidor mede a si mesmo, o sinal de
 * cada canal e os pedidos de cada tela; o aparelho avisa quando travou e manda o que mediu na
 * hora; o servidor cruza tudo e só aponta uma causa quando há prova (server/lib/monitoramento.js).
 */
async function telaMonitoramento(c) {
  const corpo = el('div');
  // A busca fica fora das partes que se redesenham a cada 15 s: senão o campo perderia o que a
  // pessoa está digitando. Pelo mesmo motivo, as provas abertas são lembradas pelo id.
  let busca = '';
  let atualizar = async () => {};
  const campoBusca = el('input', { type: 'search', placeholder: 'Procurar assinante (nome ou e-mail)', 'aria-label': 'Procurar assinante', style: 'min-width:min(320px,70vw)' });
  campoBusca.addEventListener('input', atrasar(() => { busca = campoBusca.value.trim(); atualizar(); }, 400));
  const verAssinante = (texto) => {
    campoBusca.value = texto;
    busca = texto;
    atualizar().then(() => document.getElementById('travamentos-lista')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const provasAbertas = new Set();
  // A tela mostra o essencial; o resto fica dobrado e abre com um toque. O que a pessoa abriu
  // continua aberto a cada atualização.
  const abertos = new Set();
  let listaInteira = false;
  const LINHAS = 6;
  const dobra = (chave, titulo, ...conteudo) => {
    const d = el('details', { class: 'dobra', ...(abertos.has(chave) ? { open: true } : {}) }, el('summary', {}, titulo), ...conteudo);
    d.addEventListener('toggle', () => { if (d.open) abertos.add(chave); else abertos.delete(chave); });
    return d;
  };
  const topo = el('div');
  const resto = el('div');
  limpar(corpo, topo,
    el('div', { class: 'linha entre', style: 'margin:22px 0 10px;gap:12px;flex-wrap:wrap;align-items:center' },
      el('h2', { style: 'margin:0' }, 'Travamentos nas últimas 24 horas'), campoBusca),
    resto);
  limpar(c, cabeca('Monitoramento', el('span', { class: 'pequeno mudo' }, 'Atualiza a cada 15 segundos')), corpo);
  const COR = { canal: '#E5536B', servidor: '#F0A020', rede: '#B4539E', internet: '#2F8FE3', aparelho: '#1F9E94', indefinido: '#7B8194', origem_externa: '#7B8194' };
  const COR_PROVA = { nosso: '#E5536B', assinante: '#2F8FE3', limpo: '#3FA34D', info: '#7B8194' };
  const NOME_PROVA = { nosso: 'Aponta para o nosso lado', assinante: 'Aponta para o lado do assinante', limpo: 'Do nosso lado estava bem', info: 'Informação' };
  const selo = (causa, rotulo) => el('span', { class: 'etiqueta', style: `background:${COR[causa] ?? '#555'};color:#fff;border:0` }, rotulo);
  /** As provas de um travamento, fechadas até a pessoa pedir para ver. */
  const listaDeProvas = (x) => {
    if (!x.provas?.length) return null;
    const d = el('details', { class: 'provas', ...(provasAbertas.has(x.id) ? { open: true } : {}) },
      el('summary', {}, `Ver as provas (${x.provas.length})`),
      el('ul', {}, x.provas.map((p) => el('li', {},
        el('span', { class: 'ponto', style: `background:${COR_PROVA[p.lado] ?? COR_PROVA.info}`, title: NOME_PROVA[p.lado] ?? '' }),
        el('span', {}, p.texto)))));
    d.addEventListener('toggle', () => { if (d.open) provasAbertas.add(x.id); else provasAbertas.delete(x.id); });
    return d;
  };
  // Travamento dura segundos: "1min" para 12 s esconderia o que interessa.
  const tempo = (seg) => (seg < 60 ? `${seg} s` : seg < 3600 ? `${Math.floor(seg / 60)} min ${seg % 60 ? `${seg % 60} s` : ''}`.trim() : duracao(seg));
  const quando = (iso) => {
    const d = new Date(iso);
    const hojeIso = new Date().toDateString() === d.toDateString();
    return hojeIso ? hora(iso) : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hora(iso)}`;
  };
  // Barrinhas das últimas 24 h (o pior minuto de cada hora).
  const barras = (horas, campo, { max, limite, sufixo, inverso = false }) => {
    if (!horas.length) return el('div', { class: 'mini apagado' }, 'Sem medidas ainda (começam ao ligar o servidor).');
    return el('div', { style: 'display:flex;align-items:flex-end;gap:3px;height:64px' }, horas.map((h) => {
      const valor = h[campo];
      if (valor === null || valor === undefined) return el('div', { style: 'flex:1;height:2px;background:#333' });
      const alto = Math.max(3, Math.min(64, Math.round((valor / max) * 64)));
      const ruim = inverso ? valor <= limite : valor >= limite;
      return el('div', { title: `${quando(h.em)} · ${valor}${sufixo}`, style: `flex:1;height:${alto}px;border-radius:2px;background:${ruim ? '#E5536B' : '#3FA34D'}` });
    }));
  };

  atualizar = async () => {
    const pedida = busca;
    const m = await api.get(`/admin/monitoramento${pedida ? `?assinante=${encodeURIComponent(pedida)}` : ''}`);
    if (pedida !== busca) return;   // a pessoa já digitou outra coisa: esta resposta ficou velha
    const s = m.servidor;
    const t24 = m.travamentos_24h;
    const lado = m.travamentos_24h_lado;

    const estadoServidor = !s ? el('div', { class: 'cartao' }, 'Medindo… os primeiros números aparecem em 10 segundos.')
      : el('div', { class: `cartao${s.sobrecarga.length ? ' aviso' : ''}`, style: `border-left:4px solid ${s.sobrecarga.length ? '#E5536B' : '#3FA34D'}` },
        el('strong', {}, s.sobrecarga.length ? `Servidor sobrecarregado agora: ${s.sobrecarga.join(', ')}.` : 'Servidor bem agora.'),
        el('div', { class: 'indicadores juntos', style: 'margin-top:12px' },
          indicador('Processador', s.processador === null ? '—' : `${s.processador}%`, `${s.nucleos_maquina > s.nucleos ? `usando ${String(s.nucleos).replace('.', ',')} dos ${s.nucleos_maquina} núcleos da máquina` : `${s.nucleos} ${s.nucleos === 1 ? 'núcleo' : 'núcleos'}`} · alerta em ${m.limites.processador}%`),
          indicador('Memória livre', `${(s.memoriaLivreMB / 1024).toFixed(1)} GB`, `alerta abaixo de ${m.limites.memoriaLivreMB} MB`),
          indicador('Atraso de resposta', s.atrasoMs === null ? '—' : `${s.atrasoMs} ms`, `alerta em ${m.limites.atrasoMs} ms`),
          indicador('Saída de internet', s.saidaMbps === null ? '—' : `${s.saidaMbps} Mbps`, 'para os assinantes'),
          indicador('Disco livre', s.discoLivreGB === null ? '—' : `${s.discoLivreGB} GB`, null),
          indicador('Canais convertendo', s.conversoes, m.canais_ligados?.descanso ? (s.conversoes > 0 ? 'TV aberta ligada; os demais sobem quando alguém abrir o app' : 'em descanso: sobem quando alguém abrir o app')
            : s.conversoes > 0 && Number.isFinite(s.entradaMbps) ? `entrada de ${String(s.entradaMbps).replace('.', ',')} Mbps de sinal` : null)));

    // O sinal que chega do fornecedor. Só aparece quando há o que dizer: perda em vários canais
    // ao mesmo tempo agora, a proteção segurando a quantidade de canais, ou um episódio nas
    // últimas 24 horas (uma linha, com a prova de onde a perda aconteceu).
    const sn = m.sinal ?? {};
    const ep = sn.episodio;
    const numero = (n) => String(n).replace('.', ',');
    const ondeFoi = !ep ? '' : ep.onde === 'servidor'
      ? `A perda aconteceu dentro do servidor: ele recebeu o sinal e descartou ${ep.descartados} ${ep.descartados === 1 ? 'pacote' : 'pacotes'} por falta de espaço de recepção.`
      : 'A perda aconteceu antes do servidor (ele não registrou descarte na recepção): no link de entrada dele ou na saída do fornecedor.';
    const medida = !ep ? '' : ` Eram ${ep.convertendo} canais ligados${ep.entrada_mbps ? `, com ${numero(ep.entrada_mbps)} Mbps de sinal entrando` : ''}.`;
    const sinalRuim = sn.geral_agora || sn.protecao?.segurando
      ? el('div', { class: 'cartao', id: 'sinal-com-perda', style: 'border-left:4px solid #E5536B;margin-top:12px' },
        el('strong', {}, sn.geral_agora
          ? `Sinal do fornecedor chegando com perda em ${sn.com_perda_agora.length} canais agora: a imagem quebra neles para todos os assinantes.`
          : `O sinal do fornecedor chegou com perda em ${ep?.canais ?? 'vários'} canais ao mesmo tempo (${quando(ep?.inicio ?? sn.protecao.desde)}).`),
        el('div', { class: 'mini', style: 'margin-top:6px' }, `${ondeFoi}${medida}`),
        sn.protecao?.segurando ? el('div', { class: 'mini', style: 'margin-top:6px' },
          `Para não estragar os canais que estão no ar, a plataforma parou em ${sn.protecao.parou_em} canais sempre ligados; os demais abrem normalmente quando o assinante escolhe. `
          + `Tenta ligar mais ${sn.protecao.volta_min >= 90 ? `em ${Math.round(sn.protecao.volta_min / 60)} h` : `em ${sn.protecao.volta_min} min`}.`) : null)
      : ep ? el('p', { class: 'mini apagado', id: 'sinal-episodio', style: 'margin:10px 0 0' },
        `${quando(ep.inicio)}: o sinal do fornecedor chegou com perda em ${ep.canais} canais ao mesmo tempo. ${ondeFoi}${medida}`)
        : null;

    const paradosAgora = m.sinal_parado_agora.length
      ? el('div', { class: 'cartao', style: 'border-left:4px solid #E5536B;margin-top:12px' },
        el('strong', {}, 'Sinal parado agora (o fornecedor não está mandando vídeo):'),
        el('ul', { style: 'margin:8px 0 0 18px' }, m.sinal_parado_agora.map((p) => el('li', {}, `${p.nome} — há ${tempo(p.segundos)}`))))
      : null;

    // Quem está usando o processador, com o que dá para fazer a respeito.
    const pr = m.processador;
    const pctDe = (n) => (n === null || !pr.nucleos ? '—' : `${Math.round((100 * n) / pr.nucleos)}%`);
    const pesados = pr.canais.filter((x) => x.tratamento);
    const usoProcessador = !pr || pr.total === null ? null : el('div', {},
      pesados.length
        ? el('div', { class: 'aviso', style: 'margin-top:12px' },
          `${pesados.map((x) => x.nome).join(', ')} ${pesados.length > 1 ? 'estão' : 'está'} com tratamento de imagem ligado: cada canal assim gasta de 0,7 a 1,6 núcleo, contra 0,015 de um canal que só copia. `
          + 'Para baixar o processador: Canais → Editar o canal → Tratamento de imagem → "Nenhum".')
        : null,
      dobra('processador', 'Quem está usando o processador',
        el('div', { class: 'indicadores juntos em-linha' },
          indicador('Conversão dos canais', pctDe(pr.conversoes), `${pr.canais.length ? `${m.servidor.conversoes} canais` : 'nenhum canal'} · ${String(pr.conversoes).replace('.', ',')} núcleo`),
          indicador('Programa da plataforma', pctDe(pr.app), 'atender os assinantes e o painel'),
          indicador('Outros', pctDe(pr.outros), 'sistema, proxy e o resto da máquina')),
        pr.canais.length
          ? el('div', { style: 'margin-top:8px' }, tabela(['Canal', '>Processador', 'O que a conversão faz'],
            pr.canais.map((x) => el('tr', {},
              td(el('strong', {}, `${x.numero ?? ''} ${x.nome ?? ''}`.trim())),
              td(x.nucleos === null ? 'medindo…' : pctDe(x.nucleos), true),
              td(x.tratamento ? el('span', { style: 'color:#E5536B;font-weight:700' }, x.motivo) : x.motivo)))))
          : null));

    limpar(topo, estadoServidor, sinalRuim, usoProcessador, paradosAgora);
    const partes = (pares) => pares.map(([nome, n]) => `${nome} ${n}`).join(' · ');
    // Por assinante: só quem travou mais de uma vez. Um travamento isolado já está na lista de baixo.
    const recorrentes = m.busca ? [] : m.assinantes.filter((a) => a.total > 1).slice(0, 10);
    const visiveis = m.busca || listaInteira ? m.ultimos : m.ultimos.slice(0, LINHAS);
    const canaisRuins = m.canais.slice(0, 8);

    limpar(resto,
      el('div', { class: 'indicadores juntos em-linha' },
        indicador('Do nosso lado', lado.nosso, partes([['canal', t24.canal], ['servidor', t24.servidor], ['rede', t24.rede]])),
        indicador('Do lado do assinante', lado.assinante, `${partes([['conexão', t24.internet], ['aparelho', t24.aparelho]])} · só com prova`),
        indicador('Sem causa comprovada', lado.indefinido, 'ninguém é apontado sem prova')),

      canaisRuins.length ? el('h2', { style: 'margin-top:22px' }, 'Canais com problema (24 h)') : null,
      canaisRuins.length
        ? el('div', { class: 'cartao lista-curta' }, canaisRuins.map((x) => el('div', {},
          el('strong', {}, `${x.numero ?? ''} ${x.nome}`.trim()),
          el('span', { class: 'mini' }, [
            x.sinal_parou ? `sinal parou ${x.sinal_parou}×${x.segundos_parado ? ` (${tempo(x.segundos_parado)})` : ''}` : null,
            x.quedas ? `${x.quedas} ${x.quedas > 1 ? 'quedas' : 'queda'} de conexão` : null,
            x.perdas ? `sinal com perda ${x.perdas}×` : null,
            x.corrompido ? `sinal corrompido na origem ${x.corrompido}×` : null,
            x.travamentos ? `${x.travamentos} ${x.travamentos > 1 ? 'travamentos' : 'travamento'}` : null,
          ].filter(Boolean).join(' · ')))))
        : el('p', { class: 'mini apagado', style: 'margin:12px 0 0' }, 'Nenhum canal com problema nas últimas 24 horas.'),

      recorrentes.length ? el('h2', { style: 'margin-top:22px' }, 'Quem travou mais de uma vez (7 dias)') : null,
      recorrentes.length
        ? tabela(['Assinante', '>Travamentos', 'O que isso diz', ''],
          recorrentes.map((a) => el('tr', {},
            td(el('div', {}, a.nome ?? '—', el('div', { class: 'mini apagado' }, a.email ?? ''))),
            td(a.total, true),
            el('td', { class: 'larga' }, el('div', { class: 'mini', style: 'max-width:48ch' }, a.leitura)),
            td(el('button', { class: 'btn pequeno vazio', onclick: () => verAssinante(a.email ?? a.nome ?? '') }, 'Ver')))))
        : null,

      el('h2', { id: 'travamentos-lista', style: 'margin-top:22px' }, m.busca ? `Travamentos de "${m.busca}" (7 dias)` : 'Últimos travamentos'),
      tabela(['Canal', 'Quando', 'Assinante', 'Causa'],
        visiveis.map((x) => el('tr', {},
          td(el('strong', {}, x.canal_nome ? `${x.canal_numero ?? ''} ${x.canal_nome}`.trim() : x.titulo_nome ?? '—')),
          td(el('div', {}, quando(x.criado_em), el('div', { class: 'mini apagado' }, `parado ${tempo(x.segundos)}${x.fechou ? ' (desistiu)' : ''}`))),
          td(el('div', {}, x.assinante ?? '—', el('div', { class: 'mini apagado' }, x.dispositivo ?? x.email ?? ''))),
          el('td', { class: 'larga' }, el('div', {}, selo(x.causa, m.causas[x.causa] ?? x.causa),
            el('div', { class: 'mini apagado', style: 'margin-top:4px;max-width:52ch' }, x.detalhe ?? ''),
            listaDeProvas(x))))),
        m.busca ? `Nenhum travamento de "${m.busca}" nos últimos 7 dias.`
          : 'Nenhum travamento avisado ainda. Eles aparecem aqui quando o vídeo de algum assinante para e precisa ser socorrido.'),
      m.ultimos.length > visiveis.length
        ? el('button', { class: 'btn pequeno vazio', style: 'margin-top:10px', onclick: () => { listaInteira = true; atualizar(); } }, `Mostrar os ${m.ultimos.length}`)
        : null,

      dobra('horas', 'Servidor nas últimas 24 horas',
        el('p', { class: 'mini apagado', style: 'margin:0 0 10px' }, 'Uma barra por hora, com o pior momento dela. Vermelho: passou do limite de alerta.'),
        el('div', { class: 'cartao' },
          el('div', { class: 'mini', style: 'margin-bottom:6px' }, 'Processador (%)'),
          barras(m.horas, 'processador', { max: 100, limite: m.limites.processador, sufixo: '%' }),
          el('div', { class: 'mini', style: 'margin:14px 0 6px' }, 'Atraso de resposta (ms)'),
          barras(m.horas, 'atrasoMs', { max: Math.max(m.limites.atrasoMs * 2, ...m.horas.map((h) => h.atrasoMs ?? 0)), limite: m.limites.atrasoMs, sufixo: ' ms' }),
          el('div', { class: 'mini', style: 'margin:14px 0 6px' }, 'Saída de internet (Mbps)'),
          barras(m.horas, 'saidaMbps', { max: Math.max(1, ...m.horas.map((h) => h.saidaMbps ?? 0)), limite: Infinity, sufixo: ' Mbps' }),
          el('div', { class: 'mini', style: 'margin:14px 0 6px' }, 'Entrada do sinal dos canais (Mbps)'),
          barras(m.horas, 'entradaMbps', { max: Math.max(1, ...m.horas.map((h) => h.entradaMbps ?? 0)), limite: Infinity, sufixo: ' Mbps' }))));
  };
  pararTela = repetir(atualizar, 15_000);
}

// ---------------------------------------------------------------- Canais

async function telaCanais(c) {
  const { canais, relay_ligado: relayLigado, ao_vivo_ligado: aoVivoLigado, canais_quentes: quentes } = await api.get('/admin/canais');
  const planos = usuario.perfil === 'admin' ? (await api.get('/admin/planos')).planos : [];

  const formCanal = (canal = null) => modal(canal ? `Canal ${canal.nome}` : 'Novo canal', (fechar) => {
    let logoId = canal?.logo_midia_id ?? null;
    const campoHls = campo('Endereço do sinal (.m3u8)', { name: 'url_hls', value: canal?.url_hls ?? '', placeholder: 'https://origem.emissora.com.br/canal/index.m3u8' },
      'Lista HLS que a emissora (ou a afiliada) fornece por contrato, ou o sinal do seu encoder. Deixe em branco enquanto o sinal não chega: o canal fica cadastrado e desligado.');
    const campoEmbed = campo('Endereço do player oficial da emissora', { name: 'url_embed', value: canal?.url_embed ?? '', placeholder: 'https://www.youtube.com/watch?v=… (transmissão ao vivo do canal verificado)' },
      'Cole o endereço da transmissão ao vivo oficial e pública da emissora. A PLAY TECH VIP abre o player dela, com os anúncios dela — não há transmissão.');
    // Endereço do sinal ao vivo. Campo separado do .m3u8 de propósito: são endereços diferentes,
    // conferidos de formas diferentes, e misturar os dois num campo só é onde o erro acontece.
    const campoRtmp = campo('Endereço do sinal ao vivo (RTMP ou SRT)', {
      name: 'url_rtmp', value: canal?.fonte === 'rtmp' ? (canal?.url_hls ?? '') : '',
      placeholder: 'srt://10.0.0.5:9000?mode=caller  ou  rtmp://origem/live/canal1',
    }, 'É o endereço que o fornecedor do sinal passa. A plataforma converte para HLS sem recodificar: '
      + 'a qualidade é a mesma da origem. Pede H.264 + AAC; SRT é melhor que RTMP (aguenta perda de pacote e tem menos atraso).');
    // Tratamento de imagem: só faz sentido no sinal que NÓS convertemos (RTMP/SRT). Em canal
    // HLS ou embed, quem serve a imagem é a origem, e não há o que tratar aqui.
    const campoMelhoria = escolha('Tratamento de imagem', 'melhoria', [
      ['nenhuma', 'Nenhum — copiar a origem (recomendado)'],
      ['limpar', 'Limpar os quadradinhos da compressão'],
      ['fullhd', 'Limpar e esticar para Full HD'],
    ], canal?.melhoria ?? 'nenhuma');
    campoMelhoria.append(el('div', { class: 'mini apagado', style: 'margin-top:6px' },
      'Copiar entrega a imagem exatamente como a origem manda e custa quase nada de processador. '
      + 'As outras duas RECODIFICAM o canal: elas escondem defeito de compressão borrando, não '
      + 'devolvem detalhe que a origem não mandou, e esticar não cria nitidez. O custo por canal '
      + 'sai de 0,5% de um núcleo para cerca de 69% (limpar) ou 152% (esticar) — em 4 núcleos cabem '
      + 'uns 5 canais limpando, ou 2 esticando. Ligue em um canal, compare na TV e decida.'));

    const trocarFonte = (fonte) => {
      campoHls.classList.toggle('oculto', fonte !== 'hls');
      campoRtmp.classList.toggle('oculto', fonte !== 'rtmp');
      campoEmbed.classList.toggle('oculto', fonte !== 'embed');
      campoMelhoria.classList.toggle('oculto', fonte !== 'rtmp');
    };
    const previa = el('img', { class: 'prev-arte deitada', src: arte(logoId) ?? '', alt: '', style: logoId ? '' : 'display:none' });
    const entradaLogo = el('input', { type: 'file', accept: 'image/*' });
    entradaLogo.addEventListener('change', async () => {
      if (!entradaLogo.files[0]) return;
      try {
        const m = await enviarImagem(entradaLogo.files[0]);
        logoId = m.id;
        previa.src = arte(m.id);
        previa.style.display = '';
        toast('Logo enviada.');
      } catch (err) { toast(err.message, true); }
    });

    // Logo por endereço: serve para o material oficial que a emissora publica no site dela,
    // e para quem não aparece na lista pública.
    const campoLogoUrl = el('input', { class: 'entrada', placeholder: 'https://emissora.com.br/logo.png' });
    const botaoLogoUrl = canal
      ? el('button', {
        type: 'button',
        class: 'btn pequeno vazio',
        onclick: (e) => acao(e.currentTarget, async () => {
          const r = await api.post(`/admin/canais/${canal.id}/logo`, campoLogoUrl.value ? { url: campoLogoUrl.value } : {});
          logoId = r.logo_midia_id;
          previa.src = arte(logoId);
          previa.style.display = '';
          toast(`Logo de ${r.origem}.`);
        }),
      }, campoLogoUrl.value ? 'Trazer deste endereço' : 'Buscar o logo')
      : null;

    const f = el('form', { class: 'form' },
      el('div', { class: 'duas' },
        campo('Nome do canal', { name: 'nome', required: true, maxlength: 80, value: canal?.nome ?? '' }),
        campo('Número', { name: 'numero', type: 'number', required: true, min: 1, max: 9999, value: canal?.numero ?? '' })),
      el('div', { class: 'duas' },
        escolha('Categoria', 'categoria', Object.entries(CATEGORIAS_CANAL), canal?.categoria ?? 'aberta'),
        campo('Região (opcional)', { name: 'regiao', maxlength: 60, value: canal?.regiao ?? '' })),
      escolha('Como este canal chega', 'fonte', [
        ['hls', 'Sinal próprio ou contratado (.m3u8) — tocamos no nosso player'],
        ['rtmp', 'Sinal ao vivo em RTMP ou SRT — convertemos aqui para HLS'],
        ['embed', 'Player oficial da emissora — abrimos o player dela, sem transmitir'],
      ], canal?.fonte ?? 'hls', { onchange: (e) => trocarFonte(e.target.value) }),
      campoHls,
      campoRtmp,
      campoMelhoria,
      campoEmbed,
      area('Observação da operação (de quem pedir o sinal, contrato, contato da afiliada)', { name: 'observacao', maxlength: 1000, rows: 2 }),
      el('div', { class: 'duas' },
        escolha('Classificação', 'classificacao', CLASSIFICACOES_OPCOES, canal?.classificacao ?? 0),
        escolha('Plano mínimo', 'plano_minimo_id', [['', 'Todos os planos'], ...planos.map((p) => [p.id, p.nome])], canal?.plano_minimo_id ?? '')),
      area('Descrição', { name: 'descricao', maxlength: 500, rows: 2 }, canal?.descricao ?? ''),
      // O que o canal anuncia na vitrine da tela inicial do assinante.
      el('label', { class: 'campo' }, 'Programas em destaque na tela inicial (um por linha)',
        el('textarea', { name: 'atracoes', rows: 4, maxlength: 600, placeholder: 'Chicago Fire\nChicago P.D.\nChicago Med' }),
        el('div', { class: 'mini apagado', style: 'margin-top:6px' },
          'As séries e os programas pelos quais este canal é conhecido. A vitrine da tela inicial anuncia um de cada vez '
          + '("Chicago Fire, no Universal TV") e o botão abre o canal. Até 8 nomes; em branco, o canal não aparece na vitrine de programas. '
          + 'Escreva só o que o canal realmente exibe: não é a grade, não tem horário.')),
      campo('Identificador na grade (XMLTV)', { name: 'id_epg', maxlength: 120, value: canal?.id_epg ?? '' },
        'Como o provedor da grade chama este canal no arquivo. O comando "npm run epg" preenche sozinho; use este campo para corrigir um canal que não casou.'),
      el('label', { class: 'campo' }, 'Logo do canal', entradaLogo,
        botaoLogoUrl
          ? el('div', { class: 'linha', style: 'gap:8px;margin-top:8px' }, campoLogoUrl, botaoLogoUrl)
          : null,
        el('div', { class: 'mini apagado', style: 'margin-top:6px' },
          'Envie a imagem oficial da emissora, cole o endereço dela, ou deixe em branco e clique em "Buscar o logo" para trazer da lista pública.')),
      previa,
      el('div', { class: 'duas' },
        caixaSim('Transmitir pelos nossos servidores (recomendado)', 'relay', canal ? Boolean(canal.relay) : true),
        caixaSim('Canal no ar para os assinantes', 'ativo', canal ? Boolean(canal.ativo) : true)),
      campo('Ordem na lista', { name: 'ordem', type: 'number', min: 0, max: 9999, value: canal?.ordem ?? 0 }),
      !relayLigado ? el('div', { class: 'aviso atencao' }, 'A transmissão pelos nossos servidores está desligada no servidor (TV_RELAY=0): os canais tocam direto na origem.') : null,
      !aoVivoLigado ? el('div', { class: 'aviso atencao' }, 'A conversão de canais ao vivo está desligada no servidor (TV_AO_VIVO=0): canais em RTMP ou SRT não entram no ar.') : null,
      el('div', { class: 'linha fim' },
        el('button', { type: 'button', class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'),
        el('button', { class: 'btn primario' }, canal ? 'Salvar canal' : 'Criar canal')));

    f.querySelector('textarea[name=descricao]').value = canal?.descricao ?? '';
    f.querySelector('textarea[name=observacao]').value = canal?.observacao ?? '';
    f.querySelector('textarea[name=atracoes]').value = canal?.atracoes ?? '';
    trocarFonte(canal?.fonte ?? 'hls');
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = lerForm(f);
      const corpo = {
        nome: d.nome,
        numero: Number(d.numero),
        categoria: d.categoria,
        regiao: d.regiao || null,
        fonte: d.fonte,
        // A mesma coluna guarda os dois endereços; quem decide qual vale é a fonte escolhida.
        url_hls: (d.fonte === 'rtmp' ? d.url_rtmp : d.url_hls) || null,
        url_embed: d.url_embed || null,
        observacao: d.observacao || null,
        id_epg: d.id_epg || null,
        melhoria: d.melhoria || 'nenhuma',
        atracoes: d.atracoes || null,
        classificacao: Number(d.classificacao),
        plano_minimo_id: d.plano_minimo_id ? Number(d.plano_minimo_id) : null,
        descricao: d.descricao || null,
        logo_midia_id: logoId,
        relay: Boolean(d.relay),
        ativo: Boolean(d.ativo),
        ordem: Number(d.ordem || 0),
      };
      acao(f.querySelector('button.primario'), async () => {
        if (canal) await api.patch(`/admin/canais/${canal.id}`, corpo);
        else await api.post('/admin/canais', corpo);
        fechar('salvo');
      });
    });
    return f;
  });

  /**
   * A ficha do sinal escrita na linha do canal: a resolução com que ele CHEGA da origem.
   *
   * Existia só como `title` do rótulo de falha — e `title` é dica de passar o mouse, que no
   * celular não aparece nunca. Como a operação confere canal pelo celular, a informação que
   * responde "dá para melhorar a imagem deste canal?" era justamente a invisível. Chegando em
   * 1280x720, só o fornecedor resolve; chegando em 1920x1080 e ainda assim feia, o problema é
   * taxa de bits, que é outro pedido.
   */
  const resumoDoSinal = (x) => {
    if (x.fonte !== 'rtmp') return null;
    const tratado = x.melhoria && x.melhoria !== 'nenhuma'
      ? el('span', { class: 'etiqueta aviso', style: 'margin-left:6px' },
        x.melhoria === 'fullhd' ? 'esticado p/ Full HD' : 'imagem limpa')
      : null;
    const m = /(\d{3,4})x(\d{3,4})/.exec(x.sinal_detalhe ?? '');
    if (!m) return tratado ? el('div', { class: 'mini apagado', style: 'margin-top:3px' }, tratado) : null;
    const altura = Number(m[2]);
    const faixa = altura >= 1080 ? 'Full HD' : altura >= 720 ? 'HD' : 'SD';
    return el('div', { class: 'mini apagado', style: 'margin-top:3px' },
      el('strong', {}, `chega em ${m[1]}x${m[2]}`), ` (${faixa})`, tratado);
  };

  /**
   * Quanto o canal levou para entrar no ar na última vez que ligou, e onde o tempo foi gasto.
   *
   * "1º pedaço" é a origem: conectar, o ffmpeg conhecer o sinal e gravar o primeiro trecho.
   * O resto, até "no ar", é a espera pelos segundos de folga. Se o primeiro número for alto,
   * a demora está no sinal do fornecedor (ou o canal precisou da análise completa); se for
   * baixo e o total alto, está no tamanho do pedaço. É o que responde "por que este canal
   * demora?" sem ninguém precisar abrir o servidor.
   */
  const partidaDoCanal = (x) => {
    const p = x.ao_vivo?.partida;
    const quente = x.ao_vivo?.quente ? el('span', { class: 'etiqueta info', style: 'margin-right:6px', title: 'Fica convertendo sempre e abre na hora' }, 'sempre quente') : null;
    if (!p || p.pronto_ms == null) return quente ? el('div', { class: 'mini apagado', style: 'margin-top:3px' }, quente) : null;
    const s = (ms) => (ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    return el('div', { class: 'mini apagado', style: 'margin-top:3px' }, quente,
      `entrou no ar em ${s(p.pronto_ms)} s (1º pedaço em ${s(p.primeiro_ms ?? p.pronto_ms)} s, pedaços de ${String(p.pedaco_s).replace('.', ',')} s`
      + `${p.analise === 'completa' ? ', análise completa' : ''})`);
  };

  const linhas = canais.map((x) => el('tr', {},
    td(el('div', { class: 'linha firme', style: 'gap:9px' },
      el('span', { class: `logo${arte(x.logo_midia_id) && typeof x.logo_luz === 'number' && x.logo_luz < 0.4 ? ' logo-escuro' : ''}`,
        style: 'width:34px;height:34px;border-radius:7px;overflow:hidden;display:grid;place-items:center;background:var(--bg-2)' },
        arte(x.logo_midia_id) ? el('img', { src: arte(x.logo_midia_id), alt: '', style: 'width:100%;height:100%;object-fit:contain;padding:3px' }) : String(x.numero)),
      el('div', {}, el('strong', {}, x.nome), el('div', { class: 'mini apagado' }, `canal ${x.numero} · ${CATEGORIAS_CANAL[x.categoria] ?? x.categoria}`)))),
    td(el('div', {}, el('div', { class: 'linha', style: 'gap:5px' },
      x.ativo ? el('span', { class: 'etiqueta ok' }, 'no ar') : el('span', { class: 'etiqueta' }, 'fora'),
      // Só faz sentido falar em transmissão depois que o sinal existe.
      (x.fonte === 'embed' ? !x.url_embed : !x.url_hls)
        ? el('span', { class: 'etiqueta aviso' }, 'aguardando sinal')
        : x.fonte === 'embed' ? el('span', { class: 'etiqueta info', title: 'Abre o player oficial da emissora' }, 'player da emissora')
          : x.fonte === 'rtmp'
            // Canal desligado nunca teve conversão: dizer "parada" faria parecer que quebrou,
            // e com cem canais assim o painel inteiro pareceria em pane sem nada estar errado.
            ? !x.ativo
              ? el('span', { class: 'etiqueta', title: 'Ligue o canal para ele entrar no ar' }, 'não ligado')
              : x.ao_vivo?.no_ar
                ? el('span', { class: 'etiqueta ok', title: 'O sinal RTMP/SRT está sendo convertido para HLS, sem recodificar' }, 'convertendo')
                : x.ao_vivo?.erro
                  ? el('span', { class: 'etiqueta aviso', title: x.ao_vivo.erro }, 'origem não responde')
                  : el('span', { class: 'etiqueta info', title: 'A conversão sobe quando alguém abrir o canal' }, 'sob demanda')
            : x.relay ? el('span', { class: 'etiqueta info' }, 'nossa transmissão') : el('span', { class: 'etiqueta' }, 'direto'),
      x.sinal_status === 'falha' ? el('span', { class: 'etiqueta erro', title: x.sinal_detalhe ?? '' }, 'sinal com falha')
        : x.sinal_status === 'ok' ? el('span', { class: 'etiqueta ok' }, 'sinal ok') : null),
    el('div', { class: 'mini apagado', style: 'margin-top:3px' },
      x.fonte === 'rtmp' && x.ativo && x.ao_vivo?.tentativas
        ? `reconectando (${x.ao_vivo.tentativas} tentativa${x.ao_vivo.tentativas > 1 ? 's' : ''})`
        : x.fonte === 'rtmp' && x.ao_vivo?.no_ar ? `no ar desde ${dataHora(x.ao_vivo.desde)}`
          : x.sinal_em ? `sinal conferido ${dataHora(x.sinal_em)}` : 'sinal ainda não conferido'),
      resumoDoSinal(x),
      partidaDoCanal(x))),
    td(el('div', {}, el('strong', { class: 'pequeno' }, x.agora?.titulo ?? '—'),
      el('div', { class: 'mini apagado' }, `${x.programas_futuros} programa(s) na grade`),
      x.observacao ? el('div', { class: 'mini apagado duas-linhas', style: 'margin-top:4px;max-width:420px' }, x.observacao) : null)),
    // Os cinco botões cabem numa linha só: a coluna fica alinhada de canal para canal.
    td(el('div', { class: 'linha fim', style: 'gap:6px' },
      botao('Testar', 'vazio', async () => {
        const r = await api.post(`/admin/canais/${x.id}/testar`);
        // Em RTMP/SRT o detalhe traz os codecs: é o que decide se converte sem recodificar.
        toast(r.status === 'ok' ? `${x.nome}: ${r.detalhe ?? 'sinal respondendo.'}` : `${x.nome}: ${r.detalhe}`, r.status !== 'ok');
        ir('canais');
      }),
      botao('Prévia', 'vazio', async () => {
        const r = await api.get(`/admin/canais/${x.id}/previa`);
        previaCanal(x, r);
      }),
      botao('Editar', 'vazio', async () => { if (await formCanal(x)) ir('canais'); }),
      botao('Grade', 'vazio', async () => ir('grade', x.id)),
      usuario.perfil === 'admin' ? botao('Excluir', 'perigo', async () => {
        if (!await confirmar('Excluir canal', `Apagar "${x.nome}" e toda a grade dele?`, 'Excluir', true)) return;
        await api.del(`/admin/canais/${x.id}`);
        toast('Canal excluído.');
        ir('canais');
      }) : null), true)));

  limpar(c, cabeca('Canais ao vivo',
    botao('Importar TV aberta', 'vazio', async () => {
      const r = await api.post('/admin/canais/importar-abertos');
      await modal('TV aberta cadastrada', (fechar) => [
        el('p', {}, `${r.criados} canal(is) cadastrado(s)${r.ja_existiam ? ` · ${r.ja_existiam} já existia(m)` : ''}.`),
        el('div', { class: 'aviso atencao' }, r.proximo_passo),
        el('p', { class: 'pequeno mudo' }, r.aviso),
        el('div', { class: 'linha fim' }, el('button', { class: 'btn primario', onclick: () => fechar(true) }, 'Entendi')),
      ]);
      ir('canais');
    }, 'tv'),
    botao('Buscar canais (lista pública)', 'vazio', async () => {
      if (await escolherDaListaPublica()) ir('canais');
    }, 'busca'),
    botao('Buscar logos das emissoras', 'vazio', async () => {
      const forcar = await modal('Logos das emissoras', (fechar) => [
        el('p', { class: 'mudo' }, 'A busca usa a lista pública de canais (iptv-org), que traz o logo oficial da maioria das emissoras. Quem tiver o material da emissora pode enviar a imagem no cadastro de cada canal.'),
        el('div', { class: 'linha fim', style: 'margin-top:14px' },
          el('button', { class: 'btn vazio', onclick: () => fechar('cancelar') }, 'Cancelar'),
          el('button', { class: 'btn vazio', onclick: () => fechar(false) }, 'Só os que não têm'),
          el('button', { class: 'btn primario', onclick: () => fechar(true) }, 'Substituir todos')),
      ]);
      if (forcar === 'cancelar' || forcar === null || forcar === undefined) return;
      toast('Procurando os logos na lista pública…');
      const r = await api.post('/admin/canais/logos', { forcar });
      await modal('Logos das emissoras', (fechar) => [
        el('p', {}, `${r.com_logo.length} canal(is) com logo novo.`),
        r.com_logo.length ? el('div', { class: 'coluna', style: 'gap:4px;margin:10px 0' },
          r.com_logo.slice(0, 20).map((x) => el('div', { class: 'mini' }, `${x.canal} — ${x.origem}`))) : null,
        r.sem_logo.length ? el('div', { class: 'aviso atencao' },
          `Sem logo na lista pública: ${r.sem_logo.join(', ')}. Envie a imagem oficial da emissora no cadastro de cada um.`) : null,
        r.falharam.length ? el('div', { class: 'aviso erro' },
          r.falharam.map((x) => `${x.canal}: ${x.erro}`).join(' · ')) : null,
        el('div', { class: 'linha fim' }, el('button', { class: 'btn primario', onclick: () => fechar(true) }, 'Fechar')),
      ]);
      ir('canais');
    }, 'imagem'),
    botao('Testar todos os sinais', 'vazio', async () => {
      toast('Testando os sinais…');
      for (const x of canais) await api.post(`/admin/canais/${x.id}/testar`);
      ir('canais');
    }),
    botao('Novo canal', 'primario', async () => { if (await formCanal()) ir('canais'); }, 'mais')),
  // Quantos canais estão sempre ligados e, se não são todos os pedidos, por quê. É a resposta
  // para "mandei ligar todos e este aqui ainda demora": a máquina diz onde parou.
  quentes && (quentes.alvo > 0 || quentes.processador) ? el('div', { class: `aviso${quentes.limite || quentes.processador?.maior ? ' atencao' : ''}`, style: 'margin-bottom:14px' },
    el('strong', {}, `Sempre ligados: ${quentes.ligados} de ${quentes.alvo} canal(is)`),
    quentes.todos ? ' (pedido: todos)' : '',
    quentes.limite ? ` — ${quentes.limite}.` : '.',
    ' Muda em Configurações → Canais ao vivo.',
    // Descanso: sem uso, os sempre ligados desligam e o processador fica livre.
    quentes.descanso ? el('div', { class: 'pequeno', style: 'margin-top:6px' },
      `Em descanso: ninguém usa a plataforma há ${quentes.sem_uso_min === null ? 'algum tempo (desde que o servidor ligou)' : `${quentes.sem_uso_min} min`}, então ${quentes.abertos > 0 ? 'só a TV aberta fica ligada; os demais canais sempre ligados estão desligados' : 'os canais sempre ligados estão desligados'} para poupar o processador. `
      + 'Voltam sozinhos quando alguém abrir o app.') : null,
    // O processador que as conversões estão usando AGORA, medido. É o número que explica tanto
    // "por que parou de ligar" quanto "por que os canais estão picotando".
    quentes.processador ? el('div', { class: 'pequeno', style: 'margin-top:6px' },
      `Processador das conversões: ${Number(quentes.processador.uso).toLocaleString('pt-BR')} de ${Number(quentes.processador.teto).toLocaleString('pt-BR')} núcleo(s).`,
      quentes.processador.maior
        ? ` O canal "${quentes.processador.maior.nome}" sozinho usa ${Number(quentes.processador.maior.uso).toLocaleString('pt-BR')}`
          + `${quentes.processador.maior.melhoria && quentes.processador.maior.melhoria !== 'nenhuma' ? ' — está com tratamento de imagem: em Editar, volte para "Nenhum"' : ''}.`
        : '') : null,
    quentes.tratados ? el('div', { class: 'pequeno', style: 'margin-top:6px' },
      `${quentes.tratados} canal(is) com tratamento de imagem não ficam sempre ligados: recodificar custa um núcleo ou mais por canal. Eles abrem sob demanda.`) : null) : null,
  tabela(['Canal', 'Situação', 'No ar agora', '>Ações'], linhas, 'Nenhum canal cadastrado. Comece pelo botão "Novo canal".'));
}

/**
 * Catálogo aberto de canais (projeto iptv-org): a operação busca pelo nome, marca o que
 * interessa e importa. Entram desligados, para testar o sinal antes de pôr no ar.
 */
function escolherDaListaPublica() {
  return modal('Buscar canais em lista pública', async (fechar) => {
    const escolhidos = new Set();
    const lista = el('div', { class: 'coluna', style: 'max-height:46vh;overflow:auto;gap:6px' }, el('p', { class: 'mudo' }, 'Carregando a lista…'));
    const busca = el('input', { type: 'search', placeholder: 'Filtrar por nome' });
    const contador = el('span', { class: 'pequeno mudo' }, '');
    const importar = el('button', { class: 'btn primario', disabled: true }, 'Importar selecionados');

    let canais = [];
    const pintar = () => {
      const termo = busca.value.trim().toLowerCase();
      const visiveis = canais.filter((c) => !termo || c.nome.toLowerCase().includes(termo));
      limpar(lista, visiveis.length ? visiveis.slice(0, 200).map((c) => {
        const caixa = el('input', { type: 'checkbox', disabled: c.ja_cadastrado, ...(escolhidos.has(c.id) ? { checked: true } : {}) });
        caixa.addEventListener('change', () => {
          if (caixa.checked) escolhidos.add(c.id); else escolhidos.delete(c.id);
          contador.textContent = `${escolhidos.size} selecionado(s)`;
          importar.disabled = escolhidos.size === 0;
        });
        return el('label', { class: 'cartao fundo linha', style: 'gap:10px;cursor:pointer;padding:10px' },
          caixa,
          el('div', { style: 'flex:1;min-width:0' },
            el('div', { class: 'linha firme', style: 'gap:6px' },
              el('strong', { class: 'cortar' }, c.nome),
              c.qualidade ? el('span', { class: 'etiqueta' }, c.qualidade) : null,
              el('span', { class: 'etiqueta info' }, CATEGORIAS_CANAL[c.categoria] ?? c.categoria),
              c.ja_cadastrado ? el('span', { class: 'etiqueta ok' }, 'já cadastrado') : null,
              (c.avisos ?? []).includes('Not 24/7') ? el('span', { class: 'etiqueta aviso' }, 'não é 24h') : null),
            el('div', { class: 'mini apagado cortar' }, c.url)));
      }) : el('p', { class: 'mudo' }, 'Nenhum canal com esse nome.'));
    };
    busca.addEventListener('input', pintar);

    importar.addEventListener('click', () => acao(importar, async () => {
      const r = await api.post('/admin/canais/importar-lista-publica', { ids: [...escolhidos] });
      toast(`${r.criados} canal(is) importado(s).`);
      await modal('Canais importados', (f2) => [
        el('div', { class: 'aviso atencao' }, r.proximo_passo),
        el('div', { class: 'linha fim' }, el('button', { class: 'btn primario', onclick: () => f2(true) }, 'Entendi')),
      ]);
      fechar('importado');
    }));

    api.get('/admin/canais/lista-publica?pais=BR&limite=400').then((r) => {
      canais = r.canais;
      pintar();
    }).catch((err) => limpar(lista, el('div', { class: 'aviso erro' }, err.message)));

    return [
      el('p', { class: 'mudo' }, 'Catálogo aberto de canais (projeto iptv-org), já com o melhor sinal de cada um. '
        + 'Confira o direito de transmitir cada canal antes de ligar: a lista é pública, mas a decisão é de vocês.'),
      el('label', { class: 'campo' }, 'Buscar', busca),
      lista,
      el('div', { class: 'linha entre', style: 'margin-top:12px' },
        contador,
        el('div', { class: 'linha' }, el('button', { class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'), importar)),
    ];
  }, { largo: true });
}

/** Prévia do sinal dentro do painel (não gasta tela do plano). */
function previaCanal(canal, fonte) {
  if (fonte.tipo === 'embed') {
    return modal(`Prévia · ${canal.nome}`, () => [
      el('iframe', {
        src: fonte.url,
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowfullscreen: true,
        style: 'width:100%;aspect-ratio:16/9;border:0;border-radius:12px;background:#000',
        title: canal.nome,
      }),
      el('p', { class: 'pequeno mudo', style: 'margin-top:10px' }, 'Este canal abre o player oficial da emissora. A PLAY TECH VIP não transmite o sinal: a transmissão, e os anúncios, são da emissora.'),
    ], { largo: true });
  }
  return modal(`Prévia · ${canal.nome}`, () => {
    const video = el('video', { controls: true, autoplay: true, playsinline: true, style: 'width:100%;border-radius:12px;background:#000;aspect-ratio:16/9' });
    const aviso = el('div', { class: 'pequeno mudo' }, fonte.nossos_servidores ? 'Sinal passando pelos servidores da PLAY.' : 'Tocando direto na origem da emissora.');
    (async () => {
      if (video.canPlayType('application/vnd.apple.mpegurl')) { video.src = fonte.url; return; }
      try {
        const mod = await import(`${BASE}/vendor/hls/hls.mjs`);
        const Hls = mod.default ?? mod.Hls;
        if (!Hls?.isSupported()) { video.src = fonte.url; return; }
        const hls = new Hls({ enableWorker: true });
        hls.on(Hls.Events.ERROR, (_e, info) => { if (info.fatal) limpar(aviso, el('span', { class: 'etiqueta erro' }, `Falha: ${info.details}`)); });
        hls.loadSource(fonte.url);
        hls.attachMedia(video);
      } catch { video.src = fonte.url; }
    })();
    return [video, el('div', { class: 'linha entre', style: 'margin-top:10px' }, aviso,
      el('code', { class: 'mini apagado cortar', style: 'max-width:50%' }, canal.url_hls ?? ''))];
  }, { largo: true });
}

// ---------------------------------------------------------------- Grade (EPG)

async function telaGrade(c, canalIdPedido) {
  const { canais } = await api.get('/admin/canais');
  if (!canais.length) return limpar(c, cabeca('Grade de programação'), el('div', { class: 'cartao vazio' }, 'Cadastre um canal antes de montar a grade.'));
  let canalId = canalIdPedido ?? canais[0].id;
  const lista = el('div', { class: 'coluna' });

  const formPrograma = (canal, programa = null) => modal(programa ? 'Editar programa' : `Novo programa · ${canal.nome}`, (fechar) => {
    const paraCampo = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
    const f = el('form', { class: 'form' },
      campo('Nome do programa', { name: 'titulo', required: true, maxlength: 200, value: programa?.titulo ?? '' }),
      campo('Subtítulo (episódio, capítulo)', { name: 'subtitulo', maxlength: 200, value: programa?.subtitulo ?? '' }),
      el('div', { class: 'duas' },
        campo('Início', { name: 'inicio', type: 'datetime-local', required: true, value: paraCampo(programa?.inicio) }),
        campo('Fim', { name: 'fim', type: 'datetime-local', required: true, value: paraCampo(programa?.fim) })),
      el('div', { class: 'duas' },
        escolha('Classificação', 'classificacao', CLASSIFICACOES_OPCOES, programa?.classificacao ?? 0),
        campo('Categoria', { name: 'categoria', maxlength: 60, value: programa?.categoria ?? '' })),
      area('Descrição', { name: 'descricao', rows: 3, maxlength: 2000 }),
      caixaSim('Transmissão ao vivo', 'ao_vivo', Boolean(programa?.ao_vivo)),
      el('div', { class: 'linha entre' },
        programa ? botao('Excluir', 'perigo', async () => { await api.del(`/admin/programas/${programa.id}`); fechar('apagado'); }) : el('span'),
        el('div', { class: 'linha' },
          el('button', { type: 'button', class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'),
          el('button', { class: 'btn primario' }, 'Salvar'))));
    f.querySelector('textarea[name=descricao]').value = programa?.descricao ?? '';
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = lerForm(f);
      const corpo = {
        titulo: d.titulo,
        subtitulo: d.subtitulo || null,
        descricao: d.descricao || null,
        inicio: new Date(d.inicio).toISOString(),
        fim: new Date(d.fim).toISOString(),
        categoria: d.categoria || null,
        classificacao: Number(d.classificacao),
        ao_vivo: Boolean(d.ao_vivo),
      };
      acao(f.querySelector('button.primario'), async () => {
        if (programa) await api.patch(`/admin/programas/${programa.id}`, corpo);
        else await api.post(`/admin/canais/${canal.id}/programas`, corpo);
        fechar('salvo');
      });
    });
    return f;
  });

  const importarXmltv = (canal) => modal('Importar grade (XMLTV)', (fechar) => {
    const entrada = el('input', { type: 'file', accept: '.xml,.xmltv,text/xml,application/xml' });
    const soEsteCanal = el('input', { type: 'checkbox', checked: true });
    const b = el('button', { class: 'btn primario' }, 'Importar');
    b.addEventListener('click', () => acao(b, async () => {
      if (!entrada.files[0]) throw new Error('Escolha o arquivo XMLTV.');
      const xml = await lerTexto(entrada.files[0]);
      const r = await api.post(`/admin/epg/xmltv${soEsteCanal.checked ? `?canal_id=${canal.id}` : ''}`, xml, { tipo: 'application/xml' });
      toast(`${r.importados} programa(s) importados em ${r.canais} canal(is).${r.casados ? ` ${r.casados} canal(is) ligados à grade pelo nome.` : ''}`);
      fechar('importado');
    }));
    return [
      el('p', { class: 'mudo' }, 'XMLTV é o formato que as emissoras e os agregadores publicam a programação. O arquivo substitui a grade do período que ele cobre.'),
      el('label', { class: 'campo' }, 'Arquivo XMLTV', entrada),
      el('label', { class: 'campo linha-campo' }, soEsteCanal, `Tudo para o canal ${canal.nome} (desmarque se o arquivo tiver vários canais identificados pelo número ou pelo endereço do canal)`),
      el('div', { class: 'linha fim' }, el('button', { class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'), b),
    ];
  });

  const desenhar = async () => {
    const canal = canais.find((x) => x.id === Number(canalId)) ?? canais[0];
    const { programas } = await api.get(`/admin/canais/${canal.id}/programas`);
    const porDia = programas.reduce((mapa, p) => {
      const dia = new Date(p.inicio).toLocaleDateString('en-CA');
      (mapa[dia] ??= []).push(p);
      return mapa;
    }, {});
    limpar(lista, Object.keys(porDia).length
      ? Object.entries(porDia).map(([dia, itens]) => el('div', { class: 'cartao' },
        el('h3', {}, dataBR(dia)),
        el('div', { class: 'coluna', style: 'gap:6px' }, itens.map((p) => {
          const noAr = p.andamento !== null && p.andamento !== undefined;
          return el('button', {
            class: 'cartao fundo linha entre',
            style: `text-align:left;cursor:pointer;${noAr ? 'border-color:var(--vivo)' : ''}`,
            onclick: async () => { if (await formPrograma(canal, p)) desenhar(); },
          },
          el('div', { class: 'linha firme', style: 'gap:12px;min-width:0' },
            el('strong', { class: 'num', style: 'min-width:104px' }, `${hora(p.inicio)}–${hora(p.fim)}`),
            el('div', { style: 'min-width:0' }, el('div', { class: 'cortar' }, p.titulo),
              p.subtitulo ? el('div', { class: 'mini apagado cortar' }, p.subtitulo) : null)),
          el('div', { class: 'linha', style: 'gap:6px' },
            noAr ? el('span', { class: 'etiqueta vivo' }, 'NO AR') : null,
            p.ao_vivo ? el('span', { class: 'etiqueta info' }, 'ao vivo') : null,
            etiquetaIdade(p.classificacao)));
        }))))
      : el('div', { class: 'cartao vazio' }, 'Sem grade publicada para este canal. Cadastre na mão ou importe um XMLTV.'));
  };

  const seletor = el('select', { onchange: (e) => { canalId = Number(e.target.value); desenhar(); } },
    canais.map((x) => el('option', { value: x.id, ...(x.id === Number(canalId) ? { selected: true } : {}) }, `${x.numero} · ${x.nome}`)));

  limpar(c, cabeca('Grade de programação',
    botao('Importar XMLTV', 'vazio', async () => { if (await importarXmltv(canais.find((x) => x.id === Number(canalId)))) desenhar(); }),
    botao('Limpar grade antiga', 'vazio', async () => {
      const r = await api.post('/admin/epg/limpar', { dias: 7 });
      toast(`${r.removidos} programa(s) antigos removidos.`);
      desenhar();
    }),
    botao('Novo programa', 'primario', async () => { if (await formPrograma(canais.find((x) => x.id === Number(canalId)))) desenhar(); }, 'mais')),
  el('div', { class: 'filtros' }, el('label', { class: 'campo' }, 'Canal', seletor)),
  lista);
  return desenhar();
}

// ---------------------------------------------------------------- Destaques e fileiras

async function telaHome(c) {
  const [{ destaques, fileiras }, { titulos }, { canais }, fotos] = await Promise.all([
    api.get('/admin/home'), api.get('/admin/titulos'), api.get('/admin/canais'), api.get('/admin/atracoes'),
  ]);
  const generos = (await api.get('/tv/generos').catch(() => ({ generos: [] }))).generos ?? [];

  const formDestaque = (d = null) => modal(d ? 'Editar destaque' : 'Novo destaque', (fechar) => {
    const f = el('form', { class: 'form' },
      d ? null : escolha('Título do catálogo', 'titulo_id', [['', '— nenhum —'], ...titulos.map((t) => [t.id, `${t.nome} (${t.tipo})`])], ''),
      d ? null : escolha('…ou canal ao vivo', 'canal_id', [['', '— nenhum —'], ...canais.map((x) => [x.id, `${x.numero} · ${x.nome}`])], ''),
      campo('Chamada (linha de cima)', { name: 'chamada', maxlength: 120, value: d?.chamada ?? '', placeholder: 'Estreia da semana' }),
      area('Descrição', { name: 'descricao', rows: 2, maxlength: 500 }),
      el('div', { class: 'duas' },
        campo('Ordem', { name: 'ordem', type: 'number', min: 0, max: 999, value: d?.ordem ?? 1 }),
        caixaSim('Ativo', 'ativo', d ? Boolean(d.ativo) : true)),
      el('div', { class: 'linha fim' },
        el('button', { type: 'button', class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'),
        el('button', { class: 'btn primario' }, 'Salvar')));
    f.querySelector('textarea[name=descricao]').value = d?.descricao ?? '';
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const dados = lerForm(f);
      const corpo = {
        chamada: dados.chamada || null,
        descricao: dados.descricao || null,
        ordem: Number(dados.ordem || 0),
        ativo: Boolean(dados.ativo),
        ...(d ? {} : { titulo_id: dados.titulo_id ? Number(dados.titulo_id) : null, canal_id: dados.canal_id ? Number(dados.canal_id) : null }),
      };
      acao(f.querySelector('button.primario'), async () => {
        if (d) await api.patch(`/admin/destaques/${d.id}`, corpo);
        else await api.post('/admin/destaques', corpo);
        fechar('salvo');
      });
    });
    return f;
  });

  const formFileira = (fl = null) => modal(fl ? `Fileira ${fl.nome}` : 'Nova fileira', (fechar) => {
    const f = el('form', { class: 'form' },
      campo('Nome na home', { name: 'nome', required: true, maxlength: 80, value: fl?.nome ?? '' }),
      escolha('O que mostra', 'tipo', [['em_alta', 'Em alta (mais assistidos)'], ['novidades', 'Novidades'], ['originais', 'Originais PLAY TECH VIP'],
        ['filmes', 'Filmes'], ['series', 'Séries'], ['canais', 'Canais ao vivo'], ['genero', 'Um gênero'], ['manual', 'Escolha manual']], fl?.tipo ?? 'em_alta'),
      escolha('Gênero (só para o tipo "um gênero")', 'genero_id', [['', '—'], ...generos.map((g) => [g.id, g.nome])], fl?.genero_id ?? ''),
      el('div', { class: 'duas' },
        campo('Quantos itens', { name: 'limite', type: 'number', min: 1, max: 60, value: fl?.limite ?? 20 }),
        campo('Ordem', { name: 'ordem', type: 'number', min: 0, max: 999, value: fl?.ordem ?? 1 })),
      caixaSim('Fileira ativa', 'ativa', fl ? Boolean(fl.ativa) : true),
      el('div', { class: 'linha fim' },
        el('button', { type: 'button', class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'),
        el('button', { class: 'btn primario' }, 'Salvar')));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = lerForm(f);
      const corpo = { nome: d.nome, tipo: d.tipo, genero_id: d.genero_id ? Number(d.genero_id) : null, limite: Number(d.limite), ordem: Number(d.ordem), ativa: Boolean(d.ativa) };
      acao(f.querySelector('button.primario'), async () => {
        if (fl) await api.patch(`/admin/fileiras/${fl.id}`, corpo);
        else await api.post('/admin/fileiras', corpo);
        fechar('salvo');
      });
    });
    return f;
  });

  /** Escolha manual dos títulos de uma fileira. */
  const itensDaFileira = (fl) => modal(`Itens de "${fl.nome}"`, async (fechar) => {
    const atual = (await api.get(`/admin/fileiras/${fl.id}/itens`)).itens.map((x) => x.titulo_id);
    const escolhidos = new Set(atual);
    const lista = el('div', { class: 'coluna', style: 'max-height:50vh;overflow:auto' },
      titulos.map((t) => el('label', { class: 'cartao fundo linha', style: 'gap:10px;cursor:pointer' },
        el('input', { type: 'checkbox', ...(escolhidos.has(t.id) ? { checked: true } : {}), onchange: (e) => (e.target.checked ? escolhidos.add(t.id) : escolhidos.delete(t.id)) }),
        el('div', {}, el('strong', {}, t.nome), el('div', { class: 'mini apagado' }, `${t.tipo} · ${t.situacao}`)))));
    const b = el('button', { class: 'btn primario' }, 'Salvar itens');
    b.addEventListener('click', () => acao(b, async () => {
      await api.put(`/admin/fileiras/${fl.id}/itens`, { titulos: [...escolhidos] });
      fechar('salvo');
    }));
    return [lista, el('div', { class: 'linha fim', style: 'margin-top:12px' }, el('button', { class: 'btn vazio', onclick: () => fechar() }, 'Cancelar'), b)];
  }, { largo: true });

  limpar(c, cabeca('Destaques e home',
    botao('Nova fileira', 'vazio', async () => { if (await formFileira()) ir('home'); }),
    botao('Novo destaque', 'primario', async () => { if (await formDestaque()) ir('home'); }, 'mais')),
  el('h2', {}, 'Destaques do topo'),
  el('p', { class: 'mini apagado', style: 'margin:0 0 10px;max-width:70ch' },
    'Enquanto houver canais ao vivo, o topo da tela inicial é a vitrine dos programas dos canais (mais abaixo, em "Fotos dos programas da vitrine"). '
    + 'Estes destaques só aparecem numa operação sem nenhum canal.'),
  tabela(['Ordem', 'O que mostra', 'Chamada', 'Situação', '>Ações'], destaques.map((d) => el('tr', {},
    td(d.ordem),
    td(d.titulo_nome ? el('span', {}, el('strong', {}, d.titulo_nome), el('div', { class: 'mini apagado' }, 'título do catálogo'))
      : el('span', {}, el('strong', {}, d.canal_nome), el('div', { class: 'mini apagado' }, 'canal ao vivo'))),
    td(d.chamada ?? '—'),
    td(d.ativo ? el('span', { class: 'etiqueta ok' }, 'ativo') : el('span', { class: 'etiqueta' }, 'desligado')),
    td(el('div', { class: 'linha', style: 'gap:6px' },
      botao('Editar', 'vazio', async () => { if (await formDestaque(d)) ir('home'); }),
      botao('Excluir', 'perigo', async () => { await api.del(`/admin/destaques/${d.id}`); ir('home'); })), true))),
  'Nenhum destaque: a home abre direto nas fileiras.'),
  el('h2', { style: 'margin-top:26px' }, 'Fileiras da home'),
  tabela(['Ordem', 'Nome', 'Conteúdo', 'Itens', 'Situação', '>Ações'], fileiras.map((fl) => el('tr', {},
    td(fl.ordem), td(el('strong', {}, fl.nome)),
    td(fl.tipo === 'genero' ? `gênero · ${fl.genero_nome ?? '—'}` : fl.tipo.replace('_', ' ')),
    td(fl.tipo === 'manual' ? `${fl.itens_n} escolhidos` : `até ${fl.limite}`),
    td(fl.ativa ? el('span', { class: 'etiqueta ok' }, 'ativa') : el('span', { class: 'etiqueta' }, 'desligada')),
    td(el('div', { class: 'linha', style: 'gap:6px' },
      fl.tipo === 'manual' ? botao('Escolher itens', 'vazio', async () => { if (await itensDaFileira(fl)) ir('home'); }) : null,
      botao('Editar', 'vazio', async () => { if (await formFileira(fl)) ir('home'); }),
      botao('Excluir', 'perigo', async () => { await api.del(`/admin/fileiras/${fl.id}`); ir('home'); })), true)))),
  secaoFotosDosProgramas(fotos));
}

/**
 * As fotos dos programas que a vitrine da tela inicial anuncia. A lista de programas é a de cada
 * canal (Canais → Editar → "Programas em destaque"); aqui só se cuida da imagem de cada um.
 */
function secaoFotosDosProgramas({ busca_ligada: buscaLigada, tmdb_ligado: tmdbLigado, atracoes }) {
  const comFoto = atracoes.filter((a) => a.arte).length;
  const linha = (a) => {
    const entrada = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
    entrada.addEventListener('change', async () => {
      if (!entrada.files[0]) return;
      try {
        const m = await enviarImagem(entrada.files[0]);
        await api.put('/admin/atracoes/arte', { nome: a.nome, midia_id: m.id });
        toast(`Foto de "${a.nome}" trocada.`);
        ir('home');
      } catch (err) { toast(err.message, true); }
    });
    return el('tr', {},
      td(a.arte ? el('img', { class: 'prev-arte deitada', src: arte(a.arte), alt: '', style: 'width:120px;margin:0' })
        : el('span', { class: 'etiqueta' }, a.origem === 'removida' ? 'sem foto (tirada)' : 'sem foto')),
      td(el('div', {}, el('strong', {}, a.nome),
        // Foto achada pela busca, de programa de TV aberta, notícias ou esportes: fica guardada e
        // só vai para o app depois que alguém olha e confirma que é a atual.
        a.a_conferir ? el('div', { class: 'mini', style: 'margin-top:4px;color:#FFC46B;max-width:36ch' },
          'Foto da busca automática: ainda não aparece no app. Confira se as pessoas da foto ainda estão no programa.') : null)),
      td(el('span', { class: 'mini apagado' }, a.canais.join(', '))),
      td(el('div', { class: 'linha', style: 'gap:6px' }, entrada,
        a.a_conferir ? botao('Usar esta foto', 'primario', async () => {
          await api.put('/admin/atracoes/arte', { nome: a.nome, midia_id: a.arte });
          toast(`Foto de "${a.nome}" conferida: já aparece no app.`);
          ir('home');
        }) : null,
        botao(a.arte ? 'Trocar foto' : 'Enviar foto', 'vazio', () => entrada.click()),
        a.arte ? botao('Tirar', 'perigo', async () => { await api.put('/admin/atracoes/arte', { nome: a.nome, midia_id: null }); ir('home'); }) : null), true));
  };

  const buscar = el('button', { class: 'btn primario' }, 'Buscar as fotos que faltam');
  buscar.addEventListener('click', () => acao(buscar, async () => {
    toast('Procurando as fotos… leva alguns segundos por programa.');
    const r = await api.post('/admin/atracoes/buscar', {});
    toast(r.achadas ? `${r.achadas} foto(s) nova(s).${r.sem_foto.length ? ` Sem foto: ${r.sem_foto.join(', ')}.` : ''}`
      : r.sem_foto.length ? `Nenhuma foto nova. Sem foto: ${r.sem_foto.join(', ')}.` : 'Todos os programas já têm foto.');
    ir('home');
  }));

  const campoToken = el('input', { type: 'password', autocomplete: 'off', placeholder: 'Token de leitura da API do TMDB', style: 'flex:1;min-width:220px' });
  const salvarToken = el('button', { class: 'btn vazio' }, 'Guardar o token');
  salvarToken.addEventListener('click', () => acao(salvarToken, async () => {
    await api.put('/admin/atracoes/tmdb-token', { token: campoToken.value });
    toast('Token guardado. A busca das fotos que faltam já começou.');
    ir('home');
  }));

  return el('div', {},
    el('h2', { style: 'margin-top:26px' }, 'Fotos dos programas da vitrine'),
    el('p', { class: 'mini apagado', style: 'margin:0 0 12px;max-width:70ch' },
      'A vitrine da tela inicial anuncia os programas de cada canal (cadastrados em Canais → Editar → "Programas em destaque"). '
      + `Com foto, o anúncio ocupa a vitrine inteira; sem foto, aparece só o nome sobre a cor do tema. ${comFoto} de ${atracoes.length} programa(s) com foto. `
      + 'Use imagem de divulgação que o canal ou a programadora autoriza (formato deitado, de preferência 1280×720 ou maior). '
      + 'Programas de TV aberta, notícias e esportes mudam de apresentador: para eles, a foto da busca automática só vai para o app depois de conferida aqui ("Usar esta foto") — ou envie a foto atual.'),
    buscaLigada ? el('div', { class: 'linha', style: 'gap:8px;margin-bottom:12px' }, buscar,
      el('span', { class: 'mini apagado' }, 'A plataforma já procura sozinha quando um programa é cadastrado; o botão repete a busca agora.')) : null,
    // O token do TMDB é opcional: sem ele a busca usa uma base pública de séries, que acha as
    // séries estrangeiras mas conhece pouco programa brasileiro.
    tmdbLigado ? null : el('details', { class: 'cartao fundo', style: 'margin-bottom:12px' },
      el('summary', { style: 'cursor:pointer;font-weight:700' }, 'Faltou foto de programa brasileiro? Ligue o TMDB (opcional)'),
      el('p', { class: 'mini apagado', style: 'margin:8px 0 10px' },
        'Sem cadastro nenhum, a busca usa uma base pública de séries. Ela acha as séries estrangeiras, mas conhece pouco programa brasileiro. '
        + 'Com um token gratuito do TMDB (themoviedb.org → Configurações → API → "Token de leitura da API") a busca acha mais. '
        + 'Cole aqui — ele fica guardado no servidor e não aparece mais.'),
      el('div', { class: 'linha', style: 'gap:8px;flex-wrap:wrap' }, campoToken, salvarToken)),
    tabela(['Foto', 'Programa', 'Canais', '>Ações'], atracoes.map(linha),
      'Nenhum programa cadastrado: abra um canal em Canais → Editar e preencha "Programas em destaque".'));
}

iniciar();
registrarServiceWorker();
