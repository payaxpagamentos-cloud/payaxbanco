/* Negativações (SPC, Boa Vista, Serasa), ofertas públicas de negociação nos birôs e notificações extrajudiciais. */
import { api, BASE } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, pct, data, dataHora, doc, etiqueta, vazio, aviso, modal, confirmar, BUREAUS } from '../ui.js';
import { estado, E, pode, PERFIS } from '../app.js';
import { abrirCliente } from './cliente.js';

const filtros = { neg: { status: '', bureau: '' }, of: { status: '', bureau: '' } };
const pilulas = (id, opcoes, atual) => html`<div class="pilulas" id="${id}">${Object.entries(opcoes).map(([k, t]) => html`<button data-v="${k}" class="${k === atual ? 'ativo' : ''}">${t}</button>`)}</div>`;
const ligarPilulas = (el, id, fn) => $$(`#${id} button`, el).forEach((b) => b.addEventListener('click', () => { $$(`#${id} button`, el).forEach((x) => x.classList.toggle('ativo', x === b)); fn(b.dataset.v); }));

export async function negativacoes(el) {
  const f = filtros.neg;
  const lista = await api.get(E(`/negativacoes?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`));
  const todos = f.status || f.bureau ? await api.get(E('/negativacoes')) : lista;
  const cont = (st) => todos.filter((n) => n.status === st).length;
  const valor = (st) => todos.filter((n) => n.status === st).reduce((s, n) => s + n.valor_centavos, 0);
  const sup = pode(PERFIS.SUPERVISAO);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Birôs de crédito</span><h1>Negativações</h1><p>SPC Brasil, Boa Vista (SCPC) e Serasa. Aviso prévio obrigatório, inclusão automática após o prazo e baixa automática quando o cliente paga ou fecha acordo.</p></div>
      <div class="acoes">${pode(PERFIS.GESTAO) ? html`<button class="btn" id="b-proc">${icone('play')} Processar agora</button>` : ''}<button class="btn" id="b-carteira">${icone('carteira')} Negativar pela carteira</button></div></div>
    <div class="grade g4 anima" style="margin-bottom:16px">
      <div class="cartao kpi vermelho"><span class="ico">${icone('negativar')}</span><div class="rot">Negativados agora</div><div class="val" data-contar="${cont('incluida')}">${num(cont('incluida'))}</div><div class="det"><b>${moedaCurta(valor('incluida'))}</b></div></div>
      <div class="cartao kpi"><span class="ico">${icone('relogio')}</span><div class="rot">No prazo de aviso</div><div class="val">${num(cont('aguardando_prazo'))}</div><div class="det">incluem sozinhos se não pagarem</div></div>
      <div class="cartao kpi ciano"><span class="ico">${icone('sistema')}</span><div class="rot">Baixa pendente</div><div class="val">${num(cont('baixa_pendente'))}</div><div class="det">enviadas ao birô</div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('check')}</span><div class="rot">Baixadas</div><div class="val">${num(cont('baixada'))}</div><div class="det"><b>${moedaCurta(valor('baixada'))}</b> regularizados</div></div>
    </div>
    <div class="filtros">${pilulas('f-st', { '': 'Todas', aguardando_prazo: 'Aguardando prazo', incluida: 'Negativados', baixa_pendente: 'Baixa pendente', baixada: 'Baixados', falha: 'Falhas' }, f.status)}
      ${pilulas('f-b', { '': 'Todos os birôs', ...BUREAUS }, f.bureau)}</div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Cliente</th><th>Birô</th><th>Fatura</th><th class="num">Valor</th><th>Aviso</th><th>Inclusão</th><th>Protocolo</th><th>Situação</th><th></th></tr></thead><tbody>
      ${lista.length ? lista.map((n) => html`<tr class="clicavel" data-cli="${n.cliente_id}"><td><div class="nome">${n.cliente}</div><div class="meta">${doc(n.documento)}</div></td><td><b>${BUREAUS[n.bureau]}</b></td>
        <td><div>${n.titulo ?? '—'}</div><div class="meta">venc. ${data(n.vencimento)} · ${n.titulo_status}</div></td><td class="num">${moeda(n.valor_centavos)}</td><td>${data(n.notificado_em)}</td>
        <td>${n.incluida_em ? data(n.incluida_em) : n.status === 'aguardando_prazo' ? html`<span class="cinza">prevista ${data(n.incluir_em)}</span>` : '—'}</td><td class="mono">${n.protocolo ?? '—'}</td>
        <td>${etiqueta(n.status)}${n.erro ? html`<div class="meta vermelho-txt" title="${n.erro}">${n.erro.slice(0, 40)}</div>` : ''}${n.motivo_baixa ? html`<div class="meta">${n.motivo_baixa}</div>` : ''}</td>
        <td class="acao">${sup && ['incluida', 'aguardando_prazo'].includes(n.status) ? html`<button class="btn peq fantasma" data-baixa="${n.id}">${n.status === 'incluida' ? 'Baixar' : 'Cancelar'}</button>` : ''}</td></tr>`)
      : html`<tr><td colspan="9">${vazio('Nenhuma negativação neste filtro.', 'negativar')}</td></tr>`}</tbody></table></div></div>`);
  ligarPilulas(el, 'f-st', (v) => { f.status = v; negativacoes(el); });
  ligarPilulas(el, 'f-b', (v) => { f.bureau = v; negativacoes(el); });
  $$('[data-cli]', el).forEach((tr) => tr.addEventListener('click', (ev) => { if (!ev.target.closest('button')) abrirCliente(Number(tr.dataset.cli), () => negativacoes(el)); }));
  $$('[data-baixa]', el).forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Baixa da negativação', corpo: html`<label class="campo"><span>Motivo</span><select class="in" name="motivo"><option>Pagamento da dívida</option><option>Acordo firmado</option><option>Solicitação do credor</option><option>Cobrança indevida</option></select></label>`,
      botoes: [{ texto: 'Pedir baixa', acao: async (d) => { await api.post(E(`/negativacoes/${b.dataset.baixa}/baixa`), d); return true; } }] });
    if (ok) { aviso('Baixa solicitada.'); negativacoes(el); }
  }));
  $('#b-proc', el)?.addEventListener('click', async () => { try { const r = await api.post(E('/negativacoes/processar')); aviso(`Processado: ${num(r.incluidas ?? 0)} inclusões e ${num(r.baixadas ?? 0)} baixas.`); negativacoes(el); } catch (e) { aviso(e.message, 'erro'); } });
  $('#b-carteira', el).addEventListener('click', () => { location.hash = `#/e/${estado.eid}/carteira?situacao=inadimplente`; aviso('Filtre e selecione os clientes, depois use "Negativar" na barra de seleção.'); });
}

