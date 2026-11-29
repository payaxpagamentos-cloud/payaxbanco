import { api } from './api.js';
import { h, fmt, kpi, cartao, tabela, selo, seloStatus, modal, formulario, toast, copiar, diasAtras, PLATAFORMAS, ALERTAS, STATUS_CAMPANHA } from './ui.js';
import { graficoDiario, barraSaldo } from './grafico.js';

/**
 * Telas do portal do cliente. ctx = { cid, rota (prefixo do hash), agencia (é da agência?), admin (é a admin?), recarregar }.
 * As mesmas telas servem para a agência ver o cliente, com os botões a mais.
 */

const periodoSalvo = { de: diasAtras(29), ate: diasAtras(0) };

function seletorPeriodo(aoMudar) {
  const de = h('input', { type: 'date', value: periodoSalvo.de, 'aria-label': 'De' });
  const ate = h('input', { type: 'date', value: periodoSalvo.ate, 'aria-label': 'Até' });
  const atalho = (dias, t) => h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { de.value = diasAtras(dias - 1); ate.value = diasAtras(0); aplicar(); } }, t);
  const aplicar = () => { if (de.value && ate.value) { periodoSalvo.de = de.value; periodoSalvo.ate = ate.value; aoMudar(); } };
  de.addEventListener('change', aplicar);
  ate.addEventListener('change', aplicar);
  return h('div', { class: 'periodo' }, atalho(7, '7 dias'), atalho(30, '30 dias'), atalho(90, '90 dias'), de, h('span', {}, 'até'), ate);
}
const qs = () => `de=${periodoSalvo.de}&ate=${periodoSalvo.ate}`;

function alertaSaldo(c) {
  if (!c.saldo.alerta) return null;
  const tipo = c.saldo.alerta === 'acabando' ? 'aviso' : 'erro';
  return selo(c.saldo.alerta === 'acabando' && c.saldo.dias_restantes !== null ? `Saldo para ~${String(c.saldo.dias_restantes).replace('.', ',')} dia(s)` : ALERTAS[c.saldo.alerta], tipo);
}

const diasRestantes = (c) => (c.status === 'encerrada' ? '—' : c.saldo.dias_restantes === null ? 'sem ritmo' : `${String(c.saldo.dias_restantes).replace('.', ',')} dias`);

