'use strict';

const { lerConfig } = require('../db');
const agenda = require('./agenda');
const { local, hhmm, dataCurta, dataBr } = require('./datas');
const { variantes } = require('./telefone');
const { ErroNegocio } = require('./erros');
const beneficios = require('./beneficios');
const encaixes = require('./encaixes');

/**
 * Robô de agendamento pelo WhatsApp: menu numerado (agendar, ver, cancelar, falar com atendente).
 * responder() só decide as respostas e grava o estado da conversa; quem envia é o módulo whatsapp.
 */

const EXPIRA_MIN = 30; // conversa parada volta ao início
const HUMANO_HORAS = 12; // atendimento humano sem movimento volta para o robô
const MAX_HORARIOS = 24;

const real = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const numero = (t) => (/^\*?\s*(\d{1,2})\s*\*?$/.exec(t) ? Number(/\d+/.exec(t)[0]) : null);

function preencher(modelo, valores) {
  return String(modelo ?? '').replace(/\{(\w+)\}/g, (m, k) => (valores[k] !== undefined && valores[k] !== null ? String(valores[k]) : ''));
}

function buscarCliente(db, telefone) {
  for (const t of variantes(telefone)) {
    const c = db.prepare('SELECT * FROM clientes WHERE telefone = ? AND ativo = 1').get(t);
    if (c) return c;
  }
  return null;
}

/** Opções do menu: as quatro fixas e, com os módulos ligados, pontos e plano. */
function opcoes(cfg) {
  const lista = [['agendar', '📅 Agendar horário'], ['meus', '🗓️ Meus agendamentos'], ['cancelar', '❌ Cancelar agendamento'], ['atendente', '💬 Falar com atendente']];
  if (cfg.modulo_fidelidade === '1') lista.push(['pontos', '⭐ Meus pontos']);
  if (cfg.modulo_assinatura === '1') lista.push(['plano', '💎 Meu plano de assinatura']);
  return lista;
}

function menu(cfg) {
  return `Como posso ajudar? Responda com o número:\n\n${opcoes(cfg).map(([, t], i) => `*${i + 1}* - ${t}`).join('\n')}`
    + (cfg.salao_endereco ? `\n\n📍 ${cfg.salao_endereco}` : '');
}

function futuros(db, clienteId, agora) {
  return db.prepare(`${agenda.SQL_DETALHE} WHERE a.cliente_id = ? AND a.status IN ('agendado','confirmado')
    AND (a.data > ? OR (a.data = ? AND a.inicio_min >= ?)) ORDER BY a.data, a.inicio_min LIMIT 9`).all(clienteId, agora.data, agora.data, agora.minutos);
}

function servicosOnline(db) {
  return db.prepare(`SELECT s.* FROM servicos s WHERE s.ativo = 1 AND s.agenda_online = 1 AND EXISTS (
    SELECT 1 FROM profissional_servicos ps JOIN profissionais p ON p.id = ps.profissional_id JOIN expedientes e ON e.profissional_id = p.id
    WHERE ps.servico_id = s.id AND p.ativo = 1 AND p.agenda_online = 1) ORDER BY s.categoria, s.nome`).all();
}

function listaServicos(servicos) {
  let cat = null;
  const linhas = [];
  servicos.forEach((s, i) => {
    if (s.categoria !== cat) { cat = s.categoria; linhas.push(`\n_${cat}_`); }
    linhas.push(`*${i + 1}* - ${s.nome} (${s.duracao_min} min) — ${real(s.preco_centavos)}`);
  });
  return `Qual serviço você deseja?\n${linhas.join('\n')}\n\n*0* - Voltar ao menu`;
}

/** Horários livres do dia: de um profissional, ou de qualquer um (o primeiro livre na ordem da equipe). */
function horariosDoDia(db, ctx, data, agora) {
  const mapa = new Map();
  for (const pid of ctx.profissionais) {
    for (const t of agenda.horariosLivres(db, pid, data, ctx.duracao, { agora })) if (!mapa.has(t)) mapa.set(t, pid);
  }
  return [...mapa.entries()].sort((a, b) => a[0] - b[0]).slice(0, MAX_HORARIOS).map(([t, p]) => ({ t, p }));
}

