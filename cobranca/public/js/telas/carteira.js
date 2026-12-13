/* Carteira (filtros, seleção e ações em massa), fila de trabalho do cobrador, novo cliente e importação. */
import { api, qs } from '../api.js';
import { html, pintar, $, $$, icone, moeda, num, relativo, doc, fone, score, etiqueta, vazio, aviso, modal, BUREAUS, iniciais } from '../ui.js';
import { estado, E, pode, PERFIS } from '../app.js';
import { abrirCliente, modelos } from './cliente.js';

const SITUACOES = { '': 'Todos', inadimplente: 'Inadimplentes', em_dia: 'Em dia', acordo: 'Em acordo', promessa: 'Com promessa', negativado: 'Negativados', sem_contato: 'Sem contato há 7 dias', opt_out: 'Opt-out' };
const ORDENS = { '': 'Maior valor vencido', atraso: 'Maior atraso', score_alto: 'Maior chance de pagar', score: 'Menor score', contato: 'Contato mais antigo', nome: 'Nome', recente: 'Cadastrados recentemente' };

const filtro = { situacao: 'inadimplente', pagina: 1 };

export async function carteira(el, rota) {
  Object.assign(filtro, rota.params ?? {});
  const ctx = estado.ctx;
  const sup = pode(PERFIS.SUPERVISAO);
  const m = ctx.modulos;
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Operação</span><h1>Carteira</h1><p id="resumo">&nbsp;</p></div>
      <div class="acoes">${sup ? html`<button class="btn" id="b-importar">${icone('upload')} Importar CSV</button>` : ''}<button class="btn pri" id="b-novo">${icone('mais')} Novo cliente</button></div></div>
    <div class="filtros">
      <input class="in busca" id="f-busca" placeholder="Nome, CPF/CNPJ, WhatsApp ou contrato" value="${filtro.busca ?? ''}">
      <select class="in" id="f-situacao">${Object.entries(SITUACOES).map(([k, t]) => html`<option value="${k}" ${filtro.situacao === k ? 'selected' : ''}>${t}</option>`)}</select>
      ${sup ? html`<select class="in" id="f-cobrador"><option value="">Todos os cobradores</option><option value="sem">Sem cobrador</option>${ctx.cobradores.map((u) => html`<option value="${u.id}" ${String(filtro.cobrador) === String(u.id) ? 'selected' : ''}>${u.nome}</option>`)}</select>` : ''}
      ${ctx.credores.length ? html`<select class="in" id="f-credor"><option value="">Todos os credores</option>${ctx.credores.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select>` : ''}
      <select class="in" id="f-atraso"><option value="">Qualquer atraso</option><option value="1-30">1 a 30 dias</option><option value="31-90">31 a 90 dias</option><option value="91-180">91 a 180 dias</option><option value="181-">Mais de 180 dias</option></select>
      <select class="in" id="f-ordem">${Object.entries(ORDENS).map(([k, t]) => html`<option value="${k}">${t}</option>`)}</select>
    </div>
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t">
      <thead><tr><th style="width:34px"><input type="checkbox" id="sel-todos" aria-label="Selecionar a página"></th><th>Cliente</th><th>Score</th><th class="num">Vencido</th><th class="num">Atraso</th><th>Situação</th><th>${ctx.credores.length ? 'Credor / cobrador' : 'Cobrador'}</th><th>Último contato</th></tr></thead>
      <tbody id="tb"></tbody></table></div><div class="paginacao" id="pag"></div></div>
    <div id="sel"></div>`);

  const sel = new Set();
  let todosFiltro = false;
  let dados = null;
  const params = () => {
    const [mn, mx] = ($('#f-atraso', el).value || '-').split('-');
    return { busca: $('#f-busca', el).value.trim(), situacao: $('#f-situacao', el).value, cobrador: $('#f-cobrador', el)?.value ?? '', credor: $('#f-credor', el)?.value ?? '', atraso_min: mn, atraso_max: mx, ordem: $('#f-ordem', el).value, pagina: filtro.pagina };
  };
  const carregar = async () => {
    const p = params();
    dados = await api.get(E(`/clientes${qs(p)}`));
    pintar($('#resumo', el), html`<b>${num(dados.total)}</b> clientes no filtro · <b class="vermelho-txt">${moeda(dados.vencido_total)}</b> vencidos`);
    pintar($('#tb', el), dados.itens.length ? dados.itens.map((c) => html`<tr class="clicavel ${sel.has(c.id) ? 'sel' : ''}" data-id="${c.id}">
      <td><input type="checkbox" data-sel="${c.id}" ${sel.has(c.id) || todosFiltro ? 'checked' : ''} aria-label="Selecionar ${c.nome}"></td>
      <td><div class="nome">${c.nome}</div><div class="meta">${doc(c.documento)}${c.whatsapp ? ` · ${fone(c.whatsapp)}` : ''}${c.cidade ? ` · ${c.cidade}` : ''}</div></td>
      <td>${score(c.score)}</td><td class="num ${c.vencido ? 'valor-alto' : ''}">${moeda(c.vencido)}</td><td class="num">${c.atraso ? `${c.atraso} d` : '—'}</td>
      <td><div class="chips">${c.negativado ? etiqueta('incluida') : ''}${c.em_acordo ? etiqueta('ativo', 'Acordo') : ''}${c.promessa ? etiqueta('pendente', 'Promessa') : ''}${c.parceiro ? html`<span class="bdg violeta">${c.parceiro}</span>` : ''}${c.opt_out ? html`<span class="bdg">Opt-out</span>` : ''}${!c.vencido && !c.em_acordo ? etiqueta('pago', 'Em dia') : ''}</div></td>
      <td>${c.credor ? html`<div class="nome" style="font-weight:600">${c.credor}</div>` : ''}<div class="meta">${c.cobrador ?? 'sem cobrador'}</div></td><td class="cinza">${relativo(c.ultimo_contato_em)}</td></tr>`)
      : html`<tr><td colspan="8">${vazio('Nenhum cliente neste filtro.', 'carteira')}</td></tr>`);
    pintar($('#pag', el), html`<span class="cinza">Página ${dados.pagina} de ${Math.max(1, dados.paginas)}</span><button class="btn peq fantasma" id="ant" ${dados.pagina <= 1 ? 'disabled' : ''}>Anterior</button><button class="btn peq fantasma" id="prox" ${dados.pagina >= dados.paginas ? 'disabled' : ''}>Próxima</button>`);
    $('#ant', el).onclick = () => { filtro.pagina--; carregar(); };
    $('#prox', el).onclick = () => { filtro.pagina++; carregar(); };
    $$('#tb tr[data-id]', el).forEach((tr) => tr.addEventListener('click', (ev) => { if (ev.target.closest('input')) return; abrirCliente(Number(tr.dataset.id), carregar); }));
    $$('[data-sel]', el).forEach((cb) => cb.addEventListener('change', () => { todosFiltro = false; const id = Number(cb.dataset.sel); if (cb.checked) sel.add(id); else sel.delete(id); cb.closest('tr').classList.toggle('sel', cb.checked); barra(); }));
    $('#sel-todos', el).checked = false;
  };

  const barra = () => {
    const n = todosFiltro ? dados.total : sel.size;
    pintar($('#sel', el), n ? html`<div class="lista-sel"><b>${num(n)} selecionado(s)</b>
      ${!todosFiltro && dados.total > sel.size ? html`<button class="btn peq fantasma" id="m-todos">Selecionar os ${num(dados.total)} do filtro</button>` : ''}
      ${m.whatsapp || m.email_sms ? html`<button class="btn peq wpp" data-m="mensagem">${icone('chat')} Mensagem</button>` : ''}
      ${sup ? html`<button class="btn peq" data-m="atribuir">${icone('usuario')} Atribuir</button><button class="btn peq" data-m="distribuir">${icone('equipe')} Distribuir igualmente</button>` : ''}
      <button class="btn peq" data-m="pausar">${icone('pausa')} Pausar régua</button><button class="btn peq" data-m="retomar">${icone('play')} Retomar</button><button class="btn peq" data-m="tag">#Etiqueta</button>
      ${m.negativacao && sup ? html`<button class="btn peq" data-m="negativar">${icone('negativar')} Negativar</button>` : ''}
      ${m.ofertas && sup ? html`<button class="btn peq" data-m="oferta">${icone('oferta')} Oferta birôs</button>` : ''}
      ${m.notificacoes && sup ? html`<button class="btn peq" data-m="notificacao">${icone('documento')} Notificação</button>` : ''}
      ${ctx.empresa.modalidade === 'terceirizada' && sup ? html`<button class="btn peq" data-m="parceiro">${icone('parceiro')} Enviar à parceira</button>` : ''}
      <button class="btn peq fantasma" id="m-limpar" style="margin-left:auto">Limpar</button></div>` : '');
    $('#m-limpar', el)?.addEventListener('click', () => { sel.clear(); todosFiltro = false; carregar(); barra(); });
    $('#m-todos', el)?.addEventListener('click', () => { todosFiltro = true; $$('[data-sel]', el).forEach((c) => { c.checked = true; }); barra(); });
    $$('[data-m]', el).forEach((b) => b.addEventListener('click', () => acaoMassa(b.dataset.m)));
  };
  const idsSelecionados = async () => (todosFiltro ? api.post(E('/clientes/ids'), { filtro: params() }) : [...sel]);

  async function acaoMassa(acao) {
    const ids = await idsSelecionados();
    const n = ids.length;
    const lista = acao === 'mensagem' || acao === 'notificacao' ? await modelos() : [];
    const corpos = {
      mensagem: html`<label class="campo"><span>Modelo</span><select class="in" name="modelo_id" data-num>${lista.filter((x) => x.canal !== 'notificacao').map((x) => html`<option value="${x.id}">${x.nome} · ${x.canal}</option>`)}</select><small>Clientes com opt-out ou sem contato são ignorados. Respeita horário e limite por minuto.</small></label>`,
      atribuir: html`<label class="campo"><span>Cobrador</span><select class="in" name="cobrador_id" data-num><option value="">Sem cobrador</option>${ctx.cobradores.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select></label>`,
      distribuir: html`<p class="cinza" style="margin:0">Os ${num(n)} clientes serão repartidos em rodízio entre os cobradores ativos que recebem carteira.</p>`,
      pausar: html`<label class="campo"><span>Pausar a régua até</span><input class="in" type="date" name="ate"></label>`,
      retomar: html`<p class="cinza" style="margin:0">A régua volta a agir sobre ${num(n)} clientes.</p>`,
      tag: html`<label class="campo"><span>Etiqueta</span><input class="in" name="tag" placeholder="ex.: campanha_natal"></label>`,
      negativar: html`<label class="campo"><span>Birô</span><select class="in" name="bureau">${Object.entries(BUREAUS).map(([k, t]) => html`<option value="${k}">${t}</option>`)}</select></label><p class="nota" style="margin:10px 0 0">Cada cliente recebe o aviso prévio agora; a inclusão acontece após o prazo, se não pagar. Valores abaixo do mínimo e quem já está negativado são ignorados.</p>`,
      oferta: html`<div class="form"><label class="campo"><span>Birô</span><select class="in" name="bureau">${Object.entries(BUREAUS).map(([k, t]) => html`<option value="${k}" ${k === 'serasa' ? 'selected' : ''}>${t}</option>`)}</select></label>
        <div class="linha"><label class="campo"><span>Desconto (%)</span><input class="in" name="desconto_bp" data-bp value="30"></label><label class="campo"><span>Parcelas até</span><input class="in" type="number" data-num name="parcelas_max" value="10"></label><label class="campo"><span>Validade (dias)</span><input class="in" type="number" data-num name="validade_dias" value="60"></label></div></div>`,
      notificacao: html`<label class="campo"><span>Modelo de notificação</span><select class="in" name="modelo_id" data-num>${lista.filter((x) => x.canal === 'notificacao').map((x) => html`<option value="${x.id}">${x.nome}</option>`)}</select></label>`,
      parceiro: html`<label class="campo"><span>Assessoria parceira</span><select class="in" name="parceiro" data-num>${ctx.parceiros.map((p) => html`<option value="${p.id}">${p.nome}</option>`)}</select></label>`,
    };
    const titulos = { mensagem: 'Enviar mensagem em massa', atribuir: 'Atribuir carteira', distribuir: 'Distribuir carteira', pausar: 'Pausar régua', retomar: 'Retomar régua', tag: 'Adicionar etiqueta', negativar: 'Negativar em massa', oferta: 'Publicar ofertas em massa', notificacao: 'Notificação extrajudicial em massa', parceiro: 'Enviar para assessoria parceira' };
    const r = await modal({
      titulo: `${titulos[acao]} · ${num(n)} clientes`, corpo: corpos[acao],
      botoes: [{ texto: 'Confirmar', classe: acao === 'negativar' ? 'perigo' : 'pri', acao: async (f) => {
        if (acao === 'negativar') return api.post(E('/negativacoes/massa'), { ids, bureau: f.bureau });
        if (acao === 'oferta') return api.post(E('/ofertas/massa'), { ids, ...f });
        if (acao === 'notificacao') return api.post(E('/notificacoes/massa'), { ids, modelo_id: f.modelo_id });
        if (acao === 'parceiro') return api.post(E(`/parceiros/${f.parceiro}/enviar`), { ids });
        return api.post(E('/clientes/massa'), { ids, acao, ...f });
      } }],
    });
    if (!r) return;
    const ok = r.afetados ?? r.ok ?? r.enviados ?? 0;
    aviso(`${num(ok)} cliente(s) processados${r.ignorados ? ` · ${num(r.ignorados)} ignorados` : ''}.`);
    sel.clear(); todosFiltro = false;
    carregar(); barra();
  }

  $('#sel-todos', el).addEventListener('change', (ev) => { $$('[data-sel]', el).forEach((cb) => { cb.checked = ev.target.checked; const id = Number(cb.dataset.sel); if (cb.checked) sel.add(id); else sel.delete(id); cb.closest('tr').classList.toggle('sel', cb.checked); }); barra(); });
  let t;
  $('#f-busca', el).addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { filtro.pagina = 1; carregar(); }, 300); });
  $$('.filtros select', el).forEach((s) => s.addEventListener('change', () => { filtro.pagina = 1; carregar(); }));
  $('#b-novo', el).addEventListener('click', () => novoCliente(carregar));
  $('#b-importar', el)?.addEventListener('click', () => importar(carregar));
  await carregar();
}

export async function novoCliente(depois) {
  const ctx = estado.ctx;
  const r = await modal({
    titulo: 'Novo cliente', largo: true,
    corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Nome</span><input class="in" name="nome" required></label><label class="campo"><span>CPF/CNPJ</span><input class="in" name="documento" required></label></div>
      <div class="linha"><label class="campo"><span>WhatsApp</span><input class="in" name="whatsapp" placeholder="(11) 99999-9999"></label><label class="campo"><span>E-mail</span><input class="in" name="email" type="email"></label><label class="campo"><span>Contrato</span><input class="in" name="contrato"></label></div>
      <div class="linha"><label class="campo"><span>Cidade</span><input class="in" name="cidade"></label><label class="campo"><span>UF</span><input class="in" name="uf" maxlength="2"></label>
      ${ctx.credores.length ? html`<label class="campo"><span>Credor</span><select class="in" name="credor_id" data-num>${ctx.credores.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select></label>` : ''}</div>
      <div class="separador"></div><b>Primeira fatura (opcional)</b>
      <div class="linha"><label class="campo"><span>Descrição</span><input class="in" name="t_descricao"></label><label class="campo"><span>Valor (R$)</span><input class="in" name="t_valor"></label><label class="campo"><span>Vencimento</span><input class="in" type="date" name="t_vencimento"></label></div></div>`,
    botoes: [{ texto: 'Cadastrar', acao: async (f) => {
      const { id } = await api.post(E('/clientes'), f);
      if (f.t_valor && f.t_vencimento) await api.post(E(`/clientes/${id}/titulos`), { descricao: f.t_descricao, valor: f.t_valor, vencimento: f.t_vencimento });
      return id;
    } }],
  });
  if (r) { aviso('Cliente cadastrado.'); depois?.(); abrirCliente(r); }
}

