/** Painel master: todos os salões da plataforma, números de uso, planos e acesso de suporte. */
import { api } from '../api.js';
import { cabecalho, entrarComoSuporte } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dinheiro, paraCentavos, reais, vazio, dataHora, dataBr, iniciais, perguntar, confirmar, selecao, hojeLocal } from '../ui.js';
import { etiquetaFatura, acoesFatura } from './master-mensalidades.js';

const SITUACAO = { ativo: ['Ativo', 'ok'], suspenso: ['Suspenso', 'aviso'], cancelado: ['Cancelado', 'erro'] };
const WPP = { open: ['Conectado', 'ok'], connecting: ['Aguardando QR', 'aviso'], close: ['Desconectado', 'erro'] };
let catalogo = []; // planos e adicionais (Configuração > Planos e serviços)
const senhaAleatoria = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

export async function render(raiz) {
  catalogo = await api.get('/master/planos').catch(() => []);
  let filtro = 'ativo';
  let busca = '';
  let dados = null;
  let wpp = {};
  const kpis = el('div', { class: 'grade g4' });
  const abas = el('div', { class: 'abas' });
  const tabela = el('div');
  const buscaInp = el('input', { placeholder: 'Buscar salão, cidade ou responsável…', oninput: (e) => { busca = e.target.value.trim().toLowerCase(); desenharTabela(); } });
  raiz.append(cabecalho('Salões', 'Painel master do Ficou Marcado: clientes da plataforma, uso e suporte.',
    el('button', { class: 'btn', onclick: (e) => acao(e.currentTarget, async () => { if (await salaoDemo()) carregar(); }) }, icone('balcao'), 'Salão demo'),
    el('button', { class: 'btn primario', onclick: async () => { if (await novoSalao()) carregar(); } }, icone('mais'), 'Novo salão')),
  kpis, el('div', { style: { height: '16px' } }),
  el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, abas, el('div', { class: 'busca', style: { width: 'min(340px, 100%)' } }, icone('busca'), buscaInp)), tabela));

  const k = (rot, v, det, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, rot), el('div', { class: 'valor' }, v), det ? el('div', { class: 'det' }, det) : null);

  function desenharTabela() {
    const contagem = { todos: dados.saloes.length, ativo: 0, suspenso: 0, cancelado: 0 };
    for (const s of dados.saloes) contagem[s.status]++;
    limpar(abas, [['ativo', 'Ativos'], ['suspenso', 'Suspensos'], ['cancelado', 'Cancelados'], ['todos', 'Todos']].map(([f, t]) =>
      el('button', { class: filtro === f ? 'ativo' : '', onclick: () => { filtro = f; desenharTabela(); } }, `${t} (${contagem[f]})`)));
    const lista = dados.saloes.filter((s) => (filtro === 'todos' || s.status === filtro)
      && (!busca || `${s.nome} ${s.cidade ?? ''} ${s.responsavel ?? ''}`.toLowerCase().includes(busca)));
    limpar(tabela, lista.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Salão', 'Plano', 'Situação', 'Mensalidade', 'WhatsApp', 'Uso', 'Faturado no mês', ''].map((t, i) => el('th', { class: i === 6 ? 'direita' : '' }, t)))),
      el('tbody', {}, lista.map((s) => {
        const n = s.numeros;
        const w = wpp[`fm-${s.slug}`];
        const [wr, wc] = WPP[w?.estado] ?? (w === undefined ? ['—', ''] : ['Não conectado', '']);
        return el('tr', { class: 'clicavel', onclick: async () => { if (await detalhe(s.id)) carregar(); } },
          el('td', {}, el('div', { class: 'linha', style: { flexWrap: 'nowrap' } }, el('span', { class: 'avatar' }, iniciais(s.nome)),
            el('div', {}, el('b', {}, s.nome), el('div', { class: 'mudo pequeno' }, [s.cidade, s.responsavel].filter(Boolean).join(' · ') || '—')))),
          el('td', {}, el('div', {}, s.plano), el('div', { class: 'mudo pequeno num' }, `${dinheiro(s.mensalidade_centavos)}/mês · dia ${s.vencimento_dia}`)),
          el('td', {}, el('span', { class: `etiqueta ${SITUACAO[s.status][1]}` }, SITUACAO[s.status][0]), s.motivo_status ? el('div', { class: 'mudo pequeno' }, s.motivo_status) : null),
          el('td', {}, s.mensalidade_centavos === 0 ? el('span', { class: 'mudo pequeno' }, 'sem cobrança')
            : s.financeiro.em_dia ? el('span', { class: 'etiqueta ok' }, 'Em dia')
              : [el('span', { class: 'etiqueta erro' }, `${s.financeiro.dias_atraso} dia(s) em atraso`), el('div', { class: 'pequeno num', style: { color: 'var(--vermelho)' } }, dinheiro(s.financeiro.em_atraso_centavos))],
            s.financeiro.proxima && s.financeiro.em_dia ? el('div', { class: 'mudo pequeno' }, `próx. ${dataBr(s.financeiro.proxima.vencimento)}`) : null),
          el('td', {}, el('span', { class: `etiqueta ${wc}` }, wr), w?.numero ? el('div', { class: 'mudo pequeno num' }, w.numero) : null),
          el('td', { class: 'pequeno' }, n ? [el('div', {}, `${n.profissionais} prof. · ${n.clientes} clientes`), el('div', { class: 'mudo' }, `${n.agendamentos_hoje} hoje · ${n.whatsapp_mes} pelo WhatsApp no mês`)] : '—'),
          el('td', { class: 'direita num' }, n ? dinheiro(n.faturado_mes) : '—'),
          el('td', { class: 'direita' }, s.status !== 'cancelado' ? el('button', { class: 'btn pequeno', title: 'Entrar no salão como administrador (suporte)', onclick: (e) => { e.stopPropagation(); acessar(s); } }, icone('seta'), 'Acessar') : null));
      })))) : vazio('Nenhum salão aqui.', 'balcao'));
  }

  async function carregar() {
    dados = await api.get('/master/painel');
    const r = dados.resumo;
    limpar(kpis,
      k('Receita mensal', dinheiro(r.receita_mensal), `${r.ativos} salões ativos`, 'destaque'),
      k('Salões', r.ativos, `${r.suspensos} suspenso(s) · ${r.em_atraso} com mensalidade em atraso (${dinheiro(r.em_atraso_centavos)})`),
      k('Agendamentos hoje', r.agendamentos_hoje, `${r.whatsapp_mes} pelo WhatsApp no mês`),
      k('Faturamento dos salões', dinheiro(r.faturado_mes), `${r.atendimentos_mes} atendimentos no mês · ${r.clientes} clientes`));
    desenharTabela();
    api.get('/master/whatsapp').then((w) => { wpp = w.instancias ?? {}; desenharTabela(); }).catch(() => {});
  }
  await carregar();
  return null;
}

