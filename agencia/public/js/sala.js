import { api } from './api.js';
import { h, fmt, cartao, selo, modal, formulario, toast } from './ui.js';

/** Sala de Operação: os funcionários-robôs trabalhando, o que espera a dona e o mural do dia. Atualiza sozinha. */

const ESTADOS = { trabalhando: ['Trabalhando', 'ok'], esperando: ['Esperando você', 'aviso'], com_fila: ['Com tarefas', 'info'], livre: ['Livre', 'neutro'] };
const COLUNAS = [['fila', 'Fila'], ['trabalhando', 'Trabalhando'], ['ajustes', 'Em ajustes'], ['feito', 'Feito (7 dias)']];
const TIPOS_ATIV = { entrega: '📦', aprovacao: '✅', ajustes: '✏️', pedido: '📝', inicio: '▶️', status: '🔄', progresso: '⏳', sinal: '💬' };

/** "interno" = trabalho da própria agência (Konquiste); os demais aparecem como @perfil. */
const nomeCliente = (slug) => (!slug ? null : slug === 'interno' ? 'Interno' : `@${slug}`);

const NS = 'http://www.w3.org/2000/svg';
function robo(cor, ativo) {
  const s = (tag, a) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  const svg = s('svg', { viewBox: '0 0 64 64', class: `robo ${ativo ? 'ativo' : ''}`, 'aria-hidden': 'true' });
  svg.append(
    s('line', { x1: 32, y1: 6, x2: 32, y2: 14, stroke: cor, 'stroke-width': 3, 'stroke-linecap': 'round' }),
    s('circle', { cx: 32, cy: 6, r: 4, fill: cor, class: 'antena' }),
    s('rect', { x: 10, y: 14, width: 44, height: 36, rx: 12, fill: cor }),
    s('rect', { x: 16, y: 21, width: 32, height: 20, rx: 8, fill: '#fff', opacity: '.95' }),
    s('circle', { cx: 26, cy: 31, r: 3.4, fill: '#0F1B2D', class: 'olho' }),
    s('circle', { cx: 38, cy: 31, r: 3.4, fill: '#0F1B2D', class: 'olho' }),
    s('rect', { x: 4, y: 26, width: 6, height: 12, rx: 3, fill: cor }),
    s('rect', { x: 54, y: 26, width: 6, height: 12, rx: 3, fill: cor }),
    s('rect', { x: 20, y: 52, width: 24, height: 7, rx: 3.5, fill: cor, opacity: '.6' }));
  return svg;
}

