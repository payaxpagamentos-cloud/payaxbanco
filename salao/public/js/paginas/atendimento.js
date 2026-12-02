/** Janelas do atendimento: novo agendamento, remarcar, detalhe (comanda) e baixa do serviço. */
import { api } from '../api.js';
import { contexto } from '../app.js';
import {
  el, limpar, icone, modal, toast, acao, campo, selecao, dinheiro, hhmm, paraMin, dataLonga, dataBr, etiqueta, iniciais, telefone,
  paraCentavos, reais, FORMAS, confirmar, perguntar, hojeLocal,
} from '../ui.js';

let cache = null;
async function cadastros() {
  if (!cache || Date.now() - cache.em > 60_000) {
    const [servicos, profissionais, produtos] = await Promise.all([api.get('/servicos'), api.get('/profissionais'), api.get('/produtos')]);
    cache = { servicos, profissionais, produtos, em: Date.now() };
  }
  return cache;
}
export const limparCache = () => { cache = null; };

/** Campo de busca de cliente com sugestões; permite cadastrar um novo na hora. */
function buscaCliente(estado) {
  const caixa = el('div', { class: 'busca', style: { position: 'relative' } });
  const entrada = el('input', { placeholder: 'Nome ou telefone do cliente', autocomplete: 'off' });
  const sug = el('div', { class: 'sugestoes vidro', hidden: true });
  const novo = el('div', { class: 'form duas', hidden: true },
    campo('Nome do novo cliente', el('input', { name: 'novo_nome', maxlength: 100 })),
    campo('WhatsApp', el('input', { name: 'novo_tel', inputmode: 'tel', placeholder: '(11) 98765-4321' })));
  const escolhido = el('div', { hidden: true });
  let timer;
  const mostrarEscolhido = (c) => {
    estado.cliente = c;
    caixa.hidden = true;
    novo.hidden = true;
    limpar(escolhido, el('div', { class: 'linha entre detalhe-topo', style: { padding: '10px 12px' } },
      el('div', { class: 'linha' }, el('span', { class: 'avatar' }, iniciais(c.nome)), el('div', {}, el('b', {}, c.nome), el('div', { class: 'mudo pequeno' }, telefone(c.telefone) || 'sem telefone'))),
      el('button', { type: 'button', class: 'btn pequeno', onclick: () => { estado.cliente = null; escolhido.hidden = true; caixa.hidden = false; entrada.value = ''; entrada.focus(); } }, 'Trocar')));
    escolhido.hidden = false;
  };
  entrada.addEventListener('input', () => {
    clearTimeout(timer);
    const q = entrada.value.trim();
    if (q.length < 2) { sug.hidden = true; return; }
    timer = setTimeout(async () => {
      const lista = await api.get(`/clientes?busca=${encodeURIComponent(q)}&limite=8`).catch(() => []);
      limpar(sug, lista.map((c) => el('button', { type: 'button', onclick: () => { sug.hidden = true; mostrarEscolhido(c); } },
        el('span', {}, c.nome), el('span', { class: 'mudo' }, telefone(c.telefone)))),
      el('button', { type: 'button', onclick: () => {
        sug.hidden = true; novo.hidden = false;
        const ehTel = /^[\d\s()+-]+$/.test(q);
        novo.querySelector('[name=novo_nome]').value = ehTel ? '' : q;
        novo.querySelector('[name=novo_tel]').value = ehTel ? q : '';
        caixa.hidden = true; novo.querySelector(ehTel ? '[name=novo_nome]' : '[name=novo_tel]').focus();
      } }, el('b', {}, '+ Cadastrar novo cliente'), el('span', { class: 'mudo' }, `"${q}"`)));
      sug.hidden = false;
    }, 220);
  });
  entrada.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 200));
  caixa.append(icone('busca'), entrada, sug);
  estado.lerNovo = () => (novo.hidden ? null : { nome: novo.querySelector('[name=novo_nome]').value.trim(), telefone: novo.querySelector('[name=novo_tel]').value.trim() });
  if (estado.cliente) mostrarEscolhido(estado.cliente);
  return el('div', { class: 'campo' }, el('span', {}, 'Cliente'), caixa, novo, escolhido);
}