export async function ofertas(el) {
  const f = filtros.of;
  const lista = await api.get(E(`/ofertas?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`));
  const todos = f.status || f.bureau ? await api.get(E('/ofertas')) : lista;
  const sup = pode(PERFIS.SUPERVISAO);
  const por = (b, st) => todos.filter((o) => o.bureau === b && (!st || st.includes(o.status)));
  const fechados = todos.filter((o) => ['acordo', 'paga'].includes(o.status));
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Birôs de crédito</span><h1>Ofertas públicas de negociação</h1><p>Sua oferta aparece para o cliente no Serasa Recupera (Limpa Nome), no SPC e na Boa Vista (Acordo Certo). Ele negocia sozinho no app do birô e o acordo cai aqui pelo webhook.</p></div>
      <div class="acoes"><button class="btn" id="b-carteira">${icone('carteira')} Publicar pela carteira</button></div></div>
    <div class="grade g4 anima" style="margin-bottom:16px">
      ${Object.entries(BUREAUS).map(([b, nome]) => html`<div class="cartao kpi"><span class="ico" style="background:rgba(0,168,136,.12);color:var(--s3)">${icone('oferta')}</span><div class="rot">${nome}</div><div class="val">${num(por(b, ['publicada']).length)}</div>
        <div class="det"><span>no ar</span><span><b>${num(por(b, ['acordo', 'paga']).length)}</b> acordos</span></div></div>`)}
      <div class="cartao kpi verde"><span class="ico">${icone('acordo')}</span><div class="rot">Fechadas pelos birôs</div><div class="val">${num(fechados.length)}</div><div class="det"><b>${moedaCurta(fechados.reduce((s, o) => s + o.valor_oferta_centavos, 0))}</b> negociados</div></div>
    </div>
    <div class="filtros">${pilulas('f-st', { '': 'Todas', publicada: 'No ar', acordo: 'Acordo fechado', paga: 'Pagas', retirada: 'Retiradas', falha: 'Falhas' }, f.status)}${pilulas('f-b', { '': 'Todos os birôs', ...BUREAUS }, f.bureau)}</div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Cliente</th><th>Birô</th><th class="num">Dívida</th><th class="num">Oferta</th><th>Desconto</th><th>Parcelas</th><th>Validade</th><th>Protocolo</th><th>Situação</th><th></th></tr></thead><tbody>
      ${lista.length ? lista.map((o) => html`<tr class="clicavel" data-cli="${o.cliente_id}"><td><div class="nome">${o.cliente}</div><div class="meta">${doc(o.documento)}</div></td><td><b>${BUREAUS[o.bureau]}</b></td>
        <td class="num">${moeda(o.valor_original_centavos)}</td><td class="num"><b class="verde-txt">${moeda(o.valor_oferta_centavos)}</b></td><td>${pct(o.desconto_bp, 0)}</td><td>até ${o.parcelas_max}x</td><td>${data(o.validade)}</td><td class="mono">${o.protocolo ?? '—'}</td>
        <td>${etiqueta(o.status)}${o.erro ? html`<div class="meta vermelho-txt">${o.erro.slice(0, 40)}</div>` : ''}</td><td class="acao">${sup && o.status === 'publicada' ? html`<button class="btn peq fantasma" data-retirar="${o.id}">Retirar</button>` : ''}</td></tr>`)
      : html`<tr><td colspan="10">${vazio('Nenhuma oferta neste filtro.', 'oferta')}</td></tr>`}</tbody></table></div></div>`);
  ligarPilulas(el, 'f-st', (v) => { f.status = v; ofertas(el); });
  ligarPilulas(el, 'f-b', (v) => { f.bureau = v; ofertas(el); });
  $$('[data-cli]', el).forEach((tr) => tr.addEventListener('click', (ev) => { if (!ev.target.closest('button')) abrirCliente(Number(tr.dataset.cli), () => ofertas(el)); }));
  $$('[data-retirar]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmar('Retirar oferta', 'A oferta deixa de aparecer para o cliente no birô.', 'Retirar', 'perigo'))) return;
    await api.post(E(`/ofertas/${b.dataset.retirar}/retirar`)).catch((e) => aviso(e.message, 'erro'));
    ofertas(el);
  }));
  $('#b-carteira', el).addEventListener('click', () => { location.hash = `#/e/${estado.eid}/carteira?situacao=inadimplente`; aviso('Selecione os clientes e use "Oferta birôs" na barra de seleção.'); });
}