function textoDias(dias, encaixeHoje = false) {
  return `Escolha o dia:\n\n${dias.map((d, i) => `*${i + 1}* - ${dataCurta(d)}`).join('\n')}`
    + (encaixeHoje ? `\n*${dias.length + 1}* - 🙋 Hoje está lotado? *Pedir um encaixe*` : '')
    + '\n\n*0* - Voltar ao menu';
}

/** Hora digitada pelo cliente: "15", "15h", "15h30", "15:30". */
function lerHora(texto) {
  const m = /^(?:as\s+|às\s+)?(\d{1,2})\s*(?:h|:|hs|horas)?\s*(\d{2})?\s*(?:h|hs|min)?$/i.exec(String(texto ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2] ?? 0);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

function textoHorarios(data, horarios, encaixe = false) {
  const itens = horarios.map((h, i) => `*${i + 1}* - ${hhmm(h.t)}`);
  // Em colunas de três para caber melhor na tela do celular.
  const linhas = [];
  for (let i = 0; i < itens.length; i += 3) linhas.push(itens.slice(i, i + 3).join('    '));
  return `Horários livres em *${dataCurta(data)}*:\n\n${linhas.join('\n')}`
    + (encaixe ? `\n\n*${horarios.length + 1}* - 🙋 Nenhum serve? *Pedir um encaixe*` : '')
    + '\n\n*0* - Voltar ao menu';
}

function responder(db, { telefone, nome = null, texto, agora = local(), instante = new Date() }) {
  const cfg = lerConfig(db);
  const agoraIso = instante.toISOString();
  let conv = db.prepare('SELECT * FROM whatsapp_conversas WHERE telefone = ?').get(telefone);
  if (!conv) {
    db.prepare('INSERT INTO whatsapp_conversas (telefone, nome, atualizado_em) VALUES (?, ?, ?)').run(telefone, nome, agoraIso);
    conv = db.prepare('SELECT * FROM whatsapp_conversas WHERE telefone = ?').get(telefone);
  }
  const parado = (instante - Date.parse(conv.atualizado_em)) / 60000;
  if (conv.humano) {
    if (parado < HUMANO_HORAS * 60 && normalizar(texto) !== 'menu') {
      db.prepare('UPDATE whatsapp_conversas SET atualizado_em = ? WHERE telefone = ?').run(agoraIso, telefone);
      return [];
    }
    conv.humano = 0;
  }
  let estado = parado > EXPIRA_MIN && conv.estado !== 'lembrete' ? 'inicio' : conv.estado;
  let ctx = estado === 'inicio' ? {} : JSON.parse(conv.contexto || '{}');
  let cliente = buscarCliente(db, telefone);
  const nomeCliente = cliente?.nome ?? conv.nome ?? nome;
  const t = normalizar(texto);
  const n = numero(t);
  const respostas = [];
  const salvar = (novo, novoCtx = ctx, extra = {}) => {
    estado = novo;
    ctx = novoCtx;
    db.prepare(`UPDATE whatsapp_conversas SET estado = ?, contexto = ?, humano = ?, nome = COALESCE(?, nome), cliente_id = COALESCE(?, cliente_id),
      atualizado_em = ? WHERE telefone = ?`).run(novo, JSON.stringify(novoCtx), extra.humano ?? 0, extra.nome ?? nome ?? null, cliente?.id ?? null, agoraIso, telefone);
  };
  const primeiroNome = (nomeCliente || '').split(/\s+/)[0] || '';
  const encaixeLigado = cfg.encaixe_whatsapp === '1';
  const irMenu = (prefixo) => { respostas.push(`${prefixo ? `${prefixo}\n\n` : ''}${menu(cfg)}`); salvar('menu', {}); };

  // Comandos que valem em qualquer etapa.
  if (['menu', 'inicio', 'voltar', 'sair', 'cancelar operacao'].includes(t) || (n === 0 && estado !== 'inicio')) {
    irMenu();
    return respostas;
  }

  const opcaoMenu = (num) => {
    const op = { agendar: 1, meus: 2, cancelar: 3, atendente: 4, pontos: 5, plano: 6 }[opcoes(cfg)[num - 1]?.[0]];
    if (op === 5) {
      const saldo = cliente ? beneficios.saldoPontos(db, cliente.id) : 0;
      const recs = db.prepare('SELECT * FROM recompensas WHERE ativo = 1 ORDER BY pontos').all();
      const ppr = Number(cfg.fidelidade_pontos_por_real) || 0;
      return irMenu(`⭐ Você tem *${saldo} pontos*.${ppr ? ` A cada R$ 1,00 em atendimentos você ganha ${ppr} ponto(s).` : ''}`
        + (recs.length ? `\n\n*Recompensas:*\n${recs.map((r) => `${saldo >= r.pontos ? '✅' : '•'} ${r.nome} — ${r.pontos} pontos`).join('\n')}\n\nO resgate é feito na recepção, na hora do pagamento.` : ''));
    }
    if (op === 6) {
      const a = cliente ? beneficios.assinaturaDoCliente(db, cliente.id, agora.data) : null;
      if (!a) {
        const planos = db.prepare('SELECT * FROM planos WHERE ativo = 1 ORDER BY preco_centavos').all();
        return irMenu(planos.length ? `Você ainda não é assinante. 💎 Nossos planos:\n\n${planos.map((p) => `*${p.nome}* — ${real(p.preco_centavos)}/mês${p.descricao ? `\n${p.descricao}` : ''}`).join('\n\n')}\n\nPara assinar, escolha *4* e fale com a gente!`
          : 'Você ainda não tem um plano de assinatura.');
      }
      const usados = beneficios.usosNoMes(db, a.id, agora.data.slice(0, 7));
      const linhas = a.plano.servicos.map((s) => `• ${s.nome}: ${s.quantidade === 0 ? 'ilimitado' : `${Math.max(0, s.quantidade - (usados.get(s.servico_id) ?? 0))} de ${s.quantidade} restante(s) este mês`}`);
      const pend = db.prepare("SELECT * FROM mensalidades WHERE assinatura_id = ? AND status = 'pendente' ORDER BY vencimento LIMIT 1").get(a.id);
      return irMenu(`💎 Plano *${a.plano.nome}* — ${a.situacao === 'em_dia' ? 'em dia ✅' : a.situacao === 'atrasada' ? 'mensalidade em atraso ⚠️' : 'suspenso'}\n\n${linhas.join('\n')}`
        + (pend ? `\n\nPróxima mensalidade: ${real(pend.valor_centavos)}, vence em ${dataBr(pend.vencimento)}.` : ''));
    }
    if (op === 1) {
      const servicos = servicosOnline(db);
      if (!servicos.length) return irMenu('No momento não há serviços disponíveis para agendar pelo WhatsApp. 😕');
      respostas.push(listaServicos(servicos));
      return salvar('servico', { servicos: servicos.map((s) => s.id) });
    }
    if (op === 2 || op === 3) {
      const lista = cliente ? futuros(db, cliente.id, agora) : [];
      if (!lista.length) return irMenu('Você não tem agendamentos futuros. 🙂');
      const linhas = lista.map((a, i) => `*${i + 1}* - ${dataCurta(a.data)} às ${hhmm(a.inicio_min)} — ${a.servicos} com ${a.profissional_nome}${a.status === 'confirmado' ? ' ✅' : ''}`);
      if (op === 2) return irMenu(`Seus próximos horários:\n\n${linhas.map((l) => l.replace(/^\*\d+\* - /, '• ')).join('\n')}`);
      respostas.push(`Qual agendamento deseja cancelar?\n\n${linhas.join('\n')}\n\n*0* - Voltar ao menu`);
      return salvar('cancelar', { ids: lista.map((a) => a.id) });
    }
    if (op === 4) {
      respostas.push('Certo! 💬 Um atendente vai continuar a conversa por aqui. Para voltar ao menu automático depois, mande *menu*.');
      return salvar('inicio', {}, { humano: 1 });
    }
    return null;
  };

  switch (estado) {
    case 'inicio': {
      if (!nomeCliente) {
        respostas.push(`Olá! 💇 Bem-vindo(a) ao *${cfg.salao_nome}*. Como você se chama?`);
        salvar('nome', {});
        break;
      }
      if (n >= 1 && n <= opcoes(cfg).length) { opcaoMenu(n); break; }
      respostas.push(preencher(cfg.msg_boas_vindas, { cliente: primeiroNome, salao: cfg.salao_nome }));
      irMenu();
      break;
    }
    case 'nome': {
      const nomeInformado = String(texto ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (nomeInformado.length < 2 || /\d/.test(nomeInformado)) {
        respostas.push('Por favor, me diga seu nome. 🙂');
        salvar('nome', {});
        break;
      }
      salvar('menu', {}, { nome: nomeInformado });
      respostas.push(`Prazer, ${nomeInformado.split(' ')[0]}! 😊`);
      irMenu();
      db.prepare('UPDATE whatsapp_conversas SET nome = ? WHERE telefone = ?').run(nomeInformado, telefone);
      break;
    }
    case 'menu': {
      if (opcaoMenu(n) === null) irMenu('Não entendi. 🤔');
      break;
    }
    case 'servico': {
      const sid = ctx.servicos?.[n - 1];
      const s = sid && db.prepare('SELECT * FROM servicos WHERE id = ? AND ativo = 1').get(sid);
      if (!s) { respostas.push(`Opção inválida. ${listaServicos(servicosOnline(db))}`); break; }
      const profs = agenda.profissionaisDoServico(db, s.id, { online: true });
      const base = { servico_id: s.id, servico: s.nome, duracao: s.duracao_min };
      if (profs.length === 1) {
        escolherProfissional({ ...base, profissionais: [profs[0].id], profissional: profs[0].nome });
        break;
      }
      respostas.push(`*${s.nome}* — com quem você prefere?\n\n*1* - Sem preferência (primeiro horário livre)\n${profs.map((p, i) => `*${i + 2}* - ${p.nome}${p.especialidade ? ` (${p.especialidade})` : ''}`).join('\n')}\n\n*0* - Voltar ao menu`);
      salvar('profissional', { ...base, opcoes: profs.map((p) => p.id) });
      break;
    }
    case 'profissional': {
      if (n === 1) { escolherProfissional({ ...ctx, profissionais: ctx.opcoes, profissional: null }); break; }
      const pid = ctx.opcoes?.[n - 2];
      if (!pid) { respostas.push('Opção inválida. Responda com o número do profissional, ou *0* para o menu.'); salvar('profissional'); break; }
      const p = db.prepare('SELECT nome FROM profissionais WHERE id = ?').get(pid);
      escolherProfissional({ ...ctx, profissionais: [pid], profissional: p.nome });
      break;
    }
    case 'dia': {
      if (ctx.encaixeHoje && n === (ctx.dias?.length ?? 0) + 1) { pedirEncaixe({ ...ctx, data: agora.data }); break; }
      const d = ctx.dias?.[n - 1];
      if (!d) { respostas.push(`Opção inválida. ${textoDias(ctx.dias ?? [])}`); salvar('dia'); break; }
      mostrarHorarios({ ...ctx, data: d });
      break;
    }
    case 'horario': {
      if (encaixeLigado && n === (ctx.horarios?.length ?? 0) + 1) { pedirEncaixe(ctx); break; }
      const h = ctx.horarios?.[n - 1];
      if (!h) { respostas.push('Opção inválida. Responda com o número do horário, ou *0* para o menu.'); salvar('horario'); break; }
      const prof = db.prepare('SELECT nome FROM profissionais WHERE id = ?').get(h.p);
      respostas.push(`Confira seu agendamento:\n\n💇 *${ctx.servico}*\n👤 ${prof.nome}\n📅 ${dataCurta(ctx.data)} (${dataBr(ctx.data)}) às *${hhmm(h.t)}*\n\n*1* - ✅ Confirmar\n*2* - 🔁 Escolher outro horário\n*0* - Voltar ao menu`);
      salvar('confirmar', { ...ctx, inicio: h.t, escolhido: h.p });
      break;
    }
    case 'confirmar': {
      if (n === 2) { mostrarHorarios(ctx); break; }
      if (n !== 1) { respostas.push('Responda *1* para confirmar, *2* para outro horário ou *0* para o menu.'); salvar('confirmar'); break; }
      if (!cliente) {
        const r = db.prepare("INSERT INTO clientes (nome, telefone, origem, criado_em) VALUES (?, ?, 'whatsapp', ?)").run(nomeCliente || 'Cliente WhatsApp', telefone, agoraIso);
        cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(r.lastInsertRowid);
      }
      try {
        const id = agenda.criar(db, {
          cliente_id: cliente.id, profissional_id: ctx.escolhido, data: ctx.data, inicio_min: ctx.inicio, servicos: [ctx.servico_id], origem: 'whatsapp',
          status: cfg.confirmar_automatico === '1' ? 'confirmado' : 'agendado',
        });
        const ag = agenda.detalhe(db, id);
        respostas.push(preencher(cfg.msg_confirmacao, valoresMensagem(cfg, ag)));
        salvar('inicio', {});
      } catch (err) {
        if (!(err instanceof ErroNegocio)) throw err;
        respostas.push('Ops! Esse horário acabou de ser ocupado. 😕 Veja os horários que continuam livres:');
        mostrarHorarios(ctx);
      }
      break;
    }
    case 'oferta_encaixe': {
      if (n === 1) { pedirEncaixe({ ...ctx, data: agora.data }); break; }
      irMenu();
      break;
    }
    case 'encaixe_hora': {
      const inicio = lerHora(t);
      const agoraMin = ctx.data === agora.data ? agora.minutos : 0;
      if (inicio === null || inicio <= agoraMin || inicio < 360 || inicio > 1380) {
        respostas.push(`Me diga um horário${ctx.data === agora.data ? ' a partir de agora' : ''}, por exemplo *${hhmm(Math.min(1320, Math.ceil((agoraMin + 60) / 30) * 30)).replace(':00', 'h').replace(':', 'h')}*. Ou *0* para o menu.`);
        salvar('encaixe_hora');
        break;
      }
      const p = encaixes.criarPedido(db, { telefone, clienteId: cliente?.id ?? null, nome: nomeCliente, servicoId: ctx.servico_id,
        profissionalId: ctx.profissionais?.length === 1 ? ctx.profissionais[0] : null, data: ctx.data, inicio });
      respostas.push(preencher(cfg.msg_encaixe_pedido, encaixes.valores(cfg, p)));
      salvar('inicio', {});
      break;
    }
    case 'cancelar': {
      const id = ctx.ids?.[n - 1];
      if (!id) { respostas.push('Opção inválida. Responda com o número do agendamento, ou *0* para o menu.'); salvar('cancelar'); break; }
      const ag = agenda.detalhe(db, id);
      respostas.push(`Cancelar *${ag.servicos}* em ${dataCurta(ag.data)} às ${hhmm(ag.inicio_min)}?\n\n*1* - Sim, cancelar\n*2* - Não`);
      salvar('confirmar_cancelamento', { id });
      break;
    }
    case 'confirmar_cancelamento':
    case 'lembrete': {
      const ag = ctx.id && db.prepare('SELECT * FROM agendamentos WHERE id = ?').get(ctx.id);
      const valido = ag && ag.cliente_id === cliente?.id && ['agendado', 'confirmado'].includes(ag.status);
      if (!valido || ![1, 2].includes(n)) {
        if (estado === 'lembrete') { salvar('inicio', {}); return responder(db, { telefone, nome, texto, agora, instante }); }
        respostas.push('Responda *1* para cancelar ou *2* para manter o agendamento.');
        salvar(estado);
        break;
      }
      const cancelar = (estado === 'lembrete' && n === 2) || (estado === 'confirmar_cancelamento' && n === 1);
      if (cancelar) {
        agenda.mudarStatus(db, ag.id, 'cancelado', { motivo: 'Cancelado pelo cliente no WhatsApp' });
        respostas.push(preencher(cfg.msg_cancelamento, valoresMensagem(cfg, agenda.detalhe(db, ag.id))));
      } else if (estado === 'lembrete') {
        if (ag.status === 'agendado') agenda.mudarStatus(db, ag.id, 'confirmado');
        respostas.push(`Presença confirmada! ✅ Te esperamos ${dataCurta(ag.data)} às ${hhmm(ag.inicio_min)}. 💜`);
      } else {
        respostas.push('Tudo certo, seu agendamento continua marcado. 👍');
      }
      salvar('inicio', {});
      break;
    }
    default:
      irMenu();
  }
  return respostas;

  function escolherProfissional(novo) {
    const dias = agenda.diasComHorario(db, novo.profissionais, novo.duracao, { dias: Number(cfg.dias_agendamento) || 14, agora });
    if (!dias.length) {
      if (encaixeLigado) {
        respostas.push(`Não encontrei horários livres para *${novo.servico}* nos próximos dias. 😕\n\nQuer pedir um *encaixe* para hoje? A recepção verifica e te responde aqui.\n\n*1* - 🙋 Sim, pedir encaixe\n*0* - Voltar ao menu`);
        salvar('oferta_encaixe', novo);
        return;
      }
      irMenu(`Não encontrei horários livres para *${novo.servico}* nos próximos dias. 😕 Escolha *4* para falar com um atendente.`);
      return;
    }
    const encaixeHoje = encaixeLigado && dias[0] !== agora.data && agora.minutos < 1260;
    respostas.push(`${novo.profissional ? `Com *${novo.profissional}*. ` : ''}${encaixeHoje ? 'Hoje a agenda já está completa. 😕 ' : ''}${textoDias(dias, encaixeHoje)}`);
    salvar('dia', { ...novo, dias, encaixeHoje });
  }

  function pedirEncaixe(novo) {
    respostas.push(`Certo! Qual horário seria melhor para você${novo.data === agora.data ? ' *hoje*' : ` em *${dataCurta(novo.data)}*`}?\n\nResponda com a hora, por exemplo *16h* ou *16:30*.`);
    salvar('encaixe_hora', { servico_id: novo.servico_id, servico: novo.servico, profissionais: novo.profissionais, data: novo.data });
  }

  function mostrarHorarios(novo) {
    const horarios = horariosDoDia(db, novo, novo.data, agora);
    if (!horarios.length) {
      const dias = agenda.diasComHorario(db, novo.profissionais, novo.duracao, { dias: Number(cfg.dias_agendamento) || 14, agora });
      if (!dias.length) return irMenu('Não há mais horários livres nos próximos dias. 😕');
      respostas.push(`Não há mais horários em ${dataCurta(novo.data)}. ${textoDias(dias)}`);
      return salvar('dia', { ...novo, dias, encaixeHoje: false });
    }
    respostas.push(textoHorarios(novo.data, horarios, encaixeLigado));
    return salvar('horario', { ...novo, horarios });
  }
}

/** Valores usados nos modelos de mensagem. */
function valoresMensagem(cfg, ag) {
  return {
    cliente: String(ag.cliente_nome ?? '').split(/\s+/)[0],
    servico: ag.servicos ?? '',
    profissional: ag.profissional_nome ?? '',
    data: `${dataCurta(ag.data)} (${dataBr(ag.data)})`,
    hora: hhmm(ag.inicio_min),
    salao: cfg.salao_nome,
    endereco: cfg.salao_endereco ? `— ${cfg.salao_endereco}` : '',
  };
}

module.exports = { responder, preencher, valoresMensagem, buscarCliente, normalizar };