/**
 * Novo agendamento (ou remarcação, quando recebe `agendamento`).
 * pre: { data, profissional_id, inicio_min }
 */
export async function novoAgendamento(pre = {}, agendamento = null) {
  const { servicos, profissionais } = await cadastros();
  if (!profissionais.length) { toast('Cadastre pelo menos um profissional antes de agendar.', true); return null; }
  const estado = {
    cliente: agendamento ? { id: agendamento.cliente_id, nome: agendamento.cliente_nome, telefone: agendamento.cliente_telefone } : pre.cliente ?? null,
    profissional: Number(agendamento?.profissional_id ?? pre.profissional_id ?? profissionais[0].id),
    servicos: agendamento ? agendamento.itens.filter((i) => i.tipo === 'servico').map((i) => i.servico_id) : [],
    data: agendamento?.data ?? pre.data ?? hojeLocal(),
    inicio: agendamento?.inicio_min ?? pre.inicio_min ?? null,
  };
  return modal(agendamento ? 'Remarcar agendamento' : 'Novo agendamento', (fechar) => {
    const chips = el('div', { class: 'chips' });
    const livres = el('div', { class: 'horarios-livres' });
    const hora = el('input', { type: 'time', step: 300, value: estado.inicio != null ? hhmm(estado.inicio) : '' });
    const forcar = el('input', { type: 'checkbox' });
    const avisar = el('input', { type: 'checkbox', checked: true });
    const obs = el('textarea', { maxlength: 500, placeholder: 'Preferências, alergias, referência…', style: { minHeight: '60px' } }, agendamento?.observacoes ?? '');
    const total = el('div', { class: 'mudo pequeno' });
    const profSel = selecao('profissional', profissionais.map((p) => [p.id, `${p.nome}${p.especialidade ? ` · ${p.especialidade}` : ''}`]), estado.profissional);
    const dataInp = el('input', { type: 'date', value: estado.data });

    const desenharServicos = () => {
      const prof = profissionais.find((p) => p.id === estado.profissional);
      const lista = servicos.filter((s) => prof?.servicos.includes(s.id) || estado.servicos.includes(s.id));
      estado.servicos = estado.servicos.filter((id) => lista.some((s) => s.id === id));
      limpar(chips, lista.length ? lista.map((s) => el('button', {
        type: 'button', class: `chip${estado.servicos.includes(s.id) ? ' ativo' : ''}`,
        onclick: () => { estado.servicos = estado.servicos.includes(s.id) ? estado.servicos.filter((x) => x !== s.id) : [...estado.servicos, s.id]; desenharServicos(); buscarLivres(); },
      }, s.nome, el('span', { class: 'sutil' }, `${s.duracao_min}′`))) : el('span', { class: 'mudo' }, 'Este profissional não tem serviços vinculados.'));
      const sel = servicos.filter((s) => estado.servicos.includes(s.id));
      total.textContent = sel.length ? `${sel.reduce((t, s) => t + s.duracao_min, 0)} min · ${dinheiro(sel.reduce((t, s) => t + s.preco_centavos, 0))}` : '';
    };
    let seq = 0;
    const buscarLivres = async () => {
      const n = ++seq;
      if (!estado.servicos.length) { limpar(livres, el('span', { class: 'mudo pequeno' }, 'Escolha o serviço para ver os horários livres.')); return; }
      limpar(livres, el('span', { class: 'mudo pequeno' }, 'Buscando horários…'));
      try {
        const r = await api.get(`/agenda/livres?profissional_id=${estado.profissional}&data=${estado.data}&servicos=${estado.servicos.join(',')}`);
        if (n !== seq) return;
        const atual = agendamento && agendamento.data === estado.data && agendamento.profissional_id === estado.profissional ? [agendamento.inicio_min] : [];
        const horarios = [...new Set([...r.horarios, ...atual])].sort((a, b) => a - b);
        limpar(livres, horarios.length ? horarios.map((t) => el('button', {
          type: 'button', class: estado.inicio === t ? 'ativo' : '',
          onclick: () => { estado.inicio = t; hora.value = hhmm(t); buscarLivresMarcar(); },
        }, hhmm(t))) : el('span', { class: 'mudo pequeno' }, 'Sem horários livres neste dia. Você pode marcar como encaixe.'));
      } catch (err) { limpar(livres, el('span', { class: 'mudo pequeno' }, err.message)); }
    };
    const buscarLivresMarcar = () => livres.querySelectorAll('button').forEach((b) => b.classList.toggle('ativo', b.textContent === hora.value));
    profSel.addEventListener('change', () => { estado.profissional = Number(profSel.value); desenharServicos(); buscarLivres(); });
    dataInp.addEventListener('change', () => { estado.data = dataInp.value; buscarLivres(); });
    hora.addEventListener('input', () => { estado.inicio = hora.value ? paraMin(hora.value) : null; buscarLivresMarcar(); });
    desenharServicos();
    buscarLivres();

    const salvar = el('button', { class: 'btn primario' }, icone('check'), agendamento ? 'Salvar remarcação' : 'Agendar');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(salvar, async () => {
        if (!estado.servicos.length) throw new Error('Escolha pelo menos um serviço.');
        if (estado.inicio == null) throw new Error('Escolha o horário.');
        const corpo = { profissional_id: estado.profissional, data: estado.data, inicio_min: estado.inicio, servicos: estado.servicos,
          observacoes: obs.value, forcar: forcar.checked, avisar: avisar.checked };
        let r;
        if (agendamento) r = await api.put(`/agendamentos/${agendamento.id}`, corpo);
        else {
          const novoCli = estado.lerNovo();
          if (!estado.cliente && !novoCli?.nome) throw new Error('Escolha ou cadastre o cliente.');
          r = await api.post('/agendamentos', { ...corpo, ...(estado.cliente ? { cliente_id: estado.cliente.id } : { cliente: novoCli }) });
        }
        toast(agendamento ? 'Agendamento remarcado.' : 'Agendamento criado.');
        fechar(r);
      });
    } },
    agendamento ? null : buscaCliente(estado),
    el('div', { class: 'duas' }, campo('Profissional', profSel), campo('Data', dataInp)),
    el('div', { class: 'campo' }, el('div', { class: 'linha entre' }, el('span', { class: 'mudo' }, 'Serviços'), total), chips),
    el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Horários livres'), livres),
    el('div', { class: 'duas' }, campo('Horário', hora), el('label', { class: 'check', style: { alignSelf: 'end', paddingBottom: '10px' } }, forcar, 'Encaixe (ignorar conflitos)')),
    campo('Observações', obs),
    el('label', { class: 'check' }, avisar, icone('whatsapp'), agendamento ? 'Avisar o cliente pelo WhatsApp se mudar o horário' : 'Enviar confirmação pelo WhatsApp'),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), salvar));
    return form;
  }, { largura: 'largo' });
}