async function importar(depois) {
  const ctx = estado.ctx;
  const r = await modal({
    titulo: 'Importar carteira (CSV)', largo: true,
    corpo: html`<div class="form"><p class="cinza" style="margin:0">Separador <b>;</b> ou <b>,</b>. Cabeçalho com: <span class="mono">documento;nome;whatsapp;email;cidade;uf;descricao;valor;vencimento;contrato${ctx.credores.length ? ';credor' : ''}</span>. Clientes repetidos (mesmo CPF/CNPJ) recebem só as novas faturas. Vencimento em DD/MM/AAAA ou AAAA-MM-DD.</p>
      <input type="file" accept=".csv,text/csv" class="in" id="arq">
      ${ctx.credores.length ? html`<label class="campo"><span>Credor de toda a planilha (ou use a coluna credor)</span><select class="in" name="credor_id" data-num><option value="">Pela coluna</option>${ctx.credores.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select></label>` : ''}
      <textarea class="in mono" name="csv" rows="8" placeholder="documento;nome;whatsapp;valor;vencimento&#10;12345678909;Maria Souza;11999990000;150,00;10/11/2026"></textarea></div>`,
    aoAbrir: (f) => $('#arq', f).addEventListener('change', async (ev) => { const a = ev.target.files[0]; if (a) f.csv.value = await a.text(); }),
    botoes: [{ texto: 'Importar', acao: (f) => api.post(E('/clientes/importar'), f) }],
  });
  if (!r) return;
  aviso(`${num(r.clientes)} clientes novos e ${num(r.titulos)} faturas importadas.`);
  if (r.erros.length) modal({ titulo: 'Linhas com problema', corpo: html`<ul class="cinza">${r.erros.map((x) => html`<li>${x}</li>`)}</ul>` });
  depois?.();
}

/** Fila do cobrador: quem cobrar agora, por prioridade. */
export async function fila(el, rota) {
  const ctx = estado.ctx;
  const sup = pode(PERFIS.SUPERVISAO);
  const cob = rota.params?.cobrador ?? '';
  const [lista, tarefas] = await Promise.all([api.get(E(`/fila-trabalho${qs({ cobrador: cob })}`)), api.get(E('/tarefas?minhas=1'))]);
  const hoje = new Date().toISOString().slice(0, 10);
  const deHoje = tarefas.filter((t) => t.vencimento <= hoje);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Operação</span><h1>Minha fila</h1><p>Ordenada por valor × chance de pagamento, priorizando quem está há mais tempo sem contato. Clientes com promessa ou régua pausada ficam de fora.</p></div>
      <div class="acoes">${sup ? html`<select class="in" id="f-cob" style="height:38px"><option value="">Toda a equipe</option>${ctx.cobradores.map((u) => html`<option value="${u.id}" ${String(cob) === String(u.id) ? 'selected' : ''}>${u.nome}</option>`)}</select>` : ''}</div></div>
    <div class="grade g-21">
      <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>#</th><th>Cliente</th><th>Score</th><th class="num">Vencido</th><th class="num">Atraso</th><th>Último contato</th><th></th></tr></thead><tbody>
        ${lista.length ? lista.map((c, i) => html`<tr class="clicavel" data-id="${c.id}"><td class="cinza"><b>${i + 1}</b></td>
          <td><div style="display:flex;gap:10px;align-items:center"><span class="avatar" style="width:32px;height:32px;font-size:11px;cursor:inherit">${iniciais(c.nome)}</span><div><div class="nome">${c.nome}</div><div class="meta">${fone(c.whatsapp) || 'sem WhatsApp'} · ${c.cobrador ?? '—'}</div></div></div></td>
          <td>${score(c.score)}</td><td class="num valor-alto">${moeda(c.vencido)}</td><td class="num">${c.atraso} d</td><td class="cinza">${relativo(c.ultimo_contato_em)}</td><td class="acao"><button class="btn peq pri">Cobrar ${icone('raio')}</button></td></tr>`)
        : html`<tr><td colspan="7">${vazio('Fila vazia. Bom trabalho!', 'check')}</td></tr>`}</tbody></table></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Tarefas para hoje</h3><p class="sub">${deHoje.length} pendentes</p></div></div>
        ${deHoje.length ? deHoje.slice(0, 12).map((t) => html`<div class="feed-l" style="grid-template-columns:30px 1fr"><span class="bola">${icone('tarefa')}</span><div><p><b>${t.titulo}</b></p><small>${t.cliente ?? ''} · ${t.vencimento < hoje ? 'atrasada' : 'hoje'}</small></div></div>`) : vazio('Nada para hoje.', 'check')}</div>
    </div>`);
  $$('tr[data-id]', el).forEach((tr) => tr.addEventListener('click', () => abrirCliente(Number(tr.dataset.id), () => fila(el, rota))));
  $('#f-cob', el)?.addEventListener('change', (ev) => { location.hash = `#/e/${estado.eid}/fila${ev.target.value ? `?cobrador=${ev.target.value}` : ''}`; });
}
