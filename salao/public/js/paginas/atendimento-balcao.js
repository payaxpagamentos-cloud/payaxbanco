/**
 * Tela de Atendimento (balcão/caixa): fica aberta na recepção e se atualiza sozinha.
 * Quem está atendendo, quem está livre e as vagas de hoje, a fila do dia, o que falta dar baixa
 * e quem acabou de marcar (com destaque para o WhatsApp).
 */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, dinheiro, hhmm, paraMin, dataLonga, dataCurta, etiqueta, iniciais, repetir, vazio, toast, acao, telefone, modal, campo, selecao } from '../ui.js';
import { novoAgendamento, abrirAgendamento, encaixe, baixa } from './atendimento.js';

const STATUS_PROF = {
  atendendo: ['Atendendo', 'roxo'], livre: ['Livre', 'ok'], aguardando: ['Aguardando cliente', 'aviso'], intervalo: ['Intervalo', ''],
  bloqueado: ['Bloqueado', 'erro'], folga: ['Folga hoje', ''], chega: ['Ainda não começou', ''], encerrou: ['Expediente encerrado', ''],
};
const ORIGEM = { whatsapp: ['WhatsApp', 'whatsapp'], sistema: ['Recepção', 'usuario'], encaixe: ['Encaixe', 'play'] };

function quandoFoi(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  if (m < 1440) return `há ${Math.floor(m / 60)} h`;
  return `há ${Math.floor(m / 1440)} d`;
}

