/* Painel master: todas as empresas clientes, a modalidade e os módulos que cada uma usa. */
import { api } from '../api.js';
import { html, pintar, $, $$, icone, moeda, moedaCurta, num, dataHora, relativo, aviso, modal, confirmar, etiqueta, vazio, esc } from '../ui.js';
import { linha, rosca } from '../graficos.js';
import { estado, pode } from '../app.js';

let catalogo = null;
const carregarCatalogo = async () => (catalogo ??= await api.get('/master/catalogo'));
const ICONE_MOD = { departamento: 'departamento', assessoria: 'assessoria', juridico: 'juridico', terceirizada: 'terceirizada' };
const CURTO = { regua: 'Régua', whatsapp: 'WhatsApp', disparos: 'Disparos', email_sms: 'E-mail/SMS', negativacao: 'Negativação', ofertas: 'Ofertas', notificacoes: 'Notificações', acordos: 'Acordos', portal: 'Portal PIX', comissoes: 'Comissões', ixc: 'IXC' };

export async function painel(el) {
  const [p, cat] = await Promise.all([api.get('/master/painel'), carregarCatalogo()]);
  const t = p.totais;
  pintar(el, html`
    <div class="cab"><div><span class="sobre">Painel master</span><h1>Todas as suas empresas, em tempo real</h1><p>${t.empresas} empresas clientes · ${t.usuarios} usuários ativos · ${num(t.clientes)} devedores sob gestão.</p></div>
      <div class="acoes">${pode(['master']) ? html`<button class="btn pri" id="b-nova">${icone('mais')} Nova empresa</button>` : ''}</div></div>
    <div class="grade g4 anima" style="margin-bottom:16px">
      <div class="cartao kpi heroi"><div class="rot">Recuperado no mês · todas as empresas</div><div class="val" data-contar="${t.recuperado_mes}" data-formato="moeda">${moeda(t.recuperado_mes)}</div>
        <div class="det"><span>Carteira vencida sob gestão <b>${moeda(t.carteira_vencida)}</b></span></div><div class="graf" id="g-serie" style="margin-top:10px"></div></div>
      <div class="cartao kpi verde"><span class="ico">${icone('dinheiro')}</span><div class="rot">Receita recorrente</div><div class="val" data-contar="${t.mrr}" data-formato="moeda">${moeda(t.mrr)}</div><div class="det"><b>${t.ativas}</b> empresas ativas</div></div>
      <div class="cartao kpi ciano"><span class="ico">${icone('chat')}</span><div class="rot">Mensagens no mês</div><div class="val" data-contar="${t.mensagens_mes}">${num(t.mensagens_mes)}</div><div class="det"><b>${num(t.negativados)}</b> negativações ativas</div></div>
    </div>
    <div class="grade g-21" style="margin-bottom:16px">
      <div class="cartao"><div class="cartao-topo"><div><h3>Empresas clientes</h3><p class="sub">Clique para abrir o ambiente da empresa (você entra como suporte).</p></div></div>
        <div class="grade g2" id="lista"></div></div>
      <div class="cartao"><div class="cartao-topo"><div><h3>Por modalidade</h3><p class="sub">Tipo de operação de cada cliente</p></div></div><div id="g-mod"></div>
        <div class="separador" style="margin:16px 0"></div>
        <h3 style="margin-bottom:10px">Módulos mais usados</h3>
        ${Object.keys(cat.modulos).map((k) => {
          const n = p.empresas.filter((e) => e.modulos[k]).length;
          return html`<div class="hbar-l" style="margin-bottom:8px"><span>${CURTO[k]}</span><div class="tr"><i style="width:${p.empresas.length ? (n / p.empresas.length) * 100 : 0}%"></i></div><b>${n}/${p.empresas.length}</b></div>`;
        })}
      </div>
    </div>`);
  pintar($('#lista', el), p.empresas.length ? p.empresas.map((e) => cartaoEmpresa(e, cat)) : vazio('Nenhuma empresa cadastrada ainda.', 'empresa'));
  ligarCartoes(el, p.empresas);
  linha($('#g-serie', el), p.serie.map((x) => ({ x: x.d, y: x.v })), { altura: 120, cor: 'var(--marca)', rotulo: 'Recuperado por dia' });
  rosca($('#g-mod', el), p.por_modalidade.map((m) => ({ rotulo: cat.modalidades[m.modalidade].nome, valor: m.n })), { centro: 'empresas', tamanho: 150 });
  $('#b-nova', el)?.addEventListener('click', () => editarEmpresa(null, () => painel(el)));
}

