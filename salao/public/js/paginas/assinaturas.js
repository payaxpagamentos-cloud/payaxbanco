/** Planos de assinatura: planos, assinantes e mensalidades. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, paraCentavos, reais, vazio, telefone, dataBr, FORMAS, confirmar, iniciais } from '../ui.js';

const SITUACAO = { em_dia: ['Em dia', 'ok'], atrasada: ['Em atraso', 'erro'], suspensa: ['Suspensa', 'aviso'], cancelada: ['Cancelada', ''] };
const situacao = (s) => el('span', { class: `etiqueta ${SITUACAO[s]?.[1] ?? ''}` }, SITUACAO[s]?.[0] ?? s);

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  let aba = 'assinantes';
  const abas = el('div', { class: 'abas' });
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  const botao = el('div');
  raiz.append(cabecalho('Planos de assinatura', 'Clube mensal: serviços inclusos, desconto no resto e controle das mensalidades.', botao), abas, el('div', { style: { height: '14px' } }), corpo);
  const desenharAbas = () => {
    limpar(abas, [['assinantes', 'Assinantes'], ['mensalidades', 'Mensalidades'], ['planos', 'Planos']].map(([k, t]) => el('button', { class: aba === k ? 'ativo' : '', onclick: () => { aba = k; desenharAbas(); carregar(); } }, t)));
    limpar(botao, aba === 'planos'
      ? (admin ? el('button', { class: 'btn primario', onclick: async () => { if (await editarPlano()) carregar(); } }, icone('mais'), 'Novo plano') : null)
      : el('button', { class: 'btn primario', onclick: async () => { if (await novaAssinatura()) carregar(); } }, icone('mais'), 'Nova assinatura'));
  };
  desenharAbas();

  async function carregar() {
    if (aba === 'planos') return planos();
    if (aba === 'mensalidades') return mensalidades();
    const d = await api.get('/assinaturas');
    const r = d.resumo;
    const k = (t, v, det, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, t), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null);
    limpar(corpo,
      el('div', { class: 'grade g4' },
        k('Receita recorrente', dinheiro(r.recorrente_centavos), 'por mês', 'destaque'),
        k('Assinantes ativos', r.ativas, ''),
        k('Recebido no mês', dinheiro(r.recebido), `A receber ${dinheiro(r.a_receber)}`),
        k('Em atraso', r.atrasadas, r.atrasadas ? 'benefícios suspensos' : 'tudo em dia')),
      el('div', { class: 'cartao vidro' }, d.assinaturas.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Cliente', 'Plano', 'Valor', 'Vencimento', 'Situação'].map((t, i) => el('th', { class: i === 2 ? 'direita' : '' }, t)))),
        el('tbody', {}, d.assinaturas.map((a) => el('tr', { class: 'clicavel', style: { opacity: a.status === 'cancelada' ? 0.5 : 1 }, onclick: async () => { if (await detalhe(a.id, admin)) carregar(); } },
          el('td', {}, el('b', {}, a.cliente_nome), el('div', { class: 'mudo pequeno' }, telefone(a.cliente_telefone))),
          el('td', {}, el('span', { class: 'selo-plano' }, icone('diamante'), a.plano_nome)),
          el('td', { class: 'direita num' }, `${dinheiro(a.preco_centavos)}/mês`),
          el('td', { class: 'num' }, a.status === 'cancelada' ? '—' : `todo dia ${a.dia_vencimento}`, a.em_atraso_centavos ? el('div', { class: 'pequeno', style: { color: 'var(--vermelho)' } }, `${dinheiro(a.em_atraso_centavos)} vencido`) : null),
          el('td', {}, situacao(a.situacao)))))))
        : vazio('Nenhum assinante ainda. Cadastre um plano e depois a primeira assinatura.', 'diamante')));
  }

  async function mensalidades() {
    let status = 'pendente';
    const lista = el('div');
    const filtros = el('div', { class: 'abas' });
    const desenhar = async () => {
      limpar(filtros, [['pendente', 'A receber'], ['paga', 'Pagas']].map(([k, t]) => el('button', { class: status === k ? 'ativo' : '', onclick: () => { status = k; desenhar(); } }, t)));
      const itens = await api.get(`/mensalidades?status=${status}`);
      const hoje = new Date().toLocaleDateString('en-CA');
      limpar(lista, itens.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Cliente', 'Plano', 'Mês', status === 'paga' ? 'Pago em' : 'Vencimento', 'Valor', ''].map((t, i) => el('th', { class: i === 4 ? 'direita' : '' }, t)))),
        el('tbody', {}, itens.map((m) => el('tr', {},
          el('td', {}, el('b', {}, m.cliente_nome)), el('td', {}, m.plano_nome), el('td', { class: 'num' }, `${m.competencia.slice(5)}/${m.competencia.slice(0, 4)}`),
          el('td', { class: 'num', style: status === 'pendente' && m.vencimento < hoje ? { color: 'var(--vermelho)', fontWeight: 700 } : {} },
            status === 'paga' ? `${dataBr(m.pago_em.slice(0, 10))} · ${FORMAS[m.forma]}` : dataBr(m.vencimento)),
          el('td', { class: 'direita num' }, dinheiro(m.valor_centavos)),
          el('td', { class: 'direita' }, status === 'pendente'
            ? el('button', { class: 'btn pequeno verde', onclick: async () => { if (await pagar(m)) desenhar(); } }, 'Receber')
            : admin ? el('button', { class: 'btn pequeno perigo', onclick: async () => {
              if (await confirmar('Estornar mensalidade', 'A mensalidade volta para "a receber" e o lançamento no caixa é estornado.', 'Estornar', true)) acao(null, async () => { await api.post(`/mensalidades/${m.id}/estornar`); desenhar(); });
            } }, 'Estornar') : null))))))
        : vazio(status === 'pendente' ? 'Nenhuma mensalidade em aberto. 👏' : 'Nenhuma mensalidade paga ainda.', 'caixa'));
    };
    limpar(corpo, el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, filtros, el('span', { class: 'mudo pequeno' }, 'Vencidas e as que vencem nos próximos 10 dias')), lista));
    await desenhar();
  }

  async function planos() {
    const lista = await api.get('/planos?todos=1');
    limpar(corpo, lista.length ? el('div', { class: 'grade g3' }, lista.map((p) => el('div', { class: 'cartao vidro reflexo cartao-plano', style: { opacity: p.ativo ? 1 : 0.55 } },
      el('div', { class: 'linha entre' }, el('span', { class: 'selo-plano' }, icone('diamante'), p.nome),
        admin ? el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editarPlano(p)) carregar(); } }, icone('editar')) : null),
      el('div', { class: 'preco' }, dinheiro(p.preco_centavos), el('small', {}, ' /mês')),
      p.descricao ? el('p', { class: 'mudo', style: { margin: 0 } }, p.descricao) : null,
      el('ul', {}, p.servicos.map((s) => el('li', {}, `${s.nome}: ${s.quantidade === 0 ? 'ilimitado' : `${s.quantidade}× por mês`}`)),
        p.desconto_servicos_pct ? el('li', {}, `${p.desconto_servicos_pct}% de desconto nos outros serviços`) : null,
        p.desconto_produtos_pct ? el('li', {}, `${p.desconto_produtos_pct}% de desconto em produtos`) : null),
      el('div', { class: 'mudo pequeno' }, `${p.assinantes} assinante(s) ativo(s)`, p.ativo ? '' : ' · inativo'))))
      : el('div', { class: 'cartao vidro' }, vazio('Nenhum plano. Exemplo: "Clube do Corte — 4 cortes por mês por R$ 129,90".', 'diamante')));
  }

  await carregar();
  return null;
}

async function editarPlano(p = null) {
  const servicos = await api.get('/servicos');
  return modal(p ? 'Editar plano' : 'Novo plano', (fechar) => {
    const inclusos = new Map((p?.servicos ?? []).map((s) => [s.servico_id, s.quantidade]));
    const linhas = el('div', { class: 'pilha', style: { gap: '6px' } });
    const desenhar = () => limpar(linhas, servicos.map((s) => {
      const marcado = inclusos.has(s.id);
      return el('div', { class: 'linha', style: { flexWrap: 'nowrap' } },
        el('label', { class: 'check espaco' }, el('input', { type: 'checkbox', checked: marcado, onchange: (e) => { if (e.target.checked) inclusos.set(s.id, 1); else inclusos.delete(s.id); desenhar(); } }),
          s.nome, el('span', { class: 'sutil pequeno' }, dinheiro(s.preco_centavos))),
        marcado ? el('input', { type: 'number', min: 0, value: inclusos.get(s.id), style: { width: '80px', height: '34px' }, title: 'Vezes por mês (0 = ilimitado)',
          oninput: (e) => inclusos.set(s.id, Math.max(0, Number(e.target.value) || 0)) }) : null,
        marcado ? el('span', { class: 'mudo pequeno', style: { width: '74px' } }, 'por mês') : null);
    }));
    desenhar();
    const ok = el('button', { class: 'btn primario' }, 'Salvar');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const f = Object.fromEntries(new FormData(form));
        const corpo = { nome: f.nome, descricao: f.descricao, preco_centavos: paraCentavos(f.preco), ativo: form.ativo.checked,
          desconto_servicos_pct: Number(String(f.dserv).replace(',', '.')) || 0, desconto_produtos_pct: Number(String(f.dprod).replace(',', '.')) || 0,
          servicos: [...inclusos].map(([servico_id, quantidade]) => ({ servico_id, quantidade })) };
        if (Number.isNaN(corpo.preco_centavos)) throw new Error('Preço inválido.');
        if (p) await api.put(`/planos/${p.id}`, corpo); else await api.post('/planos', corpo);
        toast('Plano salvo.');
        fechar(true);
      });
    } },
    el('div', { class: 'duas' }, campo('Nome do plano', el('input', { name: 'nome', required: true, maxlength: 80, value: p?.nome ?? '', placeholder: 'Ex.: Clube do Corte' })),
      campo('Mensalidade (R$)', el('input', { name: 'preco', inputmode: 'decimal', required: true, value: p ? reais(p.preco_centavos) : '' }))),
    campo('Descrição', el('input', { name: 'descricao', maxlength: 300, value: p?.descricao ?? '', placeholder: 'Aparece para o cliente no WhatsApp' })),
    el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Serviços inclusos (quantidade por mês; 0 = ilimitado)'), linhas),
    el('div', { class: 'duas' }, campo('Desconto nos outros serviços (%)', el('input', { name: 'dserv', inputmode: 'decimal', value: p?.desconto_servicos_pct ?? 0 })),
      campo('Desconto em produtos (%)', el('input', { name: 'dprod', inputmode: 'decimal', value: p?.desconto_produtos_pct ?? 0 }))),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: p ? Boolean(p.ativo) : true }), 'Ativo (disponível para novas assinaturas)'),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  }, { largura: 'largo' });
}

/** Nova assinatura (cliente pode vir preenchido pela ficha). */
export async function novaAssinatura(cliente = null) {
  const planos = await api.get('/planos');
  if (!planos.length) { toast('Cadastre um plano primeiro (aba Planos).', true); return null; }
  return modal('Nova assinatura', (fechar) => {
    let escolhido = cliente;
    const busca = el('input', { placeholder: 'Buscar cliente…', autocomplete: 'off' });
    const sug = el('div', { class: 'sugestoes vidro', hidden: true });
    const mostrado = el('div');
    const caixa = el('div', { style: { position: 'relative' }, class: 'busca' }, icone('busca'), busca, sug);
    const mostrar = () => {
      caixa.hidden = Boolean(escolhido);
      limpar(mostrado, escolhido ? el('div', { class: 'linha entre detalhe-topo', style: { padding: '10px 12px' } },
        el('div', { class: 'linha' }, el('span', { class: 'avatar' }, iniciais(escolhido.nome)), el('b', {}, escolhido.nome)),
        cliente ? null : el('button', { type: 'button', class: 'btn pequeno', onclick: () => { escolhido = null; mostrar(); } }, 'Trocar')) : null);
    };
    let t;
    busca.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const q = busca.value.trim();
        if (q.length < 2) { sug.hidden = true; return; }
        const l = await api.get(`/clientes?busca=${encodeURIComponent(q)}&limite=8`);
        limpar(sug, l.length ? l.map((c) => el('button', { type: 'button', onclick: () => { escolhido = c; sug.hidden = true; mostrar(); } }, el('span', {}, c.nome), el('span', { class: 'mudo' }, telefone(c.telefone))))
          : el('span', { class: 'mudo pequeno', style: { padding: '8px' } }, 'Nenhum cliente. Cadastre em Clientes.'));
        sug.hidden = false;
      }, 220);
    });
    mostrar();
    const plano = selecao('plano_id', planos.map((p) => [p.id, `${p.nome} — ${dinheiro(p.preco_centavos)}/mês`]), planos[0].id);
    const valor = el('input', { name: 'valor', inputmode: 'decimal', placeholder: reais(planos[0].preco_centavos) });
    plano.addEventListener('change', () => { valor.placeholder = reais(planos.find((p) => p.id === Number(plano.value)).preco_centavos); });
    const hoje = new Date().toLocaleDateString('en-CA');
    const ok = el('button', { class: 'btn primario' }, 'Criar assinatura');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        if (!escolhido) throw new Error('Escolha o cliente.');
        const f = Object.fromEntries(new FormData(form));
        await api.post('/assinaturas', { cliente_id: escolhido.id, plano_id: Number(f.plano_id), inicio: f.inicio, dia_vencimento: Number(f.dia),
          preco_centavos: f.valor ? paraCentavos(f.valor) : undefined, observacoes: f.observacoes });
        toast('Assinatura criada. A primeira mensalidade já está em Mensalidades.');
        fechar(true);
      });
    } },
    el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Cliente'), caixa, mostrado),
    campo('Plano', plano),
    el('div', { class: 'tres' }, campo('Início', el('input', { name: 'inicio', type: 'date', value: hoje })),
      campo('Vence todo dia', el('input', { name: 'dia', type: 'number', min: 1, max: 28, value: Math.min(28, Number(hoje.slice(8, 10))) })),
      campo('Valor mensal (R$)', valor, 'Vazio = preço do plano')),
    campo('Observações', el('input', { name: 'observacoes', maxlength: 300 })),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  });
}

