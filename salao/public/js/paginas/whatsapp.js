/** WhatsApp: conexão pela Evolution API (QR Code), conversas, robô de agendamento e simulador. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, campo, acao, toast, telefone, horaIso, dataHora, repetir, vazio, perguntar, confirmar, iniciais } from '../ui.js';

/** Negrito (*texto*) e itálico (_texto_) do WhatsApp, montados como elementos (nunca HTML). */
export function formatado(texto) {
  const span = el('span', { class: 'formatado' });
  for (const parte of String(texto ?? '').split(/(\*[^*\n]+\*|_[^_\n]+_)/g)) {
    if (/^\*[^*\n]+\*$/.test(parte)) span.append(el('b', {}, parte.slice(1, -1)));
    else if (/^_[^_\n]+_$/.test(parte)) span.append(el('i', {}, parte.slice(1, -1)));
    else if (parte) span.append(parte);
  }
  return span;
}

const ESTADOS = {
  open: ['Conectado', 'ok'], connecting: ['Aguardando leitura do QR Code', 'aviso'], close: ['Desconectado', 'erro'],
  inexistente: ['Instância ainda não criada', 'aviso'], nao_configurado: ['Evolution API não configurada', 'aviso'], erro: ['Sem resposta da Evolution', 'erro'],
};

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const telInicial = ctx.params.get('tel');
  let aba = telInicial ? 'conversas' : (ctx.params.get('aba') || 'conexao');
  const abas = el('div', { class: 'abas' });
  const corpo = el('div');
  let parar = null;
  raiz.append(cabecalho('WhatsApp', 'Agendamento automático pelo WhatsApp, integrado à Evolution API.'), abas, el('div', { style: { height: '14px' } }), corpo);
  const OPCOES = [['conexao', 'Conexão'], ['conversas', 'Conversas'], ['robo', 'Robô e mensagens'], ['simulador', 'Simulador']];
  const desenharAbas = () => limpar(abas, OPCOES.map(([k, t]) => el('button', { class: aba === k ? 'ativo' : '', onclick: () => { aba = k; desenharAbas(); abrir(); } }, t)));
  desenharAbas();

  async function abrir() {
    parar?.();
    parar = null;
    limpar(corpo, el('div', { class: 'carregando' }, el('span', { class: 'spinner' }), 'Carregando…'));
    if (aba === 'conexao') parar = await conexao(corpo, admin);
    else if (aba === 'conversas') parar = await conversas(corpo, telInicial);
    else if (aba === 'robo') await robo(corpo, admin);
    else await simulador(corpo);
  }
  await abrir();
  return () => parar?.();
}

