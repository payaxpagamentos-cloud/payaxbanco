import { api } from './api.js';
import { h, fmt, cartao, tabela, selo, modal, formulario, toast, ALERTAS, PLATAFORMAS } from './ui.js';
import { blocoIdentidade, resumoIdentidade } from './identidade.js';
import { decidir } from './cliente.js';

/** Telas da agência: visão geral dos clientes, aprovações, clientes, acessos, configurações e auditoria. */

export async function telaVisao(ctx) {
  const [{ clientes }, pend] = await Promise.all([api.get('/agencia/resumo'), api.get('/agencia/pendencias')]);
  const ativos = clientes.filter((c) => c.ativo);
  const soma = (k) => ativos.reduce((s, c) => s + (c[k] ?? 0), 0);
  const alertas = ativos.flatMap((c) => c.alertas.map((a) => ({ ...a, cliente: c.nome, cid: c.id })));
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Visão geral')),
    h('div', { class: 'grade-saldos' },
      h('a', { class: 'saldo-card destaque', href: '#/aprovacoes' }, h('span', {}, 'Esperando sua aprovação'), h('strong', {}, String(pend.recargas.length + pend.alocacoes.length)),
        h('small', {}, `${pend.recargas.length} recarga(s) · ${pend.alocacoes.length} pedido(s) de saldo`)),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Investido (30 dias)'), h('strong', {}, fmt.reais(soma('gasto_30d_centavos'))), h('small', {}, `${ativos.length} cliente(s) ativo(s)`)),
      h('div', { class: 'saldo-card' }, h('span', {}, 'Saldo dos clientes'), h('strong', {}, fmt.reais(soma('carteira_centavos') + soma('campanhas_centavos'))),
        h('small', {}, `Carteiras ${fmt.reais(soma('carteira_centavos'))} · campanhas ${fmt.reais(soma('campanhas_centavos'))}`))),
    alertas.length ? cartao('Campanhas com saldo baixo', tabela([
      { titulo: 'Cliente', valor: (a) => a.cliente },
      { titulo: 'Campanha', valor: (a) => a.campanha },
      { titulo: 'Situação', valor: (a) => selo(ALERTAS[a.tipo], a.tipo === 'acabando' ? 'aviso' : 'erro') },
      { titulo: 'Saldo', valor: (a) => fmt.reais(a.saldo_centavos), classe: 'num' },
      { titulo: 'Dura', valor: (a) => (a.dias_restantes === null ? '—' : `${String(a.dias_restantes).replace('.', ',')} dias`), classe: 'num' },
    ], alertas, { aoClicar: (a) => { location.hash = `#/c/${a.cid}/campanhas/${a.campanha_id}`; } })) : null,
    cartao('Clientes', tabela([
      { titulo: 'Cliente', valor: (c) => h('div', {}, h('strong', {}, c.nome), h('small', { class: 'sub' }, `@${c.slug}`)) },
      { titulo: 'Ativas', valor: (c) => c.campanhas_ativas, classe: 'num' },
      { titulo: 'Investido 30d', valor: (c) => fmt.reais(c.gasto_30d_centavos), classe: 'num' },
      { titulo: 'Conv. 30d', valor: (c) => fmt.num(c.conversoes_30d), classe: 'num' },
      { titulo: 'ROAS 30d', valor: (c) => fmt.vezes(c.roas_30d), classe: 'num' },
      { titulo: 'Carteira', valor: (c) => fmt.reais(c.carteira_centavos), classe: 'num' },
      { titulo: 'Nas campanhas', valor: (c) => fmt.reais(c.campanhas_centavos), classe: 'num' },
      { titulo: 'Avisos', valor: (c) => h('div', { class: 'linha-botoes' },
        c.alertas.length ? selo(`${c.alertas.length} saldo baixo`, 'aviso') : null,
        c.recargas_pendentes + c.alocacoes_pendentes ? selo(`${c.recargas_pendentes + c.alocacoes_pendentes} pendente(s)`, 'info') : null,
        !c.ativo ? selo('Inativo') : null) },
      { titulo: 'Dados até', valor: (c) => fmt.data(c.dados_ate) },
    ], clientes, { vazio: 'Cadastre o primeiro cliente em Clientes.', aoClicar: (c) => { location.hash = `#/c/${c.id}/painel`; } })));
}