// ---------------- Painel ----------------
export async function telaPainel(ctx) {
  const alvo = h('div', { class: 'pilha' });
  const corpo = h('div', { class: 'pilha' });
  const carregar = async () => {
    corpo.replaceChildren(h('p', { class: 'carregando' }, 'Carregando…'));
    const d = await api.get(`/clientes/${ctx.cid}/painel?${qs()}`);
    const i = d.indicadores, a = d.anterior;
    corpo.replaceChildren(
      d.alertas.length ? h('div', { class: 'aviso-faixa' }, h('strong', {}, 'Atenção ao saldo: '),
        d.alertas.map((x) => `${x.campanha} (${ALERTAS[x.tipo]}${x.dias_restantes !== null && x.tipo === 'acabando' ? `, ~${String(x.dias_restantes).replace('.', ',')} dia(s)` : ''})`).join(' · '),
        h('a', { href: `${ctx.rota}recargas`, class: 'link-forte' }, ' Fazer recarga →')) : null,
      h('div', { class: 'grade-saldos' },
        h('div', { class: 'saldo-card destaque' }, h('span', {}, 'Saldo disponível na carteira'), h('strong', {}, fmt.reais(d.saldos.carteira_centavos)),
          h('small', {}, d.saldos.recargas_pendentes ? `${d.saldos.recargas_pendentes} recarga(s) aguardando confirmação: ${fmt.reais(d.saldos.recargas_pendentes_centavos)}` : 'Use para abastecer as campanhas'),
          h('div', { class: 'linha-botoes' }, h('a', { class: 'btn btn-primario btn-pequeno', href: `${ctx.rota}recargas` }, 'Recarregar'), h('a', { class: 'btn btn-pequeno', href: `${ctx.rota}saldos` }, 'Distribuir saldo'))),
        h('div', { class: 'saldo-card' }, h('span', {}, 'Saldo nas campanhas'), h('strong', {}, fmt.reais(d.saldos.campanhas_centavos)), h('small', {}, `${d.campanhas.filter((c) => c.status === 'ativa').length} campanha(s) ativa(s)`)),
        h('div', { class: 'saldo-card' }, h('span', {}, 'Investido no período'), h('strong', {}, fmt.reais(i.gasto_centavos)), h('small', {}, d.dados_ate ? `Dados até ${fmt.data(d.dados_ate)}` : 'Sem dados ainda'))),
      h('div', { class: 'grade-kpi' },
        kpi('Impressões', fmt.num(i.impressoes), i.impressoes, a.impressoes),
        kpi('Cliques', fmt.num(i.cliques), i.cliques, a.cliques),
        kpi('CTR', fmt.pct(i.ctr), i.ctr, a.ctr, { dica: 'Cliques ÷ impressões' }),
        kpi('CPC', fmt.reais(i.cpc_centavos), i.cpc_centavos, a.cpc_centavos, { melhorSobe: false, dica: 'Custo por clique' }),
        kpi('Conversões', fmt.num(i.conversoes), i.conversoes, a.conversoes),
        kpi('CPA', fmt.reais(i.cpa_centavos), i.cpa_centavos, a.cpa_centavos, { melhorSobe: false, dica: 'Custo por conversão' }),
        kpi('Receita', fmt.reais(i.receita_centavos), i.receita_centavos, a.receita_centavos, { dica: 'Receita ou comissão informada' }),
        kpi('ROAS', fmt.vezes(i.roas), i.roas, a.roas, { dica: 'Receita ÷ investimento' })),
      cartao('Investimento e receita por dia', graficoDiario(d.serie)),
      cartao('Campanhas', tabelaCampanhas(ctx, d.campanhas)),
      d.por_plataforma.length > 1 ? cartao('Por plataforma', tabela([
        { titulo: 'Plataforma', valor: (l) => PLATAFORMAS[l.plataforma] },
        { titulo: 'Investido', valor: (l) => fmt.reais(l.gasto_centavos), classe: 'num' },
        { titulo: 'Cliques', valor: (l) => fmt.num(l.cliques), classe: 'num' },
        { titulo: 'CTR', valor: (l) => fmt.pct(l.ctr), classe: 'num' },
        { titulo: 'Conversões', valor: (l) => fmt.num(l.conversoes), classe: 'num' },
        { titulo: 'ROAS', valor: (l) => fmt.vezes(l.roas), classe: 'num' },
      ], d.por_plataforma)) : null,
    );
  };
  alvo.append(h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Painel'), h('div', { class: 'linha-botoes' }, seletorPeriodo(() => carregar().catch(mostrarErro)),
    h('button', { class: 'btn btn-pequeno', onclick: () => api.baixar(`/clientes/${ctx.cid}/metricas.csv?${qs()}`, `metricas-${periodoSalvo.de}-a-${periodoSalvo.ate}.csv`).catch((e) => toast(e.message, 'erro')) }, 'Baixar CSV'))), corpo);
  const mostrarErro = (e) => corpo.replaceChildren(h('div', { class: 'cartao erro-tela' }, e.message));
  await carregar();
  return alvo;
}

function tabelaCampanhas(ctx, campanhas) {
  return tabela([
    { titulo: 'Campanha', valor: (c) => h('div', {}, h('strong', {}, c.nome), h('small', { class: 'sub' }, PLATAFORMAS[c.plataforma])) },
    { titulo: 'Status', valor: (c) => seloStatus(c.status) },
    { titulo: 'Investido', valor: (c) => fmt.reais(c.periodo.gasto_centavos), classe: 'num' },
    { titulo: 'Cliques', valor: (c) => fmt.num(c.periodo.cliques), classe: 'num' },
    { titulo: 'CTR', valor: (c) => fmt.pct(c.periodo.ctr), classe: 'num' },
    { titulo: 'Conv.', valor: (c) => fmt.num(c.periodo.conversoes), classe: 'num' },
    { titulo: 'ROAS', valor: (c) => fmt.vezes(c.periodo.roas), classe: 'num' },
    { titulo: 'Saldo', valor: (c) => h('div', { class: 'celula-saldo' }, h('strong', {}, fmt.reais(c.saldo.saldo_centavos)), barraSaldo(c.saldo.alocado_centavos, c.saldo.gasto_total_centavos), alertaSaldo(c)), classe: 'num' },
    { titulo: 'Dura', valor: (c) => diasRestantes(c), classe: 'num' },
  ], campanhas, { vazio: 'Nenhuma campanha cadastrada ainda.', aoClicar: (c) => { location.hash = `${ctx.rota}campanhas/${c.id}`; } });
}