function ha(iso, agoraIso) {
  if (!iso) return 'sem sinal ainda';
  const min = Math.max(0, Math.round((Date.parse(agoraIso) - Date.parse(iso)) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const horas = Math.round(min / 60);
  return horas < 48 ? `há ${horas} h` : `há ${Math.round(horas / 24)} dias`;
}

/** Setores da sala (submenu): rota → funcionário. */
export const SETORES = [
  ['gerente', 'Gerente de Contas', '#E0B000'],
  ['trafego-pago', 'Tráfego Pago', '#E8590C'],
  ['criativos', 'Criativos', '#D6336C'],
  ['social-media', 'Social Mídia', '#0CA678'],
  ['relatorios', 'Relatórios', '#1C7ED6'],
];

export async function telaSala(ctx, setor = null) {
  const raiz = h('div', { class: 'pilha sala' });
  let dados = await api.get('/agencia/sala');
  const funcionario = (chave) => dados.funcionarios.find((f) => f.chave === chave);
  if (setor && !SETORES.some(([k]) => k === setor)) setor = null;
  const nomeSetor = setor ? SETORES.find(([k]) => k === setor)[1] : null;

  const desenhar = () => {
    if (setor) return desenharSetor();
    const esperando = dados.tarefas.filter((t) => t.status === 'aguardando_aprovacao');
    raiz.replaceChildren(...[
      h('div', { class: 'cabecalho-tela' },
        h('div', {}, h('h1', {}, 'Sala de Operação'), h('p', { class: 'sub' }, h('span', { class: 'ao-vivo' }, 'ao vivo'), ' A equipe da agência e o que cada um está fazendo.')),
        h('button', { class: 'btn btn-primario', onclick: () => novoPedido(ctx, dados, atualizar) }, 'Novo pedido')),
      !dados.entregas_lidas ? h('p', { class: 'aviso-faixa' }, 'A pasta de entregas não foi encontrada neste servidor (AGENCIA_ENTREGAS_DIR): a sala mostra só os pedidos e o andamento enviado pela equipe.') : null,
      h('div', { class: 'mesas' }, dados.funcionarios.map((f) => mesa(f))),
      h('div', { class: 'sala-grade' },
        h('div', { class: 'pilha' },
          cartao(`Esperando você (${esperando.length})`, esperando.length ? aprovacoes(ctx, esperando, funcionario, atualizar) : h('p', { class: 'vazio' }, 'Nada esperando aprovação. 🎉')),
          cartao('Quadro', quadro(dados.tarefas))),
        cartao('Mural', mural(dados.atividades)))].filter(Boolean));
  };

  /** Página de um setor: o robô em destaque e só o trabalho daquele setor. */
  const desenharSetor = () => {
    const f = funcionario(setor);
    const tarefas = dados.tarefas.filter((t) => t.funcionario === setor);
    const atividades = dados.atividades.filter((a) => a.funcionario === setor);
    const esperando = tarefas.filter((t) => t.status === 'aguardando_aprovacao');
    const [rotulo, tipo] = ESTADOS[f.estado];
    const t = f.tarefa_atual;
    const numero = (n, txt) => h('div', { class: 'setor-numero' }, h('b', {}, n), h('span', {}, txt));
    raiz.replaceChildren(
      h('div', { class: 'cabecalho-tela' },
        h('div', {}, h('h1', {}, `Sala de Operação · ${nomeSetor}`), h('p', { class: 'sub' }, h('span', { class: 'ao-vivo' }, 'ao vivo'), ` O setor de ${nomeSetor.toLowerCase()} e o que ${f.nome} está fazendo.`)),
        h('button', { class: 'btn btn-primario', onclick: () => novoPedido(ctx, dados, atualizar, setor) }, `Novo pedido para ${f.nome}`)),
      h('section', { class: `cartao setor-topo estado-${f.estado}`, style: `--cor:${f.cor}` },
        h('div', { class: 'setor-robo' }, robo(f.cor, f.estado === 'trabalhando')),
        h('div', { class: 'setor-info' },
          h('div', { class: 'mesa-nome' }, h('strong', { class: 'setor-nome' }, f.nome), selo(rotulo, tipo)),
          h('span', { class: 'sub' }, `${f.cargo} — ${f.descricao}`),
          t ? h('div', { class: 'setor-agora' }, h('span', {}, `Agora: ${t.titulo}`), h('div', { class: 'barra-saldo' }, h('i', { style: `width:${t.progresso}%;background:${f.cor}` })))
            : h('span', { class: 'sub' }, f.mensagem ? `Último recado: ${f.mensagem}` : 'Sem trabalho agora.'),
          h('small', { class: 'sub' }, `Último sinal: ${ha(f.ultimo_sinal, dados.agora)}`)),
        h('div', { class: 'setor-numeros' }, numero(f.fila, 'na fila'), numero(f.aguardando, 'p/ aprovar'), numero(f.ajustes, 'em ajustes'), numero(f.feitas_7d, 'feitas (7 dias)'))),
      h('div', { class: 'sala-grade' },
        h('div', { class: 'pilha' },
          cartao(`Esperando você (${esperando.length})`, esperando.length ? aprovacoes(ctx, esperando, funcionario, atualizar) : h('p', { class: 'vazio' }, `Nada de ${f.nome} esperando aprovação.`)),
          cartao('Quadro', quadro(tarefas))),
        cartao('Mural', mural(atividades))));
  };

  const mesa = (f) => {
    const [rotulo, tipo] = ESTADOS[f.estado];
    const t = f.tarefa_atual;
    return h('article', { class: `mesa estado-${f.estado}`, style: `--cor:${f.cor}` },
      h('div', { class: 'mesa-topo' }, robo(f.cor, f.estado === 'trabalhando'),
        h('div', {}, h('div', { class: 'mesa-nome' }, h('strong', {}, f.nome), selo(rotulo, tipo)), h('small', { class: 'sub' }, f.cargo))),
      h('div', { class: 'mesa-agora' },
        t ? [h('span', {}, t.titulo), h('div', { class: 'barra-saldo' }, h('i', { style: `width:${t.progresso}%;background:${f.cor}` }))]
          : h('span', { class: 'sub' }, f.mensagem || f.descricao)),
      h('div', { class: 'mesa-numeros', title: `Último sinal: ${ha(f.ultimo_sinal, dados.agora)}` },
        h('span', { title: 'Na fila' }, h('b', {}, f.fila), ' fila'),
        h('span', { title: 'Esperando sua aprovação' }, h('b', {}, f.aguardando), ' aprovar'),
        h('span', { title: 'Ajustes pedidos' }, h('b', {}, f.ajustes), ' ajustes'),
        h('span', { title: 'Aprovadas ou feitas nos últimos 7 dias' }, h('b', {}, f.feitas_7d), ' feitas')));
  };

  const cartaoTarefa = (t) => {
    const f = funcionario(t.funcionario);
    return h('button', { class: 'tarefa', style: `--cor:${f?.cor ?? '#8592A6'}`, onclick: () => verTarefa(ctx, t.id, atualizar) },
      h('span', { class: 'tarefa-quem' }, f ? `${f.nome} · ${f.cargo}` : 'Sem responsável', t.prioridade === 'alta' ? selo('Urgente', 'erro') : null),
      h('strong', {}, t.titulo),
      h('small', { class: 'sub' }, [nomeCliente(t.cliente_slug), t.prazo ? `prazo ${fmt.data(t.prazo)}` : null, t.status === 'trabalhando' ? `${t.progresso}%` : null].filter(Boolean).join(' · ')),
      t.status === 'ajustes' && t.comentario ? h('small', { class: 'nota-ajuste' }, `✏️ ${t.comentario}`) : null);
  };

  const quadro = (lista) => h('div', { class: 'quadro' }, COLUNAS.map(([k, titulo]) => {
    const itens = lista.filter((t) => (k === 'feito' ? ['aprovada', 'concluida'].includes(t.status) : t.status === k));
    return h('div', { class: 'coluna' }, h('h4', {}, titulo, h('span', { class: 'contador' }, itens.length)),
      itens.length ? itens.slice(-30).reverse().map(cartaoTarefa) : h('p', { class: 'vazio' }, '—'));
  }));

  const mural = (lista) => h('ol', { class: 'mural' }, lista.length ? lista.map((a) => h('li', { style: `--cor:${a.cor ?? '#8592A6'}` },
    h('span', { class: 'mural-icone' }, TIPOS_ATIV[a.tipo] ?? '•'),
    h('div', {}, h('span', {}, a.mensagem), h('small', { class: 'sub' }, `${ha(a.criado_em, dados.agora)}${a.cliente_slug ? ` · ${nomeCliente(a.cliente_slug)}` : ''}`)))) : h('li', { class: 'vazio' }, 'Nenhuma atividade ainda.'));

  const atualizar = async () => {
    try { dados = await api.get('/agencia/sala'); desenhar(); } catch { /* tenta de novo no próximo ciclo */ }
  };
  desenhar();
  const relogio = setInterval(() => { if (!raiz.isConnected) clearInterval(relogio); else if (!document.querySelector('.modal-fundo')) atualizar(); }, 8000);
  return raiz;
}

const PASTAS = { 'posts-semana': 'Posts da semana', 'revisao-anuncios': 'Revisão de anúncios', 'relatorio-semanal': 'Relatório semanal' };
/** "2026-11-30-posts-semana" → "Posts da semana · 30/11/2026". */
function nomeGrupo(g) {
  const m = String(g ?? '').match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
  if (!m) return String(g ?? '').replace(/-/g, ' ');
  const nome = PASTAS[m[2]] ?? m[2].replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return `${nome} · ${fmt.data(m[1])}`;
}

function aprovacoes(ctx, itens, funcionario, atualizar) {
  const grupos = new Map();
  for (const t of itens) {
    const k = `${t.cliente_slug ?? ''}|${t.grupo ?? `tarefa-${t.id}`}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(t);
  }
  return h('div', { class: 'pilha' }, [...grupos.values()].map((lista) => {
    const f = funcionario(lista[0].funcionario);
    return h('div', { class: 'grupo-aprovacao' },
      h('div', { class: 'linha-entre' },
        h('div', {}, h('strong', {}, lista[0].grupo ? nomeGrupo(lista[0].grupo) : lista[0].titulo),
          h('small', { class: 'sub' }, `${f ? `${f.nome} (${f.cargo})` : 'Sem responsável'}${lista[0].cliente_slug ? ` · ${nomeCliente(lista[0].cliente_slug)}` : ''} · ${lista.length} item(ns)`)),
        ctx.admin && lista.length > 1 ? h('button', { class: 'btn btn-pequeno', onclick: () => aprovarVarios(lista, atualizar) }, `Aprovar os ${lista.length}`) : null),
      h('ul', { class: 'itens-aprovacao' }, lista.map((t) => h('li', {},
        h('button', { class: 'link-botao', onclick: () => verTarefa(ctx, t.id, atualizar) }, t.titulo),
        h('small', { class: 'sub' }, [t.data_entrega ? fmt.data(t.data_entrega) : null, t.imagens?.length ? `${t.imagens.length} imagem(ns) — clique para ampliar` : 'clique no título para ler'].filter(Boolean).join(' · ')),
        t.imagens?.length ? miniaturas(t.imagens) : null,
        ctx.admin ? h('div', { class: 'linha-botoes' },
          h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => decidir(t, 'aprovar', null, atualizar) }, 'Aprovar'),
          h('button', { class: 'btn btn-pequeno', onclick: () => pedirAjustes(t, atualizar) }, 'Pedir ajustes')) : null))));
  }));
}

async function decidir(t, acao, comentario, atualizar) {
  try {
    await api.post(`/agencia/sala/tarefas/${t.id}/${acao}`, comentario ? { comentario } : {});
    toast(acao === 'aprovar' ? `Aprovado: "${t.titulo}". Publicar continua pedindo sua confirmação.` : 'Ajustes enviados ao funcionário.');
    await atualizar();
  } catch (e) { toast(e.message, 'erro'); }
}

function pedirAjustes(t, atualizar, depois) {
  modal(`Ajustes em "${t.titulo}"`, (fechar) => formulario([
    { nome: 'comentario', rotulo: 'O que precisa mudar?', tipo: 'textarea', linhas: 4, obrigatorio: true, placeholder: 'Ex.: tirar a frase "eu uso", trocar o gancho, usar o produto X' },
  ], async (d) => {
    await api.post(`/agencia/sala/tarefas/${t.id}/ajustes`, d);
    fechar();
    depois?.();
    toast('Ajustes enviados ao funcionário.');
    await atualizar();
  }, { cancelar: fechar, botao: 'Enviar ajustes' }));
}

function aprovarVarios(lista, atualizar) {
  modal(`Aprovar ${lista.length} itens`, (fechar) => h('div', { class: 'pilha' },
    h('p', {}, 'Você está aprovando o conteúdo destes itens (texto/roteiro). Publicar ou gastar verba continua pedindo sua confirmação na hora:'),
    h('ul', { class: 'lista-simples' }, lista.map((t) => h('li', {}, t.titulo))),
    h('div', { class: 'form-acoes' }, h('button', { class: 'btn', onclick: fechar }, 'Voltar'),
      h('button', { class: 'btn btn-primario', onclick: async () => {
        try {
          const r = await api.post('/agencia/sala/aprovar', { ids: lista.map((t) => t.id) });
          fechar();
          toast(`${r.aprovadas.length} item(ns) aprovado(s).${r.erros.length ? ` ${r.erros.length} não: ${r.erros.join('; ')}` : ''}`, r.erros.length ? 'aviso' : 'ok');
          await atualizar();
        } catch (e) { toast(e.message, 'erro'); }
      } }, `Aprovar os ${lista.length}`))));
}

// ---------- Imagens ----------
const cacheImagens = new Map();
const urlImagem = (c) => {
  if (!cacheImagens.has(c)) cacheImagens.set(c, api.blob(`/agencia/sala/imagem?caminho=${encodeURIComponent(c)}`).catch(() => null));
  return cacheImagens.get(c);
};
const nomeImagem = (c) => c.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ');
const fundoEscuro = (c) => /escur|dark|negativ/i.test(c);

/** Abre as imagens em tamanho grande, com setas para passar. */
function verImagens(caminhos, inicio = 0) {
  let i = inicio;
  const img = h('img', { alt: '' });
  const legenda = h('span', { class: 'sub' });
  const quadro = h('div', { class: 'imagem-grande' });
  const mostrar = async () => {
    const c = caminhos[i];
    quadro.classList.toggle('escuro', fundoEscuro(c));
    legenda.textContent = `${nomeImagem(c)} · ${i + 1} de ${caminhos.length}`;
    img.src = (await urlImagem(c)) || '';
  };
  const passar = (d) => { i = (i + d + caminhos.length) % caminhos.length; mostrar(); };
  quadro.append(img);
  modal('Imagens da entrega', h('div', { class: 'pilha centro' }, quadro,
    h('div', { class: 'linha-botoes' },
      caminhos.length > 1 ? h('button', { class: 'btn btn-pequeno', onclick: () => passar(-1) }, '← Anterior') : null,
      legenda,
      caminhos.length > 1 ? h('button', { class: 'btn btn-pequeno', onclick: () => passar(1) }, 'Próxima →') : null)), { largura: 1100 });
  mostrar();
}

/** Miniaturas (lista "Esperando você" e janela da entrega). */
function miniaturas(caminhos, { grande = false } = {}) {
  const grade = h('div', { class: grande ? 'galeria grande' : 'galeria' });
  caminhos.forEach((c, n) => {
    const img = h('img', { alt: nomeImagem(c), loading: 'lazy' });
    const item = h('button', { class: `galeria-item${fundoEscuro(c) ? ' escuro' : ''}`, type: 'button', title: `Ver ${nomeImagem(c)}`, onclick: () => verImagens(caminhos, n) },
      img, grande ? h('span', {}, nomeImagem(c)) : null);
    grade.append(item);
    urlImagem(c).then((url) => { if (url) img.src = url; else item.classList.add('falhou'); });
  });
  return grade;
}

/** Miniaturas das imagens da entrega; clique abre grande. As imagens vêm com a sessão (fetch) e viram blob. */
function galeria(caminhos) {
  return miniaturas(caminhos, { grande: true });
}

/** Texto da entrega (markdown simples) virando HTML seguro: títulos, listas, negrito, código e tabelas. */
function textoFormatado(md) {
  const caixa = h('div', { class: 'texto-entrega' });
  const inline = (t) => {
    const partes = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let ult = 0, m;
    while ((m = re.exec(t))) {
      if (m.index > ult) partes.push(t.slice(ult, m.index));
      partes.push(m[0].startsWith('**') ? h('strong', {}, m[0].slice(2, -2)) : h('code', {}, m[0].slice(1, -1)));
      ult = re.lastIndex;
    }
    if (ult < t.length) partes.push(t.slice(ult));
    return partes;
  };
  const linhas = md.split(/\r?\n/);
  let lista = null, tabela = null, emCodigo = null;
  const fechar = () => { lista = null; tabela = null; };
  for (const bruta of linhas) {
    const l = bruta.trimEnd();
    if (l.startsWith('```')) {
      if (emCodigo) { caixa.append(emCodigo); emCodigo = null; } else { fechar(); emCodigo = h('pre', { class: 'bloco-codigo' }); }
      continue;
    }
    if (emCodigo) { emCodigo.append(`${bruta}\n`); continue; }
    let m;
    if (!l.trim()) { fechar(); continue; }
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) { fechar(); caixa.append(h(`h${Math.min(6, m[1].length + 2)}`, {}, inline(m[2]))); continue; }
    if (/^-{3,}$/.test(l.trim())) { fechar(); caixa.append(h('hr')); continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const cel = l.trim().slice(1, -1).split('|').map((x) => x.trim());
      if (cel.every((x) => /^:?-{2,}:?$/.test(x))) continue;
      if (!tabela) { lista = null; tabela = h('table', { class: 'tabela' }); caixa.append(h('div', { class: 'tabela-rolagem' }, tabela)); tabela.append(h('tr', {}, cel.map((x) => h('th', {}, inline(x))))); }
      else tabela.append(h('tr', {}, cel.map((x) => h('td', {}, inline(x)))));
      continue;
    }
    if ((m = l.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/))) {
      tabela = null;
      if (!lista) { lista = h(/^\s*\d/.test(l) ? 'ol' : 'ul'); caixa.append(lista); }
      lista.append(h('li', {}, inline(m[1])));
      continue;
    }
    fechar();
    caixa.append(h('p', {}, inline(l)));
  }
  if (emCodigo) caixa.append(emCodigo);
  return caixa;
}