export async function telaAprovacoes(ctx) {
  const pend = await api.get('/agencia/pendencias');
  const confirmar = async (r) => {
    try { await api.post(`/clientes/${r.cliente_id}/recargas/${r.id}/confirmar`); toast('Recarga confirmada.'); ctx.recarregar(); } catch (e) { toast(e.message, 'erro'); }
  };
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Aprovações')),
    !ctx.admin ? h('p', { class: 'aviso-faixa' }, 'Só a administração confirma recargas e aprova a movimentação de saldo.') : null,
    cartao('Recargas aguardando confirmação do recebimento', tabela([
      { titulo: 'Cliente', valor: (r) => r.cliente_nome },
      { titulo: 'Pedida em', valor: (r) => fmt.dataHora(r.criado_em) },
      { titulo: 'Forma', valor: (r) => (r.forma === 'pix' ? `PIX · ${r.txid}` : 'Transferência') },
      { titulo: 'Valor', valor: (r) => fmt.reais(r.valor_centavos), classe: 'num' },
      { titulo: 'Observação', valor: (r) => r.observacao ?? '' },
      { titulo: '', valor: (r) => (ctx.admin ? h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => modal('Confirmar recebimento', (fechar) => h('div', { class: 'pilha' },
        h('p', {}, `Confirme só depois de ver ${fmt.reais(r.valor_centavos)} de ${r.cliente_nome} na conta da agência.`),
        h('div', { class: 'form-acoes' }, h('button', { class: 'btn', onclick: fechar }, 'Voltar'), h('button', { class: 'btn btn-primario', onclick: () => { fechar(); confirmar(r); } }, 'Confirmo o recebimento')))) }, 'Confirmar') : '') },
    ], pend.recargas, { vazio: 'Nenhuma recarga pendente.' })),
    cartao('Pedidos de saldo para campanhas', tabela([
      { titulo: 'Cliente', valor: (a) => a.cliente_nome },
      { titulo: 'Campanha', valor: (a) => h('div', {}, a.campanha_nome, h('small', { class: 'sub' }, ` ${PLATAFORMAS[a.plataforma]}`)) },
      { titulo: 'Tipo', valor: (a) => (a.tipo === 'alocar' ? 'Adicionar saldo' : 'Devolver à carteira') },
      { titulo: 'Valor', valor: (a) => fmt.reais(a.valor_centavos), classe: 'num' },
      { titulo: 'Pedido por', valor: (a) => `${a.solicitada_por_nome ?? '—'} · ${fmt.dataHora(a.criado_em)}` },
      { titulo: 'Observação', valor: (a) => a.observacao ?? '' },
      { titulo: '', valor: (a) => (ctx.admin ? h('div', { class: 'linha-botoes' },
        h('button', { class: 'btn btn-pequeno btn-primario', onclick: () => decidir(ctx, a, 'aprovar', a.cliente_id) }, 'Aprovar'),
        h('button', { class: 'btn btn-pequeno', onclick: () => decidir(ctx, a, 'recusar', a.cliente_id) }, 'Recusar')) : '') },
    ], pend.alocacoes, { vazio: 'Nenhum pedido pendente.' })));
}

