/* Telas de cada modalidade: credores e prestação de contas (assessoria e jurídico), processos (jurídico), assessorias parceiras (terceirizada). */
import { api, baixar } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, pct, data, dataHora, doc, hojeISO, etiqueta, vazio, aviso, modal, confirmar, gaveta, fecharGaveta, reais } from '../ui.js';
import { estado, E, pode, PERFIS } from '../app.js';
import { colunas, barrasH } from '../graficos.js';
import { abrirCliente } from './cliente.js';

const pctIn = (v) => String((v ?? 0) / 100).replace('.', ',');
const nomeMes = (c) => new Date(`${c}-15T12:00:00`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const mesAnterior = (c, n = -1) => { const d = new Date(`${c}-15T12:00:00`); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 7); };

/* -------------------------------------------------------------- Credores */
export async function credores(el) {
  const lista = await api.get(E('/credores'));
  const gestor = pode(PERFIS.GESTAO);
  const juridico = estado.ctx.empresa.modalidade === 'juridico';
  pintar(el, html`<div class="cab"><div><span class="sobre">${estado.ctx.empresa.modalidade_nome}</span><h1>Credores</h1><p>As empresas cujas carteiras você cobra: ${juridico ? 'honorários' : 'taxa de êxito'}, desconto máximo autorizado e desempenho de cada carteira.</p></div>
    <div class="acoes">${gestor ? html`<button class="btn pri" id="b-novo">${icone('mais')} Novo credor</button>` : ''}</div></div>
    <div class="grade g-21" style="margin-bottom:16px"><div class="cartao"><div class="cartao-topo"><div><h3>Recuperado no mês por credor</h3></div></div><div class="graf" id="g"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Carteira vencida por credor</h3></div></div><div id="g2"></div></div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Credor</th><th class="num">Devedores</th><th class="num">Carteira vencida</th><th class="num">Recuperado no mês</th><th class="num">Recuperado total</th><th>${juridico ? 'Honorários' : 'Taxa de êxito'}</th><th>Desconto máx.</th><th></th></tr></thead><tbody>
    ${lista.length ? lista.map((c) => html`<tr><td><div class="nome">${c.nome}</div><div class="meta">${doc(c.documento)} · ${c.contato ?? ''} ${c.ativo ? '' : '· inativo'}</div></td><td class="num">${num(c.devedores)}</td><td class="num">${moeda(c.carteira)}</td>
      <td class="num"><b class="verde-txt">${moeda(c.recuperado_mes)}</b></td><td class="num">${moeda(c.recuperado_total)}</td><td>${pct(juridico ? c.honorarios_bp : c.taxa_exito_bp, 1)}</td><td>${pct(c.desconto_max_bp, 0)}</td>
      <td class="acao"><a class="btn peq fantasma" href="#/e/${estado.eid}/carteira?credor=${c.id}">Carteira</a>${gestor ? html`<button class="btn peq fantasma" data-c="${c.id}">${icone('editar')}</button>` : ''}</td></tr>`)
    : html`<tr><td colspan="8">${vazio('Cadastre o primeiro credor.', 'credor')}</td></tr>`}</tbody></table></div></div>`);
  colunas($('#g', el), lista.filter((c) => c.ativo).map((c) => ({ rotulo: c.nome.split(' ')[0], titulo: c.nome, valor: c.recuperado_mes })), { cor: 'var(--s3)', destaqueUltimo: false });
  pintar($('#g2', el), barrasH(lista.filter((c) => c.ativo).map((c) => ({ rotulo: c.nome, valor: c.carteira, extra: `${num(c.devedores)} devedores` })), { cor: 'var(--s2)' }));
  const editar = async (c) => {
    const ok = await modal({
      titulo: c ? `Editar ${c.nome}` : 'Novo credor',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Razão social</span><input class="in" name="nome" value="${c?.nome ?? ''}"></label><label class="campo"><span>CNPJ/CPF</span><input class="in" name="documento" value="${c?.documento ?? ''}"></label></div>
        <div class="linha"><label class="campo"><span>Contato</span><input class="in" name="contato" value="${c?.contato ?? ''}"></label><label class="campo"><span>E-mail</span><input class="in" name="email" value="${c?.email ?? ''}"></label><label class="campo"><span>Telefone</span><input class="in" name="telefone" value="${c?.telefone ?? ''}"></label></div>
        <div class="linha"><label class="campo"><span>Taxa de êxito (%)</span><input class="in" name="taxa_exito_bp" data-bp value="${pctIn(c?.taxa_exito_bp ?? 2000)}"></label><label class="campo"><span>Honorários (%)</span><input class="in" name="honorarios_bp" data-bp value="${pctIn(c?.honorarios_bp ?? 1000)}"></label>
          <label class="campo"><span>Desconto máximo autorizado (%)</span><input class="in" name="desconto_max_bp" data-bp value="${pctIn(c?.desconto_max_bp ?? 3000)}"></label></div>
        <label class="campo"><span>Dados bancários para repasse</span><input class="in" name="dados_bancarios" value="${c?.dados_bancarios ?? ''}"></label>
        <label class="chk"><span class="chave"><input type="checkbox" name="ativo" ${!c || c.ativo ? 'checked' : ''}><i></i></span> Ativo</label></div>`,
      botoes: [{ texto: 'Salvar', acao: async (d) => { if (c) await api.put(E(`/credores/${c.id}`), d); else await api.post(E('/credores'), d); return true; } }],
    });
    if (ok) { estado.ctx = await api.get(E('/contexto')); credores(el); }
  };
  $('#b-novo', el)?.addEventListener('click', () => editar(null));
  $$('[data-c]', el).forEach((b) => b.addEventListener('click', () => editar(lista.find((x) => x.id === Number(b.dataset.c)))));
}

/* ---------------------------------------------------- Prestação de contas */
let compRep = hojeISO().slice(0, 7);
export async function repasses(el) {
  const d = await api.get(E(`/repasses?competencia=${compRep}`));
  const gestor = pode(PERFIS.GESTAO);
  const juridico = estado.ctx.empresa.modalidade === 'juridico';
  const tot = (k) => d.linhas.reduce((s, x) => s + x[k], 0);
  pintar(el, html`<div class="cab"><div><span class="sobre">${estado.ctx.empresa.modalidade_nome}</span><h1>Prestação de contas</h1><p>${nomeMes(compRep)}: o que foi recebido de cada carteira, a sua remuneração (${juridico ? 'honorários' : 'taxa de êxito'}) e o repasse ao credor.</p></div>
    <div class="acoes"><button class="btn fantasma" id="ant">← Anterior</button>${compRep < hojeISO().slice(0, 7) ? html`<button class="btn fantasma" id="prox">Próximo →</button>` : ''}${gestor ? html`<button class="btn pri" id="gerar">${icone('check')} Gerar repasses do mês</button>` : ''}</div></div>
    <div class="grade g3 anima" style="margin-bottom:16px">
      <div class="cartao kpi ciano"><span class="ico">${icone('dinheiro')}</span><div class="rot">Recebido dos devedores</div><div class="val" data-contar="${tot('recebido')}" data-formato="moeda">${moeda(tot('recebido'))}</div><div class="det"><b>${num(tot('pagamentos'))}</b> pagamentos</div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('raio')}</span><div class="rot">Sua remuneração</div><div class="val">${moeda(tot('remuneracao'))}</div></div>
      <div class="cartao kpi violeta"><span class="ico">${icone('repasse')}</span><div class="rot">A repassar aos credores</div><div class="val">${moeda(tot('repasse'))}</div></div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Credor</th><th class="num">Recebido</th><th>Percentual</th><th class="num">Remuneração</th><th class="num">Repasse</th><th>Situação</th><th></th></tr></thead><tbody>
    ${d.linhas.map((x) => html`<tr><td class="nome">${x.nome}</td><td class="num">${moeda(x.recebido)}</td><td>${pct(x.percentual_bp, 1)}</td><td class="num verde-txt">${moeda(x.remuneracao)}</td><td class="num"><b>${moeda(x.repasse)}</b></td>
      <td>${x.registro ? etiqueta(x.registro.status === 'pago' ? 'pago' : 'pendente', x.registro.status === 'pago' ? `Pago ${data(x.registro.pago_em)}` : 'Pendente') : html`<span class="cinza">não gerado</span>`}</td>
      <td class="acao"><button class="btn peq fantasma" data-ext="${x.credor_id}">${icone('download')} Extrato</button>${gestor && x.registro?.status === 'pendente' ? html`<button class="btn peq pri" data-pagar="${x.registro.id}">Marcar pago</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
  $('#ant', el).onclick = () => { compRep = mesAnterior(compRep); repasses(el); };
  $('#prox', el)?.addEventListener('click', () => { compRep = mesAnterior(compRep, 1); repasses(el); });
  $('#gerar', el)?.addEventListener('click', async () => { const r = await api.post(E('/repasses/gerar'), { competencia: compRep }).catch((e) => aviso(e.message, 'erro')); if (r) { aviso(`${r.gerados} repasse(s) gerados.`); repasses(el); } });
  $$('[data-ext]', el).forEach((b) => b.addEventListener('click', () => baixar(E(`/repasses/extrato?credor=${b.dataset.ext}&competencia=${compRep}`), `prestacao-contas-${b.dataset.ext}-${compRep}.csv`).catch((e) => aviso(e.message, 'erro'))));
  $$('[data-pagar]', el).forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Registrar repasse', corpo: html`<label class="campo"><span>Comprovante (nº da transferência ou observação)</span><input class="in" name="comprovante"></label>`,
      botoes: [{ texto: 'Confirmar', acao: async (f) => { await api.post(E(`/repasses/${b.dataset.pagar}/pagar`), f); return true; } }] });
    if (ok) repasses(el);
  }));
}