// ---------------------------------------------------------------- Conexão
async function conexao(corpo, admin) {
  let qrAtual = null;
  let qrEm = 0;
  let pararQr = null;
  const area = el('div', { class: 'grade g2' });
  limpar(corpo, area);

  async function desenhar() {
    const s = await api.get('/whatsapp/status');
    const [rotulo, classe] = ESTADOS[s.estado] ?? [s.estado, ''];
    const conectado = s.estado === 'open';
    if (conectado && pararQr) { pararQr(); pararQr = null; qrAtual = null; toast('WhatsApp conectado! 🎉'); }
    if (s.qr && !conectado) { qrAtual = s.qr; }
    const statusCard = el('div', { class: 'cartao vidro reflexo' },
      el('div', { class: 'wpp-status' }, el('span', { class: 'wpp-logo' }, icone('whatsapp')),
        el('div', { class: 'espaco' }, el('h2', {}, conectado ? (s.perfil?.nome || 'WhatsApp conectado') : 'WhatsApp do salão'),
          el('div', { class: 'linha', style: { marginTop: '6px', gap: '8px' } },
            el('span', { class: `etiqueta ${classe}` }, conectado ? el('span', { class: 'ponto pulsa', style: { background: 'var(--verde)' } }) : null, rotulo),
            conectado && s.perfil?.numero ? el('span', { class: 'mudo num' }, telefone(s.perfil.numero)) : null,
            el('span', { class: 'mudo pequeno' }, `instância “${s.instancia}”`)))),
      s.erro ? el('div', { class: 'aviso-caixa', style: { marginTop: '14px' } }, icone('alerta'), el('span', {}, s.erro)) : null,
      el('div', { class: 'linha', style: { marginTop: '16px' } },
        admin && s.configurado && !conectado ? el('button', { class: 'btn primario', onclick: (e) => gerarQr(e.currentTarget) }, icone('brilho'), qrAtual ? 'Gerar novo QR Code' : 'Conectar com QR Code') : null,
        admin && conectado ? el('button', { class: 'btn', onclick: async () => {
          const tel = await perguntar('Mensagem de teste', 'Enviar para o WhatsApp (com DDD)');
          if (tel) acao(null, async () => { await api.post('/whatsapp/teste', { telefone: tel }); toast('Mensagem de teste enviada.'); });
        } }, icone('enviar'), 'Enviar teste') : null,
        admin && conectado ? el('button', { class: 'btn perigo', onclick: async () => {
          if (await confirmar('Desconectar WhatsApp', 'O robô para de responder e os lembretes não serão enviados até conectar de novo.', 'Desconectar', true)) {
            acao(null, async () => { await api.post('/whatsapp/desconectar'); desenhar(); });
          }
        } }, icone('sair'), 'Desconectar') : null,
        el('button', { class: 'btn', onclick: () => desenhar() }, icone('atualizar'), 'Atualizar')),
      s.webhook ? el('div', { class: 'campo', style: { marginTop: '16px' } }, el('span', { class: 'mudo' }, 'Webhook (configurado automaticamente ao conectar)'), el('code', {}, s.webhook)) : null,
      el('div', { class: 'aviso-caixa info', style: { marginTop: '16px' } }, icone('robo'),
        el('span', {}, s.robo_ativo ? 'Robô de agendamento ligado: clientes podem agendar, ver e cancelar horários sozinhos.' : 'Robô de agendamento desligado (aba “Robô e mensagens”).')));

    const direita = conectado
      ? el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('check'), 'Tudo pronto')),
        el('ol', { class: 'passos' },
          el('li', {}, 'Clientes que mandarem mensagem recebem o menu de agendamento.'),
          el('li', {}, 'Agendamentos feitos pela recepção enviam a confirmação automática.'),
          el('li', {}, 'Lembretes saem antes do horário; o cliente confirma com 1 ou cancela com 2.'),
          el('li', {}, 'Para responder pessoalmente, use a aba Conversas (o robô pausa naquela conversa).')))
      : qrAtual
        ? el('div', { class: 'cartao vidro', style: { textAlign: 'center' } }, el('div', { class: 'titulo' }, el('h3', {}, icone('whatsapp'), 'Escaneie o QR Code')),
          el('div', { class: 'qr-moldura' }, el('img', { src: qrAtual, alt: 'QR Code de conexão do WhatsApp' })),
          el('ol', { class: 'passos', style: { textAlign: 'left', marginTop: '14px' } },
            el('li', {}, 'Abra o WhatsApp no celular do salão.'),
            el('li', {}, 'Toque em ⋮ (Android) ou Configurações (iPhone) → Aparelhos conectados.'),
            el('li', {}, 'Toque em “Conectar um aparelho” e aponte para este código.')),
          el('p', { class: 'mudo pequeno' }, 'O código é renovado automaticamente. A tela atualiza sozinha quando conectar.'))
        : s.gerenciado ? cardGerenciado(s) : configForm(s, admin, desenhar);
    limpar(area, statusCard, direita);
    if (!conectado && qrAtual && s.configurado && !s.gerenciado) area.append(configForm(s, admin, desenhar));
  }

  async function gerarQr(botao) {
    await acao(botao, async () => {
      const r = await api.post('/whatsapp/conectar');
      if (r.webhook_erro) toast(`Conectando, mas o webhook falhou: ${r.webhook_erro}`, true);
      if (r.estado === 'open') { toast('WhatsApp já está conectado.'); qrAtual = null; return desenhar(); }
      qrAtual = r.qr;
      qrEm = Date.now();
      if (!qrAtual) toast('A Evolution ainda está gerando o QR Code. Aguarde alguns segundos.', true);
      await desenhar();
      if (!pararQr) {
        pararQr = repetir(async () => {
          // A cada ~35 s pede um QR novo; nos intervalos só confere se já conectou.
          if (Date.now() - qrEm > 35_000) { const n = await api.post('/whatsapp/conectar'); qrEm = Date.now(); if (n.qr) qrAtual = n.qr; }
          await desenhar();
        }, 3000);
      }
    });
  }
  await desenhar();
  const pararStatus = repetir(() => (pararQr ? null : desenhar()), 20_000);
  return () => { pararQr?.(); pararStatus(); };
}

