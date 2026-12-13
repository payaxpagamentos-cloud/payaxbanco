/* Ranking dos cobradores, comissões e metas, relatórios, equipe e auditoria. */
import { api, baixar } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, pct, data, dataHora, relativo, hojeISO, etiqueta, vazio, aviso, modal, confirmar, reais, iniciais } from '../ui.js';
import { estado, E, pode, PERFIS } from '../app.js';
import { colunas } from '../graficos.js';

const competenciaAtual = () => hojeISO().slice(0, 7);
const nomeMes = (c) => new Date(`${c}-15T12:00:00`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const mesAnterior = (c, n = -1) => { const d = new Date(`${c}-15T12:00:00`); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 7); };

/* --------------------------------------------------------------- Ranking */
let compRanking = competenciaAtual();
export async function ranking(el) {
  const de = `${compRanking}-01`;
  const ate = new Date(Date.UTC(Number(compRanking.slice(0, 4)), Number(compRanking.slice(5)), 0)).toISOString().slice(0, 10);
  const r = await api.get(E(`/ranking?de=${de}&ate=${ate > hojeISO() ? hojeISO() : ate}`));
  const lista = r.ranking;
  const top = lista.slice(0, 3);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Gestão</span><h1>Ranking dos cobradores</h1><p>Quem mais recuperou em ${nomeMes(compRanking)}: valor, acordos, contatos, conversão da carteira e meta.</p></div>
      <div class="acoes"><button class="btn fantasma" id="ant">← ${nomeMes(mesAnterior(compRanking))}</button>${compRanking < competenciaAtual() ? html`<button class="btn fantasma" id="prox">${nomeMes(mesAnterior(compRanking, 1))} →</button>` : ''}</div></div>
    ${lista.length ? html`<div class="grade g-12" style="margin-bottom:16px">
      <div class="cartao"><div class="podio" style="margin:0">${[top[1], top[0], top[2]].map((x, i) => (x ? html`<div class="${['p2', 'p1', 'p3'][i]}"><div class="avatar" style="margin:0 auto 6px;cursor:default">${iniciais(x.nome)}</div><div class="med">${['🥈', '🥇', '🥉'][i]}</div><div class="nm">${x.nome}</div><div class="vl">${moedaCurta(x.recuperado)}</div><small>${num(x.acordos)} acordos · ${num(x.clientes_recuperados)} clientes</small></div>` : html`<div></div>`))}</div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Recuperado por cobrador</h3><p class="sub">O 1º lugar em destaque</p></div></div><div class="graf" id="g-rank"></div></div></div>` : ''}
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>#</th><th>Cobrador</th><th class="num">Recuperado</th><th>Meta</th><th class="num">Comissão</th><th class="num">Acordos</th><th class="num">Promessas</th><th class="num">Contatos</th><th class="num">Conversão</th><th class="num">Carteira vencida</th></tr></thead><tbody>
    ${lista.length ? lista.map((x) => html`<tr><td><b style="font-size:16px">${x.posicao <= 3 ? ['🥇', '🥈', '🥉'][x.posicao - 1] : `${x.posicao}º`}</b></td><td><div class="nome">${x.nome}</div><div class="meta">${x.perfil}</div></td>
      <td class="num"><b class="verde-txt">${moeda(x.recuperado)}</b></td><td style="min-width:140px">${x.meta ? html`<div class="meta-barra"><i class="${x.meta_bp >= 10000 ? 'estourou' : ''}" style="width:${Math.min(100, x.meta_bp / 100)}%"></i></div><div class="meta">${pct(x.meta_bp, 0)} de ${moedaCurta(x.meta)}</div>` : html`<span class="cinza">sem meta</span>`}</td>
      <td class="num">${moeda(x.comissao)}</td><td class="num">${num(x.acordos)}</td><td class="num">${num(x.promessas)}</td><td class="num">${num(x.contatos)}</td><td class="num">${pct(x.conversao_bp, 0)}</td><td class="num">${moedaCurta(x.carteira_valor)}<div class="meta">${num(x.carteira_clientes)} clientes</div></td></tr>`)
    : html`<tr><td colspan="10">${vazio('Nenhum cobrador ativo.', 'ranking')}</td></tr>`}</tbody></table></div></div>`);
  $('#ant', el).onclick = () => { compRanking = mesAnterior(compRanking); ranking(el); };
  $('#prox', el)?.addEventListener('click', () => { compRanking = mesAnterior(compRanking, 1); ranking(el); });
  if ($('#g-rank', el)) colunas($('#g-rank', el), lista.slice(0, 10).map((x, i) => ({ rotulo: x.nome.split(' ')[0], titulo: x.nome, valor: x.recuperado, extra: `${num(x.acordos)} acordos`, cor: i === 0 ? 'var(--marca)' : 'var(--s1)' })), { destaqueUltimo: false });
}

/* ------------------------------------------------------------- Comissões */
let compComissao = competenciaAtual();
export async function comissoes(el) {
  const d = await api.get(E(`/comissoes?competencia=${compComissao}`));
  const gestor = pode(PERFIS.GESTAO);
  const total = d.linhas.reduce((s, x) => s + x.total, 0);
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Gestão</span><h1>Comissões</h1><p>${nomeMes(compComissao)} · comissão por faixa de atraso sobre o valor recuperado, mais bônus de ${pct(d.bonus_meta_bp, 1)} para quem bate a meta.</p></div>
      <div class="acoes"><button class="btn fantasma" id="ant">← Anterior</button>${compComissao < competenciaAtual() ? html`<button class="btn fantasma" id="prox">Próximo →</button>` : ''}
        ${gestor ? html`<button class="btn" id="b-regras">${icone('config')} Faixas e bônus</button><button class="btn pri" id="b-fechar">${icone('check')} Fechar competência</button>` : ''}</div></div>
    <div class="grade g3 anima" style="margin-bottom:16px">
      <div class="cartao kpi verde"><span class="ico">${icone('dinheiro')}</span><div class="rot">Total a pagar</div><div class="val" data-contar="${total}" data-formato="moeda">${moeda(total)}</div><div class="det">comissões + bônus</div></div>
      <div class="cartao kpi violeta"><span class="ico">${icone('raio')}</span><div class="rot">Recuperado que gerou comissão</div><div class="val">${moedaCurta(d.linhas.reduce((s, x) => s + x.recuperado, 0))}</div><div class="det"><b>${num(d.pagamentos.length)}</b> pagamentos</div></div>
      <div class="cartao kpi ciano"><span class="ico">${icone('alvo')}</span><div class="rot">Bateram a meta</div><div class="val">${num(d.linhas.filter((x) => x.bonus).length)}/${num(d.linhas.filter((x) => x.meta).length)}</div><div class="det">com meta definida</div></div>
    </div>
    <div class="grade g-21">
      <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Cobrador</th><th class="num">Recuperado</th><th class="num">Comissão</th><th class="num">Bônus</th><th class="num">Total</th><th>Fechamento</th><th></th></tr></thead><tbody>
        ${d.linhas.length ? d.linhas.map((x) => html`<tr><td class="nome">${x.nome}</td><td class="num">${moeda(x.recuperado)}</td><td class="num">${moeda(x.comissao)}</td><td class="num">${x.bonus ? html`<b class="verde-txt">${moeda(x.bonus)}</b>` : '—'}</td><td class="num"><b>${moeda(x.total)}</b></td>
          <td>${x.fechamento ? etiqueta(x.fechamento.status) : html`<span class="cinza">aberta</span>`}</td><td class="acao">${gestor && x.fechamento?.status === 'aprovada' ? html`<button class="btn peq pri" data-pagar="${x.fechamento.id}">Marcar como paga</button>` : ''}</td></tr>`) : html`<tr><td colspan="7">${vazio('Sem comissões no mês.', 'dinheiro')}</td></tr>`}</tbody></table></div></div>
      <div class="cartao"><h3 style="margin-bottom:10px">Faixas de comissão</h3><table class="t"><tbody>${d.regras.map((r) => html`<tr><td>${r.nome}</td><td class="cinza">${r.dias_min}${r.dias_max ? `–${r.dias_max}` : '+'} dias</td><td class="num"><b>${pct(r.percentual_bp, 1)}</b></td></tr>`)}</tbody></table></div>
    </div>
    <div class="cartao sem-pad" style="margin-top:16px"><div style="padding:16px 20px 0"><h3>Pagamentos com comissão</h3></div><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Data</th><th>Cliente</th><th>Cobrador</th><th class="num">Atraso</th><th class="num">Valor</th><th class="num">Comissão</th></tr></thead><tbody>
      ${d.pagamentos.slice(0, 300).map((p) => html`<tr><td>${data(p.data)}</td><td>${p.cliente}</td><td>${p.cobrador ?? '—'}</td><td class="num">${p.dias_atraso} d</td><td class="num">${moeda(p.valor_centavos)}</td><td class="num verde-txt">${moeda(p.comissao_centavos)}</td></tr>`)}</tbody></table></div></div>`);
  $('#ant', el).onclick = () => { compComissao = mesAnterior(compComissao); comissoes(el); };
  $('#prox', el)?.addEventListener('click', () => { compComissao = mesAnterior(compComissao, 1); comissoes(el); });
  $$('[data-pagar]', el).forEach((b) => b.addEventListener('click', async () => { await api.post(E(`/comissoes/${b.dataset.pagar}/pagar`)); aviso('Comissão marcada como paga.'); comissoes(el); }));
  $('#b-fechar', el)?.addEventListener('click', async () => {
    const antecipado = compComissao >= competenciaAtual();
    if (!(await confirmar(`Fechar ${nomeMes(compComissao)}`, antecipado ? 'O mês ainda não acabou. Fechar agora aprova os valores atuais (dá para refazer enquanto não forem pagos).' : 'Aprova a comissão de cada cobrador para pagamento.', 'Fechar'))) return;
    const r = await api.post(E('/comissoes/fechar'), { competencia: compComissao, forcar: antecipado }).catch((e) => aviso(e.message, 'erro'));
    if (r) { aviso(`${r.fechados} fechamento(s) aprovados.`); comissoes(el); }
  });
  $('#b-regras', el)?.addEventListener('click', async () => {
    const linha = (r = {}) => html`<div class="linha" data-faixa><input class="in" name="nome" placeholder="Nome" value="${r.nome ?? ''}"><input class="in" type="number" name="dias_min" placeholder="De (dias)" value="${r.dias_min ?? ''}"><input class="in" type="number" name="dias_max" placeholder="Até (vazio = sem limite)" value="${r.dias_max ?? ''}"><input class="in" name="pct" placeholder="%" value="${r.percentual_bp !== undefined ? String(r.percentual_bp / 100).replace('.', ',') : ''}"></div>`;
    const ok = await modal({
      titulo: 'Faixas de comissão', largo: true,
      corpo: html`<div class="form"><p class="cinza" style="margin:0">Percentual sobre o valor recuperado, conforme o atraso da fatura no dia do pagamento.</p><div id="faixas" class="form">${d.regras.map(linha)}</div><button type="button" class="btn peq fantasma" id="mais">${icone('mais')} Faixa</button>
        <label class="campo"><span>Bônus por bater a meta (% do recuperado)</span><input class="in" name="bonus" value="${String(d.bonus_meta_bp / 100).replace('.', ',')}"></label></div>`,
      aoAbrir: (f) => { $('#mais', f).onclick = () => $('#faixas', f).insertAdjacentHTML('beforeend', linha().s); },
      botoes: [{ texto: 'Salvar', acao: async (_d, f) => {
        const bp = (v) => Math.round(Number(String(v).replace(',', '.')) * 100);
        const regras = $$('[data-faixa]', f).map((l) => ({ nome: l.querySelector('[name=nome]').value, dias_min: Number(l.querySelector('[name=dias_min]').value), dias_max: l.querySelector('[name=dias_max]').value ? Number(l.querySelector('[name=dias_max]').value) : null, percentual_bp: bp(l.querySelector('[name=pct]').value) })).filter((x) => x.nome);
        await api.put(E('/comissoes/regras'), { regras, bonus_meta_bp: bp(f.bonus.value) });
        return true;
      } }],
    });
    if (ok) comissoes(el);
  });
}

