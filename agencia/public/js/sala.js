import { api } from './api.js';
import { h, fmt, cartao, selo, modal, formulario, toast } from './ui.js';
import { avisoIdentidade } from './identidade.js';

/** Sala de Operação: os funcionários-robôs trabalhando, o que espera a dona e o mural do dia. Atualiza sozinha. */

const ESTADOS = { trabalhando: ['Trabalhando', 'ok'], esperando: ['Esperando você', 'aviso'], com_fila: ['Com tarefas', 'info'], livre: ['Livre', 'neutro'] };
const COLUNAS = [['fila', 'Fila'], ['trabalhando', 'Trabalhando'], ['ajustes', 'Em ajustes'], ['feito', 'Feito (7 dias)']];
const TIPOS_ATIV = { entrega: '📦', aprovacao: '✅', ajustes: '✏️', reprovar: '⛔', pedido: '📝', inicio: '▶️', status: '🔄', progresso: '⏳', sinal: '💬' };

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

export async function telaSala(ctx) {
  const raiz = h('div', { class: 'pilha sala' });
  let dados = await api.get('/agencia/sala');
  const funcionario = (chave) => dados.funcionarios.find((f) => f.chave === chave);

  const desenhar = () => {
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
          cartao('Quadro', quadro(ctx))),
        cartao('Mural', mural()))].filter(Boolean));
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

  const quadro = () => h('div', { class: 'quadro' }, COLUNAS.map(([k, titulo]) => {
    const itens = dados.tarefas.filter((t) => (k === 'feito' ? ['aprovada', 'concluida'].includes(t.status) : t.status === k));
    return h('div', { class: 'coluna' }, h('h4', {}, titulo, h('span', { class: 'contador' }, itens.length)),
      itens.length ? itens.slice(-30).reverse().map(cartaoTarefa) : h('p', { class: 'vazio' }, '—'));
  }));

  const mural = () => h('ol', { class: 'mural' }, dados.atividades.length ? dados.atividades.map((a) => h('li', { style: `--cor:${a.cor ?? '#8592A6'}` },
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
          h('button', { class: 'btn btn-pequeno', onclick: () => pedirAjustes(t, atualizar) }, 'Pedir ajustes'),
          h('button', { class: 'btn btn-pequeno btn-perigo', onclick: () => reprovar(t, atualizar) }, 'Reprovar')) : null,
        h('div', { class: 'acoes-extras' },
          h('button', { class: 'link-botao pequeno', onclick: () => preencherPendencias(t, atualizar) }, '✍️ Preencher pendências'),
          h('button', { class: 'link-botao pequeno', onclick: () => perguntarCliente(t, atualizar) }, '❓ Perguntar ao cliente'),
          h('button', { class: 'link-botao pequeno', onclick: () => continuarComSetor(ctx, t, atualizar) }, '➜ Continuar com outro setor'))))));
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

// Próximo setor sugerido para continuar o trabalho de cada um.
const PROXIMO = { gerente: 'trafego-pago', 'trafego-pago': 'criativos', criativos: 'social-media', 'social-media': 'relatorios', relatorios: 'gerente' };
const SETORES_NOMES = { gerente: 'Gil — Gerente de contas', 'trafego-pago': 'Tati — Tráfego pago', criativos: 'Caio — Criativos', 'social-media': 'Sol — Social media', relatorios: 'Rui — Relatórios' };

/**
 * Continuar com outro setor: abre um pedido para o próximo robô, já com a entrega anterior (o arquivo) e as respostas do
 * cliente, e pode aprovar o item atual no mesmo clique.
 */