// ---------------- Campanhas ----------------
export async function telaCampanhas(ctx) {
  const { campanhas } = await api.get(`/clientes/${ctx.cid}/campanhas?${qs()}`);
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Campanhas'),
      h('div', { class: 'linha-botoes' }, h('span', { class: 'sub' }, `Período: ${fmt.data(periodoSalvo.de)} a ${fmt.data(periodoSalvo.ate)}`),
        ctx.agencia ? h('button', { class: 'btn', onclick: () => importarMetricas(ctx) }, 'Importar métricas (CSV)') : null,
        ctx.agencia ? h('button', { class: 'btn btn-primario', onclick: () => editarCampanha(ctx) }, 'Nova campanha') : null)),
    cartao(null, tabelaCampanhas(ctx, campanhas)));
}

export async function telaCampanha(ctx, id) {
  const d = await api.get(`/clientes/${ctx.cid}/campanhas/${id}?${qs()}`);
  const c = d.campanha, t = d.total;
  return h('div', { class: 'pilha' },
    h('a', { href: `${ctx.rota}campanhas`, class: 'voltar' }, '← Campanhas'),
    h('div', { class: 'cabecalho-tela' }, h('div', {}, h('h1', {}, c.nome), h('p', { class: 'sub' }, `${PLATAFORMAS[c.plataforma]} · ${c.objetivo ?? 'sem objetivo definido'} · `, seloStatus(c.status))),
      h('div', { class: 'linha-botoes' },
        h('button', { class: 'btn btn-primario', onclick: () => pedirAlocacao(ctx, [c], c.id, 'alocar') }, ctx.admin ? 'Adicionar saldo' : 'Pedir mais saldo'),
        h('button', { class: 'btn', onclick: () => pedirAlocacao(ctx, [c], c.id, 'devolver') }, 'Devolver saldo'),
        ctx.agencia ? h('button', { class: 'btn', onclick: () => editarCampanha(ctx, c) }, 'Editar') : null,
        ctx.agencia ? h('button', { class: 'btn', onclick: () => lancarMetrica(ctx, c) }, 'Lançar métricas do dia') : null)),
    h('div', { class: 'grade-saldos' },
      h('div', { class: 'saldo-card destaque' }, h('span', {}, 'Saldo da campanha'), h('strong', {}, fmt.reais(c.saldo.saldo_centavos)), barraSaldo(c.saldo.alocado_centavos, c.saldo.gasto_total_centavos), alertaSaldo({ ...c, saldo: c.saldo })),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Total alocado / gasto'), h('strong', {}, `${fmt.reais(c.saldo.alocado_centavos)}`), h('small', {}, `Gasto até hoje: ${fmt.reais(c.saldo.gasto_total_centavos)}`)),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Ritmo de gasto'), h('strong', {}, `${fmt.reais(c.saldo.ritmo_diario_centavos)}/dia`), h('small', {}, `Saldo dura: ${diasRestantes(c)} · orçamento diário ${fmt.reais(c.orcamento_diario_centavos)}`))),
    h('div', { class: 'grade-kpi' },
      kpi('Investido', fmt.reais(t.gasto_centavos)), kpi('Impressões', fmt.num(t.impressoes)), kpi('Cliques', fmt.num(t.cliques)), kpi('CTR', fmt.pct(t.ctr)),
      kpi('CPC', fmt.reais(t.cpc_centavos)), kpi('Conversões', fmt.num(t.conversoes)), kpi('CPA', fmt.reais(t.cpa_centavos)), kpi('ROAS', fmt.vezes(t.roas))),
    cartao(`Dia a dia (${fmt.data(d.periodo.de)} a ${fmt.data(d.periodo.ate)})`, graficoDiario(d.dias.map((x) => ({ ...x }))), tabela([
      { titulo: 'Data', valor: (l) => fmt.data(l.data) },
      { titulo: 'Impressões', valor: (l) => fmt.num(l.impressoes), classe: 'num' },
      { titulo: 'Cliques', valor: (l) => fmt.num(l.cliques), classe: 'num' },
      { titulo: 'CTR', valor: (l) => fmt.pct(l.ctr), classe: 'num' },
      { titulo: 'Conv.', valor: (l) => fmt.num(l.conversoes), classe: 'num' },
      { titulo: 'Gasto', valor: (l) => fmt.reais(l.gasto_centavos), classe: 'num' },
      { titulo: 'Receita', valor: (l) => fmt.reais(l.receita_centavos), classe: 'num' },
    ], [...d.dias].reverse(), { vazio: 'Sem métricas no período.' })),
    cartao('Movimentos de saldo', tabela([
      { titulo: 'Quando', valor: (l) => fmt.dataHora(l.criado_em) },
      { titulo: 'Descrição', valor: (l) => l.descricao },
      { titulo: 'Valor', valor: (l) => h('span', { class: l.valor_centavos >= 0 ? 'positivo' : 'negativo' }, fmt.reais(l.valor_centavos)), classe: 'num' },
    ], d.movimentos, { vazio: 'Nenhum saldo alocado nesta campanha ainda.' })));
}

