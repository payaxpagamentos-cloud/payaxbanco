/* Ficha 360 do cliente (gaveta lateral) e todas as ações de cobrança sobre ele. */
import { api, BASE } from '../api.js';
import { html, pintar, $, $$, icone, moeda, num, pct, data, dataHora, hora, relativo, doc, fone, hojeISO, etiqueta, score, vazio, copiar, aviso, modal, confirmar, gaveta, fecharGaveta, reais, BUREAUS, esc } from '../ui.js';
import { estado, E, pode, PERFIS, atualizarBadges } from '../app.js';

const ICONE_OC = { pagamento: 'dinheiro', acordo: 'acordo', promessa: 'relogio', negativacao: 'negativar', oferta: 'oferta', notificacao: 'documento', whatsapp: 'chat', ligacao: 'telefone', email: 'email', sms: 'sms', bloqueio: 'bloqueio', juridico: 'juridico', parceiro: 'parceiro', portal: 'pix', regua: 'regua', sistema: 'sistema', visita: 'usuario', nota: 'editar', ixc: 'integracao' };
const RESULTADOS = { contato: 'Falou com o cliente', sem_resposta: 'Sem resposta', numero_errado: 'Número errado', recusa: 'Recusou pagar', promessa: 'Prometeu pagar', acordo: 'Fechou acordo', retornar: 'Pediu retorno', falecido: 'Falecido', desconhece: 'Desconhece a dívida' };
let modelosCache = { eid: null, lista: null };
export async function modelos() {
  if (modelosCache.eid !== estado.eid) modelosCache = { eid: estado.eid, lista: await api.get(E('/modelos')) };
  return modelosCache.lista;
}
export const limparModelos = () => { modelosCache = { eid: null, lista: null }; };

let atual = null; // id do cliente aberto
let aoMudar = null; // callback da tela de trás (recarregar a lista)

/** Abre a ficha do cliente. depois(): chamado quando algo muda, para a tela atualizar. */
export async function abrirCliente(id, depois) {
  atual = id;
  if (depois !== undefined) aoMudar = depois;
  const g = gaveta(html`<div class="c360-topo"><div class="carregando-tela" style="width:100%;margin:0"></div></div>`);
  let d;
  try { d = await api.get(E(`/clientes/${id}`)); } catch (e) { pintar(g, html`<div class="vazio">${icone('alerta')}${e.message}</div>`); return; }
  if (atual !== id) return;
  desenhar(g, d);
}
const recarregar = async () => { if (atual) { await abrirCliente(atual); aoMudar?.(); } };

