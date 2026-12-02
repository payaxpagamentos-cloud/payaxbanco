import { api } from './api.js';
import { h, fmt, cartao, selo, modal, formulario, toast } from './ui.js';

/** Sala de Operação: os funcionários-robôs trabalhando, o que espera a dona e o mural do dia. Atualiza sozinha. */

const ESTADOS = { trabalhando: ['Trabalhando', 'ok'], esperando: ['Esperando você', 'aviso'], com_fila: ['Com tarefas', 'info'], livre: ['Livre', 'neutro'] };
const COLUNAS = [['fila', 'Fila'], ['trabalhando', 'Trabalhando'], ['ajustes', 'Em ajustes'], ['feito', 'Aprovado / feito (7 dias)']];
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

export async function telaSala(ctx) {
  const raiz = h('div', { class: 'pilha sala' });
  let dados = await api.get('/agencia/sala');
  const funcionario = (chave) => dados.funcionarios.find((f) => f.chave === chave);

  const desenhar = () => {
    const esperando = dados.tarefas.filter((t) => t.status === 'aguardando_aprovacao');
    raiz.replaceChildren(...[
      h('div', { class: 'cabecalho-tela' },
        h('div', {}, h('h1', {}, 'Sala de Operação'), h('p', { class: 'sub' }, h('span', { class: 'ao-vivo' }, 'ao vivo'), ' Os funcionários-robôs da agência e o que cada um está fazendo.')),
        h('button', { class: 'btn btn-primario', onclick: () => novoPedido(ctx, dados, atualizar) }, 'Novo pedido')),
      !dados.entregas_lidas ? h('p', { class: 'aviso-faixa' }, 'A pasta de entregas não foi encontrada neste servidor (AGENCIA_ENTREGAS_DIR): a sala mostra só os pedidos e o andamento enviado pelos robôs.') : null,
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
        h('div', {}, h('strong', {}, f.nome), h('small', { class: 'sub' }, f.cargo), selo(rotulo, tipo))),
      h('div', { class: 'mesa-agora' },
        t ? [h('span', {}, t.titulo), h('div', { class: 'barra-saldo' }, h('i', { style: `width:${t.progresso}%;background:${f.cor}` }))]
          : h('span', { class: 'sub' }, f.mensagem || f.descricao)),
      h('div', { class: 'mesa-numeros' },
        h('span', { title: 'Na fila' }, h('b', {}, f.fila), ' fila'),
        h('span', { title: 'Esperando sua aprovação' }, h('b', {}, f.aguardando), ' p/ aprovar'),
        h('span', { title: 'Ajustes pedidos' }, h('b', {}, f.ajustes), ' ajustes'),
        h('span', { title: 'Aprovadas ou feitas nos últimos 7 dias' }, h('b', {}, f.feitas_7d), ' feitas')),
      h('small', { class: 'sub' }, `Último sinal: ${ha(f.ultimo_sinal, dados.agora)}`));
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
        h('small', { class: 'sub' }, [t.tipo, t.data_entrega ? fmt.data(t.data_entrega) : null].filter(Boolean).join(' · ')),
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

async function verTarefa(ctx, id, atualizar) {
  let d;
  try { d = await api.get(`/agencia/sala/tarefas/${id}`); } catch (e) { return toast(e.message, 'erro'); }
  const t = d.tarefa;
  const NOMES = { fila: 'Na fila', trabalhando: 'Trabalhando', aguardando_aprovacao: 'Aguardando aprovação', ajustes: 'Em ajustes', aprovada: 'Aprovada', concluida: 'Concluída', cancelada: 'Cancelada' };
  modal(t.titulo, (fechar) => h('div', { class: 'pilha' },
    h('div', { class: 'linha-botoes' }, selo(NOMES[t.status], { aguardando_aprovacao: 'aviso', aprovada: 'ok', concluida: 'ok', ajustes: 'info', cancelada: 'neutro' }[t.status] ?? 'neutro'),
      t.cliente_slug ? h('span', { class: 'sub' }, nomeCliente(t.cliente_slug)) : null, t.arquivo ? h('code', { class: 'detalhe' }, `entregas/${t.arquivo}`) : null),
    t.descricao ? h('p', {}, t.descricao) : null,
    t.comentario ? h('p', { class: 'aviso-faixa' }, `Ajustes pedidos: ${t.comentario}`) : null,
    d.conteudo ? h('pre', { class: 'conteudo-entrega' }, d.conteudo.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\s*/, '')) : null,
    ctx.admin && t.status === 'aguardando_aprovacao' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn', onclick: () => pedirAjustes(t, atualizar, fechar) }, 'Pedir ajustes'),
      h('button', { class: 'btn btn-primario', onclick: async () => { fechar(); await decidir(t, 'aprovar', null, atualizar); } }, 'Aprovar')) : null,
    ['fila', 'trabalhando', 'ajustes'].includes(t.status) && t.origem !== 'arquivo' ? h('div', { class: 'form-acoes' },
      h('button', { class: 'btn', onclick: async () => { try { await api.post(`/agencia/sala/tarefas/${t.id}/cancelar`); fechar(); toast('Pedido cancelado.'); await atualizar(); } catch (e) { toast(e.message, 'erro'); } } }, 'Cancelar pedido')) : null,
    d.atividades.length ? h('details', {}, h('summary', {}, 'Histórico'), h('ul', { class: 'lista-simples' }, d.atividades.map((a) => h('li', {}, `${fmt.dataHora(a.criado_em)} — ${a.mensagem}`)))) : null), { largura: 820 });
}

async function novoPedido(ctx, dados, atualizar) {
  let clientes = [];
  try { clientes = (await api.get('/agencia/clientes')).clientes.filter((c) => c.ativo); } catch { /* sem lista */ }
  modal('Novo pedido', (fechar) => formulario([
    { nome: 'funcionario', rotulo: 'Para quem', tipo: 'select', meia: true, opcoes: Object.fromEntries(dados.funcionarios.map((f) => [f.chave, `${f.nome} — ${f.cargo}`])), valor: 'gerente' },
    { nome: 'cliente_slug', rotulo: 'Cliente', tipo: 'select', meia: true, opcoes: { interno: 'Interno (Konquiste)', ...Object.fromEntries(clientes.map((c) => [c.slug, c.nome])) }, valor: 'interno' },
    { nome: 'titulo', rotulo: 'Pedido', obrigatorio: true, placeholder: 'Ex.: Relatório da semana passada' },
    { nome: 'descricao', rotulo: 'Detalhes (opcional)', tipo: 'textarea', linhas: 2, placeholder: 'O que precisa, referências, o que evitar' },
    { nome: 'prioridade', rotulo: 'Prioridade', tipo: 'select', meia: true, opcoes: { normal: 'Normal', alta: 'Urgente' } },
    { nome: 'prazo', rotulo: 'Prazo (opcional)', tipo: 'date', meia: true },
  ], async (d) => {
    await api.post('/agencia/sala/tarefas', d);
    fechar();
    toast('Pedido na fila. O funcionário pega no próximo /expediente.');
    await atualizar();
  }, { cancelar: fechar, botao: 'Enviar pedido' }));
}