/** Multi-clientes: a Evolution é da plataforma; o salão só conecta o próprio número. */
function cardGerenciado(s) {
  return el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('whatsapp'), 'Conectar o WhatsApp do salão')),
    s.configurado ? el('ol', { class: 'passos' },
      el('li', {}, 'Clique em "Conectar com QR Code".'),
      el('li', {}, 'No celular do salão, abra o WhatsApp › Aparelhos conectados › Conectar um aparelho.'),
      el('li', {}, 'Aponte a câmera para o código. Pronto: o robô começa a atender.'))
      : el('div', { class: 'aviso-caixa' }, icone('alerta'), el('span', {}, 'O WhatsApp ainda não foi liberado para o seu salão. Fale com o suporte do Ficou Marcado.')));
}

function configForm(s, admin, aoSalvar) {
  const ok = el('button', { class: 'btn primario' }, 'Salvar');
  const form = el('form', { class: 'form cartao vidro', onsubmit: (e) => {
    e.preventDefault();
    acao(ok, async () => { await api.put('/whatsapp/configuracao', Object.fromEntries(new FormData(form))); toast('Configuração salva.'); aoSalvar(); });
  } },
  el('div', { class: 'titulo', style: { marginBottom: 0 } }, el('h3', {}, icone('config'), 'Evolution API')),
  el('p', { class: 'mudo pequeno', style: { margin: 0 } }, 'Informe o servidor da Evolution API (v2). A instância é criada automaticamente ao conectar.'),
  campo('Endereço da Evolution API', el('input', { name: 'evolution_url', placeholder: 'https://evolution.seudominio.com.br', value: s.url ?? '', disabled: !admin, required: true })),
  campo('API key (global)', el('input', { name: 'evolution_apikey', type: 'password', autocomplete: 'off', placeholder: s.apikey_definida ? '•••••••• (definida — deixe vazio para manter)' : 'AUTHENTICATION_API_KEY da Evolution', disabled: !admin })),
  el('div', { class: 'duas' },
    campo('Nome da instância', el('input', { name: 'evolution_instancia', value: s.instancia ?? 'salao', disabled: !admin, pattern: '[A-Za-z0-9_-]+' })),
    campo('Endereço público deste sistema', el('input', { name: 'publico_url', value: s.publico_url ?? '', placeholder: location.origin, disabled: !admin }), 'Para a Evolution enviar as mensagens recebidas (webhook).')),
  admin ? el('div', { class: 'acoes' }, ok) : el('p', { class: 'mudo pequeno' }, 'Somente o administrador altera a conexão.'));
  return form;
}