function editarCampanha(ctx, c = null) {
  modal(c ? 'Editar campanha' : 'Nova campanha', (fechar) => formulario([
    { nome: 'nome', rotulo: 'Nome', valor: c?.nome, obrigatorio: true },
    { nome: 'plataforma', rotulo: 'Plataforma', tipo: 'select', opcoes: PLATAFORMAS, valor: c?.plataforma ?? 'meta' },
    { nome: 'objetivo', rotulo: 'Objetivo', valor: c?.objetivo, placeholder: 'Ex.: cliques no link, vendas, seguidores' },
    { nome: 'status', rotulo: 'Status', tipo: 'select', opcoes: STATUS_CAMPANHA, valor: c?.status ?? 'rascunho', ajuda: 'Só muda o registro aqui. Ativar ou pausar na plataforma continua exigindo a aprovação da dona da agência.' },
    { nome: 'orcamento_diario', rotulo: 'Orçamento diário (R$)', valor: c ? fmt.campo(c.orcamento_diario_centavos) : '', inputmode: 'decimal' },
    { nome: 'inicio', rotulo: 'Início', tipo: 'date', valor: c?.inicio },
    { nome: 'fim', rotulo: 'Fim', tipo: 'date', valor: c?.fim },
    { nome: 'id_externo', rotulo: 'ID na plataforma', valor: c?.id_externo, ajuda: 'Usado para casar as métricas importadas (CSV ou integração).' },
  ], async (dados) => {
    if (!dados.orcamento_diario) dados.orcamento_diario = '0';
    if (c) await api.patch(`/clientes/${ctx.cid}/campanhas/${c.id}`, dados);
    else await api.post(`/clientes/${ctx.cid}/campanhas`, dados);
    fechar();
    toast('Campanha salva.');
    ctx.recarregar();
  }, { cancelar: fechar }));
}

function lancarMetrica(ctx, c) {
  modal(`Métricas do dia — ${c.nome}`, (fechar) => formulario([
    { nome: 'data', rotulo: 'Data', tipo: 'date', valor: diasAtras(1), obrigatorio: true },
    { nome: 'impressoes', rotulo: 'Impressões', inputmode: 'numeric', valor: '0' },
    { nome: 'alcance', rotulo: 'Alcance', inputmode: 'numeric', valor: '0' },
    { nome: 'cliques', rotulo: 'Cliques', inputmode: 'numeric', valor: '0' },
    { nome: 'conversoes', rotulo: 'Conversões', inputmode: 'numeric', valor: '0' },
    { nome: 'gasto', rotulo: 'Gasto (R$)', inputmode: 'decimal', valor: '0' },
    { nome: 'receita', rotulo: 'Receita / comissão (R$)', inputmode: 'decimal', valor: '0' },
  ], async (dados) => {
    await api.put(`/clientes/${ctx.cid}/campanhas/${c.id}/metricas`, dados);
    fechar();
    toast('Métricas gravadas (o dia foi substituído, se já existia).');
    ctx.recarregar();
  }, { cancelar: fechar, botao: 'Gravar' }));
}