/* ------------------------------------------------------------- Processos */
const FASES = { pre_ajuizamento: 'Pré-ajuizamento', notificado: 'Notificado', ajuizado: 'Ajuizado', citacao: 'Citação', audiencia: 'Audiência', sentenca: 'Sentença', execucao: 'Execução', penhora: 'Penhora', acordo: 'Acordo', encerrado: 'Encerrado' };
let faseFiltro = '';
export async function processos(el) {
  const [lista, prazos] = await Promise.all([api.get(E(`/processos${faseFiltro ? `?fase=${faseFiltro}` : ''}${estado.usuario.perfil === 'advogado' ? `${faseFiltro ? '&' : '?'}todos=1` : ''}`)), api.get(E('/processos/prazos'))]);
  const todos = faseFiltro ? await api.get(E('/processos?todos=1')) : lista;
  const hoje = hojeISO();
  pintar(el, html`<div class="cab"><div><span class="sobre">Escritório jurídico</span><h1>Processos e prazos</h1><p>Do pré-ajuizamento à execução: fases, prazos com tarefa automática, andamentos, acordos judiciais e honorários.</p></div>
    <div class="acoes"><button class="btn" id="b-carteira">${icone('carteira')} Abrir a partir de um cliente</button></div></div>
    <div class="grade g-21" style="margin-bottom:16px">
      <div class="cartao"><div class="cartao-topo"><div><h3>Processos por fase</h3></div></div><div class="graf" id="g"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Prazos dos próximos 30 dias</h3><p class="sub">${prazos.length} prazos</p></div></div><div class="feed">
        ${prazos.length ? prazos.map((p) => html`<div class="feed-l" data-p="${p.id}" style="cursor:pointer"><span class="bola ${p.proximo_prazo <= hoje ? 'negativacao' : ''}">${icone('relogio')}</span><div style="min-width:0"><p><b>${data(p.proximo_prazo)}</b> · ${p.proximo_prazo_desc ?? ''}</p><small>${p.cliente} · ${p.numero ?? `#${p.id}`} · ${p.advogado ?? 'sem advogado'}</small></div></div>`) : vazio('Nenhum prazo próximo.', 'relogio')}</div></div></div>
    <div class="filtros"><div class="pilulas" id="f"><button data-v="" class="${faseFiltro ? '' : 'ativo'}">Todos (${todos.length})</button>${Object.entries(FASES).map(([k, t]) => html`<button data-v="${k}" class="${k === faseFiltro ? 'ativo' : ''}">${t} (${todos.filter((p) => p.fase === k).length})</button>`)}</div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Processo</th><th>Cliente / credor</th><th>Fase</th><th>Advogado</th><th>Próximo prazo</th><th class="num">Valor da causa</th><th class="num">Em aberto</th></tr></thead><tbody>
    ${lista.length ? lista.map((p) => html`<tr class="clicavel" data-p="${p.id}"><td><div class="mono">${p.numero ?? `#${p.id}`}</div><div class="meta">${p.tipo} · ${p.comarca ?? ''} ${p.vara ?? ''}</div></td><td><div class="nome">${p.cliente}</div><div class="meta">${p.credor ?? ''}</div></td><td>${etiqueta(p.fase)}</td><td>${p.advogado ?? '—'}</td>
      <td>${p.proximo_prazo ? html`<b class="${p.proximo_prazo <= hoje ? 'vermelho-txt' : ''}">${data(p.proximo_prazo)}</b><div class="meta">${p.proximo_prazo_desc ?? ''}</div>` : '—'}</td><td class="num">${moeda(p.valor_causa_centavos)}</td><td class="num">${moeda(p.aberto)}</td></tr>`)
    : html`<tr><td colspan="7">${vazio('Nenhum processo nesta fase.', 'juridico')}</td></tr>`}</tbody></table></div></div>`);
  colunas($('#g', el), Object.entries(FASES).map(([k, t]) => ({ rotulo: t.slice(0, 6), titulo: t, valor: todos.filter((p) => p.fase === k).length })), { formato: 'num', cor: 'var(--s7)', destaqueUltimo: false });
  $$('#f button', el).forEach((b) => b.addEventListener('click', () => { faseFiltro = b.dataset.v; processos(el); }));
  $$('[data-p]', el).forEach((x) => x.addEventListener('click', () => abrirProcesso(Number(x.dataset.p), () => processos(el))));
  $('#b-carteira', el).addEventListener('click', () => { location.hash = `#/e/${estado.eid}/carteira`; aviso('Abra a ficha do cliente e use "Abrir processo".'); });
}