async function acessar(s) {
  if (!(await confirmar(`Acessar ${s.nome}`, 'Você vai entrar no sistema deste salão como administrador, para dar suporte. O acesso fica registrado no histórico.', 'Acessar'))) return;
  await acao(null, async () => {
    const r = await api.post(`/master/saloes/${s.id}/acessar`);
    toast(`Entrando em ${r.salao}…`);
    entrarComoSuporte(r.token);
  });
}

function camposSalao(s = {}) {
  return [
    el('div', { class: 'duas' }, campo('Nome do salão', el('input', { name: 'nome', required: true, maxlength: 80, value: s.nome ?? '' })),
      campo('Responsável', el('input', { name: 'responsavel', maxlength: 80, value: s.responsavel ?? '' }))),
    el('div', { class: 'tres' }, campo('CPF/CNPJ', el('input', { name: 'documento', maxlength: 20, value: s.documento ?? '' })),
      campo('Telefone', el('input', { name: 'telefone', maxlength: 30, value: s.telefone ?? '' })),
      campo('Cidade', el('input', { name: 'cidade', maxlength: 60, value: s.cidade ?? '', placeholder: 'Cidade/UF' }))),
    campo('E-mail de contato', el('input', { name: 'email', type: 'email', value: s.email ?? '' })),
    ...camposPlano(s),
    campo('Início da cobrança', el('input', { name: 'inicio_cobranca', type: 'date', value: s.inicio_cobranca ?? hojeLocal() }), 'Para dar período grátis, coloque uma data futura. A primeira mensalidade vence no primeiro dia de vencimento a partir dessa data.'),
    campo('Observações', el('textarea', { name: 'observacoes', maxlength: 500, style: { minHeight: '60px' } }, s.observacoes ?? '')),
  ];
}
/** Cria (ou mostra) o Salão Demo, com equipe, clientes e agenda prontos para apresentar o sistema. */
async function salaoDemo() {
  const r = await api.post('/master/saloes/demo', {});
  await modal(r.ja_existia ? 'O Salão Demo já existe' : 'Salão Demo criado', (fechar) => [
    el('p', { class: 'mudo' }, 'Dados fictícios (equipe, serviços, clientes e agenda) para demonstrar o sistema. Não gera mensalidade.'),
    el('p', {}, el('b', {}, 'Administrador: '), el('code', {}, r.email)),
    el('p', {}, el('b', {}, 'Recepção: '), el('code', {}, 'recepcao.demo@ficoumarcado.com.br')),
    el('p', {}, el('b', {}, 'Senha de todos: '), el('code', {}, r.senha)),
    el('p', { class: 'mudo pequeno' }, 'Também dá para entrar direto pelo botão "Acessar" do salão na lista.'),
    el('div', { class: 'acoes' }, el('button', { class: 'btn primario', onclick: () => fechar() }, 'Entendi')),
  ]);
  return !r.ja_existia;
}