/* ------------------------------------------------------------ Relatórios */
export async function relatorios(el) {
  const h = hojeISO();
  const tipos = [
    ['carteira', 'Carteira vencida', 'Todos os inadimplentes com valor, atraso, score, cobrador, negativação e acordo.', 'carteira', false],
    ['pagamentos', 'Pagamentos e recuperação', 'Cada pagamento com forma, atraso, cobrador, comissão, credor e parceira.', 'dinheiro', true],
    ['acordos', 'Acordos', 'Origem, original, desconto, total, parcelas e situação.', 'acordo', true],
    ['negativacoes', 'Negativações', 'Birô, valor, aviso, inclusão, baixa e protocolo.', 'negativar', false],
    ['mensagens', 'Mensagens enviadas', 'WhatsApp, e-mail e SMS com status de entrega, campanha e etapa da régua.', 'chat', true],
    ['notificacoes', 'Notificações extrajudiciais', 'Número, envio, leitura e hash de integridade.', 'documento', false],
  ];
  pintar(el, html`<div class="cab"><div><span class="sobre">Gestão</span><h1>Relatórios</h1><p>Exportação em CSV (abre direto no Excel, separado por ponto e vírgula).</p></div>
    <div class="acoes"><label class="campo"><span>De</span><input class="in" type="date" id="de" value="${h.slice(0, 7)}-01"></label><label class="campo"><span>Até</span><input class="in" type="date" id="ate" value="${h}"></label></div></div>
    <div class="grade g3">${tipos.map(([k, t, dsc, ic, per]) => html`<div class="cartao"><div style="display:flex;gap:12px;align-items:flex-start"><span style="background:var(--superficie-3);width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;color:var(--marca)">${icone(ic)}</span>
      <div style="flex:1"><h3>${t}</h3><p class="sub">${dsc}${per ? ' · usa o período' : ''}</p></div></div><button class="btn" style="margin-top:14px" data-r="${k}">${icone('download')} Baixar CSV</button></div>`)}</div>`);
  $$('[data-r]', el).forEach((b) => b.addEventListener('click', async () => {
    b.classList.add('carregando');
    try { await baixar(E(`/relatorios/${b.dataset.r}?de=${$('#de', el).value}&ate=${$('#ate', el).value}`), `${b.dataset.r}-${$('#de', el).value}-a-${$('#ate', el).value}.csv`); } catch (e) { aviso(e.message, 'erro'); } finally { b.classList.remove('carregando'); }
  }));
}