function cartaoEmpresa(e, cat) {
  return html`<div class="cartao emp-cartao" data-id="${e.id}" tabindex="0" role="button" aria-label="Abrir ${e.nome}">
    <div style="display:flex;gap:10px;align-items:flex-start">
      <div class="kpi" style="padding:0"><span class="ico" style="position:static">${icone(ICONE_MOD[e.modalidade])}</span></div>
      <div style="min-width:0;flex:1"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${e.nome}</b><span class="cinza" style="font-size:12px">${cat.modalidades[e.modalidade].nome} · ${e.plano}</span></div>
      ${etiqueta(e.status)}
    </div>
    <div class="emp-nums"><div><span>Devedores</span><b>${num(e.clientes)}</b></div><div><span>Vencido</span><b>${moedaCurta(e.carteira_vencida)}</b></div><div><span>Recup. mês</span><b class="verde-txt">${moedaCurta(e.recuperado_mes)}</b></div></div>
    <div class="mod">${Object.keys(cat.modulos).map((k) => html`<span class="${e.modulos[k] ? '' : 'off'}" title="${cat.modulos[k]}">${CURTO[k]}</span>`)}</div>
    <div style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:12px" class="cinza">${icone('usuario')} ${e.usuarios}/${e.limite_usuarios} usuários · último acesso ${relativo(e.ultimo_acesso)}
      ${pode(['master']) ? html`<button class="btn peq fantasma" style="margin-left:auto" data-editar="${e.id}">${icone('editar')} Editar</button>` : ''}</div>
  </div>`;
}
function ligarCartoes(el, empresas, depois) {
  $$('.emp-cartao', el).forEach((c) => {
    const abrir = () => { location.hash = `#/e/${c.dataset.id}/painel`; };
    c.addEventListener('click', (ev) => { if (!ev.target.closest('[data-editar]')) abrir(); });
    c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') abrir(); });
  });
  $$('[data-editar]', el).forEach((b) => b.addEventListener('click', () => editarEmpresa(empresas.find((x) => x.id === Number(b.dataset.editar)), depois ?? (() => painel(el)))));
}

export async function empresas(el) {
  const [p, cat] = await Promise.all([api.get('/master/painel'), carregarCatalogo()]);
  const desenhar = (filtro = '') => {
    const lista = p.empresas.filter((e) => (!filtro || e.modalidade === filtro));
    pintar($('#lista', el), lista.length ? lista.map((e) => cartaoEmpresa(e, cat)) : vazio('Nenhuma empresa nesta modalidade.', 'empresa'));
    ligarCartoes(el, p.empresas, () => empresas(el));
  };
  pintar(el, html`<div class="cab"><div><span class="sobre">Plataforma</span><h1>Empresas clientes</h1><p>Modalidade, módulos contratados, plano e limites de cada cliente.</p></div>
    <div class="acoes">${pode(['master']) ? html`<button class="btn pri" id="b-nova">${icone('mais')} Nova empresa</button>` : ''}</div></div>
    <div class="filtros"><div class="pilulas" id="filtro"><button class="ativo" data-v="">Todas (${p.empresas.length})</button>${Object.entries(cat.modalidades).map(([k, m]) => html`<button data-v="${k}">${m.nome} (${p.empresas.filter((e) => e.modalidade === k).length})</button>`)}</div></div>
    <div class="grade g3" id="lista"></div>`);
  $$('#filtro button', el).forEach((b) => b.addEventListener('click', () => { $$('#filtro button', el).forEach((x) => x.classList.toggle('ativo', x === b)); desenhar(b.dataset.v); }));
  desenhar();
  $('#b-nova', el)?.addEventListener('click', () => editarEmpresa(null, () => empresas(el)));
}