/** Cliente que chegou sem horário: entra direto em atendimento, agora. */
export async function encaixe(pre = {}) {
  const { servicos, profissionais } = await cadastros();
  const estado = { cliente: null, servicos: [] };
  return modal('Encaixe — atender agora', (fechar) => {
    const prof = selecao('profissional', profissionais.map((p) => [p.id, p.nome]), pre.profissional_id ?? profissionais[0]?.id);
    const chips = el('div', { class: 'chips' });
    const desenhar = () => limpar(chips, servicos.filter((s) => profissionais.find((p) => p.id === Number(prof.value))?.servicos.includes(s.id)).map((s) => el('button', {
      type: 'button', class: `chip${estado.servicos.includes(s.id) ? ' ativo' : ''}`,
      onclick: () => { estado.servicos = estado.servicos.includes(s.id) ? estado.servicos.filter((x) => x !== s.id) : [...estado.servicos, s.id]; desenhar(); },
    }, s.nome, el('span', { class: 'sutil' }, dinheiro(s.preco_centavos)))));
    prof.addEventListener('change', () => { estado.servicos = []; desenhar(); });
    desenhar();
    const ok = el('button', { class: 'btn primario' }, icone('play'), 'Iniciar atendimento');
    return el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const novoCli = estado.lerNovo();
        if (!estado.cliente && !novoCli?.nome) throw new Error('Escolha ou cadastre o cliente.');
        if (!estado.servicos.length) throw new Error('Escolha pelo menos um serviço.');
        const r = await api.post('/agendamentos', { encaixe: true, profissional_id: Number(prof.value), servicos: estado.servicos,
          ...(estado.cliente ? { cliente_id: estado.cliente.id } : { cliente: novoCli }) });
        toast('Atendimento iniciado.');
        fechar(r);
      });
    } }, buscaCliente(estado), campo('Profissional', prof), el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Serviços'), chips),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
  }, { largura: 'largo' });
}