async function pagar(m) {
  return modal(`Receber mensalidade — ${m.cliente_nome}`, (fechar) => {
    let forma = 'pix';
    const formas = el('div', { class: 'formas' });
    const desenhar = () => limpar(formas, ['pix', 'dinheiro', 'debito', 'credito'].map((f) => el('button', { type: 'button', class: forma === f ? 'ativo' : '', onclick: () => { forma = f; desenhar(); } }, FORMAS[f])));
    desenhar();
    const ok = el('button', { class: 'btn verde' }, icone('check'), `Receber ${dinheiro(m.valor_centavos)}`);
    return el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => { await api.post(`/mensalidades/${m.id}/pagar`, { forma }); toast('Mensalidade recebida e lançada no caixa.'); fechar(true); });
    } }, el('p', { class: 'mudo', style: { margin: 0 } }, `${m.plano_nome} · ${m.competencia.slice(5)}/${m.competencia.slice(0, 4)} · vence ${dataBr(m.vencimento)}`),
    formas, el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
  });
}

/** Detalhe da assinatura: uso do mês, mensalidades e situação. */
export async function detalhe(id, admin) {
  let mudou = false;
  const carregar = () => api.get(`/assinaturas/${id}`);
  let a = await carregar();
  await modal('Assinatura', (fechar) => {
    const corpo = el('div', { class: 'pilha', style: { gap: '14px' } });
    const desenhar = () => limpar(corpo,
      el('div', { class: 'detalhe-topo' }, el('span', { class: 'avatar' }, iniciais(a.cliente_nome)),
        el('div', { class: 'espaco' }, el('h3', {}, a.cliente_nome), el('div', { class: 'linha', style: { gap: '6px', marginTop: '4px' } },
          el('span', { class: 'selo-plano' }, icone('diamante'), a.plano.nome), el('span', { class: 'mudo pequeno' }, `${dinheiro(a.preco_centavos)}/mês · vence dia ${a.dia_vencimento} · desde ${dataBr(a.inicio)}`))),
        situacao(a.situacao)),
      el('div', { class: 'cartao vidro', style: { padding: '12px 14px' } }, el('h3', { style: { marginBottom: '8px' } }, 'Uso neste mês'),
        a.uso_mes.length ? el('div', { class: 'pilha' }, a.uso_mes.map((u) => el('div', { class: 'uso' }, el('span', {}, u.nome),
          el('span', { class: 'mudo num' }, u.quantidade === 0 ? `${u.usados} · ilimitado` : `${u.usados} de ${u.quantidade}`),
          u.quantidade ? el('div', { class: 'trilha' }, el('i', { style: { width: `${Math.min(100, (u.usados / u.quantidade) * 100)}%` } })) : null)))
          : el('p', { class: 'mudo' }, 'Plano só com desconto, sem serviços inclusos.')),
      el('div', {}, el('h3', { style: { marginBottom: '8px' } }, 'Mensalidades'),
        el('table', {}, el('tbody', {}, a.mensalidades.map((m) => el('tr', {},
          el('td', { class: 'num' }, `${m.competencia.slice(5)}/${m.competencia.slice(0, 4)}`), el('td', { class: 'num mudo' }, `vence ${dataBr(m.vencimento)}`),
          el('td', { class: 'direita num' }, dinheiro(m.valor_centavos)),
          el('td', { class: 'direita' }, m.status === 'paga' ? el('span', { class: 'etiqueta ok' }, `Paga · ${FORMAS[m.forma]}`) : m.status === 'cancelada' ? el('span', { class: 'etiqueta' }, 'Cancelada')
            : el('button', { class: 'btn pequeno verde', onclick: async () => { if (await pagar({ ...m, cliente_nome: a.cliente_nome, plano_nome: a.plano.nome })) { mudou = true; a = await carregar(); desenhar(); } } }, 'Receber'))))))),
      a.status !== 'cancelada' ? el('div', { class: 'linha' },
        a.status === 'ativa' ? el('button', { class: 'btn', onclick: () => mudar('suspensa') }, 'Suspender') : el('button', { class: 'btn', onclick: () => mudar('ativa') }, 'Reativar'),
        el('button', { class: 'btn perigo', onclick: async () => {
          if (await confirmar('Cancelar assinatura', 'As mensalidades futuras são canceladas; as já vencidas continuam a receber.', 'Cancelar assinatura', true)) mudar('cancelada');
        } }, 'Cancelar assinatura')) : null);
    const mudar = (status) => acao(null, async () => { await api.post(`/assinaturas/${id}/status`, { status }); mudou = true; a = await carregar(); desenhar(); toast('Assinatura atualizada.'); });
    desenhar();
    return corpo;
  }, { largura: 'largo' });
  return mudou;
}