export async function telaClientes(ctx) {
  const { clientes } = await api.get('/agencia/clientes');
  let idv = {};
  try { idv = (await api.get('/agencia/identidade')).identidades; } catch { /* sem pasta de entregas */ }
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Clientes'),
      h('div', { class: 'linha-botoes' },
        h('button', { class: 'btn', onclick: () => identidadeInterno(ctx) }, '🎨 Identidade da Konquiste'),
        h('button', { class: 'btn btn-primario', onclick: () => editarCliente(ctx) }, 'Novo cliente'))),
    cartao(null, tabela([
      { titulo: 'Nome', valor: (c) => h('strong', {}, c.nome) },
      { titulo: 'Identificador', valor: (c) => `@${c.slug}` },
      { titulo: 'Identidade visual', valor: (c) => resumoIdentidade(idv[c.slug]) },
      { titulo: 'Contato', valor: (c) => [c.email, c.telefone].filter(Boolean).join(' · ') || '—' },
      { titulo: 'Aviso de saldo', valor: (c) => `${c.alerta_dias} dia(s)` },
      { titulo: 'Situação', valor: (c) => (c.ativo ? selo('Ativo', 'ok') : selo('Inativo')) },
      { titulo: '', valor: (c) => h('div', { class: 'linha-botoes' },
        h('a', { class: 'btn btn-pequeno btn-primario', href: `#/c/${c.id}/painel` }, 'Abrir portal'),
        h('button', { class: 'btn btn-pequeno', onclick: () => editarCliente(ctx, c) }, 'Editar'),
        h('button', { class: 'btn btn-pequeno', onclick: () => novoUsuario(ctx, clientes, c.id) }, 'Criar usuário')) },
    ], clientes, { vazio: 'Nenhum cliente ainda.' })));
}

/** Cadastro do cliente: dados + identidade visual (que a equipe usa como modelo em todo pedido de criação). */
async function editarCliente(ctx, c = null) {
  const idv = await blocoIdentidade(c?.slug ?? null);
  modal(c ? 'Editar cliente' : 'Novo cliente', (fechar) => {
    const form = formulario([
      { nome: 'nome', rotulo: 'Nome', valor: c?.nome, obrigatorio: true, meia: true },
      { nome: 'slug', rotulo: 'Identificador (perfil, sem @)', valor: c?.slug, meia: true, placeholder: 'casaorganizacaolazer', ajuda: 'O mesmo nome da pasta em clientes/ e entregas/.' },
      { nome: 'documento', rotulo: 'CPF / CNPJ', valor: c?.documento, meia: true },
      { nome: 'email', rotulo: 'E-mail', tipo: 'email', valor: c?.email, meia: true },
      { nome: 'telefone', rotulo: 'Telefone', valor: c?.telefone, meia: true },
      { nome: 'alerta_dias', rotulo: 'Avisar quando o saldo cobrir menos de (dias)', inputmode: 'numeric', valor: String(c?.alerta_dias ?? 3), meia: true },
      ...(c ? [{ nome: 'ativo', rotulo: 'Situação', tipo: 'select', opcoes: { 1: 'Ativo', 0: 'Inativo (sem acesso ao portal)' }, valor: String(c.ativo) }] : []),
    ], async (d) => {
      const dados = Object.fromEntries(Object.entries(d).filter(([k, v]) => k && typeof v === 'string'));
      if (!dados.slug) delete dados.slug;
      if (dados.ativo !== undefined) dados.ativo = dados.ativo === '1';
      const r = c ? await api.patch(`/agencia/clientes/${c.id}`, dados) : await api.post('/agencia/clientes', dados);
      const slug = r?.cliente?.slug ?? dados.slug ?? c?.slug;
      try {
        await idv.salvar(slug);
      } catch (e) {
        fechar();
        toast(`Cliente salvo, mas a identidade visual não: ${e.message}`, 'erro');
        return ctx.recarregar();
      }
      fechar();
      toast('Cliente e identidade visual salvos.');
      ctx.recarregar();
    }, { cancelar: fechar, botao: 'Salvar' });
    form.insertBefore(idv.el, form.querySelector('.form-erro'));
    return form;
  }, { largura: 820, classe: 'modal-grande' });
}