function desenhar(g, d) {
  const c = d.cliente;
  const r = d.resumo;
  const m = estado.ctx.modulos;
  const sup = pode(PERFIS.SUPERVISAO);
  const negAtiva = d.negativacoes.filter((n) => ['incluida', 'aguardando_prazo', 'baixa_pendente'].includes(n.status));
  const ofAtiva = d.ofertas.filter((o) => o.status === 'publicada');
  const acAtivo = d.acordos.find((a) => a.status === 'ativo');
  const prom = d.promessas.find((p) => p.status === 'pendente');
  const juridico = estado.ctx.empresa.modalidade === 'juridico';

  pintar(g, html`
    <div class="c360-topo">
      <div class="avatar" style="width:52px;height:52px;font-size:18px;border-radius:14px;cursor:default">${c.nome.split(' ').slice(0, 2).map((x) => x[0]).join('')}</div>
      <div style="flex:1;min-width:0">
        <h2>${c.nome}</h2>
        <div class="meta"><span>${doc(c.documento)}</span>${c.whatsapp ? html`<span>${icone('chat')} ${fone(c.whatsapp)}</span>` : ''}${c.cidade ? html`<span>${c.cidade}/${c.uf ?? ''}</span>` : ''}${c.contrato ? html`<span>Contrato ${c.contrato}</span>` : ''}</div>
        <div class="chips" style="margin-top:8px">${score(c.score)}
          ${negAtiva.some((n) => n.status === 'incluida') ? etiqueta('incluida') : ''}${acAtivo ? etiqueta('ativo', 'Em acordo') : ''}${prom ? etiqueta('pendente', `Promessa ${data(prom.data_prometida)}`) : ''}
          ${c.opt_out ? html`<span class="bdg vermelho">Não quer mensagens</span>` : ''}${c.pausado_ate && c.pausado_ate >= hojeISO() ? html`<span class="bdg amarelo">Régua pausada até ${data(c.pausado_ate)}</span>` : ''}
          ${c.status_acesso && m.ixc ? etiqueta(c.status_acesso) : ''}${c.parceiro ? html`<span class="bdg violeta">Com ${c.parceiro}</span>` : ''}
          ${String(c.tags || '').split(',').filter(Boolean).map((t) => html`<span class="tag">#${t}</span>`)}</div>
        <div class="cinza" style="font-size:12px;margin-top:6px">Cobrador: <b>${c.cobrador ?? 'sem cobrador'}</b>${c.credor ? html` · Credor: <b>${c.credor}</b>` : ''} · último contato ${relativo(c.ultimo_contato_em)}</div>
      </div>
      <button class="icone-btn" id="g-fechar" aria-label="Fechar">${icone('x')}</button>
    </div>
    <div class="c360-corpo">
      <div class="mini-kpis">
        <div><span>Devido hoje</span><b class="valor-alto">${moeda(r.atualizado_vencido)}</b></div>
        <div><span>Original vencido</span><b>${moeda(r.vencido)}</b></div>
        <div><span>Maior atraso</span><b>${r.maior_atraso} dias</b></div>
        <div><span>Faturas abertas</span><b>${r.qtd}</b></div>
      </div>
      <div class="acoes-rapidas">
        ${m.whatsapp ? html`<button class="btn wpp" data-a="mensagem">${icone('chat')} Mensagem</button>` : ''}
        <button class="btn" data-a="contato">${icone('telefone')} Registrar contato</button>
        ${m.acordos ? html`<button class="btn pri" data-a="acordo" ${r.qtd_vencidos ? '' : 'disabled'}>${icone('acordo')} Negociar acordo</button><button class="btn" data-a="promessa">${icone('relogio')} Promessa</button>` : ''}
        ${m.portal ? html`<button class="btn" data-a="link">${icone('pix')} Link de pagamento</button>` : ''}
        ${m.negativacao && sup ? html`<button class="btn" data-a="negativar" ${r.qtd_vencidos ? '' : 'disabled'}>${icone('negativar')} Negativar</button>` : ''}
        ${m.ofertas && sup ? html`<button class="btn" data-a="oferta" ${r.qtd_vencidos ? '' : 'disabled'}>${icone('oferta')} Oferta nos birôs</button>` : ''}
        ${m.notificacoes ? html`<button class="btn" data-a="notificacao">${icone('documento')} Notificação extrajudicial</button>` : ''}
        ${m.ixc && sup && c.ixc_id ? html`<button class="btn" data-a="ixc">${icone('bloqueio')} IXC: bloquear/liberar</button>` : ''}
        ${juridico ? html`<button class="btn" data-a="processo">${icone('juridico')} Abrir processo</button>` : ''}
        <button class="btn fantasma" data-a="tarefa">${icone('tarefa')} Tarefa</button>
        <button class="btn fantasma" data-a="editar">${icone('editar')} Editar</button>
      </div>
      <div class="abas" id="abas">
        <button data-aba="titulos" class="ativo">Faturas <span class="bdg sem">${d.titulos.length}</span></button>
        <button data-aba="historico">Histórico <span class="bdg sem">${d.ocorrencias.length}</span></button>
        <button data-aba="mensagens">Mensagens <span class="bdg sem">${d.mensagens.length}</span></button>
        <button data-aba="negociacao">Acordos e promessas</button>
        ${m.negativacao || m.ofertas || m.notificacoes ? html`<button data-aba="biros">Birôs e notificações ${negAtiva.length + ofAtiva.length ? html`<span class="bdg vermelho">${negAtiva.length + ofAtiva.length}</span>` : ''}</button>` : ''}
        ${juridico ? html`<button data-aba="processos">Processos <span class="bdg sem">${d.processos.length}</span></button>` : ''}
        <button data-aba="dados">Dados</button>
      </div>
      <div id="aba"></div>
    </div>`);

  $('#g-fechar', g).onclick = fecharGaveta;
  const abas = {
    titulos: () => html`<div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Fatura</th><th>Vencimento</th><th class="num">Valor</th><th class="num">Hoje</th><th>Situação</th><th></th></tr></thead><tbody>
      ${d.titulos.length ? d.titulos.map((t) => {
        const atraso = t.status === 'aberto' ? Math.max(0, Math.floor((Date.parse(hojeISO()) - Date.parse(t.vencimento)) / 864e5)) : 0;
        return html`<tr><td><div class="nome">${t.descricao || `Fatura #${t.id}`}</div><div class="meta">${t.acordo_id ? `Parcela ${t.parcela} do acordo #${t.acordo_id}` : t.origem}</div></td>
          <td>${data(t.vencimento)}${atraso ? html`<div class="meta vermelho-txt">${atraso} ${atraso === 1 ? 'dia' : 'dias'} de atraso</div>` : ''}</td><td class="num">${moeda(t.valor_centavos)}</td>
          <td class="num">${t.status === 'aberto' ? html`<b>${moeda(t.atualizado ?? t.valor_centavos)}</b>` : t.valor_pago_centavos ? moeda(t.valor_pago_centavos) : '—'}</td><td>${etiqueta(t.status)}</td>
          <td class="acao">${t.status === 'aberto' ? html`<button class="btn peq fantasma" data-pix="${t.id}" title="Gerar PIX copia e cola">${icone('pix')}</button><button class="btn peq fantasma" data-pagar="${t.id}">Baixar</button>${sup ? html`<button class="btn peq fantasma" data-cancelar="${t.id}" title="Cancelar fatura">${icone('x')}</button>` : ''}` : ''}</td></tr>`;
      }) : html`<tr><td colspan="6">${vazio('Nenhuma fatura.', 'dinheiro')}</td></tr>`}</tbody></table></div></div>
      ${sup ? html`<button class="btn peq fantasma" style="margin-top:10px" id="b-titulo">${icone('mais')} Lançar fatura</button>` : ''}`,
    historico: () => html`<div class="linha-tempo">${d.ocorrencias.length ? d.ocorrencias.map((o) => html`<div class="ev"><span class="bola ${o.tipo}">${icone(ICONE_OC[o.tipo] ?? 'sistema')}</span><div><p>${o.descricao}</p><small>${dataHora(o.criado_em)} · ${o.usuario ?? 'Sistema'}${o.resultado && RESULTADOS[o.resultado] ? ` · ${RESULTADOS[o.resultado]}` : ''}</small></div></div>`) : vazio('Sem histórico.')}</div>`,
    mensagens: () => html`<div class="chat-msgs" style="background:var(--fundo-2);border-radius:14px;max-height:520px">${d.mensagens.length ? d.mensagens.map((x) => html`<div class="bolha ${x.direcao === 'entrada' ? 'entrada' : 'saida'} ${x.status === 'falha' ? 'falha' : ''}">${x.direcao === 'saida' && !x.usuario ? html`<div class="auto">${x.etapa_id ? 'Régua' : x.campanha_id ? 'Campanha' : 'Automático'} · ${x.canal}</div>` : x.direcao === 'saida' ? html`<div class="auto">${x.usuario} · ${x.canal}</div>` : ''}${x.conteudo}<small>${dataHora(x.criado_em)} · ${etiqueta(x.status)}${x.erro ? ` ${x.erro}` : ''}</small></div>`) : vazio('Nenhuma mensagem trocada.', 'chat')}</div>`,
    negociacao: () => html`<div class="grade" style="gap:12px">
      <div class="cartao sem-pad"><div style="padding:14px 16px 0"><h3>Acordos</h3></div><div class="tabela-wrap"><table class="t"><thead><tr><th>Nº</th><th>Data</th><th>Origem</th><th class="num">Original</th><th class="num">Total</th><th>Parcelas</th><th>Situação</th><th></th></tr></thead><tbody>
        ${d.acordos.length ? d.acordos.map((a) => html`<tr><td>#${a.id}</td><td>${data(a.criado_em)}</td><td><span class="tag">${a.origem}</span></td><td class="num">${moeda(a.valor_original_centavos)}</td><td class="num"><b>${moeda(a.valor_total_centavos)}</b></td><td>${a.parcelas}x</td><td>${etiqueta(a.status)}</td>
          <td class="acao">${a.status === 'ativo' && sup ? html`<button class="btn peq fantasma" data-cancelar-acordo="${a.id}">Cancelar</button>` : ''}</td></tr>`) : html`<tr><td colspan="8">${vazio('Nenhum acordo.', 'acordo')}</td></tr>`}</tbody></table></div></div>
      <div class="cartao sem-pad"><div style="padding:14px 16px 0"><h3>Promessas</h3></div><div class="tabela-wrap"><table class="t"><thead><tr><th>Data prometida</th><th class="num">Valor</th><th>Quem registrou</th><th>Situação</th></tr></thead><tbody>
        ${d.promessas.length ? d.promessas.map((p) => html`<tr><td>${data(p.data_prometida)}</td><td class="num">${moeda(p.valor_centavos)}</td><td>${p.usuario ?? '—'}</td><td>${etiqueta(p.status)}</td></tr>`) : html`<tr><td colspan="4">${vazio('Nenhuma promessa.')}</td></tr>`}</tbody></table></div></div></div>`,
    biros: () => html`<div class="grade" style="gap:12px">
      ${m.negativacao ? html`<div class="cartao sem-pad"><div style="padding:14px 16px 0"><h3>Negativações</h3></div><div class="tabela-wrap"><table class="t"><thead><tr><th>Birô</th><th class="num">Valor</th><th>Aviso prévio</th><th>Inclusão</th><th>Protocolo</th><th>Situação</th><th></th></tr></thead><tbody>
        ${d.negativacoes.length ? d.negativacoes.map((n) => html`<tr><td><b>${BUREAUS[n.bureau]}</b></td><td class="num">${moeda(n.valor_centavos)}</td><td>${data(n.notificado_em)}</td><td>${n.incluida_em ? data(n.incluida_em) : html`<span class="cinza">prevista ${data(n.incluir_em)}</span>`}</td><td class="mono">${n.protocolo ?? '—'}</td><td>${etiqueta(n.status)}${n.erro ? html`<div class="meta vermelho-txt">${n.erro}</div>` : ''}</td>
          <td class="acao">${['incluida', 'aguardando_prazo'].includes(n.status) && sup ? html`<button class="btn peq fantasma" data-baixa="${n.id}">${n.status === 'incluida' ? 'Dar baixa' : 'Cancelar'}</button>` : ''}</td></tr>`) : html`<tr><td colspan="7">${vazio('Nunca foi negativado.', 'negativar')}</td></tr>`}</tbody></table></div></div>` : ''}
      ${m.ofertas ? html`<div class="cartao sem-pad"><div style="padding:14px 16px 0"><h3>Ofertas públicas de negociação</h3><p class="sub">Serasa Recupera / Limpa Nome, SPC e Boa Vista</p></div><div class="tabela-wrap"><table class="t"><thead><tr><th>Birô</th><th class="num">Dívida</th><th class="num">Oferta</th><th>Desconto</th><th>Parcelas</th><th>Validade</th><th>Situação</th><th></th></tr></thead><tbody>
        ${d.ofertas.length ? d.ofertas.map((o) => html`<tr><td><b>${BUREAUS[o.bureau]}</b></td><td class="num">${moeda(o.valor_original_centavos)}</td><td class="num"><b class="verde-txt">${moeda(o.valor_oferta_centavos)}</b></td><td>${pct(o.desconto_bp, 0)}</td><td>até ${o.parcelas_max}x</td><td>${data(o.validade)}</td><td>${etiqueta(o.status)}</td>
          <td class="acao">${o.status === 'publicada' && sup ? html`<button class="btn peq fantasma" data-retirar="${o.id}">Retirar</button>` : ''}</td></tr>`) : html`<tr><td colspan="8">${vazio('Nenhuma oferta publicada.', 'oferta')}</td></tr>`}</tbody></table></div></div>` : ''}
      ${m.notificacoes ? html`<div class="cartao sem-pad"><div style="padding:14px 16px 0"><h3>Notificações extrajudiciais</h3></div><div class="tabela-wrap"><table class="t"><thead><tr><th>Nº</th><th>Documento</th><th>Emitida</th><th>Envio</th><th>Leitura</th><th></th></tr></thead><tbody>
        ${d.notificacoes.length ? d.notificacoes.map((n) => html`<tr><td class="mono">${n.numero}</td><td>${n.titulo}</td><td>${data(n.criado_em)}</td><td>${n.enviada_whatsapp_em ? html`<span class="tag">WhatsApp</span>` : ''}${n.enviada_email_em ? html`<span class="tag">E-mail</span>` : ''}</td><td>${n.lida_em ? html`<span class="bdg verde">Lida ${dataHora(n.lida_em)}</span>` : html`<span class="bdg">Não lida</span>`}</td>
          <td class="acao"><a class="btn peq fantasma" href="${BASE}/n/${n.token}" target="_blank" rel="noopener">${icone('olho')} Ver</a></td></tr>`) : html`<tr><td colspan="6">${vazio('Nenhuma notificação emitida.', 'documento')}</td></tr>`}</tbody></table></div></div>` : ''}
    </div>`,
    processos: () => html`<div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Número</th><th>Tipo</th><th>Fase</th><th>Próximo prazo</th><th class="num">Valor da causa</th></tr></thead><tbody>
      ${d.processos.length ? d.processos.map((p) => html`<tr class="clicavel" data-proc="${p.id}"><td class="mono">${p.numero ?? `#${p.id}`}</td><td>${p.tipo}</td><td>${etiqueta(p.fase)}</td><td>${p.proximo_prazo ? `${data(p.proximo_prazo)} · ${p.proximo_prazo_desc ?? ''}` : '—'}</td><td class="num">${moeda(p.valor_causa_centavos)}</td></tr>`) : html`<tr><td colspan="5">${vazio('Nenhum processo.', 'juridico')}</td></tr>`}</tbody></table></div></div>`,
    dados: () => html`<div class="cartao"><dl class="kv">
      <dt>E-mail</dt><dd>${c.email ?? '—'}</dd><dt>Telefone</dt><dd>${fone(c.telefone) || '—'}</dd><dt>WhatsApp</dt><dd>${fone(c.whatsapp) || '—'}</dd>
      <dt>Endereço</dt><dd>${[c.endereco, c.numero, c.bairro, c.cidade, c.uf, c.cep].filter(Boolean).join(', ') || '—'}</dd><dt>Plano</dt><dd>${c.plano ?? '—'}</dd>
      <dt>Link do portal</dt><dd><span class="mono">${c.link_portal}</span></dd>${c.ixc_id ? html`<dt>ID no IXC</dt><dd>${c.ixc_id}</dd>` : ''}<dt>Observações</dt><dd>${c.observacoes ?? '—'}</dd><dt>Cliente desde</dt><dd>${data(c.criado_em)}</dd></dl></div>`,
  };
  const trocar = (nome) => {
    $$('#abas button', g).forEach((b) => b.classList.toggle('ativo', b.dataset.aba === nome));
    pintar($('#aba', g), abas[nome]());
    ligarAba(g, d);
    if (nome === 'mensagens') { const box = $('.chat-msgs', g); box.scrollTop = box.scrollHeight; }
  };
  $$('#abas button', g).forEach((b) => b.addEventListener('click', () => trocar(b.dataset.aba)));
  trocar('titulos');
  $$('[data-a]', g).forEach((b) => b.addEventListener('click', () => ACOES[b.dataset.a](d)));
}

function ligarAba(g, d) {
  const id = d.cliente.id;
  $$('[data-pix]', g).forEach((b) => b.addEventListener('click', async () => {
    const r = await api.get(E(`/titulos/${b.dataset.pix}/pix`)).catch((e) => aviso(e.message, 'erro'));
    if (!r) return;
    modal({ titulo: `PIX de ${moeda(r.valor)}`, corpo: html`<p class="cinza" style="margin-top:0">Código copia e cola com multa e juros até hoje.</p><div class="codigo">${r.codigo}</div>`, botoes: [{ texto: 'Copiar código', acao: () => { copiar(r.codigo); return true; } }] });
  }));
  $$('[data-pagar]', g).forEach((b) => b.addEventListener('click', async () => {
    const t = d.titulos.find((x) => x.id === Number(b.dataset.pagar));
    const ok = await modal({ titulo: 'Registrar pagamento', corpo: html`<div class="form"><p class="cinza" style="margin:0">${t.descricao || `Fatura #${t.id}`} · vencimento ${data(t.vencimento)}</p>
      <div class="linha"><label class="campo"><span>Valor pago (R$)</span><input class="in" name="valor" value="${reais(t.atualizado ?? t.valor_centavos)}"></label><label class="campo"><span>Data</span><input class="in" type="date" name="data" value="${hojeISO()}"></label>
      <label class="campo"><span>Forma</span><select class="in" name="forma"><option value="pix">PIX</option><option value="boleto">Boleto</option><option value="cartao">Cartão</option><option value="dinheiro">Dinheiro</option><option value="transferencia">Transferência</option><option value="judicial">Depósito judicial</option></select></label></div>
      <p class="nota" style="margin:0">A comissão é calculada para o cobrador da carteira conforme a faixa de atraso. Negativações deste cliente recebem baixa automática quando não restar dívida vencida.</p></div>`,
      botoes: [{ texto: 'Confirmar pagamento', acao: async (f) => { await api.post(E(`/titulos/${t.id}/pagamento`), f); return true; } }] });
    if (ok) { aviso('Pagamento registrado.'); recarregar(); }
  }));
  $$('[data-cancelar]', g).forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Cancelar fatura', corpo: html`<label class="campo"><span>Motivo</span><input class="in" name="motivo" required></label>`, botoes: [{ texto: 'Cancelar fatura', classe: 'perigo', acao: async (f) => { await api.post(E(`/titulos/${b.dataset.cancelar}/cancelar`), f); return true; } }] });
    if (ok) recarregar();
  }));
  $('#b-titulo', g)?.addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Lançar fatura', corpo: html`<div class="form"><label class="campo"><span>Descrição</span><input class="in" name="descricao" placeholder="Mensalidade 12/2026"></label>
      <div class="linha"><label class="campo"><span>Valor (R$)</span><input class="in" name="valor"></label><label class="campo"><span>Vencimento</span><input class="in" type="date" name="vencimento"></label></div>
      <label class="campo"><span>Linha digitável do boleto (opcional)</span><input class="in" name="linha_digitavel"></label><label class="campo"><span>Link do boleto (opcional)</span><input class="in" name="link_boleto"></label></div>`,
      botoes: [{ texto: 'Lançar', acao: async (f) => { await api.post(E(`/clientes/${id}/titulos`), f); return true; } }] });
    if (ok) recarregar();
  });
  $$('[data-cancelar-acordo]', g).forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ titulo: `Cancelar acordo #${b.dataset.cancelarAcordo}`, corpo: html`<p class="cinza" style="margin-top:0">As faturas originais voltam a ficar em aberto e a régua retoma.</p><label class="campo"><span>Motivo</span><input class="in" name="motivo"></label>`,
      botoes: [{ texto: 'Cancelar acordo', classe: 'perigo', acao: async (f) => { await api.post(E(`/acordos/${b.dataset.cancelarAcordo}/cancelar`), f); return true; } }] });
    if (ok) recarregar();
  }));
  $$('[data-baixa]', g).forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ titulo: 'Baixa da negativação', corpo: html`<label class="campo"><span>Motivo</span><select class="in" name="motivo"><option>Pagamento da dívida</option><option>Acordo firmado</option><option>Solicitação do credor</option><option>Cobrança indevida</option></select></label>`,
      botoes: [{ texto: 'Pedir baixa', acao: async (f) => { await api.post(E(`/negativacoes/${b.dataset.baixa}/baixa`), f); return true; } }] });
    if (ok) { aviso('Baixa solicitada ao birô.'); recarregar(); }
  }));
  $$('[data-retirar]', g).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmar('Retirar oferta', 'A oferta deixa de aparecer para o cliente no app do birô.', 'Retirar', 'perigo'))) return;
    await api.post(E(`/ofertas/${b.dataset.retirar}/retirar`)).catch((e) => aviso(e.message, 'erro'));
    recarregar();
  }));
  $$('[data-proc]', g).forEach((tr) => tr.addEventListener('click', () => import('./modalidades.js').then((mod) => mod.abrirProcesso(Number(tr.dataset.proc)))));
}

