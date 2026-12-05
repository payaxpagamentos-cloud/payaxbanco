import { api } from './api.js';
import { h, fmt, cartao, selo, modal, formulario, toast } from './ui.js';
import { verTarefa } from './sala.js';
import { avisoIdentidade } from './identidade.js';

/**
 * Menus "Criação" e "Campanhas": o catálogo de serviços da agência. Cada serviço abre um pedido já com as perguntas certas
 * e manda para o funcionário certo da Sala de Operação (o pedido entra na fila e a equipe começa na hora).
 * O título do pedido começa com o nome do serviço ("Flyer — ..."): é assim que a tela acha os pedidos de cada serviço.
 */

const FOTOS = 'image/*,video/*,application/pdf,audio/*';

export const AREAS = {
  criacao: {
    titulo: 'Criação',
    sub: 'Artes e vídeos: flyer, banners, vídeo, CTA e roteiros. Escolha o serviço, conte o que precisa e envie as fotos ou o logo.',
    servicos: [
      {
        chave: 'flyer', icone: '🖼️', nome: 'Flyer', quem: 'criativos',
        resumo: 'Flyer para imprimir ou para mandar no WhatsApp e nas redes.',
        entrega: 'Texto do flyer e a arte pronta para aprovar.',
        campos: [
          { nome: 'formato', rotulo: 'Formato', tipo: 'select', meia: true, opcoes: { 'A5 impresso (14,8 x 21 cm)': 'A5 impresso', 'A4 impresso (21 x 29,7 cm)': 'A4 impresso', 'Digital 1080 x 1350 (feed e WhatsApp)': 'Digital (feed/WhatsApp)', 'Digital 1080 x 1920 (stories)': 'Digital (stories)' } },
          { nome: 'quantidade', rotulo: 'Quantas opções', tipo: 'select', meia: true, opcoes: { 1: '1 opção', 2: '2 opções', 3: '3 opções' }, valor: '2' },
          { nome: 'texto', rotulo: 'O que o flyer precisa dizer', tipo: 'textarea', linhas: 3, placeholder: 'Oferta, chamada principal, serviços…' },
          { nome: 'contato', rotulo: 'Informações obrigatórias', placeholder: 'Telefone, endereço, @, validade da oferta' },
        ],
      },
      {
        chave: 'banner', icone: '🪧', nome: 'Banner impresso', quem: 'criativos',
        resumo: 'Banner, faixa ou lona para loja, evento ou fachada.',
        entrega: 'Arte na medida pedida, pronta para a gráfica depois da aprovação.',
        campos: [
          { nome: 'medida', rotulo: 'Medida', meia: true, placeholder: 'Ex.: 0,80 x 1,20 m' },
          { nome: 'local', rotulo: 'Onde vai ficar', meia: true, placeholder: 'Ex.: fachada, balcão, evento' },
          { nome: 'texto', rotulo: 'O que o banner precisa dizer', tipo: 'textarea', linhas: 3, placeholder: 'Pouco texto: quem vê de longe lê só a chamada' },
          { nome: 'contato', rotulo: 'Informações obrigatórias', placeholder: 'Telefone, @, endereço' },
        ],
      },
      {
        chave: 'banner-digital', icone: '📱', nome: 'Banner digital', quem: 'criativos',
        resumo: 'Banners para anúncio, site, capa de rede social e stories.',
        entrega: 'Arte em cada tamanho escolhido, com o texto e o botão de ação.',
        campos: [
          { nome: 'onde', rotulo: 'Onde vai usar', tipo: 'select', opcoes: {
            'Anúncio Instagram/Facebook: 1080 x 1350 e 1080 x 1920': 'Anúncio Instagram/Facebook (feed + stories)',
            'Google e sites: 1200 x 628, 300 x 250 e 728 x 90': 'Google e sites',
            'Capa do Facebook 1640 x 624 e destaque do Instagram': 'Capa de rede social',
            'Site / loja virtual: 1920 x 600 (computador) e 1080 x 1080 (celular)': 'Site / loja virtual',
          } },
          { nome: 'texto', rotulo: 'Chamada e oferta', tipo: 'textarea', linhas: 2, placeholder: 'Ex.: Frete grátis neste fim de semana' },
          { nome: 'link', rotulo: 'Para onde o banner leva (link)', placeholder: 'https://…' },
        ],
      },
      {
        chave: 'video', icone: '🎬', nome: 'Criação e edição de vídeo', quem: 'criativos',
        resumo: 'Vídeo do zero (roteiro e cenas) ou edição do seu vídeo: cortes, legendas e textos na tela.',
        entrega: 'Roteiro e plano de cenas; se você mandar o vídeo, ele volta editado e legendado.',
        campos: [
          { nome: 'servico', rotulo: 'O que precisa', tipo: 'select', opcoes: { 'Editar o vídeo que estou enviando (cortes, legendas, textos na tela)': 'Editar o meu vídeo', 'Criar do zero: roteiro, cenas e lista do que gravar': 'Criar do zero' } },
          { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', meia: true, opcoes: { 'Reels / TikTok (9:16)': 'Reels / TikTok', 'Anúncio (9:16 e 4:5)': 'Anúncio', 'Institucional / YouTube (16:9)': 'Institucional / YouTube' } },
          { nome: 'duracao', rotulo: 'Duração', tipo: 'select', meia: true, opcoes: { 'até 15 s': 'até 15 s', '15 a 30 s': '15 a 30 s', '30 a 60 s': '30 a 60 s', 'mais de 1 min': 'mais de 1 min' }, valor: '15 a 30 s' },
          { nome: 'texto', rotulo: 'Mensagem principal do vídeo', tipo: 'textarea', linhas: 2, placeholder: 'O que a pessoa precisa entender ou fazer depois de ver' },
        ],
        dicaAnexo: 'Envie o vídeo gravado (até 500 MB), fotos e o logo.',
      },
      {
        chave: 'cta-roteiro', icone: '✍️', nome: 'CTA e roteiros de vídeo', quem: 'criativos',
        resumo: 'Ganchos, chamadas para ação (CTA) e roteiros prontos para gravar.',
        entrega: 'Roteiros com tempo, cena e fala, mais ganchos e CTAs alternativos.',
        campos: [
          { nome: 'produto', rotulo: 'Produto, serviço ou oferta', placeholder: 'Ex.: chip com 10 GB' },
          { nome: 'objetivo', rotulo: 'Objetivo', tipo: 'select', meia: true, opcoes: { 'Vender': 'Vender', 'Chamar no WhatsApp': 'Chamar no WhatsApp', 'Ganhar seguidores': 'Ganhar seguidores', 'Levar para o site/link': 'Levar para o site/link' } },
          { nome: 'quantidade', rotulo: 'Quantos roteiros', tipo: 'select', meia: true, opcoes: { 1: '1', 3: '3', 5: '5' }, valor: '3' },
        ],
      },
    ],
  },
  campanhas: {
    titulo: 'Campanhas',
    sub: 'Planejamento, tráfego pago, redes sociais com relatório e pesquisa de mercado. Nada vai ao ar e nenhuma verba é gasta sem a aprovação da administração.',
    servicos: [
      {
        chave: 'marketing', icone: '📣', nome: 'Campanha de marketing', quem: 'gerente',
        resumo: 'Plano completo: objetivo, mensagem, canais, peças e calendário. O Gil divide o trabalho entre os setores.',
        entrega: 'Plano da campanha e os pedidos para cada setor, prontos para aprovar.',
        campos: [
          { nome: 'objetivo', rotulo: 'Objetivo', tipo: 'select', meia: true, opcoes: { 'Vender mais': 'Vender mais', 'Lançar produto/serviço': 'Lançar produto/serviço', 'Data comemorativa / promoção': 'Data comemorativa / promoção', 'Ser mais conhecido na região': 'Ser mais conhecido na região', 'Gerar contatos (WhatsApp/formulário)': 'Gerar contatos' } },
          { nome: 'periodo', rotulo: 'Período', meia: true, placeholder: 'Ex.: 10/12 a 24/12' },
          { nome: 'produto', rotulo: 'Produto, serviço ou oferta', tipo: 'textarea', linhas: 2 },
          { nome: 'verba', rotulo: 'Verba prevista (se tiver)', meia: true, placeholder: 'Ex.: R$ 1.000 no total' },
          { nome: 'canais', rotulo: 'Canais', meia: true, placeholder: 'Instagram, WhatsApp, Google, loja…' },
        ],
      },
      {
        chave: 'trafego', icone: '🎯', nome: 'Campanha de tráfego pago', quem: 'trafego-pago',
        resumo: 'Anúncios no Instagram/Facebook, Google ou TikTok: público, verba e anúncios.',
        entrega: 'Proposta da campanha (público, verba por dia, anúncios). Só vai ao ar com aprovação.',
        campos: [
          { nome: 'plataforma', rotulo: 'Onde anunciar', tipo: 'select', meia: true, opcoes: { 'Instagram e Facebook': 'Instagram e Facebook', 'Google (pesquisa)': 'Google (pesquisa)', 'TikTok': 'TikTok', 'A equipe recomenda': 'A equipe recomenda' } },
          { nome: 'objetivo', rotulo: 'Objetivo', tipo: 'select', meia: true, opcoes: { 'Vendas no site/link': 'Vendas no site/link', 'Mensagens no WhatsApp': 'Mensagens no WhatsApp', 'Seguidores e alcance': 'Seguidores e alcance', 'Contatos (formulário)': 'Contatos (formulário)' } },
          { nome: 'verba', rotulo: 'Verba', meia: true, placeholder: 'Ex.: R$ 30 por dia, 15 dias' },
          { nome: 'regiao', rotulo: 'Região', meia: true, placeholder: 'Ex.: Rio de Janeiro + 10 km' },
          { nome: 'link', rotulo: 'Link de destino', placeholder: 'Site, WhatsApp ou página do produto' },
        ],
      },
      {
        chave: 'redes', icone: '📅', nome: 'Gestão de redes sociais', quem: 'social-media', outros: ['Relatório das redes'],
        resumo: 'Calendário e posts prontos (legenda, hashtags, horário), com relatório de resultado.',
        entrega: 'Calendário e posts para aprovar; o relatório sai no período escolhido.',
        campos: [
          { nome: 'redes', rotulo: 'Redes', meia: true, placeholder: 'Instagram, TikTok, Facebook…' },
          { nome: 'frequencia', rotulo: 'Posts por semana', tipo: 'select', meia: true, opcoes: { 3: '3', 5: '5', 7: '7 (todo dia)' }, valor: '3' },
          { nome: 'temas', rotulo: 'Assuntos e datas importantes', tipo: 'textarea', linhas: 2, placeholder: 'Ex.: promoção de Natal, bastidores, depoimentos' },
          { nome: 'relatorio', rotulo: 'Relatório', tipo: 'select', opcoes: { semanal: 'Relatório toda semana (Rui)', mensal: 'Relatório no fim do mês (Rui)', nao: 'Sem relatório agora' } },
        ],
      },
      {
        chave: 'pesquisa', icone: '🔎', nome: 'Pesquisa de mercado', quem: 'trafego-pago',
        resumo: 'Quem anuncia no mesmo nicho, o que está funcionando, palavras mais buscadas e oportunidades.',
        entrega: 'Relatório com concorrentes, anúncios que mais duram, palavras-chave e o que fazer.',
        campos: [
          { nome: 'nicho', rotulo: 'Nicho / segmento', placeholder: 'Ex.: chip de celular pré-pago' },
          { nome: 'concorrentes', rotulo: 'Concorrentes que você conhece', meia: true, placeholder: '@perfil, site…' },
          { nome: 'regiao', rotulo: 'Região', meia: true, placeholder: 'Ex.: Brasil, RJ, minha cidade' },
        ],
      },
    ],
  },
};

const nomeCliente = (slug) => (!slug ? '' : slug === 'interno' ? 'Interno' : `@${slug}`);
const NOMES_STATUS = { fila: ['Na fila', 'neutro'], trabalhando: ['Trabalhando', 'info'], aguardando_aprovacao: ['Esperando você', 'aviso'], ajustes: ['Em ajustes', 'info'], aprovada: ['Aprovado', 'ok'], concluida: ['Entregue', 'ok'], cancelada: ['Cancelado', 'neutro'] };

export async function telaServicos(ctx, chaveArea) {
  const area = AREAS[chaveArea];
  const raiz = h('div', { class: 'pilha servicos' });
  let dados = await api.get('/agencia/sala');
  const funcionario = (k) => dados.funcionarios.find((f) => f.chave === k);
  const doServico = (t) => area.servicos.find((s) => [s.nome, ...(s.outros ?? [])].some((n) => t.titulo.startsWith(`${n} — `)));

  const atualizar = async () => { try { dados = await api.get('/agencia/sala'); desenhar(); } catch { /* tenta depois */ } };

  const desenhar = () => {
    const meus = dados.tarefas.filter((t) => doServico(t) && t.status !== 'cancelada').sort((a, b) => b.id - a.id).slice(0, 20);
    raiz.replaceChildren(
      h('div', { class: 'cabecalho-tela' }, h('div', {}, h('h1', {}, area.titulo), h('p', { class: 'sub' }, area.sub))),
      h('div', { class: 'grade-servicos' }, area.servicos.map((s) => {
        const f = funcionario(s.quem);
        return h('article', { class: 'servico', style: `--cor:${f?.cor ?? '#8592A6'}` },
          h('div', { class: 'servico-topo' }, h('span', { class: 'servico-icone', 'aria-hidden': 'true' }, s.icone), h('strong', {}, s.nome)),
          h('p', {}, s.resumo),
          h('small', { class: 'sub' }, `Você recebe: ${s.entrega}`),
          h('div', { class: 'servico-rodape' },
            h('span', { class: 'servico-quem' }, f ? `${f.nome} · ${f.cargo}` : ''),
            h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => pedirServico(ctx, s, f, atualizar) }, 'Pedir')));
      })),
      cartao(`Pedidos de ${area.titulo.toLowerCase()} (${meus.length})`, meus.length
        ? h('ul', { class: 'lista-pedidos' }, meus.map((t) => {
          const [rotulo, tipo] = NOMES_STATUS[t.status] ?? [t.status, 'neutro'];
          const f = funcionario(t.funcionario);
          return h('li', {}, h('button', { class: 'link-botao', onclick: () => verTarefa(ctx, t.id, atualizar) }, `${doServico(t).icone} ${t.titulo}`),
            h('small', { class: 'sub' }, [nomeCliente(t.cliente_slug), f?.nome, t.prazo ? `prazo ${fmt.data(t.prazo)}` : null, t.status === 'trabalhando' && t.progresso ? `${t.progresso}%` : null].filter(Boolean).join(' · ')),
            selo(rotulo, tipo));
        }))
        : h('p', { class: 'vazio' }, 'Nenhum pedido ainda. Escolha um serviço acima e toque em Pedir.'),
        h('small', { class: 'sub' }, 'Quando a equipe termina, a entrega aparece aqui e na Sala de Operação como "Esperando você", para aprovar.')));
  };

  desenhar();
  const relogio = setInterval(() => { if (!raiz.isConnected) clearInterval(relogio); else if (!document.querySelector('.modal-fundo')) atualizar(); }, 10000);
  return raiz;
}