// ---------------------------------------------------------------- Conversas
async function conversas(corpo, telInicial) {
  let atual = telInicial || null;
  let ultimaQtd = -1;
  const busca = el('input', { placeholder: 'Buscar conversa…' });
  const lista = el('div', { class: 'itens' });
  const janela = el('div', { class: 'chat-janela' });
  limpar(corpo, el('div', { class: 'cartao vidro chat' },
    el('div', { class: 'chat-lista' }, el('div', { style: { padding: '12px' } }, el('div', { class: 'busca' }, icone('busca'), busca)), lista), janela));
  let timer;
  busca.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(carregarLista, 250); });

  async function carregarLista() {
    const convs = await api.get(`/whatsapp/conversas?busca=${encodeURIComponent(busca.value.trim())}`);
    limpar(lista, convs.length ? convs.map((c) => el('div', { class: `conv${c.telefone === atual ? ' ativo' : ''}`, onclick: () => { atual = c.telefone; ultimaQtd = -1; carregarLista(); carregarJanela(); } },
      el('span', { class: 'avatar', style: c.humano ? { background: 'linear-gradient(135deg,#f59e0b,#ef4444)' } : {} }, iniciais(c.cliente_nome || c.nome || '?')),
      el('div', { class: 'txt' }, el('b', {}, c.cliente_nome || c.nome || telefone(c.telefone)), el('span', {}, c.ultima_mensagem ?? '')),
      el('div', { class: 'pilha', style: { alignItems: 'flex-end', gap: '4px' } }, el('small', { class: 'sutil' }, horaIso(c.atualizado_em)),
        c.nao_lidas ? el('span', { class: 'bolinha' }, c.nao_lidas) : c.humano ? el('span', { class: 'etiqueta aviso' }, 'atendente') : null)))
      : vazio('Nenhuma conversa ainda.', 'whatsapp'));
  }

  async function carregarJanela() {
    if (!atual) { limpar(janela, vazio('Escolha uma conversa.', 'whatsapp')); return; }
    const { conversa: c, mensagens } = await api.get(`/whatsapp/conversas/${atual}`);
    if (mensagens.length === ultimaQtd && janela.childElementCount) { atualizarCab(c); return; }
    ultimaQtd = mensagens.length;
    const caixaMsgs = el('div', { class: 'mensagens' }, mensagens.length ? mensagens.map((m) => el('div', { class: `msg ${m.direcao}${m.status === 'erro' ? ' erro' : ''}`, title: m.erro ?? '' },
      formatado(m.texto),
      el('span', { class: 'meta' }, { robo: '🤖 robô · ', equipe: '👤 equipe · ', sistema: '⚙️ automático · ', cliente: '' }[m.autor], dataHora(m.criado_em),
        m.status === 'erro' ? ' · ⚠ não enviada' : m.status === 'simulado' ? ' · simulado' : m.status === 'pendente' ? ' · enviando' : m.direcao === 'saida' ? ' ✓' : '')))
      : vazio('Sem mensagens.', 'whatsapp'));
    const texto = el('textarea', { placeholder: 'Escreva uma mensagem… (Enter envia, Shift+Enter quebra linha)', maxlength: 4000 });
    const enviar = el('button', { class: 'btn primario', 'aria-label': 'Enviar' }, icone('enviar'));
    const mandar = () => acao(enviar, async () => {
      if (!texto.value.trim()) return;
      await api.post(`/whatsapp/conversas/${atual}/enviar`, { texto: texto.value });
      texto.value = '';
      ultimaQtd = -1;
      await carregarJanela();
      carregarLista();
    });
    texto.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); mandar(); } });
    enviar.addEventListener('click', mandar);
    limpar(janela, el('div', { class: 'chat-cab' }), caixaMsgs, el('div', { class: 'chat-envio' }, texto, enviar));
    atualizarCab(c);
    caixaMsgs.scrollTop = caixaMsgs.scrollHeight;
  }

  function atualizarCab(c) {
    const cab = janela.querySelector('.chat-cab');
    if (!cab) return;
    limpar(cab, el('span', { class: 'avatar' }, iniciais(c.cliente_nome || c.nome || '?')),
      el('div', { class: 'espaco' }, el('b', {}, c.cliente_nome || c.nome || 'Contato'), el('div', { class: 'mudo pequeno num' }, telefone(c.telefone))),
      c.humano ? el('span', { class: 'etiqueta aviso' }, '👤 Atendente no controle') : el('span', { class: 'etiqueta ok' }, '🤖 Robô respondendo'),
      el('button', { class: 'btn pequeno', onclick: () => acao(null, async () => {
        await api.post(`/whatsapp/conversas/${c.telefone}/humano`, { humano: !c.humano });
        toast(c.humano ? 'Conversa devolvida ao robô.' : 'Você assumiu a conversa: o robô não responde até devolver.');
        ultimaQtd = -1; carregarJanela(); carregarLista();
      }) }, c.humano ? 'Devolver ao robô' : 'Assumir conversa'));
  }

  await carregarLista();
  await carregarJanela();
  return repetir(async () => { await carregarLista(); await carregarJanela(); }, 5000);
}