export async function notificacoes(el) {
  const lista = await api.get(E('/notificacoes'));
  const lidas = lista.filter((n) => n.lida_em).length;
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Extrajudicial</span><h1>Notificações extrajudiciais</h1><p>Documentos numerados, com hash SHA-256 de integridade, enviados por WhatsApp e e-mail. A abertura do link registra data, hora e IP (comprovação de ciência).</p></div>
      <div class="acoes"><button class="btn" id="b-modelos">${icone('modelo')} Modelos</button><button class="btn" id="b-carteira">${icone('carteira')} Emitir pela carteira</button></div></div>
    <div class="grade g3 anima" style="margin-bottom:16px">
      <div class="cartao kpi violeta"><span class="ico">${icone('documento')}</span><div class="rot">Emitidas</div><div class="val" data-contar="${lista.length}">${num(lista.length)}</div><div class="det"><b>${moedaCurta(lista.reduce((s, n) => s + n.valor_centavos, 0))}</b> notificados</div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('olho')}</span><div class="rot">Lidas (ciência)</div><div class="val">${num(lidas)}</div><div class="det"><b>${lista.length ? pct(Math.round((lidas * 10000) / lista.length), 0) : '0%'}</b> de leitura</div></div>
      <div class="cartao kpi ciano"><span class="ico">${icone('chat')}</span><div class="rot">Enviadas por WhatsApp</div><div class="val">${num(lista.filter((n) => n.enviada_whatsapp_em).length)}</div><div class="det"><b>${num(lista.filter((n) => n.enviada_email_em).length)}</b> por e-mail</div></div>
    </div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Número</th><th>Cliente</th><th>Documento</th><th class="num">Valor</th><th>Emitida</th><th>Envio</th><th>Leitura</th><th></th></tr></thead><tbody>
      ${lista.length ? lista.map((n) => html`<tr><td class="mono">${n.numero}</td><td><div class="nome">${n.cliente}</div><div class="meta">${doc(n.documento)}</div></td><td>${n.titulo}</td><td class="num">${moeda(n.valor_centavos)}</td><td>${data(n.criado_em)}<div class="meta">${n.usuario ?? 'Régua'}</div></td>
        <td>${n.enviada_whatsapp_em ? html`<span class="tag">WhatsApp</span>` : ''}${n.enviada_email_em ? html`<span class="tag">E-mail</span>` : ''}</td><td>${n.lida_em ? html`<span class="bdg verde">${dataHora(n.lida_em)}</span>` : html`<span class="bdg">Não lida</span>`}</td>
        <td class="acao"><a class="btn peq fantasma" href="${BASE}/n/${n.token}" target="_blank" rel="noopener">${icone('olho')}</a><button class="btn peq fantasma" data-reenviar="${n.id}" title="Reenviar">${icone('enviar')}</button></td></tr>`)
      : html`<tr><td colspan="8">${vazio('Nenhuma notificação emitida.', 'documento')}</td></tr>`}</tbody></table></div></div>`);
  $('#b-modelos', el).addEventListener('click', () => { location.hash = `#/e/${estado.eid}/modelos`; });
  $('#b-carteira', el).addEventListener('click', () => { location.hash = `#/e/${estado.eid}/carteira?situacao=inadimplente`; aviso('Selecione os clientes e use "Notificação" na barra de seleção.'); });
  $$('[data-reenviar]', el).forEach((b) => b.addEventListener('click', async () => { try { const r = await api.post(E(`/notificacoes/${b.dataset.reenviar}/reenviar`)); aviso(`Reenviada: ${r.canais.join(', ') || 'nenhum canal disponível'}.`); notificacoes(el); } catch (e) { aviso(e.message, 'erro'); } }));
}