function importarMetricas(ctx) {
  modal('Importar métricas', (fechar) => h('div', { class: 'pilha' },
    h('p', { class: 'sub' }, 'Cole o CSV exportado da plataforma ou do Supermetrics. Colunas: campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita. ',
      '"campanha" é o ID na plataforma, o nome da campanha ou #id. Dias já gravados são substituídos.'),
    formulario([
      { nome: 'csv', rotulo: 'CSV', tipo: 'textarea', linhas: 10, placeholder: 'campanha;data;impressoes;alcance;cliques;conversoes;gasto;receita\nMETA-1001;2026-11-28;5400;3800;120;6;45,90;62,00' },
      { nome: 'ignorar_erros', rotulo: 'Se houver linhas com problema', tipo: 'select', opcoes: { '': 'Não importar nada', 1: 'Importar as linhas boas' } },
    ], async (dados) => {
      const r = await api.post(`/clientes/${ctx.cid}/metricas/importar`, { csv: dados.csv, ignorar_erros: Boolean(dados.ignorar_erros) });
      fechar();
      toast(`${r.gravadas} linha(s) gravada(s).${r.erros.length ? ` ${r.erros.length} com problema.` : ''}`, r.erros.length ? 'aviso' : 'ok');
      ctx.recarregar();
    }, { cancelar: fechar, botao: 'Importar' })), { largura: 720 });
}

// ---------------- Recargas ----------------
export async function telaRecargas(ctx) {
  const [{ recargas, regras }, extrato] = await Promise.all([api.get(`/clientes/${ctx.cid}/recargas`), api.get(`/clientes/${ctx.cid}/extrato`)]);
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Recargas'), h('button', { class: 'btn btn-primario', onclick: () => novaRecarga(ctx, regras) }, 'Nova recarga')),
    h('div', { class: 'grade-saldos' },
      h('div', { class: 'saldo-card destaque' }, h('span', {}, 'Saldo disponível na carteira'), h('strong', {}, fmt.reais(extrato.saldo_centavos)), h('small', {}, 'Depois de confirmada, a recarga entra aqui; daí você distribui entre as campanhas.')),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Como funciona'), h('small', {}, `1. Escolha o valor (mínimo ${fmt.reais(regras.minima_centavos)}) e pague o PIX. 2. A agência confirma o recebimento. 3. O saldo aparece na carteira e você pede a distribuição para as campanhas.`))),
    cartao('Suas recargas', tabela([
      { titulo: '#', valor: (r) => r.id },
      { titulo: 'Pedida em', valor: (r) => fmt.dataHora(r.criado_em) },
      { titulo: 'Forma', valor: (r) => (r.forma === 'pix' ? 'PIX' : 'Transferência') },
      { titulo: 'Valor', valor: (r) => fmt.reais(r.valor_centavos), classe: 'num' },
      { titulo: 'Situação', valor: (r) => seloStatus(r.status) },
      { titulo: '', valor: (r) => (r.status !== 'pendente' ? (r.decidida_em ? h('small', { class: 'sub' }, fmt.dataHora(r.decidida_em)) : '') : h('div', { class: 'linha-botoes' },
        r.forma === 'pix' ? h('button', { class: 'btn btn-pequeno', onclick: () => mostrarPix(ctx, r.id) }, 'Ver PIX') : null,
        ctx.admin ? h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => confirmarRecarga(ctx, r) }, 'Confirmar recebimento') : null,
        h('button', { class: 'btn btn-pequeno', onclick: () => cancelarRecarga(ctx, r) }, 'Cancelar'))) },
    ], recargas, { vazio: 'Nenhuma recarga ainda.' })));
}