// ---------------------------------------------------------------- Robô
async function robo(corpo, admin) {
  const c = await api.get('/configuracoes');
  const ok = el('button', { class: 'btn primario' }, icone('check'), 'Salvar');
  const chk = (nome, rotulo, dica) => el('label', { class: 'check', style: { alignItems: 'flex-start' } },
    el('input', { type: 'checkbox', name: nome, checked: c[nome] === '1', disabled: !admin, style: { marginTop: '2px' } }), el('span', {}, rotulo, dica ? el('div', { class: 'mudo pequeno', style: { fontWeight: 500 } }, dica) : null));
  const modelo = (nome, rotulo) => {
    const area = el('textarea', { name: nome, rows: 5, maxlength: 2000, disabled: !admin }, c[nome]);
    return el('div', { class: 'campo' }, el('div', { class: 'linha entre' }, el('span', { class: 'mudo' }, rotulo),
      admin ? el('button', { type: 'button', class: 'btn pequeno', onclick: () => { area.value = c.padroes[nome]; } }, 'Restaurar padrão') : null), area);
  };
  const form = el('form', { class: 'grade g2', onsubmit: (e) => {
    e.preventDefault();
    acao(ok, async () => {
      const dados = Object.fromEntries(new FormData(form));
      for (const k of ['robo_ativo', 'confirmar_automatico', 'avisar_agendamento', 'lembrete_ativo', 'pos_atendimento_ativo', 'encaixe_whatsapp', 'falta_automatica']) dados[k] = form.elements[k].checked;
      await api.put('/configuracoes', dados);
      toast('Configurações do robô salvas.');
    });
  } },
  el('div', { class: 'cartao vidro form' },
    el('h3', {}, icone('robo'), ' Automação'),
    chk('robo_ativo', 'Robô de agendamento ligado', 'Responde com o menu: agendar, ver e cancelar horários, falar com atendente.'),
    chk('confirmar_automatico', 'Agendamentos do WhatsApp já entram confirmados', 'Desligado: entram como “agendado” para a recepção confirmar.'),
    chk('avisar_agendamento', 'Avisar o cliente ao agendar, remarcar ou cancelar pela recepção'),
    chk('lembrete_ativo', 'Enviar lembrete antes do horário', 'O cliente responde 1 para confirmar ou 2 para cancelar.'),
    campo('Lembrete com quantas horas de antecedência', el('input', { name: 'lembrete_horas', type: 'number', min: 1, max: 72, value: c.lembrete_horas, disabled: !admin })),
    chk('pos_atendimento_ativo', 'Agradecer após a baixa do atendimento'),
    chk('encaixe_whatsapp', 'Cliente pode pedir encaixe pelo WhatsApp', 'O pedido aparece na tela de Atendimento para a recepção aprovar ou recusar.'),
    chk('falta_automatica', 'Cancelar sozinho quando o cliente não chega', 'Passou a tolerância: o horário é liberado, fica registrado como falta e o cliente é avisado.'),
    campo('Tolerância de atraso (minutos)', el('input', { name: 'falta_tolerancia_min', type: 'number', min: 5, max: 120, value: c.falta_tolerancia_min, disabled: !admin })),
    admin ? el('div', { class: 'linha' }, ok, el('button', { type: 'button', class: 'btn', onclick: (e) => acao(e.currentTarget, async () => {
      const r = await api.post('/whatsapp/lembretes'); toast(`${r.enviados} lembrete(s) enviado(s).`);
    }) }, icone('enviar'), 'Enviar lembretes agora')) : null),
  el('div', { class: 'cartao vidro form' },
    el('h3', {}, icone('whatsapp'), ' Textos das mensagens'),
    el('div', { class: 'aviso-caixa info' }, icone('brilho'), el('span', {}, 'Use ', el('code', {}, '{cliente}'), ' ', el('code', {}, '{servico}'), ' ', el('code', {}, '{profissional}'), ' ',
      el('code', {}, '{data}'), ' ', el('code', {}, '{hora}'), ' ', el('code', {}, '{salao}'), ' ', el('code', {}, '{endereco}'), '. *negrito* e _itálico_ como no WhatsApp.')),
    modelo('msg_boas_vindas', 'Boas-vindas'), modelo('msg_confirmacao', 'Confirmação do agendamento'), modelo('msg_lembrete', 'Lembrete'),
    modelo('msg_cancelamento', 'Cancelamento'), modelo('msg_pos_atendimento', 'Pós-atendimento'),
    modelo('msg_encaixe_pedido', 'Encaixe: pedido recebido'), modelo('msg_encaixe_aprovado', 'Encaixe aprovado'), modelo('msg_encaixe_recusado', 'Encaixe recusado'),
    modelo('msg_falta', 'Cancelado por falta (use {tolerancia})')));
  limpar(corpo, form);
}