/** Detalhe do agendamento com a comanda e as ações. Resolve true se algo mudou. */
export async function abrirAgendamento(id) {
  let ag = await api.get(`/agendamentos/${id}`);
  const { usuario } = contexto();
  const equipe = ['admin', 'recepcao'].includes(usuario.perfil);
  let mudou = false;
  await modal('Atendimento', (fechar) => {
    const corpo = el('div', { class: 'pilha', style: { gap: '14px' } });
    const executar = (botao, fn) => acao(botao, async () => { const r = await fn(); if (r) { ag = r; mudou = true; desenhar(); } });
    const status = async (botao, s, extra = {}) => executar(botao, () => api.post(`/agendamentos/${ag.id}/status`, { status: s, ...extra }));

    function desenhar() {
      const aberta = !['concluido', 'cancelado', 'faltou'].includes(ag.status);
      const itens = el('div', { class: 'comanda-itens' }, ag.itens.map((i) => el('div', { class: 'item' },
        el('div', {}, el('b', {}, i.descricao), el('div', { class: 'mudo pequeno' }, `${i.tipo === 'produto' ? `Produto · ${i.quantidade} un. · ` : `${i.duracao_min} min · `}${i.profissional_nome}`,
          i.coberto_assinatura ? ' · incluso no plano' : '',
          ag.status === 'concluido' && i.comissao_centavos ? ` · comissão ${dinheiro(i.comissao_centavos)}` : '')),
        el('span', { class: 'num' }, dinheiro(i.preco_centavos * i.quantidade)),
        aberta && equipe && ag.itens.length > 1 ? el('button', { class: 'btn-icone', title: 'Remover', 'aria-label': 'Remover item', onclick: (e) => executar(e.currentTarget, () => api.del(`/agendamentos/${ag.id}/itens/${i.id}`)) }, icone('lixo')) : el('span'))));
      const acoesStatus = [];
      const b = (rotulo, ic, fn, classe = '') => el('button', { class: `btn ${classe}`, onclick: (e) => fn(e.currentTarget) }, icone(ic), rotulo);
      if (equipe) {
        if (ag.status === 'agendado') acoesStatus.push(b('Confirmar', 'check', (bt) => status(bt, 'confirmado')));
        if (['agendado', 'confirmado'].includes(ag.status)) {
          acoesStatus.push(b('Iniciar', 'play', (bt) => status(bt, 'em_atendimento'), 'primario'));
          acoesStatus.push(b('Remarcar', 'calendario', async () => { const r = await novoAgendamento({}, ag); if (r) { ag = r; mudou = true; desenhar(); } }));
          acoesStatus.push(b('Faltou', 'alerta', (bt) => status(bt, 'faltou')));
        }
        if (ag.status === 'em_atendimento') acoesStatus.push(b('Dar baixa', 'dinheiro', async () => { const r = await baixa(ag); if (r) { ag = r; mudou = true; desenhar(); } }, 'verde'));
        if (['agendado', 'confirmado', 'em_atendimento'].includes(ag.status)) {
          acoesStatus.push(b('Cancelar', 'x', async (bt) => {
            const motivo = await perguntar('Cancelar agendamento', 'Motivo (opcional)', { obrigatorio: false });
            if (motivo !== null) status(bt, 'cancelado', { motivo });
          }, 'perigo'));
        }
        if (['cancelado', 'faltou'].includes(ag.status)) acoesStatus.push(b('Reabrir', 'atualizar', (bt) => status(bt, 'agendado')));
        if (ag.status === 'concluido' && usuario.perfil === 'admin') {
          acoesStatus.push(b('Estornar baixa', 'atualizar', async (bt) => {
            if (await confirmar('Estornar baixa', 'Os lançamentos no caixa serão estornados, o estoque devolvido e as comissões zeradas. O atendimento volta para "em atendimento".', 'Estornar', true)) {
              executar(bt, () => api.post(`/agendamentos/${ag.id}/estorno`, {}));
            }
          }, 'perigo'));
        }
      } else if (['agendado', 'confirmado'].includes(ag.status)) {
        acoesStatus.push(b('Iniciar atendimento', 'play', (bt) => status(bt, 'em_atendimento'), 'primario'));
      }
      limpar(corpo,
        el('div', { class: 'detalhe-topo' },
          el('span', { class: 'avatar', style: { background: ag.profissional_cor } }, iniciais(ag.cliente_nome)),
          el('div', { class: 'espaco' }, el('h3', {}, ag.cliente_nome), el('div', { class: 'mudo pequeno' }, telefone(ag.cliente_telefone) || 'sem telefone')),
          etiqueta(ag.status)),
        el('dl', { class: 'lista-info' },
          el('dt', {}, 'Quando'), el('dd', {}, `${dataLonga(ag.data)} · ${hhmm(ag.inicio_min)} às ${hhmm(ag.fim_min)}`),
          el('dt', {}, 'Profissional'), el('dd', {}, el('span', { class: 'linha', style: { gap: '6px' } }, el('span', { class: 'ponto', style: { background: ag.profissional_cor } }), ag.profissional_nome)),
          el('dt', {}, 'Origem'), el('dd', {}, { whatsapp: 'WhatsApp (robô)', encaixe: 'Encaixe', sistema: 'Recepção' }[ag.origem]),
          ag.observacoes ? [el('dt', {}, 'Observações'), el('dd', {}, ag.observacoes)] : null,
          ag.motivo_cancelamento ? [el('dt', {}, 'Motivo'), el('dd', {}, ag.motivo_cancelamento)] : null),
        el('div', { class: 'cartao vidro', style: { padding: '12px 14px' } },
          el('div', { class: 'linha entre' }, el('h3', {}, 'Comanda'),
            aberta && equipe ? el('button', { class: 'btn pequeno', onclick: async () => { const r = await adicionarItem(ag); if (r) { ag = r; mudou = true; desenhar(); } } }, icone('mais'), 'Item') : null),
          itens,
          el('div', { class: 'comanda-total', style: { marginTop: '10px' } },
            ag.desconto_assinatura_centavos ? [el('span', { class: 'mudo' }, `Plano ${ag.plano_nome ?? ''}`), el('span', { class: 'num' }, `− ${dinheiro(ag.desconto_assinatura_centavos)}`)] : null,
            ag.desconto_fidelidade_centavos ? [el('span', { class: 'mudo' }, `Resgate: ${ag.recompensa_nome ?? 'pontos'}`), el('span', { class: 'num' }, `− ${dinheiro(ag.desconto_fidelidade_centavos)}`)] : null,
            ag.desconto_centavos ? [el('span', { class: 'mudo' }, 'Desconto'), el('span', { class: 'num' }, `− ${dinheiro(ag.desconto_centavos)}`)] : null,
            ag.acrescimo_centavos ? [el('span', { class: 'mudo' }, 'Acréscimo'), el('span', { class: 'num' }, `+ ${dinheiro(ag.acrescimo_centavos)}`)] : null,
            el('b', {}, 'Total'), el('span', { class: 'grande num' }, dinheiro(ag.total_centavos))),
          ag.pagamentos.length || ag.pontos_ganhos ? el('div', { class: 'chips', style: { marginTop: '10px' } }, ag.pagamentos.map((p) => el('span', { class: `etiqueta ${p.estornado ? 'erro' : 'ok'}` },
            `${FORMAS[p.forma]} ${dinheiro(p.valor_centavos)}${p.estornado ? ' (estornado)' : ''}`)),
          ag.pontos_ganhos && ag.status === 'concluido' ? el('span', { class: 'selo-plano' }, icone('estrela'), `+${ag.pontos_ganhos} pontos`) : null) : null),
        el('div', { class: 'linha' }, acoesStatus,
          equipe && ag.cliente_telefone ? el('a', { class: 'btn', href: `#/whatsapp?tel=${ag.cliente_telefone}`, onclick: () => fechar() }, icone('whatsapp'), 'Conversa') : null));
    }
    desenhar();
    return corpo;
  }, { largura: 'largo' });
  return mudou;
}