/** Plano + serviços adicionais: a mensalidade é a soma (pode ser ajustada para um valor combinado). */
function camposPlano(s) {
  const selecionados = new Set(JSON.parse(s.adicionais || '[]'));
  const planos = catalogo.filter((p) => p.tipo === 'plano' && (p.ativo || p.id === s.plano_id));
  const adicionais = catalogo.filter((p) => p.tipo === 'adicional' && (p.ativo || selecionados.has(p.id)));
  const novo = s.id === undefined;
  const planoInicial = s.plano_id ?? (novo ? planos[0]?.id ?? '' : '');
  const plano = selecao('plano_id', [...planos.map((p) => [p.id, `${p.nome} — ${dinheiro(p.valor_centavos)}/mês`]), ['', 'Personalizado']], planoInicial);
  const nomeLivre = el('input', { name: 'plano', maxlength: 60, value: s.plano ?? '', placeholder: 'Nome do plano combinado' });
  const campoNome = campo('Nome do plano', nomeLivre);
  const valor = el('input', { name: 'mensalidade', inputmode: 'decimal', value: s.mensalidade_centavos != null ? reais(s.mensalidade_centavos) : '' });
  const soma = el('small', { class: 'mudo' });
  const caixas = adicionais.map((a) => el('label', { class: 'check', style: { alignItems: 'flex-start' } },
    el('input', { type: 'checkbox', name: 'adicional', value: a.id, checked: selecionados.has(a.id), onchange: () => recalcular(true) }),
    el('span', {}, el('b', {}, a.nome), ` + ${dinheiro(a.valor_centavos)}/mês`, a.descricao ? el('div', { class: 'mudo pequeno', style: { fontWeight: 500 } }, a.descricao) : null)));
  function recalcular(aplicar) {
    const p = catalogo.find((x) => x.id === Number(plano.value));
    campoNome.hidden = Boolean(p);
    const total = (p?.valor_centavos ?? 0) + caixas.filter((c) => c.querySelector('input').checked)
      .reduce((t, c) => t + (catalogo.find((x) => x.id === Number(c.querySelector('input').value))?.valor_centavos ?? 0), 0);
    soma.textContent = `Plano + adicionais = ${dinheiro(total)}/mês. Pode ajustar para um valor combinado.`;
    if (aplicar && (p || caixas.some((c) => c.querySelector('input').checked))) valor.value = reais(total);
  }
  plano.addEventListener('change', () => recalcular(true));
  recalcular(novo);
  return [
    el('div', { class: 'duas' }, campo('Plano', plano), campoNome),
    adicionais.length ? el('div', { class: 'campo' }, el('span', {}, 'Serviços adicionais'), el('div', { class: 'pilha', style: { gap: '8px' } }, caixas)) : null,
    el('div', { class: 'duas' },
      el('label', { class: 'campo' }, el('span', {}, 'Mensalidade (R$)'), valor, soma),
      campo('Vencimento (dia)', el('input', { name: 'vencimento_dia', type: 'number', min: 1, max: 28, value: s.vencimento_dia ?? 10 }))),
  ];
}
const lerSalao = (form) => {
  const f = Object.fromEntries(new FormData(form));
  delete f.adicional;
  return { ...f, plano_id: f.plano_id ? Number(f.plano_id) : null, adicionais: new FormData(form).getAll('adicional').map(Number),
    mensalidade_centavos: paraCentavos(f.mensalidade) || 0, vencimento_dia: Number(f.vencimento_dia) || 10 };
};