/* --------------------------------------------------------------- Ações */
const ACOES = {
  async mensagem(d) {
    const c = d.cliente;
    const lista = (await modelos()).filter((x) => x.canal !== 'notificacao' && (x.canal === 'whatsapp' || estado.ctx.modulos.email_sms));
    const ok = await modal({
      titulo: `Mensagem para ${c.nome.split(' ')[0]}`,
      corpo: html`<div class="form">
        <div class="linha"><label class="campo"><span>Canal</span><select class="in" name="canal"><option value="whatsapp">WhatsApp</option>${estado.ctx.modulos.email_sms ? html`<option value="email">E-mail</option><option value="sms">SMS</option>` : ''}</select></label>
        <label class="campo"><span>Modelo</span><select class="in" name="modelo_id"><option value="">Texto livre</option>${lista.map((x) => html`<option value="${x.id}" data-canal="${x.canal}">${x.nome}${x.wa_template ? ' (Meta)' : ''}</option>`)}</select></label></div>
        <label class="campo"><span>Mensagem</span><textarea class="in" name="texto" rows="6" placeholder="Olá {{primeiro_nome}}, ..."></textarea><small>Variáveis: {{primeiro_nome}}, {{valor_atualizado}}, {{dias_atraso}}, {{link}}, {{vencimento}}…</small></label>
        ${estado.ctx.config.whatsapp === 'oficial' ? html`<p class="nota alerta" style="margin:0">WhatsApp oficial: fora da janela de 24 h desde a última resposta do cliente, só é possível enviar modelo aprovado pela Meta.</p>` : ''}
        ${c.opt_out ? html`<p class="nota alerta" style="margin:0">Este cliente pediu para não receber mensagens.</p>` : ''}</div>`,
      aoAbrir: (f) => {
        f.modelo_id.addEventListener('change', async () => {
          const mo = lista.find((x) => x.id === Number(f.modelo_id.value));
          if (!mo) return;
          f.canal.value = mo.canal;
          const p = await api.post(E('/modelos/previa'), { conteudo: mo.conteudo, cliente_id: c.id });
          f.texto.value = p.texto;
        });
      },
      botoes: [{ texto: 'Enviar', acao: async (f) => { await api.post(E(`/clientes/${c.id}/mensagens`), f.modelo_id ? { canal: f.canal, modelo_id: Number(f.modelo_id) } : { canal: f.canal, texto: f.texto }); return true; } }],
    });
    if (ok) { aviso('Mensagem na fila de envio.'); recarregar(); }
  },

  async contato(d) {
    const ok = await modal({
      titulo: 'Registrar contato',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Tipo</span><select class="in" name="tipo"><option value="ligacao">Ligação</option><option value="whatsapp">WhatsApp</option><option value="email">E-mail</option><option value="sms">SMS</option><option value="visita">Visita</option><option value="nota">Anotação interna</option></select></label>
        <label class="campo"><span>Resultado</span><select class="in" name="resultado">${Object.entries(RESULTADOS).map(([k, t]) => html`<option value="${k}">${t}</option>`)}</select></label></div>
        <label class="campo"><span>Descrição</span><textarea class="in" name="descricao" rows="4" required></textarea></label>
        <label class="campo"><span>Agendar retorno (cria tarefa)</span><input class="in" type="date" name="retornar_em"></label></div>`,
      botoes: [{ texto: 'Registrar', acao: async (f) => { await api.post(E(`/clientes/${d.cliente.id}/ocorrencias`), f); return true; } }],
    });
    if (ok) { aviso('Contato registrado.'); recarregar(); }
  },

  async acordo(d) {
    const c = d.cliente;
    const elegiveis = d.resumo.titulos.filter((t) => !t.acordo_id);
    const max = estado.ctx.config.desconto_max_bp;
    let sim = null;
    const ok = await modal({
      titulo: `Negociar com ${c.nome.split(' ')[0]}`,
      largo: true,
      corpo: html`<div class="grade g2" style="gap:18px;align-items:start">
        <div class="form">
          <div class="campo"><span>Faturas incluídas</span><div style="display:grid;gap:6px;max-height:200px;overflow-y:auto">${elegiveis.map((t) => html`<label class="chk"><input type="checkbox" name="titulo_ids" value="${t.id}" data-lista ${t.atraso > 0 ? 'checked' : ''}> ${data(t.vencimento)} · ${moeda(t.valor_centavos)} <span class="cinza">→ ${moeda(t.total)}</span></label>`)}</div></div>
          <div class="linha"><label class="campo"><span>Desconto (%)</span><input class="in" name="desconto" data-bp value="0" inputmode="decimal"><small>Seu limite: ${pct(max, 0)}</small></label>
            <label class="campo"><span>Parcelas</span><input class="in" type="number" name="parcelas" min="1" max="${estado.ctx.config.parcelas_max}" value="1" data-num><small>Máximo ${estado.ctx.config.parcelas_max}x</small></label></div>
          <div class="linha"><label class="campo"><span>Entrada (R$)</span><input class="in" name="entrada" value="0"></label><label class="campo"><span>1º vencimento</span><input class="in" type="date" name="primeiro_vencimento" value="${hojeISO()}"></label></div>
          <label class="campo"><span>Observações</span><input class="in" name="observacoes"></label>
          <label class="chk"><span class="chave"><input type="checkbox" name="enviar_whatsapp" checked><i></i></span> Enviar confirmação e link PIX no WhatsApp</label>
        </div>
        <div><div class="cartao" style="background:var(--superficie-2)" id="sim">${vazio('Ajuste as condições para simular.', 'acordo')}</div></div>
      </div>`,
      aoAbrir: (f) => {
        let t;
        const simular = () => {
          clearTimeout(t);
          t = setTimeout(async () => {
            const v = Object.fromEntries(new FormData(f));
            const ids = $$('[name=titulo_ids]:checked', f).map((x) => Number(x.value));
            const box = $('#sim', f);
            if (!ids.length) { pintar(box, vazio('Escolha pelo menos uma fatura.')); return; }
            try {
              sim = await api.post(E(`/clientes/${c.id}/acordos/simular`), { titulo_ids: ids, desconto_bp: Math.round(Number(String(v.desconto || 0).replace(',', '.')) * 100), parcelas: Number(v.parcelas) || 1, entrada: v.entrada || 0, primeiro_vencimento: v.primeiro_vencimento });
              pintar(box, html`<div class="cinza" style="font-size:13px;font-weight:500">Proposta</div>
                <div style="font-size:34px;font-weight:700;letter-spacing:-.04em;color:var(--marca)">${moeda(sim.total)}</div>
                <dl class="kv" style="margin:10px 0"><dt>Original</dt><dd>${moeda(sim.original)}</dd><dt>Com multa e juros</dt><dd>${moeda(sim.atualizado)}</dd><dt>Desconto</dt><dd class="verde-txt">− ${moeda(sim.desconto)}</dd>${sim.entrada ? html`<dt>Entrada</dt><dd>${moeda(sim.entrada)}</dd>` : ''}</dl>
                <table class="t"><tbody>${sim.parcelas.map((p) => html`<tr><td>${p.parcela}ª</td><td>${data(p.vencimento)}</td><td class="num"><b>${moeda(p.valor_centavos)}</b></td></tr>`)}</tbody></table>`);
            } catch (e) { pintar(box, html`<p class="vermelho-txt" style="margin:0">${e.message}</p>`); sim = null; }
          }, 250);
        };
        f.addEventListener('input', simular);
        simular();
      },
      botoes: [{ texto: 'Fechar acordo', acao: async (f) => {
        const r = await api.post(E(`/clientes/${c.id}/acordos`), { titulo_ids: f.titulo_ids.map(Number), desconto_bp: f.desconto ?? 0, parcelas: f.parcelas || 1, entrada: f.entrada || 0, primeiro_vencimento: f.primeiro_vencimento, observacoes: f.observacoes, enviar_whatsapp: f.enviar_whatsapp });
        return r;
      } }],
    });
    if (ok) { aviso(`Acordo #${ok.id} fechado: ${moeda(ok.total)}.`); recarregar(); }
  },

  async promessa(d) {
    const ok = await modal({
      titulo: 'Promessa de pagamento',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Valor (R$)</span><input class="in" name="valor" value="${reais(d.resumo.atualizado_vencido)}"></label><label class="campo"><span>Data prometida</span><input class="in" type="date" name="data" min="${hojeISO()}" required></label></div>
        <label class="campo"><span>Observações</span><input class="in" name="observacoes"></label><p class="nota" style="margin:0">A régua fica pausada até a data. Se não pagar, a promessa vira "quebrada" e a cobrança retoma sozinha.</p></div>`,
      botoes: [{ texto: 'Registrar promessa', acao: async (f) => { await api.post(E(`/clientes/${d.cliente.id}/promessas`), f); return true; } }],
    });
    if (ok) { aviso('Promessa registrada.'); recarregar(); }
  },

  async link(d) {
    const c = d.cliente;
    modal({ titulo: 'Link de autonegociação', corpo: html`<p class="cinza" style="margin-top:0">O cliente vê as faturas, paga com PIX (QR Code) ou fecha acordo sozinho, sem falar com ninguém.</p><div class="codigo">${c.link_portal}</div>`,
      botoes: [{ texto: 'Abrir', classe: 'fantasma', acao: () => { window.open(c.link_portal, '_blank', 'noopener'); return true; } }, { texto: 'Copiar link', acao: () => { copiar(c.link_portal); return true; } }] });
  },

  async negativar(d) {
    const ok = await modal({
      titulo: 'Negativar no birô',
      corpo: html`<div class="form"><div class="campo"><span>Birôs</span><div class="chips">${Object.entries(BUREAUS).map(([k, t]) => html`<label class="chk"><input type="checkbox" name="bureau" value="${k}" data-lista ${k === 'spc' ? 'checked' : ''}> ${t}</label>`)}</div></div>
        <p class="nota" style="margin:0">Pelo Código de Defesa do Consumidor (art. 43, §2º) o cliente é avisado antes. Enviamos o aviso por WhatsApp e e-mail agora; a inclusão acontece depois do prazo configurado, se a dívida continuar em aberto. Pagou ou fez acordo, a baixa sai sozinha.</p>
        <p class="cinza" style="margin:0">Valor vencido: <b>${moeda(d.resumo.vencido)}</b> · ${d.resumo.qtd_vencidos} faturas</p></div>`,
      botoes: [{ texto: 'Notificar e agendar negativação', classe: 'perigo', acao: async (f) => { if (!f.bureau.length) throw new Error('Escolha pelo menos um birô.'); return api.post(E(`/clientes/${d.cliente.id}/negativar`), { bureau: f.bureau }); } }],
    });
    if (ok) { aviso(`Negativação agendada em ${ok.length} birô(s).`); recarregar(); }
  },

  async oferta(d) {
    const ok = await modal({
      titulo: 'Publicar oferta de negociação nos birôs',
      corpo: html`<div class="form"><div class="campo"><span>Onde publicar</span><div class="chips">${Object.entries(BUREAUS).map(([k, t]) => html`<label class="chk"><input type="checkbox" name="bureau" value="${k}" data-lista ${k === 'serasa' ? 'checked' : ''}> ${t}</label>`)}</div><small>Serasa Recupera / Limpa Nome, SPC Negocia e Acordo Certo (Boa Vista).</small></div>
        <div class="linha"><label class="campo"><span>Desconto (%)</span><input class="in" name="desconto_bp" data-bp value="30"></label><label class="campo"><span>Parcelas até</span><input class="in" type="number" name="parcelas_max" data-num value="10" min="1" max="48"></label>
        <label class="campo"><span>Validade (dias)</span><input class="in" type="number" name="validade_dias" data-num value="60" min="1" max="365"></label></div>
        <p class="nota" style="margin:0">O cliente vê a oferta no app do birô e negocia direto por lá. Quando ele aceita ou paga, o birô avisa pelo webhook e o acordo aparece aqui.</p></div>`,
      botoes: [{ texto: 'Publicar oferta', acao: async (f) => { if (!f.bureau.length) throw new Error('Escolha pelo menos um birô.'); return api.post(E(`/clientes/${d.cliente.id}/ofertas`), f); } }],
    });
    if (ok) { aviso('Oferta publicada.'); recarregar(); }
  },

  async notificacao(d) {
    const lista = (await modelos()).filter((x) => x.canal === 'notificacao');
    if (!lista.length) { aviso('Crie um modelo do tipo notificação em Modelos.', 'erro'); return; }
    const ok = await modal({
      titulo: 'Emitir notificação extrajudicial',
      largo: true,
      corpo: html`<div class="form"><label class="campo"><span>Modelo</span><select class="in" name="modelo_id" data-num>${lista.map((x) => html`<option value="${x.id}">${x.nome}</option>`)}</select></label>
        <div class="doc-previa" id="previa">Carregando prévia…</div>
        <label class="chk"><span class="chave"><input type="checkbox" name="enviar" checked><i></i></span> Enviar agora por WhatsApp e e-mail (o link registra a leitura)</label></div>`,
      aoAbrir: (f) => {
        const previa = async () => { const mo = lista.find((x) => x.id === Number(f.modelo_id.value)); const p = await api.post(E('/modelos/previa'), { conteudo: mo.conteudo, cliente_id: d.cliente.id }); $('#previa', f).textContent = p.texto; };
        f.modelo_id.addEventListener('change', previa);
        previa();
      },
      botoes: [{ texto: 'Emitir notificação', acao: (f) => api.post(E(`/clientes/${d.cliente.id}/notificacoes`), f) }],
    });
    if (ok) { aviso(`Notificação nº ${ok.numero} emitida.`); recarregar(); }
  },

  async ixc(d) {
    const ok = await modal({ titulo: 'Acesso no IXC Provedor', corpo: html`<p class="cinza" style="margin-top:0">Situação atual: ${d.cliente.status_acesso ? etiqueta(d.cliente.status_acesso) : 'desconhecida'}. Bloquear reduz ou corta a internet do contrato; liberar usa o desbloqueio de confiança do IXC.</p>`,
      botoes: [{ texto: 'Liberar acesso', classe: 'fantasma', acao: () => api.post(E(`/clientes/${d.cliente.id}/ixc/desbloquear`)) }, { texto: 'Bloquear acesso', classe: 'perigo', acao: () => api.post(E(`/clientes/${d.cliente.id}/ixc/bloquear`)) }] });
    if (ok) { aviso(ok.mensagem); recarregar(); }
  },

  async processo(d) {
    const advs = estado.ctx.cobradores.filter((u) => u.perfil === 'advogado' || u.perfil === 'gestor');
    const ok = await modal({
      titulo: 'Abrir processo',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Tipo</span><select class="in" name="tipo"><option value="cobranca">Ação de cobrança</option><option value="monitoria">Monitória</option><option value="execucao">Execução de título</option><option value="cumprimento">Cumprimento de sentença</option><option value="juizado">Juizado especial</option></select></label>
        <label class="campo"><span>Fase</span><select class="in" name="fase"><option value="pre_ajuizamento">Pré-ajuizamento</option><option value="notificado">Notificado</option><option value="ajuizado">Ajuizado</option></select></label></div>
        <div class="linha"><label class="campo"><span>Número (CNJ)</span><input class="in" name="numero" placeholder="0000000-00.0000.8.26.0000"></label><label class="campo"><span>Advogado</span><select class="in" name="advogado_id"><option value="">—</option>${advs.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select></label></div>
        <div class="linha"><label class="campo"><span>Comarca</span><input class="in" name="comarca"></label><label class="campo"><span>Vara</span><input class="in" name="vara"></label></div>
        <div class="linha"><label class="campo"><span>Próximo prazo</span><input class="in" type="date" name="proximo_prazo"></label><label class="campo"><span>Descrição do prazo</span><input class="in" name="proximo_prazo_desc"></label></div></div>`,
      botoes: [{ texto: 'Abrir processo', acao: (f) => api.post(E('/processos'), { ...f, cliente_id: d.cliente.id }) }],
    });
    if (ok) { aviso('Processo aberto.'); recarregar(); }
  },

  async tarefa(d) {
    const ok = await modal({ titulo: 'Nova tarefa', corpo: html`<div class="form"><label class="campo"><span>O que fazer</span><input class="in" name="titulo" value="Ligar para ${d.cliente.nome.split(' ')[0]}"></label><label class="campo"><span>Para quando</span><input class="in" type="date" name="vencimento" value="${hojeISO()}"></label></div>`,
      botoes: [{ texto: 'Criar', acao: async (f) => { await api.post(E('/tarefas'), { ...f, cliente_id: d.cliente.id }); return true; } }] });
    if (ok) { aviso('Tarefa criada.'); atualizarBadges(); recarregar(); }
  },

  async editar(d) {
    const c = d.cliente;
    const sup = pode(PERFIS.SUPERVISAO);
    const campo = (n, t, extra = '') => html`<label class="campo"><span>${t}</span><input class="in" name="${n}" value="${c[n] ?? ''}" ${extra}></label>`;
    const ok = await modal({
      titulo: 'Editar cliente', largo: true,
      corpo: html`<div class="form"><div class="linha">${campo('nome', 'Nome')}${campo('email', 'E-mail')}</div><div class="linha">${campo('whatsapp', 'WhatsApp')}${campo('telefone', 'Telefone')}${campo('contrato', 'Contrato')}</div>
        <div class="linha">${campo('cep', 'CEP')}${campo('endereco', 'Endereço')}${campo('numero', 'Número')}</div><div class="linha">${campo('bairro', 'Bairro')}${campo('cidade', 'Cidade')}${campo('uf', 'UF', 'maxlength="2"')}</div>
        <div class="linha">${campo('plano', 'Plano')}${campo('tags', 'Etiquetas (separadas por vírgula)')}</div>
        ${sup ? html`<label class="campo"><span>Cobrador responsável</span><select class="in" name="cobrador_id"><option value="">Sem cobrador</option>${estado.ctx.cobradores.map((u) => html`<option value="${u.id}" ${u.id === c.cobrador_id ? 'selected' : ''}>${u.nome} (${u.perfil})</option>`)}</select></label>` : ''}
        <label class="campo"><span>Observações</span><textarea class="in" name="observacoes" rows="3">${c.observacoes ?? ''}</textarea></label>
        <label class="chk"><span class="chave"><input type="checkbox" name="opt_out" ${c.opt_out ? 'checked' : ''}><i></i></span> Cliente pediu para não receber mensagens (opt-out)</label></div>`,
      botoes: [{ texto: 'Salvar', acao: async (f) => { if (f.cobrador_id !== undefined) f.cobrador_id = Number(f.cobrador_id) || null; await api.patch(E(`/clientes/${c.id}`), f); return true; } }],
    });
    if (ok) { aviso('Cliente atualizado.'); recarregar(); }
  },
};
export { esc, num, hora };