async function adicionarItem(ag) {
  const { servicos, produtos, profissionais } = await cadastros();
  return modal('Adicionar à comanda', (fechar) => {
    let tipo = 'servico';
    const abas = el('div', { class: 'abas' });
    const item = el('select');
    const qtd = el('input', { type: 'number', min: 1, value: 1 });
    const preco = el('input', { inputmode: 'decimal', placeholder: 'Preço de tabela' });
    const prof = selecao('prof', profissionais.map((p) => [p.id, p.nome]), ag.profissional_id);
    const qtdCampo = campo('Quantidade', qtd);
    const desenhar = () => {
      limpar(abas, [['servico', 'Serviço'], ['produto', 'Produto']].map(([k, t]) => el('button', { type: 'button', class: tipo === k ? 'ativo' : '', onclick: () => { tipo = k; desenhar(); } }, t)));
      const lista = tipo === 'servico' ? servicos : produtos;
      limpar(item, lista.map((x) => el('option', { value: x.id }, `${x.nome} — ${dinheiro(x.preco_centavos)}${tipo === 'produto' ? ` (estoque ${x.estoque})` : ''}`)));
      qtdCampo.hidden = tipo === 'servico';
    };
    desenhar();
    const ok = el('button', { class: 'btn primario' }, 'Adicionar');
    return el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const p = preco.value.trim() ? paraCentavos(preco.value) : undefined;
        if (Number.isNaN(p)) throw new Error('Preço inválido.');
        fechar(await api.post(`/agendamentos/${ag.id}/itens`, { tipo, [tipo === 'servico' ? 'servico_id' : 'produto_id']: Number(item.value),
          quantidade: Number(qtd.value) || 1, profissional_id: Number(prof.value), preco_centavos: p }));
      });
    } }, abas, campo('Item', item), el('div', { class: 'duas' }, qtdCampo, campo('Preço unitário (R$)', preco, 'Vazio = preço de tabela')),
    campo('Comissão para', prof), el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
  });
}