/* ---------------------------------------------------------------- Equipe */
const PERFIL_NOME = { gestor: 'Gestor', supervisor: 'Supervisor', cobrador: 'Cobrador', advogado: 'Advogado' };
export async function equipe(el) {
  const lista = await api.get(E('/equipe'));
  const gestor = pode(PERFIS.GESTAO);
  const juridico = estado.ctx.empresa.modalidade === 'juridico';
  pintar(el, html`<div class="cab"><div><span class="sobre">Gestão</span><h1>Equipe</h1><p>${lista.filter((u) => u.ativo).length} usuários ativos. Metas mensais, quem recebe carteira nova e transferência de carteira ao desligar.</p></div>
    <div class="acoes">${gestor ? html`<button class="btn pri" id="b-novo">${icone('mais')} Novo usuário</button>` : ''}</div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap"><table class="t"><thead><tr><th>Nome</th><th>Perfil</th><th class="num">Carteira</th><th class="num">Meta mensal</th><th>Recebe carteira</th><th>Último acesso</th><th>Situação</th><th></th></tr></thead><tbody>
    ${lista.map((u) => html`<tr><td><div style="display:flex;gap:10px;align-items:center"><span class="avatar" style="width:32px;height:32px;font-size:11px;cursor:default">${iniciais(u.nome)}</span><div><div class="nome">${u.nome}</div><div class="meta">${u.email}${u.oab ? ` · OAB ${u.oab}` : ''}</div></div></div></td>
      <td><span class="tag">${PERFIL_NOME[u.perfil] ?? u.perfil}</span></td><td class="num">${num(u.carteira)}</td><td class="num">${u.meta_mensal_centavos ? moeda(u.meta_mensal_centavos) : '—'}</td><td>${u.recebe_carteira ? 'Sim' : 'Não'}</td><td>${relativo(u.ultimo_acesso)}</td>
      <td>${u.ativo ? etiqueta('ativo') : html`<span class="bdg">Inativo</span>`}</td><td class="acao">${gestor ? html`<button class="btn peq fantasma" data-u="${u.id}">${icone('editar')}</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
  const editar = async (u) => {
    const outros = lista.filter((x) => x.ativo && x.id !== u?.id);
    const ok = await modal({
      titulo: u ? `Editar ${u.nome}` : 'Novo usuário',
      corpo: html`<div class="form"><div class="linha"><label class="campo"><span>Nome</span><input class="in" name="nome" value="${u?.nome ?? ''}"></label>${u ? '' : html`<label class="campo"><span>E-mail</span><input class="in" type="email" name="email"></label>`}</div>
        <div class="linha"><label class="campo"><span>Perfil</span><select class="in" name="perfil">${Object.entries(PERFIL_NOME).filter(([k]) => k !== 'advogado' || juridico).map(([k, t]) => html`<option value="${k}" ${u?.perfil === k ? 'selected' : ''}>${t}</option>`)}</select></label>
          <label class="campo"><span>Telefone</span><input class="in" name="telefone" value="${u?.telefone ?? ''}"></label>${juridico ? html`<label class="campo"><span>OAB</span><input class="in" name="oab" value="${u?.oab ?? ''}"></label>` : ''}</div>
        <div class="linha"><label class="campo"><span>Meta mensal de recuperação (R$)</span><input class="in" name="meta" value="${u ? reais(u.meta_mensal_centavos) : '0'}"></label><label class="campo"><span>${u ? 'Nova senha (opcional)' : 'Senha'}</span><input class="in" type="password" name="senha" autocomplete="new-password"></label></div>
        <label class="chk"><span class="chave"><input type="checkbox" name="recebe_carteira" ${!u || u.recebe_carteira ? 'checked' : ''}><i></i></span> Recebe clientes novos na distribuição automática</label>
        ${u ? html`<label class="chk"><span class="chave"><input type="checkbox" name="ativo" ${u.ativo ? 'checked' : ''}><i></i></span> Usuário ativo</label>
          <label class="campo"><span>Ao desativar, transferir a carteira para</span><select class="in" name="transferir_para"><option value="">Manter sem transferir</option>${outros.map((x) => html`<option value="${x.id}">${x.nome}</option>`)}</select></label>` : ''}</div>`,
      botoes: [{ texto: 'Salvar', acao: async (d) => { if (!d.senha) delete d.senha; if (u) await api.patch(E(`/equipe/${u.id}`), d); else await api.post(E('/equipe'), d); return true; } }],
    });
    if (ok) equipe(el);
  };
  $('#b-novo', el)?.addEventListener('click', () => editar(null));
  $$('[data-u]', el).forEach((b) => b.addEventListener('click', () => editar(lista.find((x) => x.id === Number(b.dataset.u)))));
}

/* ------------------------------------------------------------- Auditoria */
export async function auditoria(el) {
  const lista = await api.get(E('/auditoria'));
  pintar(el, html`<div class="cab"><div><span class="sobre">Administração</span><h1>Auditoria</h1><p>Quem fez o quê: logins, acordos, negativações, alterações de configuração e ações em massa (últimas 500).</p></div></div>
    <div class="filtros"><input class="in busca" id="q" placeholder="Filtrar por usuário ou ação"></div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Quando</th><th>Usuário</th><th>Ação</th><th>Detalhe</th><th>IP</th></tr></thead><tbody id="tb"></tbody></table></div></div>`);
  const desenhar = () => {
    const q = $('#q', el).value.toLowerCase();
    pintar($('#tb', el), lista.filter((a) => !q || `${a.usuario} ${a.acao}`.toLowerCase().includes(q)).map((a) => html`<tr><td>${dataHora(a.criado_em)}</td><td>${a.usuario ?? 'Sistema'}</td><td><span class="tag">${a.acao}</span></td><td class="mono" style="max-width:480px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${a.detalhe ?? ''}">${a.detalhe ?? ''}</td><td class="cinza">${a.ip ?? ''}</td></tr>`));
  };
  $('#q', el).addEventListener('input', desenhar);
  desenhar();
}
