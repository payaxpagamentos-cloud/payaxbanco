/* Acordos (parcelas e situação), promessas de pagamento e tarefas da equipe. */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, pct, data, hojeISO, etiqueta, vazio, aviso, modal } from '../ui.js';
import { estado, E, pode, PERFIS, atualizarBadges } from '../app.js';
import { abrirCliente } from './cliente.js';

let aba = 'acordos';
let stAcordo = 'ativo';
let stPromessa = 'pendente';
const ORIGENS = { cobrador: 'Cobrador', portal: 'Portal (autonegociação)', bureau: 'Oferta no birô', judicial: 'Judicial' };

export async function acordos(el) {
  const [ac, pr] = await Promise.all([api.get(E(`/acordos${stAcordo ? `?status=${stAcordo}` : ''}`)), api.get(E(`/promessas${stPromessa ? `?status=${stPromessa}` : ''}`))]);
  const todos = stAcordo ? await api.get(E('/acordos')) : ac;
  const ativos = todos.filter((a) => a.status === 'ativo');
  const aReceber = ativos.reduce((s, a) => s + a.valor_total_centavos - a.valor_pago, 0);
  const quebrados = todos.filter((a) => a.status === 'quebrado').length;
  const encerrados = todos.filter((a) => ['quitado', 'quebrado'].includes(a.status)).length;
  const hoje = hojeISO();
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Negociação</span><h1>Acordos e promessas</h1><p>Parcelas com PIX, quebra automática após o prazo de tolerância e retomada da régua quando o cliente não paga.</p></div></div>
    <div class="grade g4 anima" style="margin-bottom:16px">
      <div class="cartao kpi violeta"><span class="ico">${icone('acordo')}</span><div class="rot">Acordos ativos</div><div class="val" data-contar="${ativos.length}">${num(ativos.length)}</div><div class="det"><b>${moedaCurta(aReceber)}</b> a receber</div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('check')}</span><div class="rot">Quitados</div><div class="val">${num(todos.filter((a) => a.status === 'quitado').length)}</div><div class="det"><b>${moedaCurta(todos.filter((a) => a.status === 'quitado').reduce((s, a) => s + a.valor_total_centavos, 0))}</b></div></div>
      <div class="cartao kpi vermelho"><span class="ico">${icone('alerta')}</span><div class="rot">Taxa de quebra</div><div class="val">${encerrados ? pct(Math.round((quebrados * 10000) / encerrados), 0) : '0%'}</div><div class="det"><b>${num(quebrados)}</b> quebrados</div></div>
      <div class="cartao kpi"><span class="ico">${icone('relogio')}</span><div class="rot">Promessas para hoje</div><div class="val">${num(pr.filter((p) => p.status === 'pendente' && p.data_prometida === hoje).length)}</div><div class="det"><b>${num(pr.filter((p) => p.status === 'pendente').length)}</b> pendentes</div></div>
    </div>
    <div class="abas" id="abas"><button data-a="acordos" class="${aba === 'acordos' ? 'ativo' : ''}">Acordos</button><button data-a="promessas" class="${aba === 'promessas' ? 'ativo' : ''}">Promessas</button></div>
    <div id="corpo"></div>`);
  const corpo = $('#corpo', el);
  const desenhar = () => {
    if (aba === 'acordos') {
      pintar(corpo, html`<div class="filtros"><div class="pilulas" id="st">${Object.entries({ ativo: 'Ativos', quitado: 'Quitados', quebrado: 'Quebrados', cancelado: 'Cancelados', '': 'Todos' }).map(([k, t]) => html`<button data-v="${k}" class="${k === stAcordo ? 'ativo' : ''}">${t}</button>`)}</div></div>
        <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Nº</th><th>Cliente</th><th>Origem</th><th class="num">Original</th><th class="num">Desconto</th><th class="num">Total</th><th>Progresso</th><th>Próxima</th><th>Situação</th></tr></thead><tbody>
        ${ac.length ? ac.map((a) => html`<tr class="clicavel" data-cli="${a.cliente_id}"><td class="mono">#${a.id}</td><td><div class="nome">${a.cliente}</div><div class="meta">${a.cobrador ?? '—'} · ${data(a.criado_em)}</div></td><td><span class="tag">${ORIGENS[a.origem] ?? a.origem}</span></td>
          <td class="num">${moeda(a.valor_original_centavos)}</td><td class="num verde-txt">${moeda(a.desconto_centavos)}</td><td class="num"><b>${moeda(a.valor_total_centavos)}</b></td>
          <td style="min-width:130px"><div class="meta-barra"><i style="width:${(a.pagas / a.parcelas) * 100}%"></i></div><div class="meta">${a.pagas}/${a.parcelas} parcelas · ${moeda(a.valor_pago)}</div></td>
          <td>${a.proxima ? html`<span class="${a.proxima < hoje ? 'vermelho-txt' : ''}">${data(a.proxima)}</span>` : '—'}</td><td>${etiqueta(a.status)}</td></tr>`) : html`<tr><td colspan="9">${vazio('Nenhum acordo.', 'acordo')}</td></tr>`}</tbody></table></div></div>`);
      $$('#st button', corpo).forEach((b) => b.addEventListener('click', () => { stAcordo = b.dataset.v; acordos(el); }));
    } else {
      pintar(corpo, html`<div class="filtros"><div class="pilulas" id="st">${Object.entries({ pendente: 'Pendentes', cumprida: 'Cumpridas', quebrada: 'Quebradas', '': 'Todas' }).map(([k, t]) => html`<button data-v="${k}" class="${k === stPromessa ? 'ativo' : ''}">${t}</button>`)}</div></div>
        <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Data prometida</th><th>Cliente</th><th class="num">Valor</th><th>Registrada por</th><th>Observações</th><th>Situação</th></tr></thead><tbody>
        ${pr.length ? pr.map((p) => html`<tr class="clicavel" data-cli="${p.cliente_id}"><td><b class="${p.status === 'pendente' && p.data_prometida < hoje ? 'vermelho-txt' : p.data_prometida === hoje ? 'verde-txt' : ''}">${data(p.data_prometida)}</b></td><td class="nome">${p.cliente}</td><td class="num">${moeda(p.valor_centavos)}</td><td>${p.usuario ?? '—'}</td><td class="cinza">${p.observacoes ?? ''}</td><td>${etiqueta(p.status)}</td></tr>`) : html`<tr><td colspan="6">${vazio('Nenhuma promessa.', 'relogio')}</td></tr>`}</tbody></table></div></div>`);
      $$('#st button', corpo).forEach((b) => b.addEventListener('click', () => { stPromessa = b.dataset.v; acordos(el); }));
    }
    $$('[data-cli]', corpo).forEach((tr) => tr.addEventListener('click', () => abrirCliente(Number(tr.dataset.cli), () => acordos(el))));
  };
  $$('#abas button', el).forEach((b) => b.addEventListener('click', () => { aba = b.dataset.a; $$('#abas button', el).forEach((x) => x.classList.toggle('ativo', x === b)); desenhar(); }));
  desenhar();
}

let verConcluidas = false;
let soMinhas = false;
export async function tarefas(el) {
  const sup = pode(PERFIS.SUPERVISAO);
  const lista = await api.get(E(`/tarefas?concluidas=${verConcluidas ? 1 : 0}${soMinhas ? '&minhas=1' : ''}`));
  const hoje = hojeISO();
  const grupos = verConcluidas ? [['Concluídas', lista]] : [['Atrasadas', lista.filter((t) => t.vencimento < hoje)], ['Hoje', lista.filter((t) => t.vencimento === hoje)], ['Próximas', lista.filter((t) => t.vencimento > hoje)]];
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Operação</span><h1>Tarefas</h1><p>Retornos agendados, prazos processuais, bloqueios para conferir no IXC e o que a régua pediu para a equipe fazer.</p></div>
      <div class="acoes"><div class="pilulas" id="f"><button data-v="0" class="${verConcluidas ? '' : 'ativo'}">Abertas</button><button data-v="1" class="${verConcluidas ? 'ativo' : ''}">Concluídas</button></div>
        ${sup ? html`<label class="chk"><span class="chave"><input type="checkbox" id="minhas" ${soMinhas ? 'checked' : ''}><i></i></span> Só as minhas</label>` : ''}
        <button class="btn pri" id="b-nova">${icone('mais')} Nova tarefa</button></div></div>
    <div class="grade g3">${grupos.map(([t, itens]) => html`<div class="cartao"><div class="cartao-topo"><div><h3>${t} <small>${itens.length}</small></h3></div></div>
      ${itens.length ? itens.map((x) => html`<div class="feed-l" style="grid-template-columns:24px 1fr auto"><input type="checkbox" data-t="${x.id}" ${x.concluida_em ? 'checked' : ''} aria-label="Concluir">
        <div style="min-width:0"><p style="white-space:normal"><b>${x.titulo}</b></p><small>${x.cliente ? html`<a href="#" data-cli="${x.cliente_id}">${x.cliente}</a> · ` : ''}${x.usuario ?? ''} · ${data(x.vencimento)}${x.origem && x.origem !== 'manual' ? ` · ${x.origem}` : ''}</small></div></div>`) : vazio('Nada aqui.', 'check')}</div>`)}</div>`);
  $$('#f button', el).forEach((b) => b.addEventListener('click', () => { verConcluidas = b.dataset.v === '1'; tarefas(el); }));
  $('#minhas', el)?.addEventListener('change', (ev) => { soMinhas = ev.target.checked; tarefas(el); });
  $$('[data-t]', el).forEach((cb) => cb.addEventListener('change', async () => { await api.post(E(`/tarefas/${cb.dataset.t}/concluir`), { reabrir: !cb.checked }); aviso(cb.checked ? 'Tarefa concluída.' : 'Tarefa reaberta.'); atualizarBadges(); tarefas(el); }));
  $$('[data-cli]', el).forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); abrirCliente(Number(a.dataset.cli)); }));
  $('#b-nova', el).addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Nova tarefa', corpo: html`<div class="form"><label class="campo"><span>O que fazer</span><input class="in" name="titulo"></label><div class="linha"><label class="campo"><span>Para quando</span><input class="in" type="date" name="vencimento" value="${hoje}"></label>
      ${sup ? html`<label class="campo"><span>Responsável</span><select class="in" name="usuario_id" data-num>${estado.ctx.cobradores.map((u) => html`<option value="${u.id}" ${u.id === estado.usuario.id ? 'selected' : ''}>${u.nome}</option>`)}</select></label>` : ''}</div></div>`,
      botoes: [{ texto: 'Criar', acao: async (d) => { await api.post(E('/tarefas'), d); return true; } }] });
    if (ok) { atualizarBadges(); tarefas(el); }
  });
}