function novoSalao() {
  return modal('Novo salão', (fechar) => {
    const senha = senhaAleatoria();
    const ok = el('button', { class: 'btn primario' }, icone('check'), 'Criar salão');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const f = Object.fromEntries(new FormData(form));
        await api.post('/master/saloes', lerSalao(form));
        fechar(true);
        modal('Salão criado! 🎉', (f2) => [
          el('p', { class: 'mudo' }, 'Envie o acesso ao responsável. No primeiro acesso, ele troca a senha pelo ícone de engrenagem.'),
          el('div', { class: 'comanda-total' }, el('span', { class: 'mudo' }, 'Endereço'), el('b', {}, location.origin + location.pathname),
            el('span', { class: 'mudo' }, 'E-mail'), el('b', {}, f.admin_email), el('span', { class: 'mudo' }, 'Senha'), el('b', { class: 'num' }, f.admin_senha)),
          el('div', { class: 'acoes' }, el('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(`Ficou Marcado\n${location.origin + location.pathname}\nE-mail: ${f.admin_email}\nSenha: ${f.admin_senha}`); toast('Acesso copiado.'); } }, 'Copiar acesso'),
            el('button', { class: 'btn primario', onclick: () => f2() }, 'Pronto')),
        ]);
      });
    } },
    ...camposSalao(),
    el('h3', { style: { marginTop: '6px' } }, 'Administrador do salão'),
    el('div', { class: 'tres' }, campo('Nome', el('input', { name: 'admin_nome', required: true, maxlength: 80 })),
      campo('E-mail (login)', el('input', { name: 'admin_email', type: 'email', required: true })),
      campo('Senha inicial', el('input', { name: 'admin_senha', required: true, minlength: 8, value: senha }))),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  }, { largura: 'largo' });
}