async function verTarefa(ctx, id, atualizar) {
  let d;
  try { d = await api.get(`/agencia/sala/tarefas/${id}`); } catch (e) { return toast(e.message, 'erro'); }
  const t = d.tarefa;
  const NOMES = { fila: 'Na fila', trabalhando: 'Trabalhando', aguardando_aprovacao: 'Aguardando aprovação', ajustes: 'Em ajustes', aprovada: 'Aprovada', concluida: 'Concluída', cancelada: 'Cancelada' };
  modal(t.titulo, (fechar) => h('div', { class: 'pilha' },
    h('div', { class: 'linha-botoes' }, selo(NOMES[t.status], { aguardando_aprovacao: 'aviso', aprovada: 'ok', concluida: 'ok', ajustes: 'info', cancelada: 'neutro' }[t.status] ?? 'neutro'),
      t.cliente_slug ? h('span', { class: 'sub' }, nomeCliente(t.cliente_slug)) : null,
      t.funcionario ? h('span', { class: 'sub' }, `· feito por ${d.funcionario_nome ?? ''}`.replace(/ $/, '')) : null),
    t.descricao ? h('p', {}, t.descricao) : null,
    t.comentario ? h('p', { class: 'aviso-faixa' }, `Ajustes pedidos: ${t.comentario}`) : null,
    d.imagens?.length ? galeria(d.imagens) : null,
    d.conteudo ? textoFormatado(d.conteudo.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\s*/, '')) : null,
    ctx.admin && t.status === 'aguardando_aprovacao' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn', onclick: () => pedirAjustes(t, atualizar, fechar) }, 'Pedir ajustes'),
      h('button', { class: 'btn btn-primario', onclick: async () => { fechar(); await decidir(t, 'aprovar', null, atualizar); } }, 'Aprovar')) : null,
    ['fila', 'trabalhando', 'ajustes'].includes(t.status) && t.origem !== 'arquivo' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn', onclick: async () => { try { await api.post(`/agencia/sala/tarefas/${t.id}/cancelar`); fechar(); toast('Pedido cancelado.'); await atualizar(); } catch (e) { toast(e.message, 'erro'); } } }, 'Cancelar pedido')) : null,
    d.atividades.length ? h('details', {}, h('summary', {}, 'Histórico'), h('ul', { class: 'lista-simples' }, d.atividades.map((a) => h('li', {}, `${fmt.dataHora(a.criado_em)} — ${a.mensagem}`)))) : null), { largura: 820 });
}