function novaRecarga(ctx, regras) {
  modal('Nova recarga', (fechar) => h('div', { class: 'pilha' },
    h('div', { class: 'linha-botoes' }, [20000, 50000, 100000, 200000].map((v) => h('button', { class: 'btn btn-pequeno', type: 'button', onclick: (e) => { e.target.closest('.modal').querySelector('[name=valor]').value = fmt.campo(v); } }, fmt.reais(v)))),
    formulario([
      { nome: 'valor', rotulo: 'Valor (R$)', inputmode: 'decimal', placeholder: fmt.campo(regras.minima_centavos), obrigatorio: true, ajuda: `Mínimo ${fmt.reais(regras.minima_centavos)}.` },
      { nome: 'forma', rotulo: 'Forma de pagamento', tipo: 'select', opcoes: regras.pix_configurado ? { pix: 'PIX (QR Code / copia e cola)', transferencia: 'Transferência bancária' } : { transferencia: 'Transferência bancária' } },
      { nome: 'observacao', rotulo: 'Observação (opcional)', placeholder: 'Ex.: verba da Black Friday' },
    ], async (dados) => {
      const { recarga } = await api.post(`/clientes/${ctx.cid}/recargas`, dados);
      fechar();
      ctx.recarregar();
      if (recarga.copia_e_cola) telaPix(recarga, regras);
      else toast('Recarga registrada. Faça a transferência e avise a agência.');
    }, { cancelar: fechar, botao: 'Gerar pagamento' })));
}

async function mostrarPix(ctx, id) {
  try {
    const [{ recarga }, { regras }] = await Promise.all([api.get(`/clientes/${ctx.cid}/recargas/${id}`), api.get(`/clientes/${ctx.cid}/recargas`)]);
    telaPix(recarga, regras);
  } catch (e) { toast(e.message, 'erro'); }
}

function telaPix(recarga, regras) {
  const qr = h('div', { class: 'qr' });
  if (recarga.qr_svg) {
    // SVG gerado pelo servidor (biblioteca qrcode) a partir do copia e cola: só formas, sem texto do usuário.
    const doc = new DOMParser().parseFromString(recarga.qr_svg, 'image/svg+xml');
    const svg = doc.documentElement;
    if (svg?.nodeName === 'svg') { svg.querySelectorAll('script, foreignObject').forEach((n) => n.remove()); qr.append(document.importNode(svg, true)); }
  }
  modal(`PIX de ${fmt.reais(recarga.valor_centavos)}`, h('div', { class: 'pilha centro' },
    qr,
    h('p', { class: 'sub' }, `Recebedor: ${regras.recebedor}`),
    h('textarea', { class: 'copia-cola', readonly: true, rows: 3, onfocus: (e) => e.target.select() }, recarga.copia_e_cola),
    h('button', { class: 'btn btn-primario', onclick: () => copiar(recarga.copia_e_cola) }, 'Copiar código PIX'),
    h('p', { class: 'sub' }, regras.instrucoes)), { largura: 420 });
}

function confirmarRecarga(ctx, r) {
  modal('Confirmar recebimento', (fechar) => h('div', { class: 'pilha' },
    h('p', {}, `Confirme só depois de ver ${fmt.reais(r.valor_centavos)} na conta da agência (${r.forma === 'pix' ? `PIX, identificador ${r.txid}` : 'transferência'}). O valor entra na carteira do cliente.`),
    h('div', { class: 'form-acoes' }, h('button', { class: 'btn', onclick: fechar }, 'Voltar'),
      h('button', { class: 'btn btn-primario', onclick: async () => {
        try { await api.post(`/clientes/${ctx.cid}/recargas/${r.id}/confirmar`); fechar(); toast('Recarga confirmada: saldo na carteira.'); ctx.recarregar(); } catch (e) { toast(e.message, 'erro'); }
      } }, 'Confirmo o recebimento'))));
}

function cancelarRecarga(ctx, r) {
  modal('Cancelar recarga', (fechar) => formulario([{ nome: 'motivo', rotulo: 'Motivo (opcional)' }], async (dados) => {
    await api.post(`/clientes/${ctx.cid}/recargas/${r.id}/cancelar`, dados);
    fechar();
    toast('Recarga cancelada.');
    ctx.recarregar();
  }, { cancelar: fechar, botao: 'Cancelar recarga' }));
}