/** Baixa do serviço: desconto, acréscimo e uma ou mais formas de pagamento. */
export async function baixa(ag) {
  const ben = await api.get(`/agendamentos/${ag.id}/beneficios`).catch(() => ({}));
  let usarPlano = Boolean(ben.assinatura?.total);
  let recompensa = null;
  return modal('Dar baixa no atendimento', (fechar) => {
    const desconto = el('input', { inputmode: 'decimal', placeholder: '0,00' });
    const tipoDesc = selecao('tipo', [['valor', 'R$'], ['pct', '%']], 'valor', { style: { width: '74px' } });
    const acrescimo = el('input', { inputmode: 'decimal', placeholder: '0,00' });
    const totalEl = el('span', { class: 'grande num' });
    const restanteEl = el('span', { class: 'num' });
    const linhas = el('div', { class: 'pilha' });
    const recebido = el('input', { inputmode: 'decimal', placeholder: 'Valor recebido em dinheiro' });
    const troco = el('span', { class: 'mudo' });
    let pagamentos = [{ forma: 'pix', valor: null }];
    const formas = el('div', { class: 'formas' });
    const ICS = { dinheiro: 'dinheiro', pix: 'brilho', debito: 'caixa', credito: 'caixa' };

    const calc = () => {
      const sub = ag.subtotal_centavos;
      const plano = usarPlano ? ben.assinatura.total : 0;
      const fid = recompensa ? Math.min(recompensa.valor_centavos, sub - plano) : 0;
      const base = sub - plano - fid;
      const d = tipoDesc.value === 'pct' ? Math.round(base * (Number(desconto.value.replace(',', '.')) || 0) / 100) : paraCentavos(desconto.value) || 0;
      const a = paraCentavos(acrescimo.value) || 0;
      return { sub, d, a, plano, fid, total: Math.max(0, base - d + a) };
    };
    const blocoBeneficios = el('div', { class: 'pilha' });
    const desenharBeneficios = () => {
      const as = ben.assinatura;
      const fi = ben.fidelidade;
      limpar(blocoBeneficios,
        as ? el('div', { class: 'beneficio' }, el('span', { class: 'bolha' }, icone('diamante')),
          el('div', { class: 'espaco' }, el('b', {}, `Plano ${as.plano}`),
            el('div', { class: 'mudo pequeno' }, as.aviso ?? (as.itens.length ? as.itens.map((i) => `${i.descricao}: ${i.coberto ? 'incluso' : `−${dinheiro(i.desconto)}`}`).join(' · ') : 'Nenhum item desta comanda tem benefício.'))),
          as.total ? el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: usarPlano, onchange: (e) => { usarPlano = e.target.checked; recompensa = null; desenharBeneficios(); desenhar(); } }),
            el('b', { class: 'num' }, `−${dinheiro(as.total)}`)) : null) : null,
        fi ? el('div', { class: 'beneficio', style: { flexDirection: 'column', alignItems: 'stretch' } },
          el('div', { class: 'linha' }, el('span', { class: 'bolha' }, icone('estrela')), el('div', { class: 'espaco' }, el('b', {}, `${fi.saldo.toLocaleString('pt-BR')} pontos`),
            el('div', { class: 'mudo pequeno' }, recompensa ? `Resgatando: ${recompensa.nome}` : 'Toque numa recompensa para resgatar.'))),
          fi.recompensas.length ? el('div', { class: 'recompensas' }, fi.recompensas.map((r) => el('button', {
            type: 'button', class: recompensa?.id === r.id ? 'ativo' : '', disabled: !r.disponivel || (!usarPlano && Boolean(ben.assinatura?.total) && r.tipo === 'servico'), title: r.motivo ?? '',
            onclick: () => { recompensa = recompensa?.id === r.id ? null : r; desenharBeneficios(); desenhar(); },
          }, el('b', {}, r.nome), el('small', {}, `${r.pontos} pts${r.disponivel ? ` · −${dinheiro(r.valor_centavos)}` : ` · ${r.motivo ?? ''}`}`)))) : null,
          el('div', { class: 'mudo pequeno' }, `Ganha cerca de ${Math.floor((calc().total / 100) * fi.pontos_por_real)} pontos nesta baixa.`)) : null);
    };
    const desenhar = () => {
      const { total } = calc();
      totalEl.textContent = dinheiro(total);
      limpar(formas, ['pix', 'dinheiro', 'debito', 'credito'].map((f) => el('button', {
        type: 'button', class: pagamentos.length === 1 && pagamentos[0].forma === f ? 'ativo' : '',
        onclick: () => { pagamentos = [{ forma: f, valor: null }]; desenhar(); },
      }, icone(ICS[f]), FORMAS[f])));
      limpar(linhas, pagamentos.length > 1 ? pagamentos.map((p, i) => el('div', { class: 'pagamento-linha' },
        selecao('f', Object.entries(FORMAS), p.forma, { onchange: (e) => { p.forma = e.target.value; atualizar(); } }),
        el('input', { inputmode: 'decimal', value: p.valor != null ? reais(p.valor) : '', placeholder: '0,00', oninput: (e) => { p.valor = paraCentavos(e.target.value) || 0; atualizar(); } }),
        el('button', { type: 'button', class: 'btn-icone', 'aria-label': 'Remover', onclick: () => { pagamentos.splice(i, 1); desenhar(); } }, icone('x')))) : null);
      atualizar();
    };
    const atualizar = () => {
      const { total } = calc();
      totalEl.textContent = dinheiro(total);
      if (pagamentos.length === 1) pagamentos[0].valor = total;
      const pago = pagamentos.reduce((t, p) => t + (p.valor || 0), 0);
      restanteEl.textContent = pagamentos.length > 1 ? (pago === total ? '✓ fechado' : `${pago < total ? 'Faltam' : 'Sobram'} ${dinheiro(Math.abs(total - pago))}`) : '';
      restanteEl.style.color = pago === total ? 'var(--verde)' : 'var(--amarelo)';
      const din = pagamentos.find((p) => p.forma === 'dinheiro');
      recebido.parentElement.hidden = !din;
      const rec = paraCentavos(recebido.value);
      troco.textContent = din && rec > din.valor ? `Troco: ${dinheiro(rec - din.valor)}` : '';
    };
    for (const i of [desconto, acrescimo, recebido]) i.addEventListener('input', atualizar);
    tipoDesc.addEventListener('change', atualizar);
    const ok = el('button', { class: 'btn verde' }, icone('check'), 'Confirmar baixa');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const { d, a } = calc();
        const { total } = calc();
        const r = await api.post(`/agendamentos/${ag.id}/baixa`, { desconto_centavos: d, acrescimo_centavos: a, usar_assinatura: usarPlano, recompensa_id: recompensa?.id ?? null,
          pagamentos: total ? pagamentos.map((p) => ({ forma: p.forma, valor_centavos: p.valor || 0 })) : [] });
        toast(r.pontos_ganhos ? `Atendimento concluído! O cliente ganhou ${r.pontos_ganhos} pontos.` : 'Baixa registrada. Atendimento concluído!');
        fechar(r);
      });
    } },
    el('div', { class: 'comanda-total' }, el('span', { class: 'mudo' }, `${ag.cliente_nome} · ${ag.itens.length} item(ns)`), el('span', { class: 'num' }, dinheiro(ag.subtotal_centavos))),
    blocoBeneficios,
    el('div', { class: 'duas' },
      el('div', { class: 'campo' }, el('span', {}, 'Desconto'), el('div', { class: 'linha', style: { flexWrap: 'nowrap', gap: '6px' } }, tipoDesc, desconto)),
      campo('Acréscimo (R$)', acrescimo)),
    el('div', { class: 'campo' }, el('span', { class: 'mudo' }, 'Forma de pagamento'), formas),
    linhas,
    el('div', { class: 'linha entre' },
      el('button', { type: 'button', class: 'btn pequeno', onclick: () => { const { total } = calc(); if (pagamentos.length === 1) pagamentos[0].valor = total; pagamentos.push({ forma: 'dinheiro', valor: 0 }); desenhar(); } }, icone('mais'), 'Dividir em mais formas'),
      restanteEl),
    el('div', { class: 'campo' }, recebido, troco),
    el('div', { class: 'comanda-total' }, el('b', {}, 'Total a receber'), totalEl),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Voltar'), ok));
    desenharBeneficios();
    desenhar();
    return form;
  });
}

export { dataBr };
