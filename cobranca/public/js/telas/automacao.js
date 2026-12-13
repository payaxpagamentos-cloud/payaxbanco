/* Disparos em massa, régua de cobrança (linha do tempo) e modelos de mensagem (inclusive modelos da Meta). */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, moeda, num, pct, data, dataHora, etiqueta, vazio, aviso, modal, confirmar, BUREAUS, reais, hojeISO } from '../ui.js';
import { estado, E, pode, PERFIS } from '../app.js';
import { modelos, limparModelos } from './cliente.js';

const CANAIS = { whatsapp: 'WhatsApp', email: 'E-mail', sms: 'SMS', notificacao: 'Notificação extrajudicial' };
const ACOES = {
  whatsapp: ['WhatsApp', 'chat', '#25d366'], email: ['E-mail', 'email', 'var(--s1)'], sms: ['SMS', 'sms', 'var(--s7)'], tarefa: ['Tarefa para o cobrador', 'tarefa', 'var(--s4)'],
  notificacao: ['Notificação extrajudicial', 'documento', 'var(--s5)'], negativar: ['Negativar no birô', 'negativar', 'var(--perigo)'], oferta: ['Oferta nos birôs (Recupera)', 'oferta', 'var(--s3)'],
  bloqueio_ixc: ['Bloquear acesso no IXC', 'bloqueio', 'var(--s2)'], parceiro: ['Enviar à assessoria parceira', 'parceiro', 'var(--violeta)'], juridico: ['Encaminhar ao jurídico', 'juridico', 'var(--violeta)'],
};