export async function abrirProcesso(id, depois) {
  const p = await api.get(E(`/processos/${id}`));
  const advs = estado.ctx.cobradores.filter((u) => ['advogado', 'gestor'].includes(u.perfil));
  const g = gaveta(html`
    <div class="c360-topo"><div style="flex:1"><span class="sobre">Processo</span><h2 class="mono" style="font-size:18px">${p.numero ?? `#${p.id}`}</h2><div class="meta"><span>${p.cliente}</span><span>${p.credor ?? ''}</span><span>${p.tipo}</span></div><div style="margin-top:8px">${etiqueta(p.fase)}</div></div>
      <button class="icone-btn" id="fechar">${icone('x')}</button></div>
    <div class="c360-corpo">
      <div class="mini-kpis"><div><span>Valor da causa</span><b>${moedaCurta(p.valor_causa_centavos)}</b></div><div><span>Custas</span><b>${moedaCurta(p.custas_centavos)}</b></div><div><span>Honorários</span><b>${pct(p.honorarios_bp, 0)}</b></div><div><span>Honorários recebidos</span><b class="verde-txt">${moedaCurta(p.honorarios_recebidos)}</b></div></div>
      <div class="acoes-rapidas"><button class="btn pri" id="and">${icone('mais')} Andamento / prazo</button><button class="btn" id="cli">${icone('usuario')} Ficha do devedor</button><button class="btn fantasma" id="ed">${icone('editar')} Editar processo</button></div>
      <div class="cartao"><h3 style="margin-bottom:12px">Andamentos</h3><div class="linha-tempo">${p.andamentos.length ? p.andamentos.map((a) => html`<div class="ev"><span class="bola">${icone('juridico')}</span><div><p>${a.descricao}</p><small>${data(a.data)} · ${a.usuario ?? ''}${a.prazo ? ` · prazo ${data(a.prazo)}` : ''}</small></div></div>`) : vazio('Sem andamentos.')}</div></div>
      ${p.acordos.length ? html`<div class="cartao"><h3>Acordos neste processo</h3>${p.acordos.map((a) => html`<div class="feed-l" style="grid-template-columns:1fr auto"><p>#${a.id} · ${moeda(a.valor_total_centavos)} em ${a.parcelas}x</p>${etiqueta(a.status)}</div>`)}</div>` : ''}
    </div>`);
  $('#fechar', g).onclick = fecharGaveta;
  $('#cli', g).onclick = () => abrirCliente(p.cliente_id);
  $('#and', g).onclick = async () => {
    const ok = await modal({ titulo: 'Novo andamento', corpo: html`<div class="form"><label class="campo"><span>Descrição</span><textarea class="in" name="descricao" rows="3"></textarea></label><div class="linha"><label class="campo"><span>Data</span><input class="in" type="date" name="data" value="${hojeISO()}"></label>
      <label class="campo"><span>Prazo (opcional)</span><input class="in" type="date" name="prazo"><small>Cria tarefa 2 dias antes para o advogado.</small></label></div></div>`,
      botoes: [{ texto: 'Registrar', acao: async (f) => { await api.post(E(`/processos/${id}/andamentos`), f); return true; } }] });
    if (ok) { abrirProcesso(id, depois); depois?.(); }
  };
  $('#ed', g).onclick = async () => {
    const ok = await modal({
      titulo: 'Editar processo', largo: true,
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Número (CNJ)</span><input class="in" name="numero" value="${p.numero ?? ''}"></label><label class="campo"><span>Fase</span><select class="in" name="fase">${Object.entries(FASES).map(([k, t]) => html`<option value="${k}" ${p.fase === k ? 'selected' : ''}>${t}</option>`)}</select></label>
        <label class="campo"><span>Advogado</span><select class="in" name="advogado_id"><option value="">—</option>${advs.map((u) => html`<option value="${u.id}" ${u.id === p.advogado_id ? 'selected' : ''}>${u.nome}</option>`)}</select></label></div>
        <div class="linha"><label class="campo"><span>Comarca</span><input class="in" name="comarca" value="${p.comarca ?? ''}"></label><label class="campo"><span>Vara</span><input class="in" name="vara" value="${p.vara ?? ''}"></label><label class="campo"><span>Distribuído em</span><input class="in" type="date" name="distribuido_em" value="${p.distribuido_em ?? ''}"></label></div>
        <div class="linha"><label class="campo"><span>Valor da causa (R$)</span><input class="in" name="valor_causa" value="${reais(p.valor_causa_centavos)}"></label><label class="campo"><span>Custas (R$)</span><input class="in" name="custas" value="${reais(p.custas_centavos)}"></label><label class="campo"><span>Honorários (%)</span><input class="in" name="honorarios_bp" data-bp value="${pctIn(p.honorarios_bp)}"></label></div>
        <div class="linha"><label class="campo"><span>Próximo prazo</span><input class="in" type="date" name="proximo_prazo" value="${p.proximo_prazo ?? ''}"></label><label class="campo"><span>Descrição do prazo</span><input class="in" name="proximo_prazo_desc" value="${p.proximo_prazo_desc ?? ''}"></label></div>
        <label class="campo"><span>Resultado</span><input class="in" name="resultado" value="${p.resultado ?? ''}"></label></div>`,
      botoes: [{ texto: 'Salvar', acao: async (f) => { await api.patch(E(`/processos/${id}`), { ...f, advogado_id: Number(f.advogado_id) || null }); return true; } }],
    });
    if (ok) { abrirProcesso(id, depois); depois?.(); }
  };
}

