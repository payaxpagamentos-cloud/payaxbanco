/* Atendimento: caixa de entrada do WhatsApp, com a dívida do cliente ao lado e respostas por modelo. */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, moeda, hora, dataHora, relativo, fone, score, etiqueta, vazio, aviso, iniciais, copiar } from '../ui.js';
import { estado, E, atualizarBadges } from '../app.js';
import { abrirCliente, modelos } from './cliente.js';

let filtroConv = '';
let ativo = null;
let relogio = null;

export async function atendimento(el) {
  clearInterval(relogio);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">WhatsApp</span><h1>Atendimento</h1><p>Respostas dos clientes às cobranças, em tempo real. Provedor: <b>${({ simulado: 'Simulado (demonstração)', oficial: 'WhatsApp oficial (Meta Cloud API)', evolution: 'Evolution API', zapi: 'Z-API' })[estado.ctx.config.whatsapp]}</b></p></div>
      <div class="acoes"><div class="pilulas" id="f"><button data-f="" class="${filtroConv === '' ? 'ativo' : ''}">Todas</button><button data-f="nao_lidas" class="${filtroConv === 'nao_lidas' ? 'ativo' : ''}">Não lidas</button><button data-f="respondidas" class="${filtroConv === 'respondidas' ? 'ativo' : ''}">Responderam</button></div></div></div>
    <div class="inbox"><div class="inbox-lista" id="lista"></div><div class="chat" id="chat">${vazio('Escolha uma conversa.', 'chat')}</div><aside class="chat-lado" id="lado"></aside></div>`);
  $$('#f button', el).forEach((b) => b.addEventListener('click', () => { filtroConv = b.dataset.f; $$('#f button', el).forEach((x) => x.classList.toggle('ativo', x === b)); lista(el); }));
  await lista(el);
  if (ativo) abrir(el, ativo);
  relogio = setInterval(() => { if (!document.body.contains(el) || !$('#lista', el)) { clearInterval(relogio); return; } lista(el, true); if (ativo) abrir(el, ativo, true); }, 15000);
}

async function lista(el, silencioso) {
  const convs = await api.get(E(`/conversas${filtroConv ? `?filtro=${filtroConv}` : ''}`));
  const box = $('#lista', el);
  if (!box) return;
  const topo = box.scrollTop;
  pintar(box, convs.length ? convs.map((c) => html`<div class="conv ${c.id === ativo ? 'ativo' : ''}" data-id="${c.id}">
    <span class="av">${iniciais(c.nome)}</span><div class="txt"><b>${c.nome}<span>${relativo(c.criado_em)}</span></b><p>${c.direcao === 'saida' ? '✓ ' : ''}${c.ultima}</p><small class="cinza">${moeda(c.vencido)} vencido · ${c.cobrador ?? 'sem cobrador'}</small></div>
    ${c.nao_lidas ? html`<span class="n">${c.nao_lidas}</span>` : ''}</div>`) : vazio('Nenhuma conversa.', 'chat'));
  if (silencioso) box.scrollTop = topo;
  $$('.conv', box).forEach((c) => c.addEventListener('click', () => { ativo = Number(c.dataset.id); $$('.conv', box).forEach((x) => x.classList.toggle('ativo', x === c)); c.querySelector('.n')?.remove(); abrir(el, ativo); }));
}

async function abrir(el, id, silencioso) {
  const d = await api.get(E(`/conversas/${id}`));
  if (id !== ativo || !$('#chat', el)) return;
  const c = d.cliente;
  const chat = $('#chat', el);
  const rascunho = $('#txt', chat)?.value ?? '';
  pintar(chat, html`
    <div class="chat-topo"><span class="avatar" style="cursor:default">${iniciais(c.nome)}</span><div><b>${c.nome}</b><div class="cinza" style="font-size:12px">${fone(c.whatsapp)} ${c.opt_out ? html` · <span class="vermelho-txt">pediu para não receber mensagens</span>` : ''}</div></div>
      <button class="btn peq fantasma" style="margin-left:auto" id="b-ficha">${icone('olho')} Ficha completa</button></div>
    <div class="chat-msgs" id="msgs">${d.mensagens.length ? d.mensagens.map((m) => html`<div class="bolha ${m.direcao === 'entrada' ? 'entrada' : 'saida'} ${m.status === 'falha' ? 'falha' : ''}">${m.direcao === 'saida' ? html`<div class="auto">${m.usuario ?? 'Automático'}${m.wa_template ? ` · modelo ${m.wa_template}` : ''}</div>` : ''}${m.conteudo}<small>${dataHora(m.criado_em)}${m.direcao === 'saida' ? html` · ${m.status === 'lida' ? '✓✓ lida' : m.status === 'entregue' ? '✓✓' : m.status === 'falha' ? `falhou: ${m.erro ?? ''}` : m.status === 'fila' ? 'na fila' : '✓'}` : ''}</small></div>`) : vazio('Sem mensagens.')}</div>
    ${d.janela_aberta ? '' : html`<div class="nota alerta" style="margin:0 12px 8px">Janela de 24 h fechada (WhatsApp oficial): só é possível enviar um modelo aprovado pela Meta até o cliente responder.</div>`}
    <form class="chat-envio" id="envio">
      <select class="in" id="modelo" style="width:170px;height:42px" aria-label="Modelo"><option value="">Modelo…</option></select>
      <textarea class="in" id="txt" placeholder="${d.janela_aberta ? 'Digite a resposta (Enter envia, Shift+Enter quebra a linha)' : 'Escolha um modelo aprovado'}" ${d.janela_aberta ? '' : 'disabled'}></textarea>
      <button class="btn wpp" style="height:42px">${icone('enviar')}</button></form>`);
  const msgs = $('#msgs', chat);
  msgs.scrollTop = msgs.scrollHeight;
  $('#txt', chat).value = rascunho;
  const lst = (await modelos()).filter((m) => m.canal === 'whatsapp' && (d.janela_aberta || m.wa_template));
  pintar($('#modelo', chat), html`<option value="">Modelo…</option>${lst.map((m) => html`<option value="${m.id}">${m.nome}</option>`)}`);
  $('#b-ficha', chat).onclick = () => abrirCliente(c.id, () => abrir(el, id));
  const enviar = async () => {
    const mod = Number($('#modelo', chat).value) || null;
    const texto = $('#txt', chat).value.trim();
    if (!mod && !texto) return;
    try {
      await api.post(E(`/clientes/${c.id}/mensagens`), mod ? { canal: 'whatsapp', modelo_id: mod } : { canal: 'whatsapp', texto });
      $('#txt', chat).value = '';
      await abrir(el, id);
      atualizarBadges();
    } catch (e) { aviso(e.message, 'erro'); }
  };
  $('#envio', chat).addEventListener('submit', (ev) => { ev.preventDefault(); enviar(); });
  $('#txt', chat).addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); enviar(); } });
  if (!silencioso) atualizarBadges();

  const r = d.resumo;
  pintar($('#lado', el), html`
    <div><div class="cinza" style="font-size:13px;font-weight:500">Devido hoje</div><div style="font-size:28px;font-weight:700;letter-spacing:-.03em" class="valor-alto">${moeda(r.atualizado_vencido)}</div>
      <div class="cinza" style="font-size:12px">${r.qtd_vencidos} faturas vencidas · maior atraso ${r.maior_atraso} dias</div></div>
    <div>${score(c.score)}</div>
    <div class="cartao" style="padding:12px 14px"><h3 style="margin-bottom:8px">Faturas em aberto</h3>${r.titulos.slice(0, 6).map((t) => html`<div style="display:flex;justify-content:space-between;font-size:12.5px;padding:4px 0;border-bottom:1px solid var(--linha)"><span>${t.vencimento.split('-').reverse().join('/')}${t.acordo_id ? ' (acordo)' : ''}</span><b>${moeda(t.total)}</b></div>`)}</div>
    <button class="btn pri" id="l-acordo">${icone('acordo')} Negociar acordo</button>
    <button class="btn" id="l-link">${icone('pix')} Copiar link de pagamento</button>
    <button class="btn fantasma" id="l-enviar-link">${icone('enviar')} Enviar link no chat</button>`);
  $('#l-acordo', el).onclick = () => abrirCliente(c.id, () => abrir(el, id));
  $('#l-link', el).onclick = () => copiar(c.link_portal);
  $('#l-enviar-link', el).onclick = () => { $('#txt', chat).value = `Olá ${c.nome.split(' ')[0]}! Para regularizar com desconto e pagar no PIX, acesse: ${c.link_portal}`; $('#txt', chat).focus(); };
}
export { hora, etiqueta };