async function editarEmpresa(e, depois) {
  const cat = await carregarCatalogo();
  const mods = e?.modulos ?? Object.fromEntries(Object.keys(cat.modulos).map((k) => [k, true]));
  const r = await modal({
    titulo: e ? `Editar ${e.nome}` : 'Nova empresa cliente',
    largo: true,
    corpo: html`<div class="form">
      <div class="linha"><label class="campo"><span>Nome da empresa</span><input class="in" name="nome" value="${e?.nome ?? ''}" required></label>
        <label class="campo"><span>CNPJ</span><input class="in" name="documento" value="${e?.documento ?? ''}"></label></div>
      <div class="linha"><label class="campo"><span>E-mail</span><input class="in" name="email" type="email" value="${e?.email ?? ''}"></label>
        <label class="campo"><span>Telefone</span><input class="in" name="telefone" value="${e?.telefone ?? ''}"></label></div>
      <div class="campo"><span>Modalidade (define as funções do sistema)</span><div class="modalidade-op">
        ${Object.entries(cat.modalidades).map(([k, m]) => html`<label><input type="radio" name="modalidade" value="${k}" ${(e?.modalidade ?? 'departamento') === k ? 'checked' : ''}><b>${icone(ICONE_MOD[k])} ${m.nome}</b><span>${m.descricao}</span></label>`)}</div></div>
      <div class="campo"><span>Módulos contratados</span><div class="modulos-op">
        ${Object.entries(cat.modulos).map(([k, t]) => html`<label class="chk"><span class="chave"><input type="checkbox" data-mod="${k}" ${mods[k] ? 'checked' : ''}><i></i></span>${t}</label>`)}</div></div>
      <div class="linha"><label class="campo"><span>Plano</span><input class="in" name="plano" value="${e?.plano ?? 'Pro'}"></label>
        <label class="campo"><span>Mensalidade (R$)</span><input class="in" name="mensalidade" value="${e ? (e.mensalidade_centavos / 100).toFixed(2).replace('.', ',') : '0,00'}"></label>
        <label class="campo"><span>Limite de usuários</span><input class="in" name="limite_usuarios" type="number" min="1" data-num value="${e?.limite_usuarios ?? 10}"></label></div>
      ${e ? '' : html`<div class="separador"></div><b>Gestor inicial (acesso da empresa)</b>
        <div class="linha"><label class="campo"><span>Nome</span><input class="in" name="g_nome" required></label><label class="campo"><span>E-mail</span><input class="in" name="g_email" type="email" required></label>
        <label class="campo"><span>Senha</span><input class="in" name="g_senha" type="password" autocomplete="new-password"><small>Mínimo de 8 caracteres.</small></label></div>`}
    </div>`,
    botoes: [
      ...(e ? [{ texto: e.status === 'bloqueada' ? 'Desbloquear' : 'Bloquear', classe: 'fantasma', acao: () => statusEmpresa(e) }, { texto: 'Excluir', classe: 'perigo', acao: () => excluirEmpresa(e) }] : []),
      { texto: e ? 'Salvar' : 'Criar empresa', acao: async (d, form) => {
        const corpo = { nome: d.nome, documento: d.documento, email: d.email, telefone: d.telefone, modalidade: d.modalidade, plano: d.plano, mensalidade_centavos: d.mensalidade, limite_usuarios: d.limite_usuarios,
          modulos: Object.fromEntries($$('[data-mod]', form).map((c) => [c.dataset.mod, c.checked])) };
        if (e) await api.patch(`/master/empresas/${e.id}`, corpo);
        else await api.post('/master/empresas', { ...corpo, gestor: { nome: d.g_nome, email: d.g_email, senha: d.g_senha } });
        aviso(e ? 'Empresa atualizada.' : 'Empresa criada com régua, modelos e comissões padrão da modalidade.');
        return true;
      } },
    ],
  });
  if (r) depois?.();
}
async function statusEmpresa(e) {
  if (e.status === 'bloqueada') { await api.post(`/master/empresas/${e.id}/status`, { status: 'ativa' }); aviso('Empresa desbloqueada.'); return true; }
  const r = await modal({ titulo: `Bloquear ${e.nome}`, corpo: html`<label class="campo"><span>Motivo (aparece para a equipe da empresa)</span><input class="in" name="motivo" required></label>`,
    botoes: [{ texto: 'Bloquear', classe: 'perigo', acao: async (d) => { await api.post(`/master/empresas/${e.id}/status`, { status: 'bloqueada', motivo: d.motivo }); return true; } }] });
  if (r) aviso('Empresa bloqueada.');
  return r ? true : false;
}
async function excluirEmpresa(e) {
  const r = await modal({ titulo: `Excluir ${e.nome}`, corpo: html`<p class="cinza" style="margin-top:0">A empresa some do painel e ninguém dela consegue entrar. Digite <b>${e.nome}</b> para confirmar.</p><input class="in" name="confirmar">`,
    botoes: [{ texto: 'Excluir definitivamente', classe: 'perigo', acao: async (d) => { await api.post(`/master/empresas/${e.id}/status`, { status: 'excluida', confirmar: d.confirmar }); return true; } }] });
  if (r) aviso('Empresa excluída.');
  return r ? true : false;
}