/* ------------------------------------------------------------- Parceiros */
export async function parceiros(el) {
  const lista = await api.get(E('/parceiros'));
  const gestor = pode(PERFIS.GESTAO);
  pintar(el, html`<div class="cab"><div><span class="sobre">Cobrança terceirizada</span><h1>Assessorias parceiras</h1><p>Distribua a carteira entre assessorias, acompanhe a taxa de recuperação de cada uma e recolha o que não andou no prazo. A régua pode enviar sozinha (ação "Enviar à assessoria parceira").</p></div>
    <div class="acoes">${gestor ? html`<button class="btn pri" id="b-novo">${icone('mais')} Nova parceira</button>` : ''}</div></div>
    <div class="grade g-21" style="margin-bottom:16px"><div class="cartao"><div class="cartao-topo"><div><h3>Taxa de recuperação</h3><p class="sub">Recuperado ÷ valor enviado</p></div></div><div id="g"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Recuperado no mês</h3></div></div><div class="graf" id="g2"></div></div></div>
    <div class="grade g3">${lista.map((p) => html`<div class="cartao"><div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><h3>${p.nome}</h3><p class="sub">${p.contato ?? ''} · remuneração ${pct(p.remuneracao_bp, 1)} · prazo ${p.prazo_dias} dias · atraso ${p.atraso_min_dias}${p.atraso_max_dias ? `–${p.atraso_max_dias}` : '+'} dias</p></div>${p.ativo ? etiqueta('ativa') : html`<span class="bdg">Inativa</span>`}</div>
      <div class="emp-nums"><div><span>Em carteira</span><b>${num(p.ativos)}</b></div><div><span>Valor</span><b>${moedaCurta(p.carteira)}</b></div><div><span>Taxa</span><b class="verde-txt">${pct(p.taxa_bp, 1)}</b></div></div>
      <div class="emp-nums"><div><span>Recuperado</span><b>${moedaCurta(p.recuperado)}</b></div><div><span>Remuneração</span><b>${moedaCurta(p.remuneracao)}</b></div><div><span>A devolver (7 d)</span><b class="${p.a_devolver ? 'vermelho-txt' : ''}">${num(p.a_devolver)}</b></div></div>
      <div style="display:flex;gap:6px;margin-top:14px"><button class="btn peq" data-envios="${p.id}">${icone('olho')} Carteira enviada</button>${gestor ? html`<button class="btn peq fantasma" data-ed="${p.id}">${icone('editar')}</button>` : ''}</div></div>`)}</div>`);
  pintar($('#g', el), lista.length ? barrasH(lista.map((p) => ({ rotulo: p.nome, valor: p.taxa_bp, extra: `${moeda(p.recuperado)} de ${moeda(p.valor_enviado)}` })), { formato: 'pct', cor: 'var(--s3)' }) : vazio('Cadastre a primeira parceira.', 'parceiro'));
  colunas($('#g2', el), lista.map((p) => ({ rotulo: p.nome.split(' ')[0], titulo: p.nome, valor: p.recuperado_mes })), { cor: 'var(--s1)', destaqueUltimo: false });
  const editar = async (p) => {
    const ok = await modal({
      titulo: p ? `Editar ${p.nome}` : 'Nova assessoria parceira',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Nome</span><input class="in" name="nome" value="${p?.nome ?? ''}"></label><label class="campo"><span>CNPJ</span><input class="in" name="documento" value="${p?.documento ?? ''}"></label></div>
        <div class="linha"><label class="campo"><span>Contato</span><input class="in" name="contato" value="${p?.contato ?? ''}"></label><label class="campo"><span>E-mail</span><input class="in" name="email" value="${p?.email ?? ''}"></label><label class="campo"><span>Telefone</span><input class="in" name="telefone" value="${p?.telefone ?? ''}"></label></div>
        <div class="linha"><label class="campo"><span>Remuneração (%)</span><input class="in" name="remuneracao_bp" data-bp value="${pctIn(p?.remuneracao_bp ?? 1500)}"></label><label class="campo"><span>Prazo para recuperar (dias)</span><input class="in" type="number" data-num name="prazo_dias" value="${p?.prazo_dias ?? 90}"></label><label class="campo"><span>Peso na distribuição</span><input class="in" type="number" data-num name="peso" value="${p?.peso ?? 1}"></label></div>
        <div class="linha"><label class="campo"><span>Recebe atraso a partir de (dias)</span><input class="in" type="number" data-num name="atraso_min_dias" value="${p?.atraso_min_dias ?? 60}"></label><label class="campo"><span>Até (dias, vazio = sem limite)</span><input class="in" type="number" data-num name="atraso_max_dias" value="${p?.atraso_max_dias ?? ''}"></label></div>
        <label class="chk"><span class="chave"><input type="checkbox" name="ativo" ${!p || p.ativo ? 'checked' : ''}><i></i></span> Ativa</label></div>`,
      botoes: [{ texto: 'Salvar', acao: async (d) => { if (p) await api.put(E(`/parceiros/${p.id}`), d); else await api.post(E('/parceiros'), d); return true; } }],
    });
    if (ok) { estado.ctx = await api.get(E('/contexto')); parceiros(el); }
  };
  $('#b-novo', el)?.addEventListener('click', () => editar(null));
  $$('[data-ed]', el).forEach((b) => b.addEventListener('click', () => editar(lista.find((x) => x.id === Number(b.dataset.ed)))));
  $$('[data-envios]', el).forEach((b) => b.addEventListener('click', async () => {
    const p = lista.find((x) => x.id === Number(b.dataset.envios));
    const envios = await api.get(E(`/parceiros/${p.id}/envios`));
    const g = gaveta(html`<div class="c360-topo"><div style="flex:1"><span class="sobre">Carteira enviada</span><h2>${p.nome}</h2><div class="meta"><span>${num(envios.filter((e) => e.status === 'ativo').length)} ativos</span><span>${num(envios.filter((e) => e.status === 'recuperado').length)} recuperados</span></div></div><button class="icone-btn" id="fechar">${icone('x')}</button></div>
      <div class="c360-corpo"><div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Cliente</th><th class="num">Enviado</th><th>Envio</th><th>Devolver em</th><th class="num">Recuperado</th><th>Situação</th><th></th></tr></thead><tbody>
      ${envios.length ? envios.map((e) => html`<tr><td class="nome">${e.cliente}<div class="meta">${doc(e.documento)}</div></td><td class="num">${moeda(e.valor_centavos)}</td><td>${data(e.enviado_em)}</td><td class="${e.status === 'ativo' && e.devolver_em <= hojeISO() ? 'vermelho-txt' : ''}">${data(e.devolver_em)}</td><td class="num verde-txt">${moeda(e.recuperado)}</td><td>${etiqueta(e.status)}</td>
        <td class="acao">${e.status === 'ativo' && pode(PERFIS.SUPERVISAO) ? html`<button class="btn peq fantasma" data-dev="${e.id}">Recolher</button>` : ''}</td></tr>`) : html`<tr><td colspan="7">${vazio('Nada enviado ainda.')}</td></tr>`}</tbody></table></div></div></div>`);
    $('#fechar', g).onclick = fecharGaveta;
    $$('[data-dev]', g).forEach((x) => x.addEventListener('click', async () => {
      if (!(await confirmar('Recolher da parceira', 'O cliente volta para a carteira interna e a régua retoma.', 'Recolher'))) return;
      await api.post(E(`/parceiros/envios/${x.dataset.dev}/devolver`));
      fecharGaveta(); parceiros(el);
    }));
  }));
}
export { dataHora };