/** Identidade visual da própria agência (pedidos com cliente "Interno"). */
async function identidadeInterno(ctx) {
  const idv = await blocoIdentidade('interno');
  modal('Identidade da Konquiste (Interno)', (fechar) => {
    const erro = h('p', { class: 'form-erro', role: 'alert' });
    const btn = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
      btn.disabled = true; erro.textContent = '';
      try { await idv.salvar('interno'); fechar(); toast('Identidade da Konquiste salva.'); ctx.recarregar(); } catch (e) { erro.textContent = e.message; } finally { btn.disabled = false; }
    } }, 'Salvar');
    return h('div', { class: 'pilha' }, idv.el, erro, h('div', { class: 'form-acoes' }, h('button', { class: 'btn', type: 'button', onclick: fechar }, 'Cancelar'), btn));
  }, { largura: 820, classe: 'modal-grande' });
}

function novoUsuario(ctx, clientes, clienteId = null) {
  const perfis = ctx.admin
    ? { equipe: 'Equipe da agência', cliente: 'Cliente (portal do cliente)', admin: 'Administração (aprova dinheiro)' }
    : { cliente: 'Cliente (portal do cliente)' };
  const inicial = clienteId || !ctx.admin ? 'cliente' : 'equipe';
  modal('Novo usuário', (fechar) => {
    const form = formulario([
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true, meia: true },
      { nome: 'email', rotulo: 'E-mail (login)', tipo: 'email', obrigatorio: true, meia: true },
      { nome: 'senha', rotulo: 'Senha inicial', tipo: 'password', autocomplete: 'new-password', obrigatorio: true, meia: true, ajuda: 'Mínimo de 8 caracteres.' },
      { nome: 'perfil', rotulo: 'Tipo de usuário', tipo: 'select', opcoes: perfis, valor: inicial, meia: true },
      { nome: 'cliente_id', rotulo: 'De qual cliente', tipo: 'select', opcoes: Object.fromEntries(clientes.map((c) => [String(c.id), c.nome])), valor: String(clienteId ?? clientes[0]?.id ?? '') },
    ], async (d) => {
      if (d.perfil !== 'cliente') delete d.cliente_id;
      else if (!d.cliente_id) throw new Error('Cadastre o cliente primeiro (menu Clientes).');
      await api.post('/agencia/usuarios', d);
      fechar();
      toast('Usuário criado. Passe o e-mail e a senha inicial para a pessoa.');
      ctx.recarregar();
    }, { cancelar: fechar, botao: 'Criar usuário' });
    // "De qual cliente" só aparece para usuário do tipo Cliente.
    const perfil = form.querySelector('[name=perfil]');
    const campoCliente = form.querySelector('[name=cliente_id]').closest('.campo');
    const ajustar = () => { campoCliente.style.display = perfil.value === 'cliente' ? '' : 'none'; };
    perfil.addEventListener('change', ajustar);
    ajustar();
    return form;
  });
}

export async function telaUsuarios(ctx) {
  const [{ usuarios }, { clientes }] = await Promise.all([api.get('/agencia/usuarios'), api.get('/agencia/clientes')]);
  const PERFIS = { admin: 'Administração', equipe: 'Equipe', cliente: 'Cliente' };
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Usuários'), h('button', { class: 'btn btn-primario', disabled: !clientes.length && !ctx.admin, onclick: () => novoUsuario(ctx, clientes) }, 'Novo usuário')),
    cartao(null, tabela([
      { titulo: 'Nome', valor: (u) => h('strong', {}, u.nome) },
      { titulo: 'E-mail', valor: (u) => u.email },
      { titulo: 'Perfil', valor: (u) => `${PERFIS[u.perfil]}${u.cliente_nome ? ` · ${u.cliente_nome}` : ''}` },
      { titulo: 'Último acesso', valor: (u) => fmt.dataHora(u.ultimo_acesso) },
      { titulo: 'Situação', valor: (u) => (u.ativo ? selo('Ativo', 'ok') : selo('Inativo')) },
      { titulo: '', valor: (u) => (u.perfil !== 'cliente' && !ctx.admin ? '' : h('div', { class: 'linha-botoes' },
        h('button', { class: 'btn btn-pequeno', onclick: async () => { try { await api.patch(`/agencia/usuarios/${u.id}`, { ativo: !u.ativo }); ctx.recarregar(); } catch (e) { toast(e.message, 'erro'); } } }, u.ativo ? 'Desativar' : 'Ativar'),
        h('button', { class: 'btn btn-pequeno', onclick: () => modal(`Nova senha — ${u.nome}`, (fechar) => formulario([{ nome: 'senha', rotulo: 'Nova senha', tipo: 'password', autocomplete: 'new-password' }],
          async (d) => { await api.patch(`/agencia/usuarios/${u.id}`, d); fechar(); toast('Senha alterada.'); }, { cancelar: fechar })) }, 'Trocar senha'))) },
    ], usuarios)));
}