export async function usuarios(el) {
  const lista = await api.get('/master/usuarios');
  pintar(el, html`<div class="cab"><div><span class="sobre">Plataforma</span><h1>Usuários</h1><p>Equipe da plataforma (master e suporte) e usuários de todas as empresas.</p></div>
    <div class="acoes">${pode(['master']) ? html`<button class="btn pri" id="b-novo">${icone('mais')} Usuário da plataforma</button>` : ''}</div></div>
    <div class="filtros"><input class="in busca" id="q" placeholder="Filtrar por nome, e-mail ou empresa"></div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Nome</th><th>Empresa</th><th>Perfil</th><th>Último acesso</th><th>Situação</th><th></th></tr></thead><tbody id="tb"></tbody></table></div></div>`);
  const desenhar = () => {
    const q = $('#q', el).value.toLowerCase();
    pintar($('#tb', el), lista.filter((u) => !q || `${u.nome} ${u.email} ${u.empresa ?? 'plataforma'}`.toLowerCase().includes(q)).map((u) => html`<tr>
      <td><div class="nome">${u.nome}</div><div class="meta">${u.email}</div></td><td>${u.empresa ?? html`<span class="bdg violeta sem">Plataforma</span>`}</td><td><span class="tag">${u.perfil}</span></td>
      <td>${dataHora(u.ultimo_acesso)}</td><td>${u.ativo ? etiqueta('ativo') : html`<span class="bdg">Inativo</span>`}</td>
      <td class="acao">${pode(['master']) && u.id !== estado.usuario.id ? html`<button class="btn peq fantasma" data-senha="${u.id}">Redefinir senha</button> <button class="btn peq fantasma" data-ativo="${u.id}">${u.ativo ? 'Desativar' : 'Ativar'}</button>` : ''}</td></tr>`));
    $$('[data-ativo]', el).forEach((b) => b.addEventListener('click', async () => { const u = lista.find((x) => x.id === Number(b.dataset.ativo)); await api.post(`/master/usuarios/${u.id}/ativo`, { ativo: !u.ativo }); u.ativo = u.ativo ? 0 : 1; desenhar(); }));
    $$('[data-senha]', el).forEach((b) => b.addEventListener('click', () => modal({ titulo: 'Redefinir senha', corpo: html`<label class="campo"><span>Nova senha</span><input class="in" type="password" name="senha" autocomplete="new-password"></label>`,
      botoes: [{ texto: 'Salvar', acao: async (d) => { await api.post(`/master/usuarios/${b.dataset.senha}/senha`, d); aviso('Senha redefinida.'); return true; } }] })));
  };
  $('#q', el).addEventListener('input', desenhar);
  desenhar();
  $('#b-novo', el)?.addEventListener('click', async () => {
    const r = await modal({ titulo: 'Novo usuário da plataforma', corpo: html`<div class="form"><label class="campo"><span>Nome</span><input class="in" name="nome"></label><label class="campo"><span>E-mail</span><input class="in" name="email" type="email"></label>
      <div class="linha"><label class="campo"><span>Perfil</span><select class="in" name="perfil"><option value="suporte">Suporte (vê e atende todas as empresas)</option><option value="master">Master (controle total)</option></select></label>
      <label class="campo"><span>Senha</span><input class="in" type="password" name="senha" autocomplete="new-password"></label></div></div>`,
      botoes: [{ texto: 'Criar', acao: async (d) => { await api.post('/master/usuarios', d); return true; } }] });
    if (r) usuarios(el);
  });
}

export async function auditoria(el) {
  const lista = await api.get('/master/auditoria');
  pintar(el, html`<div class="cab"><div><span class="sobre">Plataforma</span><h1>Auditoria</h1><p>As últimas 300 ações registradas em todas as empresas.</p></div></div>
    <div class="cartao sem-pad"><div class="tabela-wrap alta"><table class="t"><thead><tr><th>Quando</th><th>Empresa</th><th>Usuário</th><th>Ação</th><th>Detalhe</th><th>IP</th></tr></thead><tbody>
    ${lista.map((a) => html`<tr><td>${dataHora(a.criado_em)}</td><td>${a.empresa ?? '—'}</td><td>${a.usuario ?? '—'}</td><td><span class="tag">${a.acao}</span></td><td class="mono" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${a.detalhe ?? ''}">${a.detalhe ?? ''}</td><td class="cinza">${a.ip ?? ''}</td></tr>`)}
    </tbody></table></div></div>`);
}
export { esc };
