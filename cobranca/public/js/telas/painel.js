/* Centro de comando do gestor: cobranças feitas, inadimplência, recuperado, negativados, comissões e melhores cobradores. */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, pct, relativo, hojeISO, score, vazio, BUREAUS } from '../ui.js';
import { linha, colunas, barrasH, rosca, sparkline } from '../graficos.js';
import { estado, E, ir } from '../app.js';
import { abrirCliente } from './cliente.js';

const somar = (d, n) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const PERIODOS = { hoje: ['Hoje', 0], '7d': ['7 dias', -6], mes: ['Este mês', null], '30d': ['30 dias', -29], '90d': ['90 dias', -89] };
const ICONE_FEED = { pagamento: 'dinheiro', acordo: 'acordo', promessa: 'relogio', negativacao: 'negativar', oferta: 'oferta', notificacao: 'documento', whatsapp: 'chat' };
const FORMAS = { pix: 'PIX', boleto: 'Boleto', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Transferência', judicial: 'Judicial', bureau: 'Birô (oferta)', ixc: 'IXC', portal: 'Portal' };
const ACAO_REGUA = { whatsapp: 'WhatsApp', email: 'E-mail', sms: 'SMS', tarefa: 'Tarefa', notificacao: 'Notificação', negativar: 'Negativar', oferta: 'Oferta birô', bloqueio_ixc: 'Bloqueio IXC', parceiro: 'Parceira', juridico: 'Jurídico' };

let periodoAtual = 'mes';

export async function painel(el) {
  const h = hojeISO();
  const [rot, desloc] = PERIODOS[periodoAtual];
  const de = desloc === null ? `${h.slice(0, 7)}-01` : somar(h, desloc);
  const d = await api.get(E(`/dashboard?de=${de}&ate=${h}`));
  const k = d.kpis;
  const ctx = estado.ctx;
  const cobrador = estado.usuario.perfil === 'cobrador';
  const negPorBureau = (b, st) => d.negativacoes.filter((n) => n.bureau === b && (!st || st.includes(n.status))).reduce((s, n) => s + n.n, 0);
  const ofPorBureau = (b, st) => d.ofertas.filter((n) => n.bureau === b && (!st || st.includes(n.status))).reduce((s, n) => s + n.n, 0);
  const media = d.serie.length ? Math.round(d.serie.reduce((s, x) => s + x.recuperado, 0) / d.serie.length) : 0;
  const vencTot = d.aging.slice(1).reduce((x, a) => x + a.valor, 0);
  const aging90 = vencTot ? Math.round((d.aging.slice(5).reduce((x, a) => x + a.valor, 0) * 100) / vencTot) : 0;
  const totalMsg = k.entregues + k.falhas + k.fila + Math.max(0, k.cobrancas_enviadas - k.entregues);

  pintar(el, html`
    <div class="cab">
      <div><span class="sobre">${cobrador ? 'Meu desempenho' : 'Centro de comando'}</span><h1>${cobrador ? `Bora recuperar, ${estado.usuario.nome.split(' ')[0]}!` : 'Visão geral da cobrança'}</h1>
        <p>${rot} · ${num(k.inadimplentes)} clientes inadimplentes · ${num(k.titulos_vencidos)} faturas vencidas</p></div>
      <div class="acoes"><div class="pilulas" id="periodo">${Object.entries(PERIODOS).map(([key, [t]]) => html`<button data-p="${key}" class="${key === periodoAtual ? 'ativo' : ''}">${t}</button>`)}</div></div>
    </div>

    <div class="grade g4 anima" style="margin-bottom:20px">
      <div class="cartao kpi heroi">
        <div class="rot">${icone('raio')} Valor recuperado · ${rot.toLowerCase()}</div>
        <div class="val" data-contar="${k.recuperado}" data-formato="moeda">${moeda(k.recuperado)}</div>
        <div class="det"><span><b>${num(k.clientes_recuperados)}</b> clientes recuperados</span><span>Taxa de recuperação <b>${pct(k.taxa_recuperacao_bp)}</b></span><span>Comissões <b>${moeda(k.comissoes)}</b></span></div>
        <div style="margin-top:12px">${sparkline(d.serie.map((x) => x.recuperado), { w: 520, h: 46 })}</div>
      </div>
      <div class="cartao kpi vermelho"><span class="ico">${icone('alerta')}</span><div class="rot">Carteira vencida</div><div class="val" data-contar="${k.carteira_vencida}" data-formato="moeda">${moeda(k.carteira_vencida)}</div>
        <div class="det"><span><b>${num(k.inadimplentes)}</b> clientes</span><span><b>${num(k.titulos_vencidos)}</b> faturas</span><span>A vencer <b>${moedaCurta(k.a_vencer)}</b></span></div>${aging90 ? html`<div class="barra" title="Parte com mais de 90 dias"><i style="width:${aging90}%;background:var(--serio)"></i></div><div class="det"><span><b>${aging90}%</b> com mais de 90 dias</span></div>` : ''}</div>
      <div class="cartao kpi violeta"><span class="ico">${icone('relatorio')}</span><div class="rot">Inadimplência do período</div><div class="val">${pct(k.inadimplencia_bp)}</div>
        <div class="det"><span>de <b>${moedaCurta(k.emitido_periodo)}</b> vencidos no período</span></div><div class="barra"><i style="width:${Math.min(100, k.inadimplencia_bp / 100)}%;background:var(--alerta)"></i></div></div>
      <div class="cartao kpi ciano"><span class="ico">${icone('disparo')}</span><div class="rot">Cobranças enviadas</div><div class="val" data-contar="${k.cobrancas_enviadas}">${num(k.cobrancas_enviadas)}</div>
        <div class="det"><span><b>${num(k.lidas)}</b> lidas</span><span><b>${num(k.respostas)}</b> respostas</span>${k.falhas ? html`<span class="vermelho-txt">${num(k.falhas)} falhas</span>` : ''}</div></div>
      <div class="cartao kpi vermelho"><span class="ico">${icone('negativar')}</span><div class="rot">Negativados</div><div class="val" data-contar="${k.negativados_clientes}">${num(k.negativados_clientes)}</div>
        <div class="det"><span><b>${moedaCurta(k.negativado_valor)}</b> negativados</span><span><b>${num(k.aguardando_negativacao)}</b> no prazo de aviso</span></div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('acordo')}</span><div class="rot">Acordos fechados</div><div class="val" data-contar="${k.acordos_criados}">${num(k.acordos_criados)}</div>
        <div class="det"><span><b>${moedaCurta(k.acordos_valor)}</b></span><span>Portal <b>${k.acordos_portal}</b></span><span>Birôs <b>${k.acordos_bureau}</b></span></div></div>
      <div class="cartao kpi"><span class="ico">${icone('relogio')}</span><div class="rot">Promessas de pagamento</div><div class="val" data-contar="${k.promessas_pendentes}">${num(k.promessas_pendentes)}</div>
        <div class="det"><span><b>${moedaCurta(k.promessas_valor)}</b> prometidos</span><span><b>${k.promessas_cumpridas}</b> cumpridas</span><span><b>${k.promessas_quebradas}</b> quebradas</span></div></div>
    </div>

    <div class="grade g-21" style="margin-bottom:20px">
      <div class="cartao"><div class="cartao-topo"><div><h3>Recuperação por dia</h3><p class="sub">Pagamentos de faturas vencidas · linha tracejada = média do período</p></div></div><div class="graf grafico-alto" id="g-dia"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Melhores cobradores</h3><p class="sub">Ranking do período por valor recuperado</p></div><div class="acoes"><button class="btn peq fantasma" data-ir="ranking">Ver ranking</button></div></div><div id="podio"></div></div>
    </div>

    <div class="grade g3" style="margin-bottom:20px">
      <div class="cartao"><div class="cartao-topo"><div><h3>Aging da carteira</h3><p class="sub">Valor em aberto por faixa de atraso (dias)</p></div></div><div class="graf" id="g-aging"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Recuperado por mês</h3><p class="sub">Últimos 6 meses</p></div></div><div class="graf" id="g-mes"></div></div>
      ${ctx.modulos.negativacao || ctx.modulos.ofertas ? html`<div class="cartao"><div class="cartao-topo"><div><h3>Birôs de crédito</h3><p class="sub">Negativação e ofertas públicas de negociação</p></div><div class="acoes"><button class="btn peq fantasma" data-ir="negativacoes">Abrir</button></div></div>
        <table class="biro-t"><thead><tr><th>Birô</th><th>Negativados</th><th>No prazo</th><th>Ofertas no ar</th><th>Acordos</th></tr></thead><tbody>${Object.entries(BUREAUS).map(([b, nome]) => html`<tr><td>${nome}</td><td><b class="vermelho-txt">${num(negPorBureau(b, ['incluida']))}</b></td><td>${num(negPorBureau(b, ['aguardando_prazo']))}</td><td>${num(ofPorBureau(b, ['publicada']))}</td><td class="verde-txt">${num(ofPorBureau(b, ['acordo', 'paga']))}</td></tr>`)}</tbody></table></div>` : ''}
    </div>

    <div class="grade g-21">
      <div class="cartao sem-pad"><div class="cartao-topo" style="padding:18px 20px 0"><div><h3>Maiores devedores</h3><p class="sub">Clique para abrir a ficha e negociar</p></div><div class="acoes"><button class="btn peq fantasma" data-ir="carteira">Carteira</button></div></div>
        <div class="tabela-wrap"><table class="t"><thead><tr><th>Cliente</th><th>Score</th><th class="num">Atraso</th><th class="num">Vencido</th></tr></thead><tbody>
        ${d.top_devedores.map((c) => html`<tr class="clicavel" data-cli="${c.id}"><td><div class="nome">${c.nome}</div><div class="meta">${c.cidade ?? ''}</div></td><td>${score(c.score)}</td><td class="num">${Math.round(c.atraso)} d</td><td class="num valor-alto">${moeda(c.v)}</td></tr>`)}
        </tbody></table></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Entrega das cobranças</h3><p class="sub">${num(totalMsg)} mensagens no período</p></div></div><div id="g-msg"></div></div>
    </div>`);

  $$('#periodo button', el).forEach((b) => b.addEventListener('click', () => { periodoAtual = b.dataset.p; painel(el); }));
  $$('[data-ir]', el).forEach((b) => b.addEventListener('click', () => ir(b.dataset.ir)));
  $$('[data-cli]', el).forEach((tr) => tr.addEventListener('click', () => abrirCliente(Number(tr.dataset.cli))));

  linha($('#g-dia', el), d.serie.map((x) => ({ x: x.data, y: x.recuperado, extra: `${num(x.mensagens)} mensagens enviadas` })), { cor: 'var(--marca)', referencia: media ? { valor: media, rotulo: 'Média' } : null, rotulo: 'Recuperado por dia' });
  colunas($('#g-aging', el), d.aging.map((a, i) => ({ rotulo: a.faixa === 'A vencer' ? 'A vencer' : a.faixa, titulo: a.faixa === 'A vencer' ? 'A vencer' : `${a.faixa} dias`, valor: a.valor, extra: `${num(a.qtd)} faturas`, cor: i === 0 ? 'var(--s1)' : 'var(--s2)' })), { destaqueUltimo: false });
  colunas($('#g-mes', el), d.meses.map((m) => ({ rotulo: new Date(`${m.mes}-15`).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''), titulo: m.mes.split('-').reverse().join('/'), valor: m.v })), { cor: 'var(--marca)' });

  const ent = d.mensagens.filter((m) => m.status === 'entregue').reduce((s, m) => s + m.n, 0);
  const lida = d.mensagens.filter((m) => m.status === 'lida').reduce((s, m) => s + m.n, 0);
  const env = d.mensagens.filter((m) => ['enviada', 'fila', 'enviando'].includes(m.status)).reduce((s, m) => s + m.n, 0);
  const fal = d.mensagens.filter((m) => m.status === 'falha').reduce((s, m) => s + m.n, 0);
  rosca($('#g-msg', el), [{ rotulo: 'Lidas', valor: lida }, { rotulo: 'Entregues', valor: ent }, { rotulo: 'Enviadas / na fila', valor: env }, { rotulo: 'Falhas', valor: fal, cor: 'var(--perigo)' }], { centro: 'mensagens', tamanho: 140 });

  const top = d.ranking.slice(0, 3);
  const ordem = [top[1], top[0], top[2]];
  pintar($('#podio', el), d.ranking.length ? html`<div class="podio">${ordem.map((r, i) => (r ? html`<div class="${['p2', 'p1', 'p3'][i]}"><div class="med">${['🥈', '🥇', '🥉'][i]}</div><div class="nm" title="${r.nome}">${r.nome.split(' ')[0]}</div><div class="vl">${moedaCurta(r.recuperado)}</div><small>${num(r.acordos)} acordos · ${pct(r.conversao_bp, 0)} conv.</small></div>` : html`<div></div>`))}</div>
    ${d.ranking.slice(3, 7).map((r) => html`<div class="hbar-l" style="grid-template-columns:26px 1fr 80px auto;margin-top:8px"><span class="cinza" style="font-weight:700">${r.posicao}º</span><span>${r.nome}</span><div class="meta-barra" style="width:80px" title="Meta ${r.meta_bp === null ? 'não definida' : pct(r.meta_bp, 0)}"><i class="${r.meta_bp >= 10000 ? 'estourou' : ''}" style="width:${Math.min(100, (r.meta_bp ?? 0) / 100)}%"></i></div><b>${moedaCurta(r.recuperado)}</b></div>`)}` : vazio('Nenhum cobrador ativo.', 'ranking'));


}