async function continuarComSetor(ctx, t, atualizar, depois, detalhe) {
  let d = detalhe;
  if (!d) { try { d = await api.get(`/agencia/sala/tarefas/${t.id}`); } catch (e) { return toast(e.message, 'erro'); } }
  const q = d.questionario?.status === 'respondido' ? d.questionario : null;
  const respostas = q ? JSON.parse(q.perguntas).map((p, i) => `- ${p} → ${JSON.parse(q.respostas ?? '[]')[i] || '(sem resposta)'}`).join('\n') : '';
  const contexto = [
    t.arquivo ? `Entrega anterior (leia antes de começar): entregas/${t.arquivo}` : `Pedido anterior: "${t.titulo}"${t.descricao ? ` — ${t.descricao}` : ''}`,
    q ? `Respostas do cliente:\n${respostas}` : null,
    t.comentario && !q ? `Observação: ${t.comentario}` : null,
  ].filter(Boolean).join('\n\n');
  const podeAprovar = ctx.admin && t.status === 'aguardando_aprovacao';
  depois?.();
  modal('Continuar com outro setor', (fechar) => formulario([
    { nome: 'funcionario', rotulo: 'Para qual setor', tipo: 'select', meia: true, opcoes: SETORES_NOMES, valor: PROXIMO[t.funcionario] ?? 'gerente' },
    { nome: 'prioridade', rotulo: 'Prioridade', tipo: 'select', meia: true, opcoes: { normal: 'Normal', alta: 'Urgente' }, valor: t.prioridade ?? 'normal' },
    { nome: 'titulo', rotulo: 'O que o setor deve fazer', obrigatorio: true, valor: `Continuar: ${t.titulo}`.slice(0, 200) },
    { nome: 'descricao', rotulo: 'Detalhes (já vai com a entrega anterior)', tipo: 'textarea', linhas: 6, valor: contexto },
    ...(podeAprovar ? [{ nome: 'aprovar', rotulo: 'Este item', tipo: 'select', opcoes: { sim: 'Aprovar este item ao continuar', nao: 'Deixar esperando aprovação' }, valor: 'sim' }] : []),
  ], async (dados) => {
    if (podeAprovar && dados.aprovar === 'sim') await api.post(`/agencia/sala/tarefas/${t.id}/aprovar`);
    const r = await api.post('/agencia/sala/tarefas', { funcionario: dados.funcionario, cliente_slug: t.cliente_slug || 'interno', titulo: dados.titulo, descricao: dados.descricao, prioridade: dados.prioridade });
    fechar();
    toast(r.robos_chamados ? `Enviado para ${SETORES_NOMES[dados.funcionario].split(' —')[0]}: já começou.` : 'Enviado para a fila do setor.');
    await atualizar();
  }, { cancelar: fechar, botao: 'Enviar para o setor' }), { largura: 640 });
}

/**
 * Preencher pendências: um campo para cada [PREENCHER]/[CONFIRMAR] (ou pergunta) da entrega. O que for preenchido volta
 * para o robô como ajustes e ele completa a entrega.
 */
async function preencherPendencias(t, atualizar, depois) {
  let d;
  try { d = await api.get(`/agencia/sala/tarefas/${t.id}/perguntas`); } catch (e) { return toast(e.message, 'erro'); }
  const itens = d.sugeridas;
  depois?.();
  if (!itens.length) {
    return modal('Preencher pendências', (fechar) => h('div', { class: 'pilha' },
      h('p', {}, 'Não achei itens marcados como [PREENCHER] ou [CONFIRMAR] nesta entrega. Para mandar informações ao robô, use "Pedir ajustes".'),
      h('div', { class: 'form-acoes' }, h('button', { class: 'btn', onclick: fechar }, 'Fechar'))));
  }
  modal('Preencher pendências', (fechar) => {
    const campos = itens.map((p) => h('textarea', { rows: 2, 'aria-label': p }));
    const erro = h('p', { class: 'form-erro', role: 'alert' });
    const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Enviar para a equipe');
    const form = h('form', { class: 'form' },
      h('p', { class: 'sub' }, `Preencha o que souber (pode deixar em branco o resto). As respostas vão para ${SETORES_NOMES[t.funcionario]?.split(' —')[0] ?? 'a equipe'}, que completa a entrega e devolve para você aprovar.`),
      itens.map((p, i) => h('label', { class: 'campo' }, h('span', {}, `${i + 1}. ${p}`), campos[i])),
      erro, h('div', { class: 'form-acoes' }, h('button', { class: 'btn', type: 'button', onclick: fechar }, 'Cancelar'), botao));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      erro.textContent = '';
      botao.disabled = true;
      try {
        await api.post(`/agencia/sala/tarefas/${t.id}/preencher`, { perguntas: itens, respostas: campos.map((c) => c.value) });
        fechar();
        toast('Enviado: a equipe já vai completar a entrega.');
        await atualizar();
      } catch (err) { erro.textContent = err.message; botao.disabled = false; }
    });
    return form;
  }, { largura: 640 });
}