export async function telaConfig(ctx) {
  const { configuracoes: c } = await api.get('/agencia/configuracoes');
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Configurações')),
    cartao('Agência e recebimento das recargas', formulario([
      { nome: 'nome_agencia', rotulo: 'Nome da agência', valor: c.nome_agencia },
      { nome: 'pix_chave', rotulo: 'Chave PIX que recebe as recargas', valor: c.pix_chave, ajuda: 'E-mail, telefone (+55…), CPF/CNPJ ou chave aleatória.' },
      { nome: 'pix_recebedor', rotulo: 'Nome do recebedor (como no banco)', valor: c.pix_recebedor },
      { nome: 'pix_cidade', rotulo: 'Cidade do recebedor', valor: c.pix_cidade },
      { nome: 'recarga_minima', rotulo: 'Recarga mínima (R$)', valor: fmt.campo(Number(c.recarga_minima_centavos)), inputmode: 'decimal' },
      { nome: 'instrucoes_recarga', rotulo: 'Instruções mostradas ao cliente', tipo: 'textarea', valor: c.instrucoes_recarga, linhas: 3 },
    ], async (d) => {
      const reais = Number(String(d.recarga_minima || '0').replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(reais) || reais < 0) throw new Error('Recarga mínima inválida.');
      delete d.recarga_minima;
      await api.put('/agencia/configuracoes', { ...d, recarga_minima_centavos: Math.round(reais * 100) });
      toast('Configurações salvas.');
      ctx.recarregar();
    })),
    await cartaoAtualizar(ctx));
}