// ---------------- Saldo das campanhas ----------------
export async function telaSaldos(ctx) {
  const [painel, { alocacoes }] = await Promise.all([api.get(`/clientes/${ctx.cid}/painel?${qs()}`), api.get(`/clientes/${ctx.cid}/alocacoes`)]);
  const abertas = painel.campanhas.filter((c) => c.status !== 'encerrada');
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Saldo das campanhas'),
      h('button', { class: 'btn btn-primario', disabled: !abertas.length, onclick: () => pedirAlocacao(ctx, abertas, abertas[0]?.id, 'alocar', painel.saldos.carteira_centavos) }, ctx.admin ? 'Distribuir saldo' : 'Pedir distribuição')),
    h('p', { class: 'sub' }, ctx.admin ? 'Como administração, o que você distribui já vale na hora.' : 'Os pedidos de distribuição são conferidos e aprovados pela agência antes de o dinheiro ir para a campanha.'),
    h('div', { class: 'grade-saldos' },
      h('div', { class: 'saldo-card destaque' }, h('span', {}, 'Disponível na carteira'), h('strong', {}, fmt.reais(painel.saldos.carteira_centavos)), h('a', { href: `${ctx.rota}recargas`, class: 'link-forte' }, 'Recarregar →')),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Nas campanhas'), h('strong', {}, fmt.reais(painel.saldos.campanhas_centavos)), h('small', {}, `Aviso quando o saldo cobrir menos de ${painel.cliente.alerta_dias} dia(s) de gasto.`))),
    h('div', { class: 'grade-campanhas' }, abertas.map((c) => h('div', { class: `cartao campanha-saldo ${c.saldo.alerta ? 'com-alerta' : ''}` },
      h('div', { class: 'linha-entre' }, h('a', { href: `${ctx.rota}campanhas/${c.id}`, class: 'titulo-link' }, c.nome), seloStatus(c.status)),
      h('small', { class: 'sub' }, PLATAFORMAS[c.plataforma]),
      h('strong', { class: 'valor-grande' }, fmt.reais(c.saldo.saldo_centavos)),
      barraSaldo(c.saldo.alocado_centavos, c.saldo.gasto_total_centavos),
      h('small', { class: 'sub' }, `Alocado ${fmt.reais(c.saldo.alocado_centavos)} · gasto ${fmt.reais(c.saldo.gasto_total_centavos)} · ${fmt.reais(c.saldo.ritmo_diario_centavos)}/dia · dura ${diasRestantes(c)}`),
      alertaSaldo(c),
      h('div', { class: 'linha-botoes' },
        h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => pedirAlocacao(ctx, abertas, c.id, 'alocar', painel.saldos.carteira_centavos) }, 'Adicionar'),
        h('button', { class: 'btn btn-pequeno', onclick: () => pedirAlocacao(ctx, abertas, c.id, 'devolver') }, 'Devolver'))))),
    cartao('Pedidos', tabela([
      { titulo: '#', valor: (a) => a.id },
      { titulo: 'Quando', valor: (a) => fmt.dataHora(a.criado_em) },
      { titulo: 'Campanha', valor: (a) => a.campanha_nome },
      { titulo: 'Tipo', valor: (a) => (a.tipo === 'alocar' ? 'Adicionar saldo' : 'Devolver à carteira') },
      { titulo: 'Valor', valor: (a) => fmt.reais(a.valor_centavos), classe: 'num' },
      { titulo: 'Situação', valor: (a) => h('div', {}, seloStatus(a.status), a.motivo ? h('small', { class: 'sub' }, ` ${a.motivo}`) : null) },
      { titulo: '', valor: (a) => (a.status !== 'pendente' ? '' : h('div', { class: 'linha-botoes' },
        ctx.admin ? h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => decidir(ctx, a, 'aprovar') }, 'Aprovar') : null,
        ctx.admin ? h('button', { class: 'btn btn-pequeno', onclick: () => decidir(ctx, a, 'recusar') }, 'Recusar') : null,
        h('button', { class: 'btn btn-pequeno', onclick: () => decidir(ctx, a, 'cancelar') }, 'Cancelar'))) },
    ], alocacoes, { vazio: 'Nenhum pedido ainda.' })));
}