/** Monta o texto que vai para a equipe: serviço, respostas do formulário e os detalhes livres. */
export function montarDescricao(servico, d) {
  const linhas = [`Serviço: ${servico.nome}`];
  for (const c of servico.campos) {
    const valor = String(d[c.nome] ?? '').trim();
    if (valor && c.nome !== 'relatorio') linhas.push(`${c.rotulo}: ${valor}`);
  }
  if (String(d.detalhes ?? '').trim()) linhas.push(`Detalhes: ${d.detalhes.trim()}`);
  linhas.push(`O que entregar: ${servico.entrega}`);
  return linhas.join('\n');
}

const comAviso = (form) => { avisoIdentidade(form); return form; };

async function pedirServico(ctx, servico, f, atualizar) {
  let clientes = [];
  try { clientes = (await api.get('/agencia/clientes')).clientes.filter((c) => c.ativo); } catch { /* sem lista */ }
  modal(`${servico.icone} ${servico.nome}`, (fechar) => h('div', { class: 'pilha' },
    h('p', { class: 'sub' }, `Vai para ${f ? `${f.nome} (${f.cargo})` : 'a equipe'}. Você recebe: ${servico.entrega}`),
    comAviso(formulario([
      { nome: 'cliente_slug', rotulo: 'Cliente', tipo: 'select', meia: true, opcoes: { interno: 'Interno (Konquiste)', ...Object.fromEntries(clientes.map((c) => [c.slug, c.nome])) }, valor: 'interno' },
      { nome: 'tema', rotulo: 'Nome do pedido', meia: true, obrigatorio: true, placeholder: 'Ex.: Promoção de Natal' },
      ...servico.campos,
      { nome: 'detalhes', rotulo: 'Mais detalhes (opcional)', tipo: 'textarea', linhas: 2, placeholder: 'Cores, referências, o que evitar' },
      { nome: 'anexos', rotulo: 'Anexos (opcional)', tipo: 'arquivo', aceitar: FOTOS, ajuda: servico.dicaAnexo ?? 'Fotos do produto, logo, referências ou PDF.' },
      { nome: 'prazo', rotulo: 'Prazo (opcional)', tipo: 'date', meia: true },
      { nome: 'prioridade', rotulo: 'Prioridade', tipo: 'select', meia: true, opcoes: { normal: 'Normal', alta: 'Urgente' } },
    ], async (d) => {
      const tema = String(d.tema ?? '').trim();
      if (!tema) throw new Error('Dê um nome ao pedido (ex.: Promoção de Natal).');
      const grandes = d.anexos.filter((a) => a.size > 500 * 1024 * 1024);
      if (grandes.length) throw new Error(`Arquivo maior que 500 MB: ${grandes.map((a) => a.name).join(', ')}.`);
      const titulo = `${servico.nome} — ${tema}`.slice(0, 200);
      const r = await api.post('/agencia/sala/tarefas', {
        funcionario: servico.quem, cliente_slug: d.cliente_slug, titulo, descricao: montarDescricao(servico, d).slice(0, 4000), prazo: d.prazo || undefined, prioridade: d.prioridade,
      });
      // Os anexos sobem um por um, já com o pedido criado (a equipe acha os arquivos pelos detalhes do pedido).
      const falhas = [];
      for (const [n, arq] of d.anexos.entries()) {
        toast(`Enviando anexo ${n + 1} de ${d.anexos.length}: ${arq.name}…`);
        try { await api.enviarArquivo(`/agencia/sala/tarefas/${r.tarefa.id}/anexos`, arq, { 'Content-Type': 'application/octet-stream', 'X-Nome-Arquivo': encodeURIComponent(arq.name) }); } catch (e) { falhas.push(`${arq.name} (${e.message})`); }
      }
      if (servico.chave === 'redes' && d.relatorio !== 'nao') {
        await api.post('/agencia/sala/tarefas', {
          funcionario: 'relatorios', cliente_slug: d.cliente_slug, titulo: `Relatório das redes — ${tema}`.slice(0, 200),
          descricao: `Serviço: Relatório das redes\nFrequência: ${d.relatorio === 'semanal' ? 'toda semana' : 'no fim do mês'}\nRedes: ${d.redes || 'as da base da marca'}\nAcompanha o pedido "${titulo}" (Sol). Mostre o que mudou e a próxima ação.`,
        }).catch(() => falhas.push('pedido do relatório para o Rui'));
      }
      fechar();
      if (falhas.length) toast(`Pedido enviado, mas falhou: ${falhas.join('; ')}. Abra o pedido e tente de novo.`, 'erro');
      else toast(r.robos_chamados ? 'Pedido enviado: a equipe já começou.' : 'Pedido enviado para a fila.');
      await atualizar();
    }, { cancelar: fechar, botao: 'Enviar pedido' }))), { largura: 640 });
}