async function novoPedido(ctx, dados, atualizar, paraQuem = 'gerente') {
  let clientes = [];
  try { clientes = (await api.get('/agencia/clientes')).clientes.filter((c) => c.ativo); } catch { /* sem lista */ }
  modal('Novo pedido', (fechar) => formulario([
    { nome: 'funcionario', rotulo: 'Para quem', tipo: 'select', meia: true, opcoes: Object.fromEntries(dados.funcionarios.map((f) => [f.chave, `${f.nome} — ${f.cargo}`])), valor: paraQuem },
    { nome: 'cliente_slug', rotulo: 'Cliente', tipo: 'select', meia: true, opcoes: { interno: 'Interno (Konquiste)', ...Object.fromEntries(clientes.map((c) => [c.slug, c.nome])) }, valor: 'interno' },
    { nome: 'titulo', rotulo: 'Pedido', obrigatorio: true, placeholder: 'Ex.: Relatório da semana passada' },
    { nome: 'descricao', rotulo: 'Detalhes (opcional)', tipo: 'textarea', linhas: 2, placeholder: 'O que precisa, referências, o que evitar' },
    { nome: 'prioridade', rotulo: 'Prioridade', tipo: 'select', meia: true, opcoes: { normal: 'Normal', alta: 'Urgente' } },
    { nome: 'prazo', rotulo: 'Prazo (opcional)', tipo: 'date', meia: true },
  ], async (d) => {
    const r = await api.post('/agencia/sala/tarefas', d);
    fechar();
    toast(r.robos_chamados ? 'Pedido enviado: a equipe já começou.' : 'Pedido enviado para a fila.');
    await atualizar();
  }, { cancelar: fechar, botao: 'Enviar pedido' }));
}