export function pedirAlocacao(ctx, campanhas, campanhaId, tipo, disponivel) {
  modal(tipo === 'alocar' ? 'Adicionar saldo à campanha' : 'Devolver saldo para a carteira', (fechar) => formulario([
    { nome: 'campanha_id', rotulo: 'Campanha', tipo: 'select', opcoes: Object.fromEntries(campanhas.map((c) => [String(c.id), c.nome])), valor: String(campanhaId) },
    { nome: 'valor', rotulo: 'Valor (R$)', inputmode: 'decimal', obrigatorio: true, ajuda: tipo === 'alocar' && disponivel !== undefined ? `Disponível na carteira: ${fmt.reais(disponivel)}` : null },
    { nome: 'observacao', rotulo: 'Observação (opcional)' },
  ], async (dados) => {
    const { alocacao } = await api.post(`/clientes/${ctx.cid}/alocacoes`, { ...dados, tipo });
    fechar();
    toast(alocacao.status === 'aprovada' ? 'Saldo movido.' : 'Pedido enviado: a agência vai conferir e aprovar.');
    ctx.recarregar();
  }, { cancelar: fechar, botao: ctx.admin ? 'Mover saldo' : 'Enviar pedido' }));
}

export function decidir(ctx, a, acao, cid = ctx.cid) {
  const enviar = async (dados = {}) => {
    await api.post(`/clientes/${cid}/alocacoes/${a.id}/${acao}`, dados);
    toast({ aprovar: 'Pedido aprovado: saldo movido.', recusar: 'Pedido recusado.', cancelar: 'Pedido cancelado.' }[acao]);
    ctx.recarregar();
  };
  if (acao === 'recusar') {
    modal('Recusar pedido', (fechar) => formulario([{ nome: 'motivo', rotulo: 'Motivo (o cliente vê)' }], async (d) => { await enviar(d); fechar(); }, { cancelar: fechar, botao: 'Recusar' }));
  } else {
    enviar().catch((e) => toast(e.message, 'erro'));
  }
}

// ---------------- Extrato ----------------
export async function telaExtrato(ctx) {
  const d = await api.get(`/clientes/${ctx.cid}/extrato`);
  const TIPOS = { recarga: 'Recarga', alocacao: 'Para campanha', devolucao: 'Volta de campanha', ajuste: 'Ajuste' };
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Extrato da carteira'), ctx.admin ? h('button', { class: 'btn', onclick: () => ajuste(ctx) }, 'Lançar ajuste') : null),
    h('div', { class: 'grade-saldos' }, h('div', { class: 'saldo-card destaque' }, h('span', {}, 'Saldo disponível'), h('strong', {}, fmt.reais(d.saldo_centavos)))),
    cartao(null, tabela([
      { titulo: 'Quando', valor: (l) => fmt.dataHora(l.criado_em) },
      { titulo: 'Tipo', valor: (l) => TIPOS[l.tipo] },
      { titulo: 'Descrição', valor: (l) => l.descricao },
      { titulo: 'Valor', valor: (l) => h('span', { class: l.valor_centavos >= 0 ? 'positivo' : 'negativo' }, fmt.reais(l.valor_centavos)), classe: 'num' },
    ], d.lancamentos, { vazio: 'Nenhum movimento ainda.' })));
}

function ajuste(ctx) {
  modal('Ajuste na carteira', (fechar) => formulario([
    { nome: 'valor', rotulo: 'Valor (R$)', inputmode: 'decimal', ajuda: 'Negativo para tirar (ex.: -50,00).', obrigatorio: true },
    { nome: 'descricao', rotulo: 'Descrição', obrigatorio: true, placeholder: 'Ex.: estorno, bônus, correção' },
  ], async (dados) => {
    await api.post(`/clientes/${ctx.cid}/ajustes`, dados);
    fechar();
    toast('Ajuste lançado.');
    ctx.recarregar();
  }, { cancelar: fechar, botao: 'Lançar' }));
}