export async function render(raiz) {
  const relogio = el('div', { class: 'balcao-relogio num' });
  const dataEl = el('div', { class: 'mudo' });
  const resumo = el('div', { class: 'balcao-resumo' });
  const colProf = el('div', { class: 'pilha' });
  const colFila = el('div', { class: 'pilha' });
  const colBaixa = el('div', { class: 'pilha' });
  const colRecentes = el('div', { class: 'pilha' });
  const colEncaixes = el('div', { class: 'pilha' });
  const secEncaixes = el('section', { class: 'cartao vidro encaixe-alerta', hidden: true },
    el('div', { class: 'titulo' }, el('h3', {}, icone('whatsapp'), 'Pedidos de encaixe')), colEncaixes);
  const colSaidas = el('div', { class: 'pilha' });
  const secSaidas = el('section', { class: 'cartao vidro', hidden: true },
    el('div', { class: 'titulo' }, el('h3', {}, icone('x'), 'Saíram da fila hoje')), colSaidas);
  let encaixesVistos = null;
  let saidasVistas = null;
  const busca = el('input', { placeholder: 'Buscar cliente para agendar…', autocomplete: 'off' });
  const sug = el('div', { class: 'sugestoes vidro', hidden: true });
  let vistos = null;
  let dados = null;

  const recarregarApos = (p) => p.then((mudou) => { if (mudou) carregar(); });
  const novo = (pre = {}) => recarregarApos(novoAgendamento(pre));

  let t;
  busca.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = busca.value.trim();
      if (q.length < 2) { sug.hidden = true; return; }
      const lista = await api.get(`/clientes?busca=${encodeURIComponent(q)}&limite=8`).catch(() => []);
      limpar(sug, lista.map((c) => el('button', { type: 'button', onclick: () => { sug.hidden = true; busca.value = ''; novo({ cliente: c }); } },
        el('span', {}, c.nome), el('span', { class: 'mudo' }, telefone(c.telefone)))),
      el('button', { type: 'button', onclick: () => { sug.hidden = true; busca.value = ''; novo(); } }, el('b', {}, '+ Novo cliente'), el('span', { class: 'mudo' }, `"${q}"`)));
      sug.hidden = false;
    }, 220);
  });
  busca.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 200));

  raiz.append(
    cabecalho('Atendimento', 'Agenda de hoje, quem está livre e quem acabou de marcar.',
      el('div', { class: 'busca balcao-busca', style: { position: 'relative' } }, icone('busca'), busca, sug),
      el('button', { class: 'btn grande', onclick: () => recarregarApos(encaixe()) }, icone('play'), 'Atender agora'),
      el('button', { class: 'btn primario grande', onclick: () => novo() }, icone('mais'), 'Novo agendamento')),
    el('div', { class: 'balcao-topo cartao vidro' }, el('div', { class: 'balcao-hora' }, relogio, dataEl), resumo),
    el('div', { class: 'balcao' },
      el('section', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('usuarios'), 'Profissionais agora')), colProf),
      el('section', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('lista'), 'Fila de hoje'), el('a', { class: 'btn pequeno', href: '#/agenda' }, 'Ver grade')), colFila),
      el('div', { class: 'pilha', style: { gap: '16px' } },
        secEncaixes,
        secSaidas,
        el('section', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('dinheiro'), 'Em atendimento / dar baixa')), colBaixa),
        el('section', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('relogio'), 'Agendamentos recentes')), colRecentes))));

  /** Aprovar um encaixe: escolhe o profissional e confirma a hora; o cliente recebe a confirmação no WhatsApp. */
  async function aprovarEncaixe(p) {
    const profs = (await api.get('/profissionais')).filter((x) => x.servicos.includes(p.servico_id));
    const lista = profs.length ? profs : await api.get('/profissionais');
    const ocupacao = new Map((dados?.profissionais ?? []).map((x) => [x.id, x]));
    const ok = await modal('Aprovar encaixe', (fechar) => {
      const prof = selecao('profissional_id', lista.map((x) => {
        const o = ocupacao.get(x.id);
        return [x.id, `${x.nome}${o ? ` — ${o.status === 'livre' ? 'livre agora' : o.status === 'atendendo' ? 'atendendo' : ''}` : ''}`];
      }), p.profissional_id ?? lista[0]?.id);
      const horarios = new Set([p.inicio_min]);
      for (let m = 420; m <= 1320; m += 15) horarios.add(m);
      const hora = selecao('hora', [...horarios].sort((x, y) => x - y).map((m) => [hhmm(m), hhmm(m)]), hhmm(p.inicio_min));
      const bt = el('button', { class: 'btn primario verde' }, icone('check'), 'Aprovar e avisar a cliente');
      return el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(bt, async () => {
          await api.post(`/encaixes/${p.id}/aprovar`, { profissional_id: Number(prof.value), inicio_min: paraMin(hora.value) });
          toast(`Encaixe aprovado. ${p.cliente_nome.split(' ')[0]} já recebeu a confirmação no WhatsApp.`);
          fechar(true);
        });
      } },
      el('div', { class: 'aviso-caixa info' }, icone('whatsapp'), el('span', {}, el('b', {}, p.cliente_nome), ` pediu `, el('b', {}, p.servico),
        ` ${p.data === dados.agora.data ? 'hoje' : dataCurta(p.data)}, por volta das `, el('b', {}, hhmm(p.inicio_min)), '.')),
      campo('Profissional', prof), campo('Horário', hora, 'O encaixe pode sobrepor a agenda: confirme com o profissional antes.'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Voltar'), bt));
    });
    if (ok) carregar();
  }
  const recusarEncaixe = (botao, p) => acao(botao, async () => {
    await api.post(`/encaixes/${p.id}/recusar`);
    toast('Pedido recusado. A cliente foi avisada no WhatsApp.');
    carregar();
  });

  const tic = () => { const d = new Date(); relogio.textContent = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
  tic();
  const relogioTimer = setInterval(tic, 1000);

  async function darBaixa(id) {
    const ag = await api.get(`/agendamentos/${id}`);
    if (await baixa(ag)) carregar();
  }
  const mudarStatus = (botao, id, status) => acao(botao, async () => {
    await api.post(`/agendamentos/${id}/status`, { status });
    toast(status === 'em_atendimento' ? 'Atendimento iniciado.' : 'Agendamento confirmado.');
    carregar();
  });

  function desenhar() {
    const d = dados;
    dataEl.textContent = dataLonga(d.agora.data);
    const r = d.resumo;
    const chip = (rot, v, cl = '', href) => el(href ? 'a' : 'div', { class: `balcao-chip ${cl}`, href }, el('b', { class: 'num' }, v), el('span', {}, rot));
    limpar(resumo,
      chip('agendados hoje', r.agendamentos), chip('na fila', r.na_fila), chip('em atendimento', r.em_atendimento, 'roxo'),
      chip('concluídos', r.concluidos, 'ok'), chip('faturado hoje', dinheiro(r.faturado_centavos)),
      chip('pelo WhatsApp hoje', r.whatsapp_hoje, 'wpp'),
      r.conversas_pendentes ? chip('conversas aguardando', r.conversas_pendentes, 'alerta', '#/whatsapp?aba=conversas') : null);

    // Profissionais
    limpar(colProf, d.profissionais.length ? d.profissionais.map((p) => {
      const [rot, cl] = STATUS_PROF[p.status] ?? [p.status, ''];
      const a = p.atual;
      const progresso = a ? Math.min(100, Math.max(0, ((d.agora.minutos - a.inicio_min) / (a.fim_min - a.inicio_min)) * 100)) : 0;
      return el('div', { class: `prof-card ${p.status}`, style: { '--cor': p.cor } },
        el('div', { class: 'linha', style: { flexWrap: 'nowrap' } },
          el('span', { class: 'avatar', style: { background: p.cor } }, iniciais(p.nome)),
          el('div', { class: 'espaco', style: { minWidth: 0 } }, el('b', {}, p.nome),
            el('div', { class: 'mudo pequeno' }, p.status === 'livre' ? `Livre até ${hhmm(p.livre_ate)}` : p.expediente ? `${hhmm(p.expediente.inicio)}–${hhmm(p.expediente.fim)} · ${p.concluidos}/${p.atendimentos_hoje} atend.` : 'Não trabalha hoje')),
          el('span', { class: `etiqueta ${cl}` }, rot)),
        a ? el('div', { class: 'prof-atual', onclick: () => recarregarApos(abrirAgendamento(a.id)) },
          el('div', { class: 'linha entre' }, el('b', {}, a.cliente_nome), el('span', { class: 'mudo pequeno num' }, `até ${hhmm(a.fim_min)}`)),
          el('div', { class: 'mudo pequeno' }, a.servicos ?? ''),
          el('div', { class: 'trilha', style: { marginTop: '6px' } }, el('i', { style: { width: `${progresso}%`, background: p.cor } }))) : null,
        p.proximo ? el('div', { class: 'pequeno prof-proximo', onclick: () => recarregarApos(abrirAgendamento(p.proximo.id)) },
          el('span', { class: 'mudo' }, 'Próximo: '), el('strong', { class: 'num' }, hhmm(p.proximo.inicio_min)), ` ${p.proximo.cliente_nome}`,
          p.proximo.origem === 'whatsapp' ? el('span', { class: 'wpp-mini' }, icone('whatsapp')) : null) : null,
        p.vagas.length ? el('div', { class: 'vagas' }, el('span', { class: 'mudo pequeno' }, 'Vagas:'),
          p.vagas.map((v) => el('button', { type: 'button', title: `Agendar com ${p.nome} às ${hhmm(v)}`, onclick: () => novo({ profissional_id: p.id, data: d.agora.data, inicio_min: v }) }, hhmm(v))))
          : p.expediente && !['encerrou'].includes(p.status) ? el('div', { class: 'mudo pequeno' }, 'Sem vagas no resto do dia.') : null);
    }) : vazio('Nenhum profissional ativo.', 'usuarios'));

    // Fila do dia
    limpar(colFila, d.fila.length ? d.fila.map((a) => {
      const [orig, ic] = ORIGEM[a.origem] ?? [a.origem, 'calendario'];
      return el('div', { class: `fila-item${a.atraso_min ? ' atrasado' : ''}`, style: { '--cor': a.profissional_cor } },
        el('div', { class: 'h num', onclick: () => recarregarApos(abrirAgendamento(a.id)) }, hhmm(a.inicio_min), el('small', {}, hhmm(a.fim_min))),
        el('div', { class: 'quem', onclick: () => recarregarApos(abrirAgendamento(a.id)) },
          el('b', {}, a.cliente_nome),
          el('span', {}, `${a.servicos ?? ''} · ${a.profissional_nome}`),
          el('div', { class: 'linha', style: { gap: '6px', marginTop: '4px' } },
            el('span', { class: `origem ${a.origem}` }, icone(ic), orig), etiqueta(a.status),
            a.atraso_min ? el('span', { class: 'etiqueta erro' }, `atrasado ${a.atraso_min} min`) : null,
            a.atraso_min && d.tolerancia_falta ? el('span', { class: 'etiqueta aviso' }, a.atraso_min > d.tolerancia_falta
              ? 'passou da tolerância: cancelando' : `cancela sozinho em ${d.tolerancia_falta - a.atraso_min + 1} min`) : null)),
        el('div', { class: 'pilha', style: { gap: '6px', alignItems: 'stretch' } },
          el('button', { class: 'btn pequeno primario', onclick: (e) => mudarStatus(e.currentTarget, a.id, 'em_atendimento') }, icone('play'), 'Chegou'),
          a.status === 'agendado' ? el('button', { class: 'btn pequeno', onclick: (e) => mudarStatus(e.currentTarget, a.id, 'confirmado') }, icone('check'), 'Confirmar') : null));
    }) : vazio('Ninguém mais na fila hoje. 🎉', 'check'));

    // Em atendimento / baixa
    limpar(colBaixa, d.em_atendimento.length ? d.em_atendimento.map((a) => el('div', { class: `baixa-item${a.passou_do_horario ? ' pronto' : ''}`, style: { '--cor': a.profissional_cor } },
      el('div', { class: 'espaco', style: { minWidth: 0, cursor: 'pointer' }, onclick: () => recarregarApos(abrirAgendamento(a.id)) },
        el('b', {}, a.cliente_nome), el('div', { class: 'mudo pequeno' }, `${a.profissional_nome} · até ${hhmm(a.fim_min)}`),
        el('div', { class: 'num pequeno', style: { fontWeight: 700, marginTop: '2px' } }, dinheiro(a.total_centavos))),
      el('button', { class: 'btn pequeno verde', onclick: () => darBaixa(a.id) }, icone('dinheiro'), 'Dar baixa')))
      : vazio('Ninguém em atendimento agora.', 'dinheiro'));

    // Pedidos de encaixe
    const novosEnc = encaixesVistos ? d.encaixes.filter((p) => !encaixesVistos.has(p.id)) : [];
    for (const p of novosEnc) toast(`🙋 Pedido de encaixe pelo WhatsApp: ${p.cliente_nome}, ${p.servico} por volta das ${hhmm(p.inicio_min)}`);
    const destacarEnc = new Set(novosEnc.map((p) => p.id));
    encaixesVistos = new Set(d.encaixes.map((p) => p.id));
    secEncaixes.hidden = !d.encaixes.length;
    limpar(colEncaixes, d.encaixes.map((p) => el('div', { class: `encaixe-item${destacarEnc.has(p.id) ? ' novo' : ''}` },
      el('div', { class: 'linha entre', style: { flexWrap: 'nowrap', gap: '8px' } },
        el('b', { class: 'corta' }, p.cliente_nome), el('span', { class: 'sutil pequeno', style: { flex: 'none' } }, quandoFoi(p.criado_em))),
      el('div', { class: 'pequeno', style: { fontWeight: 600 } }, `${p.servico} · ${p.data === d.agora.data ? 'hoje' : dataCurta(p.data)} por volta das ${hhmm(p.inicio_min)}`),
      el('div', { class: 'mudo pequeno' }, p.profissional_nome ? `Prefere ${p.profissional_nome}` : 'Sem preferência de profissional'),
      el('div', { class: 'linha', style: { gap: '8px', marginTop: '8px' } },
        el('button', { class: 'btn pequeno verde', onclick: () => aprovarEncaixe(p) }, icone('check'), 'Aprovar'),
        el('button', { class: 'btn pequeno', onclick: (e) => recusarEncaixe(e.currentTarget, p) }, icone('x'), 'Recusar')))));

    // Saíram da fila (cancelamentos e faltas)
    const novasSaidas = saidasVistas ? d.saidas.filter((a) => !saidasVistas.has(a.id)) : [];
    for (const a of novasSaidas) {
      toast(a.status === 'faltou' ? `⏱️ ${a.cliente_nome} não chegou: horário das ${hhmm(a.inicio_min)} cancelado e vaga liberada.`
        : `❌ ${a.cliente_nome} cancelou${/WhatsApp/i.test(a.motivo_cancelamento ?? '') ? ' pelo WhatsApp' : ''}: vaga das ${hhmm(a.inicio_min)} liberada.`);
    }
    const destacarSaidas = new Set(novasSaidas.map((a) => a.id));
    saidasVistas = new Set(d.saidas.map((a) => a.id));
    secSaidas.hidden = !d.saidas.length;
    limpar(colSaidas, d.saidas.slice(0, 4).map((a) => el('div', { class: `saida-item ${a.status}${destacarSaidas.has(a.id) ? ' novo' : ''}`, onclick: () => recarregarApos(abrirAgendamento(a.id)) },
      el('div', { class: 'h num' }, hhmm(a.inicio_min)),
      el('div', { class: 'espaco', style: { minWidth: 0 } },
        el('div', { class: 'linha', style: { gap: '6px', flexWrap: 'nowrap' } }, el('b', { class: 'corta' }, a.cliente_nome), etiqueta(a.status)),
        el('div', { class: 'mudo pequeno corta' }, `${a.servicos ?? ''} · ${a.motivo_cancelamento ?? (a.status === 'faltou' ? 'Não compareceu' : 'Cancelado')}`)))));

    // Recentes
    const novosWpp = vistos ? d.recentes.filter((a) => !vistos.has(a.id) && a.origem === 'whatsapp') : [];
    for (const a of novosWpp) toast(`💬 Novo agendamento pelo WhatsApp: ${a.cliente_nome}, ${dataCurta(a.data)} às ${hhmm(a.inicio_min)}`);
    const destacar = new Set(vistos ? d.recentes.filter((a) => !vistos.has(a.id)).map((a) => a.id) : []);
    vistos = new Set(d.recentes.map((a) => a.id));
    limpar(colRecentes, d.recentes.length ? d.recentes.map((a) => {
      const [orig, ic] = ORIGEM[a.origem] ?? [a.origem, 'calendario'];
      return el('div', { class: `recente ${a.origem}${destacar.has(a.id) ? ' novo' : ''}${['cancelado', 'faltou'].includes(a.status) ? ' riscado' : ''}`, onclick: () => recarregarApos(abrirAgendamento(a.id)) },
        el('span', { class: 'bolha' }, icone(ic)),
        el('div', { class: 'espaco', style: { minWidth: 0 } },
          el('div', { class: 'linha entre', style: { flexWrap: 'nowrap', gap: '6px' } }, el('b', { class: 'corta' }, a.cliente_nome), el('span', { class: 'sutil pequeno', style: { flex: 'none' } }, quandoFoi(a.criado_em))),
          el('div', { class: 'pequeno', style: { fontWeight: 600 } }, `${dataCurta(a.data)} às ${hhmm(a.inicio_min)}`,
            el('span', { class: 'mudo', style: { fontWeight: 500 } }, ` · ${a.profissional_nome}`)),
          el('div', { class: 'mudo pequeno corta' }, a.origem === 'whatsapp' ? `Pelo WhatsApp · ${a.servicos ?? ''}` : a.origem === 'encaixe' ? `Encaixe · ${a.servicos ?? ''}` : `Por ${a.criado_por_nome ?? 'recepção'} · ${a.servicos ?? ''}`)));
    }) : vazio('Nenhum agendamento nos últimos dias.', 'calendario'));
  }

  async function carregar() {
    dados = await api.get('/recepcao');
    desenhar();
  }
  await carregar();
  const parar = repetir(async () => { if (!document.querySelector('.modal-fundo')) await carregar(); }, 5_000);
  return () => { parar(); clearInterval(relogioTimer); };
}