/** Atualizar o sistema pelo portal: escolhe o .zip (no celular, de Downloads ou do WhatsApp), confirma a senha e pronto. */
async function cartaoAtualizar(ctx) {
  const s = await api.get('/agencia/sistema');
  const situacao = h('p', { class: 'form-erro', role: 'status' });
  const arquivo = h('input', { type: 'file', name: 'pacote', accept: '.zip,application/zip,application/x-zip-compressed' });
  const senha = h('input', { type: 'password', name: 'senha', autocomplete: 'current-password', placeholder: 'Sua senha' });
  const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Enviar e atualizar');

  /** Espera o portal voltar já na versão nova e recarrega a página. */
  const esperarVoltar = async (nova) => {
    for (let i = 0; i < 45; i += 1) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const p = await api.get('/publico');
        if (!nova || p.versao === nova) { situacao.textContent = `Pronto! Versão ${p.versao} no ar. Recarregando…`; setTimeout(() => location.reload(), 1200); return; }
      } catch { /* ainda reiniciando */ }
    }
    situacao.textContent = 'O portal está demorando para voltar. Aguarde um pouco e recarregue a página. Se a versão nova não subir, ele volta sozinho para a anterior.';
  };

  const form = h('form', { class: 'form' },
    h('label', { class: 'campo' }, h('span', {}, 'Arquivo de atualização (.zip)'), arquivo,
      h('small', {}, 'O "atualizacao-agencia-....zip" (portal) ou o "robos-konquiste-....zip" (robôs). No celular: toque e escolha em Downloads, Arquivos ou no WhatsApp.')),
    h('label', { class: 'campo' }, h('span', {}, 'Confirme com a sua senha'), senha),
    situacao,
    h('div', { class: 'form-acoes' }, botao));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = arquivo.files?.[0];
    if (!f) { situacao.textContent = 'Escolha o arquivo .zip da atualização.'; return; }
    if (!senha.value) { situacao.textContent = 'Digite a sua senha para confirmar.'; return; }
    botao.disabled = true;
    situacao.className = 'form-ok';
    situacao.textContent = `Enviando ${f.name} (${Math.round(f.size / 1024)} KB) e testando a versão nova… não feche esta tela.`;
    try {
      const r = await api.enviarArquivo('/agencia/sistema/atualizar', f, { 'x-confirmacao': senha.value });
      if (r.tipo === 'robos') {
        situacao.className = 'form-ok';
        situacao.textContent = `Robôs atualizados para a versão ${r.versao}. Já valem no próximo expediente (em até 1 minuto).`;
        botao.disabled = false;
        arquivo.value = '';
        return;
      }
      situacao.className = 'form-ok';
      situacao.textContent = `Versão ${r.versao} instalada. Reiniciando o portal (leva alguns segundos)…`;
      await esperarVoltar(r.versao);
    } catch (err) {
      situacao.className = 'form-erro';
      situacao.textContent = err.message;
      botao.disabled = false;
    }
  });

  const voltar = () => modal('Voltar para a versão anterior', (fechar) => formulario([
    { nome: 'senha', rotulo: 'Confirme com a sua senha', tipo: 'password', autocomplete: 'current-password', obrigatorio: true },
  ], async (d) => {
    const r = await api.post('/agencia/sistema/reverter', d);
    fechar();
    situacao.textContent = `Voltando para a versão ${r.versao ?? 'anterior'}. Reiniciando…`;
    await esperarVoltar(r.versao);
  }, { cancelar: fechar, botao: 'Voltar versão' }));

  const NOMES = { sistema_atualizado: 'Atualizado', sistema_revertido: 'Voltou versão' };
  return cartao('Atualizar o sistema',
    h('p', { class: 'sub' }, 'Versão do portal: ', h('strong', {}, s.versao ?? 'desenvolvimento'), s.robos ? [' · Robôs: ', h('strong', {}, s.robos)] : null,
      '. A versão nova é testada antes de instalar e, se não subir, o portal volta sozinho para a anterior. O banco, as entregas e o .env não são mexidos.'),
    s.ultima_falha ? h('p', { class: 'aviso-faixa' }, `A versão ${s.ultima_falha.versao ?? 'nova'} não iniciou e o portal voltou sozinho para a ${s.ultima_falha.voltou_para ?? 'anterior'} (${fmt.dataHora(s.ultima_falha.em)}).${s.ultima_falha.erro ? ` Motivo: ${s.ultima_falha.erro}` : ''}`) : null,
    form,
    s.backups ? h('div', { class: 'linha-botoes' }, h('button', { class: 'btn btn-pequeno', type: 'button', onclick: voltar }, 'Voltar para a versão anterior')) : null,
    s.historico?.length ? h('details', {}, h('summary', {}, 'Histórico de atualizações'), h('ul', { class: 'lista-simples' },
      s.historico.map((x) => h('li', {}, `${fmt.dataHora(x.criado_em)} — ${NOMES[x.acao] ?? x.acao}: ${x.detalhes.de ?? '?'} → ${x.detalhes.para ?? '?'}${x.usuario ? ` (${x.usuario})` : ''}`)))) : null);
}

export async function telaAuditoria() {
  const { registros } = await api.get('/agencia/auditoria');
  return h('div', { class: 'pilha' },
    h('div', { class: 'cabecalho-tela' }, h('h1', {}, 'Registro de atividades')),
    cartao(null, tabela([
      { titulo: 'Quando', valor: (r) => fmt.dataHora(r.criado_em) },
      { titulo: 'Quem', valor: (r) => r.usuario_nome ?? '—' },
      { titulo: 'Cliente', valor: (r) => r.cliente_nome ?? '—' },
      { titulo: 'Ação', valor: (r) => r.acao.replace(/_/g, ' ') },
      { titulo: 'Detalhes', valor: (r) => h('code', { class: 'detalhe' }, r.detalhes ?? '') },
      { titulo: 'IP', valor: (r) => r.ip ?? '' },
    ], registros)));
}