/* ------------------------------------------------------------- Disparos */
export async function disparos(el, rota) {
  const lista = await api.get(E('/campanhas'));
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Automação</span><h1>Disparos em massa</h1><p>Cobrança em lote por WhatsApp, e-mail ou SMS, com público segmentado, agendamento e acompanhamento de entrega, leitura, respostas e valor recuperado.</p></div>
      <div class="acoes"><button class="btn pri" id="b-nova">${icone('disparo')} Nova campanha</button></div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Campanha</th><th>Situação</th><th class="num">Público</th><th>Entrega</th><th class="num">Lidas</th><th class="num">Respostas</th><th class="num">Recuperado</th><th></th></tr></thead><tbody>
      ${lista.length ? lista.map((c) => {
        const base = Math.max(1, c.total || 0);
        return html`<tr><td><div class="nome">${c.nome}</div><div class="meta">${c.modelo} · ${CANAIS[c.canal]} · ${c.usuario ?? ''} · ${dataHora(c.iniciada_em ?? c.criado_em)}</div></td>
          <td>${etiqueta(c.status)}</td><td class="num">${num(c.total)}</td>
          <td style="min-width:150px"><div class="meta-barra" title="${num(c.entregues)} entregues de ${num(c.total)}"><i style="width:${Math.min(100, (c.entregues / base) * 100)}%"></i></div><div class="meta">${num(c.enviadas)} enviadas · ${num(c.na_fila)} na fila${c.falhas ? html` · <span class="vermelho-txt">${num(c.falhas)} falhas</span>` : ''}</div></td>
          <td class="num">${num(c.lidas)}</td><td class="num">${num(c.respostas)}</td><td class="num"><b class="verde-txt">${moeda(c.recuperado ?? 0)}</b></td>
          <td class="acao">${c.status === 'rascunho' || c.status === 'pausada' ? html`<button class="btn peq pri" data-iniciar="${c.id}">${icone('play')} ${c.status === 'pausada' ? 'Retomar' : 'Iniciar'}</button>` : ''}
            ${c.status === 'enviando' ? html`<button class="btn peq fantasma" data-acao="pausar" data-id="${c.id}">${icone('pausa')}</button>` : ''}
            ${['enviando', 'pausada', 'rascunho'].includes(c.status) ? html`<button class="btn peq fantasma" data-acao="cancelar" data-id="${c.id}">${icone('x')}</button>` : ''}</td></tr>`;
      }) : html`<tr><td colspan="8">${vazio('Nenhuma campanha ainda. Crie a primeira e veja o dinheiro entrar.', 'disparo')}</td></tr>`}</tbody></table></div></div>`);
  $('#b-nova', el).addEventListener('click', () => novaCampanha(() => disparos(el, rota)));
  $$('[data-iniciar]', el).forEach((b) => b.addEventListener('click', async () => { const r = await api.post(E(`/campanhas/${b.dataset.iniciar}/iniciar`)).catch((e) => aviso(e.message, 'erro')); if (r) { aviso('Campanha em envio.'); disparos(el, rota); } }));
  $$('[data-acao]', el).forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.acao === 'cancelar' && !(await confirmar('Cancelar campanha', 'As mensagens que ainda estão na fila não serão enviadas.', 'Cancelar campanha', 'perigo'))) return;
    await api.post(E(`/campanhas/${b.dataset.id}/${b.dataset.acao}`)).catch((e) => aviso(e.message, 'erro'));
    disparos(el, rota);
  }));
  if (rota.params?.nova) novaCampanha(() => disparos(el, {}));
}

async function novaCampanha(depois) {
  const ctx = estado.ctx;
  const lista = (await modelos()).filter((m) => m.canal !== 'notificacao' && (m.canal === 'whatsapp' || ctx.modulos.email_sms));
  const r = await modal({
    titulo: 'Nova campanha de cobrança', largo: true,
    corpo: html`<div class="grade g2" style="gap:18px;align-items:start"><div class="form">
      <label class="campo"><span>Nome da campanha</span><input class="in" name="nome" value="Cobrança ${new Date().toLocaleDateString('pt-BR')}"></label>
      <label class="campo"><span>Modelo</span><select class="in" name="modelo_id" data-num>${lista.map((m) => html`<option value="${m.id}">${m.nome} · ${CANAIS[m.canal]}${m.wa_template ? ' · Meta' : ''}</option>`)}</select></label>
      <div class="campo"><span>Público</span><div class="pilulas"><label class="chk" style="padding:6px 10px"><input type="radio" name="tipo" value="vencidos" checked> Vencidos</label><label class="chk" style="padding:6px 10px"><input type="radio" name="tipo" value="a_vencer"> A vencer (lembrete)</label></div></div>
      <div class="linha"><label class="campo"><span>Atraso mínimo (dias)</span><input class="in" type="number" name="atraso_min" value="1" data-num></label><label class="campo"><span>Atraso máximo</span><input class="in" type="number" name="atraso_max" data-num></label><label class="campo"><span>Vence em até (dias)</span><input class="in" type="number" name="dias_a_vencer" value="5" data-num></label></div>
      <div class="linha"><label class="campo"><span>Dívida mínima (R$)</span><input class="in" name="valor_min"></label><label class="campo"><span>Dívida máxima (R$)</span><input class="in" name="valor_max"></label></div>
      <div class="linha"><label class="campo"><span>Cobrador</span><select class="in" name="cobrador"><option value="">Todos</option>${ctx.cobradores.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select></label>
        ${ctx.credores.length ? html`<label class="campo"><span>Credor</span><select class="in" name="credor"><option value="">Todos</option>${ctx.credores.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select></label>` : ''}
        <label class="campo"><span>Cidade</span><input class="in" name="cidade"></label></div>
      <div class="linha"><label class="campo"><span>Score mínimo</span><input class="in" type="number" name="score_min" data-num></label><label class="campo"><span>Etiqueta</span><input class="in" name="tag"></label></div>
      <label class="chk"><span class="chave"><input type="checkbox" name="sem_acordo" checked><i></i></span> Ignorar quem já está em acordo</label>
      <label class="chk"><span class="chave"><input type="checkbox" name="sem_promessa" checked><i></i></span> Ignorar quem tem promessa pendente</label>
      <div class="linha"><label class="campo"><span>Agendar para (opcional)</span><input class="in" type="date" name="agendar_data" min="${hojeISO()}"></label><label class="campo"><span>Hora</span><input class="in" type="time" name="agendar_hora" value="09:00"></label></div>
    </div><div><div class="cartao" style="background:var(--superficie-2);position:sticky;top:0" id="previa">${vazio('Calculando público…', 'carteira')}</div></div></div>`,
    aoAbrir: (f) => {
      let t;
      const ler = () => {
        const v = {};
        for (const k of ['tipo', 'atraso_min', 'atraso_max', 'dias_a_vencer', 'valor_min', 'valor_max', 'cobrador', 'credor', 'cidade', 'score_min', 'tag']) { const x = f.querySelector(`[name=${k}]${k === 'tipo' ? ':checked' : ''}`)?.value; if (x) v[k] = x; }
        v.sem_acordo = f.sem_acordo.checked; v.sem_promessa = f.sem_promessa.checked;
        return v;
      };
      const previa = () => { clearTimeout(t); t = setTimeout(async () => {
        try {
          const p = await api.post(E('/campanhas/previa'), { filtro: ler(), modelo_id: Number(f.modelo_id.value) });
          pintar($('#previa', f), html`<div class="cinza" style="font-size:13px;font-weight:500">Público</div>
            <div style="font-size:40px;font-weight:700;letter-spacing:-.04em">${num(p.total)}</div><div class="cinza">clientes · <b>${moeda(p.valor)}</b> em aberto</div>
            <dl class="kv" style="margin:12px 0"><dt>Sem contato no canal</dt><dd>${num(p.sem_contato)}</dd><dt>Tempo estimado</dt><dd>≈ ${num(p.minutos)} min (limite por minuto e horário permitido)</dd></dl>
            ${p.exemplo ? html`<div class="cinza" style="font-size:12px;margin-bottom:6px">Exemplo para ${p.exemplo_cliente}:</div><div class="bolha saida" style="max-width:100%">${p.exemplo}</div>` : ''}`);
        } catch (e) { pintar($('#previa', f), html`<p class="vermelho-txt">${e.message}</p>`); }
      }, 300); };
      f.addEventListener('input', previa);
      f.addEventListener('change', previa);
      previa();
      f._ler = ler;
    },
    botoes: [
      { texto: 'Salvar rascunho', classe: 'fantasma', acao: (d, f) => api.post(E('/campanhas'), { nome: d.nome, modelo_id: d.modelo_id, filtro: f._ler() }) },
      { texto: 'Disparar', acao: (d, f) => api.post(E('/campanhas'), { nome: d.nome, modelo_id: d.modelo_id, filtro: f._ler(), iniciar: true, agendar_data: d.agendar_data || null, agendar_hora: d.agendar_hora }) },
    ],
  });
  if (r) { aviso('Campanha criada.'); depois?.(); }
}

/* ---------------------------------------------------------------- Régua */
export async function regua(el) {
  const [etapas, lista] = await Promise.all([api.get(E('/regua')), modelos()]);
  const gestor = pode(PERFIS.GESTAO);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Automação</span><h1>Régua de cobrança</h1><p>O motor roda sozinho a cada 10 minutos: cada fatura passa pelas etapas conforme os dias em relação ao vencimento. Respeita horário, opt-out, promessas e acordos.</p></div>
      <div class="acoes">${gestor ? html`<button class="btn" id="b-rodar">${icone('play')} Rodar agora</button><button class="btn pri" id="b-nova">${icone('mais')} Nova etapa</button>` : ''}</div></div>
    <div class="grade g-21">
      <div class="cartao"><div class="regua">${etapas.length ? etapas.map((e) => {
        const [t, ic, cor] = ACOES[e.acao] ?? [e.acao, 'sistema', 'var(--texto-2)'];
        const conv = e.execucoes_30d ? Math.round((e.convertidas_30d * 10000) / e.execucoes_30d) : 0;
        return html`<div class="etapa ${e.ativo ? '' : 'inativa'}">
          <div class="dia ${e.dias < 0 ? 'antes' : e.dias === 0 ? 'zero' : 'depois'}">${e.dias > 0 ? `+${e.dias}` : e.dias}<small>${e.dias < 0 ? 'antes' : e.dias === 0 ? 'vencimento' : 'dias'}</small></div>
          <div class="card"><span class="ac" style="color:${cor}">${icone(ic)}</span>
            <div class="info"><b>${e.nome}</b><span>${t}${e.modelo ? ` · ${e.modelo}` : ''}${e.bureau ? ` · ${BUREAUS[e.bureau]}` : ''}${e.valor_minimo_centavos ? ` · a partir de ${moeda(e.valor_minimo_centavos)}` : ''}</span></div>
            <div class="stats"><div><b>${num(e.execucoes_30d)}</b>execuções</div><div><b class="verde-txt">${pct(conv, 0)}</b>conversão</div>${e.falhas_30d ? html`<div><b class="vermelho-txt">${num(e.falhas_30d)}</b>falhas</div>` : ''}</div>
            ${gestor ? html`<label class="chave" title="Ativar/desativar"><input type="checkbox" data-ativo="${e.id}" ${e.ativo ? 'checked' : ''}><i></i></label><button class="icone-btn" data-editar="${e.id}" aria-label="Editar">${icone('editar')}</button>` : ''}</div></div>`;
      }) : vazio('Nenhuma etapa. Crie a primeira.', 'regua')}</div></div>
      <div class="grade" style="align-content:start">
        <div class="cartao"><h3>Como a régua decide</h3><ul class="cinza" style="padding-left:18px;margin:10px 0 0;font-size:13px;line-height:1.7">
          <li>Dias negativos = lembrete antes do vencimento; 0 = no dia; positivos = depois.</li>
          <li>Uma mensagem por cliente e por etapa, mesmo com várias faturas.</li>
          <li>Pula quem tem acordo ativo, promessa pendente, régua pausada ou opt-out.</li>
          <li>Negativação sempre com aviso prévio (CDC art. 43 §2º) e baixa automática ao pagar.</li>
          <li>Se o servidor ficar fora do ar, as etapas dos últimos 3 dias são recuperadas.</li></ul></div>
        <div class="cartao"><div class="cartao-topo"><div><h3>Últimas execuções</h3></div></div><div id="exec">${vazio('Carregando…')}</div></div>
      </div>
    </div>`);
  const ex = await api.get(E('/regua/execucoes'));
  pintar($('#exec', el), ex.length ? html`<div class="feed">${ex.slice(0, 30).map((x) => html`<div class="feed-l"><span class="bola">${icone((ACOES[x.acao] ?? [])[1] ?? 'sistema')}</span><div style="min-width:0"><p><b>${x.cliente}</b> · ${x.etapa}</p><small>${x.detalhe ?? ''}</small></div><span>${etiqueta(x.status)}</span></div>`)}</div>` : vazio('Nada executado ainda.'));
  $('#b-nova', el)?.addEventListener('click', () => editarEtapa(null, lista, () => regua(el)));
  $$('[data-editar]', el).forEach((b) => b.addEventListener('click', () => editarEtapa(etapas.find((e) => e.id === Number(b.dataset.editar)), lista, () => regua(el))));
  $$('[data-ativo]', el).forEach((cb) => cb.addEventListener('change', async () => { await api.post(E(`/regua/${cb.dataset.ativo}/ativo`), { ativo: cb.checked }); cb.closest('.etapa').classList.toggle('inativa', !cb.checked); }));
  $('#b-rodar', el)?.addEventListener('click', async (ev) => {
    ev.target.classList.add('carregando');
    try { const r = await api.post(E('/regua/executar')); aviso(`Motor executado: ${num(r.etapas ?? 0)} ações da régua, ${num(r.promessas ?? 0)} promessas e ${num(r.acordos ?? 0)} acordos revisados.`); regua(el); } catch (e) { aviso(e.message, 'erro'); } finally { ev.target.classList.remove('carregando'); }
  });
}