// ---------------------------------------------------------------- Simulador
async function simulador(corpo) {
  const tel = el('input', { value: '(11) 90000-0000', inputmode: 'tel' });
  const nome = el('input', { value: 'Cliente Teste', maxlength: 80 });
  const msgs = el('div', { class: 'mensagens' });
  const texto = el('input', { placeholder: 'Mensagem…', autocomplete: 'off' });
  const enviar = el('button', { class: 'btn primario', 'aria-label': 'Enviar' }, icone('enviar'));
  const add = (t, saida) => { msgs.append(el('div', { class: `msg ${saida ? 'entrada' : 'saida'}` }, formatado(t), el('span', { class: 'meta' }, new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })))); msgs.scrollTop = msgs.scrollHeight; };
  const mandar = (valor) => acao(enviar, async () => {
    const t = (valor ?? texto.value).trim();
    if (!t) return;
    texto.value = '';
    add(t, false);
    const r = await api.post('/whatsapp/simular', { telefone: tel.value, nome: nome.value, texto: t });
    if (!r.respostas.length) add('_(sem resposta: a conversa está com um atendente — mande “menu” para voltar ao robô)_', true);
    for (const x of r.respostas) add(x, true);
  });
  enviar.addEventListener('click', () => mandar());
  texto.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); mandar(); } });
  limpar(corpo, el('div', { class: 'grade g2' },
    el('div', { class: 'cartao vidro form' }, el('h3', {}, icone('robo'), ' Teste o robô sem gastar mensagens'),
      el('p', { class: 'mudo' }, 'Converse como se fosse um cliente. Os agendamentos criados aqui são reais (aparecem na agenda, marcados como WhatsApp); nada é enviado ao WhatsApp.'),
      el('div', { class: 'duas' }, campo('Telefone do “cliente”', tel), campo('Nome no WhatsApp', nome)),
      el('div', { class: 'chips' }, ['Oi', '1', 'menu', '2', '3', '4'].map((t) => el('button', { type: 'button', class: 'chip', onclick: () => mandar(t) }, t)))),
    el('div', { class: 'simulador vidro' }, el('div', { class: 'tela' },
      el('div', { class: 'chat-cab' }, el('span', { class: 'wpp-logo', style: { width: '36px', height: '36px', borderRadius: '50%' } }, icone('whatsapp')), el('b', {}, 'Robô do salão'), el('span', { class: 'etiqueta ok' }, 'online')),
      msgs, el('div', { class: 'chat-envio' }, texto, enviar)))));
  texto.focus();
}