/** Situação das perguntas enviadas ao cliente (na janela do item). */
function situacaoPerguntas(q) {
  if (!q) return null;
  const perguntas = JSON.parse(q.perguntas);
  if (q.status === 'aberto') {
    return h('p', { class: 'aviso-faixa' }, `Perguntas enviadas ao cliente em ${fmt.dataHora(q.criado_em)}: aguardando a resposta. `,
      h('button', { class: 'link-botao', onclick: () => copiarLink(q.token) }, 'Copiar o link de novo'));
  }
  const respostas = JSON.parse(q.respostas ?? '[]');
  return h('details', { class: 'respostas-cliente', open: true }, h('summary', {}, `Respostas do cliente (${q.respondente ?? 'cliente'}, ${fmt.dataHora(q.respondido_em)})`),
    h('ol', { class: 'lista-simples' }, perguntas.map((p, i) => h('li', {}, h('strong', {}, p), h('br'), respostas[i] || '—'))));
}

const linkPerguntas = (token) => `${location.origin}${location.pathname}#/responder/${token}`;
async function copiarLink(token) {
  try { await navigator.clipboard.writeText(linkPerguntas(token)); toast('Link copiado.'); } catch { toast(linkPerguntas(token)); }
}

/** Perguntar ao cliente: a dona revisa as perguntas (sugeridas a partir da entrega) e gera o link para mandar pelo WhatsApp. */
async function perguntarCliente(t, atualizar, depois) {
  let d;
  try { d = await api.get(`/agencia/sala/tarefas/${t.id}/perguntas`); } catch (e) { return toast(e.message, 'erro'); }
  const inicial = d.atual?.status === 'aberto' ? JSON.parse(d.atual.perguntas) : d.sugeridas;
  depois?.();
  modal('Perguntar ao cliente', (fechar) => h('div', { class: 'pilha' },
    h('p', { class: 'sub' }, 'Uma pergunta por linha. Já trouxe o que a equipe deixou em aberto; ajuste à vontade. O cliente responde por um link, sem senha, e as respostas voltam direto para a equipe continuar.'),
    formulario([
      { nome: 'perguntas', rotulo: 'Perguntas', tipo: 'textarea', linhas: 10, valor: inicial.join('\n'), placeholder: 'Ex.: Qual o nome correto do produto?\nQual o preço e o que está incluso?' },
    ], async (dados) => {
      const r = await api.post(`/agencia/sala/tarefas/${t.id}/perguntas`, { perguntas: dados.perguntas });
      fechar();
      const link = linkPerguntas(r.token);
      const msg = `Olá! Para continuarmos "${t.titulo}", precisamos de algumas informações. Responda por aqui, leva poucos minutos: ${link}`;
      modal('Link pronto para o cliente', h('div', { class: 'pilha' },
        h('p', { class: 'sub' }, `${r.perguntas.length} pergunta(s). O link vale por 30 dias. Quando o cliente responder, a equipe continua sozinha e você recebe para aprovar.`),
        h('input', { value: link, readonly: true, onfocus: (e) => e.target.select() }),
        h('div', { class: 'form-acoes' },
          h('button', { class: 'btn', onclick: () => copiarLink(r.token) }, 'Copiar link'),
          h('a', { class: 'btn btn-primario', href: `https://wa.me/?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, 'Enviar pelo WhatsApp'))), { largura: 560 });
      await atualizar();
    }, { cancelar: fechar, botao: 'Gerar link para o cliente' })), { largura: 640 });
}

/** Reprovar: o item sai de "Esperando você" e fica registrado como reprovado; a equipe não refaz. */
function reprovar(t, atualizar, depois) {
  modal(`Reprovar "${t.titulo}"`, (fechar) => h('div', { class: 'pilha' },
    h('p', { class: 'sub' }, 'O item sai da lista e fica registrado como reprovado. A equipe não refaz. Se quiser uma versão melhor, use "Pedir ajustes".'),
    formulario([
      { nome: 'comentario', rotulo: 'Motivo (opcional)', tipo: 'textarea', linhas: 3, placeholder: 'Ex.: não é o que pedi; o cliente desistiu' },
    ], async (d) => {
      await api.post(`/agencia/sala/tarefas/${t.id}/reprovar`, d);
      fechar();
      depois?.();
      toast('Item reprovado.');
      await atualizar();
    }, { cancelar: fechar, botao: 'Reprovar' })));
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
const ehVideo = (c) => /\.(mp4|m4v|mov|webm)$/i.test(c);
const ehImagem = (c) => /\.(png|jpe?g|webp|gif|svg)$/i.test(c);

/** Abre as imagens em tamanho grande, com setas para passar. */
function verImagens(caminhos, inicio = 0) {
  let i = inicio;
  const img = h('img', { alt: '' });
  const legenda = h('span', { class: 'sub' });
  const quadro = h('div', { class: 'imagem-grande' });
  const video = h('video', { controls: true, playsinline: true, preload: 'metadata' });
  const mostrar = async () => {
    const c = caminhos[i];
    quadro.classList.toggle('escuro', fundoEscuro(c));
    legenda.textContent = `${nomeImagem(c)} · ${i + 1} de ${caminhos.length}`;
    video.pause();
    if (ehVideo(c)) {
      legenda.textContent += ' · carregando o vídeo…';
      quadro.replaceChildren(video);
      video.src = (await urlImagem(c)) || '';
      legenda.textContent = `${nomeImagem(c)} · ${i + 1} de ${caminhos.length}`;
    } else {
      quadro.replaceChildren(img);
      img.src = (await urlImagem(c)) || '';
    }
  };
  const passar = (d) => { i = (i + d + caminhos.length) % caminhos.length; mostrar(); };
  quadro.append(img);
  modal(caminhos.some(ehVideo) ? 'Imagens e vídeos' : 'Imagens da entrega', h('div', { class: 'pilha centro' }, quadro,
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
    if (ehVideo(c)) {
      grade.append(h('button', { class: 'galeria-item galeria-video', type: 'button', title: `Ver o vídeo ${nomeImagem(c)}`, onclick: () => verImagens(caminhos, n) },
        h('b', { 'aria-hidden': 'true' }, '▶'), h('span', {}, nomeImagem(c))));
      return;
    }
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
      if (!tabela) { lista = null; tabela = h('table', { class: 'tabela' }); tabela.cabecalho = cel; caixa.append(h('div', { class: 'tabela-rolagem' }, tabela)); tabela.append(h('tr', {}, cel.map((x) => h('th', {}, inline(x))))); }
      else tabela.append(h('tr', {}, cel.map((x, i) => h('td', { 'data-rotulo': tabela.cabecalho[i] ?? '' }, inline(x)))));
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

/** Detalhes do pedido, um por linha ("Formato: A5" com o rótulo em negrito). Os anexos aparecem à parte, com miniatura. */
function detalhesPedido(texto) {
  const linhas = String(texto).split('\n').map((l) => l.trim()).filter((l) => l && !/^Anexo: entregas\//.test(l));
  if (!linhas.length) return null;
  return h('div', { class: 'detalhes-pedido' }, linhas.map((l) => {
    const m = l.match(/^([^:]{2,40}):\s+(.+)$/);
    return h('p', {}, m ? [h('b', {}, `${m[1]}: `), m[2]] : l);
  }));
}

/** Botão "Anexar arquivo" de um pedido que ainda não foi entregue (foto, logo, vídeo, PDF). */
function anexar(t, depois) {
  const entrada = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*,application/pdf,audio/*', hidden: true });
  entrada.addEventListener('change', async () => {
    const arquivos = [...entrada.files];
    let ok = 0;
    for (const [n, arq] of arquivos.entries()) {
      if (arq.size > 500 * 1024 * 1024) { toast(`${arq.name}: maior que 500 MB.`, 'erro'); continue; }
      toast(`Enviando ${n + 1} de ${arquivos.length}: ${arq.name}…`);
      try {
        await api.enviarArquivo(`/agencia/sala/tarefas/${t.id}/anexos`, arq, { 'Content-Type': 'application/octet-stream', 'X-Nome-Arquivo': encodeURIComponent(arq.name) });
        ok++;
      } catch (e) { toast(`${arq.name}: ${e.message}`, 'erro'); }
    }
    if (ok) { toast(`${ok} arquivo(s) anexado(s) ao pedido.`); await depois(); }
  });
  return h('label', { class: 'btn btn-pequeno' }, '📎 Anexar arquivo', entrada);
}

/** Arquivos que vieram com o pedido: fotos e vídeos com miniatura; PDF e áudio para baixar. */
function anexosDoPedido(caminhos) {
  const midias = caminhos.filter((c) => ehImagem(c) || ehVideo(c));
  const outros = caminhos.filter((c) => !midias.includes(c));
  const baixar = async (c) => {
    const url = await urlImagem(c);
    if (!url) return toast('Não foi possível abrir o arquivo.', 'erro');
    const a = h('a', { href: url, download: c.split('/').pop() });
    document.body.append(a); a.click(); a.remove();
  };
  return h('div', { class: 'anexos-pedido' }, h('strong', {}, `📎 Anexos do pedido (${caminhos.length})`),
    midias.length ? miniaturas(midias) : null,
    outros.length ? h('div', { class: 'linha-botoes' }, outros.map((c) => h('button', { class: 'btn btn-pequeno', onclick: () => baixar(c) }, `⬇ ${c.split('/').pop()}`))) : null);
}

export async function verTarefa(ctx, id, atualizar) {
  let d;
  try { d = await api.get(`/agencia/sala/tarefas/${id}`); } catch (e) { return toast(e.message, 'erro'); }
  const t = d.tarefa;
  const NOMES = { fila: 'Na fila', trabalhando: 'Trabalhando', aguardando_aprovacao: 'Aguardando aprovação', ajustes: 'Em ajustes', aprovada: 'Aprovada', concluida: 'Concluída', cancelada: 'Cancelada' };
  modal(t.titulo, (fechar) => h('div', { class: 'pilha' },
    h('div', { class: 'linha-botoes' }, selo(NOMES[t.status], { aguardando_aprovacao: 'aviso', aprovada: 'ok', concluida: 'ok', ajustes: 'info', cancelada: 'neutro' }[t.status] ?? 'neutro'),
      t.cliente_slug ? h('span', { class: 'sub' }, nomeCliente(t.cliente_slug)) : null,
      t.funcionario ? h('span', { class: 'sub' }, `· feito por ${d.funcionario_nome ?? ''}`.replace(/ $/, '')) : null),
    t.descricao ? detalhesPedido(t.descricao) : null,
    situacaoPerguntas(d.questionario),
    h('div', { class: 'linha-botoes' },
      h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => preencherPendencias(t, atualizar, fechar) }, '✍️ Preencher pendências'),
      h('button', { class: 'btn btn-pequeno', onclick: () => perguntarCliente(t, atualizar, fechar) }, '❓ Perguntar ao cliente'),
      h('button', { class: 'btn btn-pequeno', onclick: () => continuarComSetor(ctx, t, atualizar, fechar, d) }, '➜ Continuar com outro setor'),
      t.origem !== 'arquivo' && !['concluida', 'cancelada'].includes(t.status) ? anexar(t, async () => { fechar(); await atualizar(); await verTarefa(ctx, t.id, atualizar); }) : null),
    t.comentario ? h('p', { class: 'aviso-faixa' }, `Ajustes pedidos: ${t.comentario}`) : null,
    d.anexos?.length ? anexosDoPedido(d.anexos) : null,
    d.imagens?.length ? galeria(d.imagens) : null,
    d.conteudo ? textoFormatado(d.conteudo.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\s*/, '')) : null,
    ctx.admin && t.status === 'aguardando_aprovacao' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn btn-perigo', onclick: () => reprovar(t, atualizar, fechar) }, 'Reprovar'),
      h('button', { class: 'btn', onclick: () => pedirAjustes(t, atualizar, fechar) }, 'Pedir ajustes'),
      h('button', { class: 'btn btn-primario', onclick: async () => { fechar(); await decidir(t, 'aprovar', null, atualizar); } }, 'Aprovar')) : null,
    ['fila', 'trabalhando', 'ajustes'].includes(t.status) && t.origem !== 'arquivo' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn', onclick: async () => { try { await api.post(`/agencia/sala/tarefas/${t.id}/cancelar`); fechar(); toast('Pedido cancelado.'); await atualizar(); } catch (e) { toast(e.message, 'erro'); } } }, 'Cancelar pedido')) : null,
    d.atividades.length ? h('details', {}, h('summary', {}, 'Histórico'), h('ul', { class: 'lista-simples' }, d.atividades.map((a) => h('li', {}, `${fmt.dataHora(a.criado_em)} — ${a.mensagem}`)))) : null), { largura: 1180, classe: 'modal-grande' });
}

async function novoPedido(ctx, dados, atualizar) {
  let clientes = [];
  try { clientes = (await api.get('/agencia/clientes')).clientes.filter((c) => c.ativo); } catch { /* sem lista */ }
  modal('Novo pedido', (fechar) => { const form = formulario([
    { nome: 'funcionario', rotulo: 'Para quem', tipo: 'select', meia: true, opcoes: Object.fromEntries(dados.funcionarios.map((f) => [f.chave, `${f.nome} — ${f.cargo}`])), valor: 'gerente' },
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
  }, { cancelar: fechar, botao: 'Enviar pedido' }); avisoIdentidade(form); return form; });
}