async function editarEtapa(e, lista, depois) {
  const ctx = estado.ctx;
  const acoes = Object.entries(ACOES).filter(([k]) => (k !== 'bloqueio_ixc' || ctx.modulos.ixc) && (k !== 'negativar' || ctx.modulos.negativacao) && (k !== 'oferta' || ctx.modulos.ofertas)
    && (k !== 'notificacao' || ctx.modulos.notificacoes) && (k !== 'parceiro' || ctx.empresa.modalidade === 'terceirizada') && (k !== 'juridico' || ctx.empresa.modalidade === 'juridico') && (!['email', 'sms'].includes(k) || ctx.modulos.email_sms));
  const r = await modal({
    titulo: e ? 'Editar etapa' : 'Nova etapa da régua',
    corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Nome</span><input class="in" name="nome" value="${e?.nome ?? ''}"></label><label class="campo"><span>Dias em relação ao vencimento</span><input class="in" type="number" name="dias" data-num value="${e?.dias ?? 1}" min="-60" max="720"><small>−3 = 3 dias antes · 0 = no dia · 15 = 15 dias depois</small></label></div>
      <label class="campo"><span>Ação</span><select class="in" name="acao">${acoes.map(([k, [t]]) => html`<option value="${k}" ${e?.acao === k ? 'selected' : ''}>${t}</option>`)}</select></label>
      <label class="campo" id="c-modelo"><span>Modelo</span><select class="in" name="modelo_id"><option value="">—</option>${lista.map((m) => html`<option value="${m.id}" data-canal="${m.canal}" ${e?.modelo_id === m.id ? 'selected' : ''}>${m.nome} · ${CANAIS[m.canal]}</option>`)}</select></label>
      <label class="campo" id="c-bureau"><span>Birô</span><select class="in" name="bureau">${Object.entries(BUREAUS).map(([k, t]) => html`<option value="${k}" ${e?.bureau === k ? 'selected' : ''}>${t}</option>`)}</select></label>
      <label class="campo"><span>Só para dívidas a partir de (R$)</span><input class="in" name="valor_minimo" value="${e ? reais(e.valor_minimo_centavos) : '0'}"></label>
      <label class="chk"><span class="chave"><input type="checkbox" name="ativo" ${!e || e.ativo ? 'checked' : ''}><i></i></span> Etapa ativa</label></div>`,
    aoAbrir: (f) => {
      const sync = () => {
        const a = f.acao.value;
        $('#c-modelo', f).style.display = ['whatsapp', 'email', 'sms', 'notificacao'].includes(a) ? '' : 'none';
        $('#c-bureau', f).style.display = ['negativar', 'oferta'].includes(a) ? '' : 'none';
        $$('option[data-canal]', f).forEach((o) => { o.hidden = o.dataset.canal !== a; });
      };
      f.acao.addEventListener('change', sync);
      sync();
    },
    botoes: [
      ...(e ? [{ texto: 'Excluir', classe: 'perigo', acao: async () => { await api.del(E(`/regua/${e.id}`)); return true; } }] : []),
      { texto: 'Salvar', acao: async (d) => { const corpo = { ...d, modelo_id: Number(d.modelo_id) || null }; if (e) await api.put(E(`/regua/${e.id}`), corpo); else await api.post(E('/regua'), corpo); return true; } },
    ],
  });
  if (r) depois();
}

/* -------------------------------------------------------------- Modelos */
export async function modelosTela(el) {
  limparModelos();
  const [lista, vars] = await Promise.all([modelos(), api.get(E('/modelos/variaveis'))]);
  const sup = pode(PERFIS.SUPERVISAO);
  const oficial = estado.ctx.config.whatsapp === 'oficial';
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Automação</span><h1>Modelos de mensagem</h1><p>Textos da régua, dos disparos, do atendimento e das notificações extrajudiciais, com variáveis preenchidas para cada cliente.</p></div>
      <div class="acoes">${pode(PERFIS.GESTAO) && oficial ? html`<button class="btn" id="b-meta">${icone('download')} Importar modelos aprovados da Meta</button>` : ''}${sup ? html`<button class="btn pri" id="b-novo">${icone('mais')} Novo modelo</button>` : ''}</div></div>
    <div class="grade g3">${lista.map((m) => html`<div class="cartao emp-cartao" data-id="${m.id}" style="cursor:${sup ? 'pointer' : 'default'}">
      <div style="display:flex;gap:8px;align-items:center"><span class="tag">${CANAIS[m.canal]}</span>${m.wa_template ? html`<span class="bdg verde sem">Meta: ${m.wa_template}</span>` : ''}</div>
      <h3 style="margin:10px 0 6px">${m.nome}</h3>${m.assunto ? html`<div class="cinza" style="font-size:12px">${m.assunto}</div>` : ''}
      <p class="cinza" style="font-size:12.5px;white-space:pre-wrap;max-height:110px;overflow:hidden;margin:6px 0 0">${m.conteudo}</p></div>`)}</div>`);
  const editar = async (m) => {
    const r = await modal({
      titulo: m ? 'Editar modelo' : 'Novo modelo', largo: true,
      corpo: html`<div class="grade g-21" style="gap:18px;align-items:start"><div class="form">
        <div class="linha"><label class="campo"><span>Nome</span><input class="in" name="nome" value="${m?.nome ?? ''}"></label><label class="campo"><span>Canal</span><select class="in" name="canal">${Object.entries(CANAIS).map(([k, t]) => html`<option value="${k}" ${m?.canal === k ? 'selected' : ''}>${t}</option>`)}</select></label></div>
        <label class="campo" id="c-assunto"><span>Assunto / título do documento</span><input class="in" name="assunto" value="${m?.assunto ?? ''}"></label>
        <label class="campo"><span>Conteúdo</span><textarea class="in" name="conteudo" rows="${m?.canal === 'notificacao' ? 16 : 8}">${m?.conteudo ?? ''}</textarea></label>
        <div id="c-meta" class="form" style="border:1px dashed var(--linha-forte);border-radius:12px;padding:12px"><b style="font-size:13px">WhatsApp oficial (Meta Cloud API)</b>
          <div class="linha"><label class="campo"><span>Nome do modelo aprovado</span><input class="in" name="wa_template" value="${m?.wa_template ?? ''}" placeholder="cobranca_lembrete"></label><label class="campo"><span>Idioma</span><input class="in" name="wa_idioma" value="${m?.wa_idioma ?? 'pt_BR'}"></label></div>
          <label class="campo"><span>Variáveis do modelo, na ordem ({{1}}, {{2}}…)</span><input class="in" name="wa_parametros" value="${JSON.parse(m?.wa_parametros || '[]').join(', ')}" placeholder="primeiro_nome, valor_atualizado, link"><small>Fora da janela de 24 h a Meta só aceita modelo aprovado; o texto acima vale para os demais provedores e para o histórico.</small></label></div>
        <div class="campo"><span>Prévia com um cliente real</span><div class="doc-previa" id="previa" style="max-height:220px"></div></div>
      </div><div><b style="font-size:12px" class="cinza">VARIÁVEIS · clique para inserir</b><div style="display:grid;gap:4px;margin-top:8px;max-height:560px;overflow-y:auto">${vars.map(([k, t]) => html`<button type="button" class="btn peq fantasma" style="justify-content:space-between" data-var="${k}"><span class="mono">{{${k}}}</span><span class="cinza" style="font-size:11px">${t}</span></button>`)}</div></div></div>`,
      aoAbrir: (f) => {
        const sync = () => { $('#c-meta', f).style.display = f.canal.value === 'whatsapp' ? '' : 'none'; $('#c-assunto', f).style.display = ['email', 'notificacao'].includes(f.canal.value) ? '' : 'none'; };
        let t;
        const previa = () => { clearTimeout(t); t = setTimeout(async () => { const p = await api.post(E('/modelos/previa'), { conteudo: f.conteudo.value, assunto: f.assunto.value }).catch(() => null); if (p) $('#previa', f).textContent = `${p.assunto ? `${p.assunto}\n\n` : ''}${p.texto ?? ''}`; }, 300); };
        f.canal.addEventListener('change', sync); f.addEventListener('input', previa);
        $$('[data-var]', f).forEach((b) => b.addEventListener('click', () => { const ta = f.conteudo; const i = ta.selectionStart ?? ta.value.length; ta.value = `${ta.value.slice(0, i)}{{${b.dataset.var}}}${ta.value.slice(ta.selectionEnd ?? i)}`; ta.focus(); previa(); }));
        sync(); previa();
      },
      botoes: [
        ...(m ? [{ texto: 'Excluir', classe: 'perigo', acao: async () => { await api.del(E(`/modelos/${m.id}`)); return true; } }] : []),
        { texto: 'Salvar', acao: async (d) => { if (m) await api.put(E(`/modelos/${m.id}`), d); else await api.post(E('/modelos'), d); return true; } },
      ],
    });
    if (r) modelosTela(el);
  };
  if (sup) $$('[data-id]', el).forEach((c) => c.addEventListener('click', () => editar(lista.find((m) => m.id === Number(c.dataset.id)))));
  $('#b-novo', el)?.addEventListener('click', () => editar(null));
  $('#b-meta', el)?.addEventListener('click', async () => { try { const r = await api.post(E('/integracoes/whatsapp/importar-modelos')); aviso(`${r.aprovados} aprovados na Meta · ${r.importados} importados.`); modelosTela(el); } catch (e) { aviso(e.message, 'erro'); } });
}
export { modelosTela as modelos };
export { data };