async function detalhe(id) {
  let mudou = false;
  let s = await api.get(`/master/saloes/${id}`);
  await modal(s.nome, (fechar) => {
    const corpo = el('div', { class: 'pilha', style: { gap: '14px' } });
    const mudarStatus = async (status) => {
      const motivo = status === 'ativo' ? '' : await perguntar(status === 'suspenso' ? 'Suspender salão' : 'Cancelar salão', 'Motivo (ex.: mensalidade em atraso)');
      if (motivo === null) return;
      await acao(null, async () => { await api.post(`/master/saloes/${id}/status`, { status, motivo }); mudou = true; s = await api.get(`/master/saloes/${id}`); desenhar(); toast('Situação atualizada.'); });
    };
    const desenhar = () => {
      const n = s.numeros;
      const ok = el('button', { class: 'btn primario' }, 'Salvar dados');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => { await api.put(`/master/saloes/${id}`, lerSalao(form)); mudou = true; toast('Dados salvos.'); });
      } }, ...camposSalao(s), el('div', { class: 'acoes' }, ok));
      limpar(corpo,
        el('div', { class: 'detalhe-topo' }, el('span', { class: 'avatar' }, iniciais(s.nome)),
          el('div', { class: 'espaco' }, el('h3', {}, s.nome), el('div', { class: 'mudo pequeno' }, `${s.plano} · ${dinheiro(s.mensalidade_centavos)}/mês · desde ${dataHora(s.criado_em).slice(0, 5)}`)),
          el('span', { class: `etiqueta ${SITUACAO[s.status][1]}` }, SITUACAO[s.status][0])),
        el('div', { class: 'grade g4', style: { gap: '10px' } },
          [['Profissionais', n.profissionais], ['Clientes', n.clientes], ['Atendimentos no mês', n.atendimentos_mes], ['Faturado no mês', dinheiro(n.faturado_mes)]]
            .map(([r, v]) => el('div', { class: 'cartao vidro kpi', style: { padding: '12px' } }, el('div', { class: 'rotulo' }, r), el('div', { class: 'valor', style: { fontSize: '20px', marginTop: '4px' } }, v)))),
        el('div', { class: 'chips' }, n.modulos.fidelidade ? el('span', { class: 'selo-plano' }, icone('estrela'), 'Fidelidade') : null,
          n.modulos.assinatura ? el('span', { class: 'selo-plano' }, icone('diamante'), 'Planos de assinatura') : null),
        el('div', { class: 'linha' },
          s.status !== 'cancelado' ? el('button', { class: 'btn primario', onclick: () => { fechar(); acessar(s); } }, icone('seta'), 'Acessar como suporte') : null,
          s.status === 'ativo' ? el('button', { class: 'btn', onclick: () => mudarStatus('suspenso') }, 'Suspender') : el('button', { class: 'btn', onclick: () => mudarStatus('ativo') }, 'Reativar'),
          s.status !== 'cancelado' ? el('button', { class: 'btn perigo', onclick: async () => { if (await confirmar('Cancelar salão', 'O salão perde o acesso. Os dados ficam guardados e podem ser reativados.', 'Cancelar salão', true)) mudarStatus('cancelado'); } }, 'Cancelar') : null),
        el('div', { class: 'cartao vidro', style: { padding: '12px 14px' } },
          el('div', { class: 'linha entre', style: { marginBottom: '6px' } }, el('h3', {}, 'Mensalidades'),
            s.mensalidade_centavos ? (s.financeiro.em_dia ? el('span', { class: 'etiqueta ok' }, 'Em dia') : el('span', { class: 'etiqueta erro' }, `${dinheiro(s.financeiro.em_atraso_centavos)} em atraso`)) : el('span', { class: 'mudo pequeno' }, 'Sem mensalidade')),
          s.faturas.length ? el('table', {}, el('tbody', {}, s.faturas.map((f) => el('tr', {},
            el('td', {}, f.descricao), el('td', { class: 'num mudo' }, dataBr(f.vencimento)), el('td', { class: 'direita num' }, dinheiro(f.valor_centavos)),
            el('td', {}, etiquetaFatura({ ...f, dias_atraso: f.status === 'pendente' && f.vencimento < hojeLocal() ? Math.round((Date.parse(hojeLocal()) - Date.parse(f.vencimento)) / 86_400_000) : 0 })),
            el('td', { class: 'direita' }, acoesFatura({ ...f, salao_nome: s.nome, salao_telefone: s.telefone }, async () => { mudou = true; s = await api.get(`/master/saloes/${id}`); desenhar(); }))))))
            : el('p', { class: 'mudo pequeno', style: { margin: 0 } }, s.inicio_cobranca > hojeLocal() ? `Período grátis até ${dataBr(s.inicio_cobranca)}.` : 'Nenhuma cobrança ainda.')),
        el('div', { class: 'cartao vidro', style: { padding: '12px 14px' } }, el('h3', { style: { marginBottom: '6px' } }, 'Usuários do salão'),
          el('table', {}, el('tbody', {}, s.usuarios.map((u) => el('tr', { style: { opacity: u.ativo ? 1 : 0.5 } },
            el('td', {}, el('b', {}, u.nome), el('div', { class: 'mudo pequeno' }, u.email)), el('td', { class: 'mudo pequeno' }, u.perfil),
            el('td', { class: 'mudo pequeno' }, dataHora(u.ultimo_acesso)),
            el('td', { class: 'direita' }, el('button', { class: 'btn pequeno', onclick: async () => {
              const nova = await perguntar(`Nova senha — ${u.nome}`, 'Senha (mínimo 8 caracteres)', { valor: senhaAleatoria() });
              if (nova) acao(null, async () => { await api.post(`/master/saloes/${id}/usuarios/${u.id}/senha`, { senha: nova }); toast(`Senha de ${u.email} alterada para: ${nova}`); });
            } }, 'Nova senha'))))))),
        el('details', {}, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'Dados do salão e plano'), el('div', { style: { marginTop: '12px' } }, form)),
        s.historico.length ? el('details', {}, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'Histórico'),
          el('table', { style: { marginTop: '8px' } }, el('tbody', {}, s.historico.map((h) => el('tr', {}, el('td', { class: 'num mudo pequeno' }, dataHora(h.criado_em)),
            el('td', {}, h.usuario_nome ?? '—'), el('td', {}, el('code', {}, h.acao)), el('td', { class: 'mudo pequeno' }, h.detalhes ?? '')))))) : null);
    };
    desenhar();
    return corpo;
  }, { largura: 'largo' });
  return mudou;
}

export { selecao };
