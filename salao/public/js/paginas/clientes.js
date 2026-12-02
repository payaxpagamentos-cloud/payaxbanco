import { api } from '../api.js';
import { cabecalho, contexto } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dinheiro, dataBr, hhmm, telefone, etiqueta, vazio, lerForm, confirmar } from '../ui.js';
import { novoAgendamento, abrirAgendamento } from './atendimento.js';
import { extrato } from './fidelidade.js';
import { novaAssinatura, detalhe as detalheAssinatura } from './assinaturas.js';

export async function render(raiz) {
  const tabela = el('div');
  const busca = el('input', { placeholder: 'Buscar por nome ou telefone…' });
  let timer;
  busca.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(carregar, 250); });
  raiz.append(cabecalho('Clientes', 'Cadastro, histórico de visitas e quanto cada cliente já gastou.',
    el('button', { class: 'btn primario', onclick: async () => { if (await editar()) carregar(); } }, icone('mais'), 'Novo cliente')),
  el('div', { class: 'cartao vidro' }, el('div', { class: 'busca', style: { marginBottom: '14px', maxWidth: '420px' } }, icone('busca'), busca), tabela));

  async function carregar() {
    const lista = await api.get(`/clientes?busca=${encodeURIComponent(busca.value.trim())}`);
    limpar(tabela, lista.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Cliente', 'WhatsApp', 'Visitas', 'Última visita', 'Total gasto', ''].map((t, i) => el('th', { class: i === 4 ? 'direita' : '' }, t)))),
      el('tbody', {}, lista.map((c) => el('tr', { class: 'clicavel', onclick: () => ficha(c.id, carregar) },
        el('td', {}, el('b', {}, c.nome), c.origem === 'whatsapp' ? el('span', { class: 'etiqueta ok', style: { marginLeft: '8px' } }, 'WhatsApp') : null),
        el('td', { class: 'num' }, telefone(c.telefone) || '—'), el('td', { class: 'num' }, c.visitas), el('td', {}, dataBr(c.ultima_visita)),
        el('td', { class: 'direita num' }, dinheiro(c.total_gasto)),
        el('td', { class: 'direita' }, el('button', { class: 'btn pequeno', onclick: async (e) => { e.stopPropagation(); if (await novoAgendamento({ cliente: c })) carregar(); } }, 'Agendar'))))))) : vazio('Nenhum cliente encontrado.', 'usuarios'));
  }
  await carregar();
  return null;
}

export function editar(c = null) {
  return modal(c ? 'Editar cliente' : 'Novo cliente', (fechar) => {
    const ok = el('button', { class: 'btn primario' }, 'Salvar');
    const form = el('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const d = lerForm(form);
        if (c) await api.put(`/clientes/${c.id}`, d); else await api.post('/clientes', d);
        toast('Cliente salvo.');
        fechar(true);
      });
    } },
    campo('Nome', el('input', { name: 'nome', required: true, maxlength: 100, value: c?.nome ?? '' })),
    el('div', { class: 'duas' }, campo('WhatsApp', el('input', { name: 'telefone', inputmode: 'tel', placeholder: '(11) 98765-4321', value: c?.telefone ? telefone(c.telefone) : '' })),
      campo('Nascimento', el('input', { name: 'nascimento', type: 'date', value: c?.nascimento ?? '' }))),
    campo('E-mail', el('input', { name: 'email', type: 'email', value: c?.email ?? '' })),
    campo('Observações', el('textarea', { name: 'observacoes', maxlength: 1000 }, c?.observacoes ?? '')),
    el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
    return form;
  });
}

async function ficha(id, aoMudar) {
  const [c, ben] = await Promise.all([api.get(`/clientes/${id}`), api.get(`/clientes/${id}/beneficios`)]);
  const admin = contexto().usuario.perfil === 'admin';
  const modulos = contexto().modulos;
  await modal(c.nome, (fechar) => [
    el('div', { class: 'grade g4', style: { gap: '10px', marginBottom: '14px' } },
      [['Visitas', c.resumo.visitas], ['Gasto total', dinheiro(c.resumo.total)], ['Faltas', c.resumo.faltas], ['Cancelados', c.resumo.cancelados]]
        .map(([r, v]) => el('div', { class: 'cartao vidro kpi', style: { padding: '12px' } }, el('div', { class: 'rotulo' }, r), el('div', { class: 'valor', style: { fontSize: '20px', marginTop: '4px' } }, v)))),
    modulos.fidelidade || modulos.assinatura ? el('div', { class: 'grade g2', style: { gap: '10px', marginBottom: '14px' } },
      ben.fidelidade ? el('div', { class: 'beneficio clicavel', style: { cursor: 'pointer' }, onclick: () => { fechar(); extrato(c, admin, aoMudar); } },
        el('span', { class: 'bolha' }, icone('estrela')), el('div', { class: 'espaco' }, el('b', {}, `${ben.fidelidade.saldo.toLocaleString('pt-BR')} pontos`), el('div', { class: 'mudo pequeno' }, 'Ver extrato'))) : null,
      modulos.assinatura ? (ben.assinatura
        ? el('div', { class: 'beneficio', style: { cursor: 'pointer' }, onclick: () => { fechar(); detalheAssinatura(ben.assinatura.id, admin).then(aoMudar); } },
          el('span', { class: 'bolha' }, icone('diamante')), el('div', { class: 'espaco' }, el('b', {}, ben.assinatura.plano.nome),
            el('div', { class: 'mudo pequeno' }, { em_dia: 'Assinatura em dia', atrasada: 'Mensalidade em atraso', suspensa: 'Assinatura suspensa' }[ben.assinatura.situacao])))
        : el('button', { class: 'beneficio', style: { cursor: 'pointer', font: 'inherit', color: 'inherit', textAlign: 'left' }, onclick: async () => { fechar(); if (await novaAssinatura(c)) aoMudar(); } },
          el('span', { class: 'bolha' }, icone('diamante')), el('div', {}, el('b', {}, 'Sem plano'), el('div', { class: 'mudo pequeno' }, 'Criar assinatura')))) : null) : null,
    el('dl', { class: 'lista-info' },
      el('dt', {}, 'WhatsApp'), el('dd', {}, telefone(c.telefone) || '—'), el('dt', {}, 'E-mail'), el('dd', {}, c.email || '—'),
      el('dt', {}, 'Nascimento'), el('dd', {}, dataBr(c.nascimento)), el('dt', {}, 'Observações'), el('dd', {}, c.observacoes || '—')),
    el('div', { class: 'linha', style: { margin: '14px 0' } },
      el('button', { class: 'btn primario', onclick: async () => { fechar(); if (await novoAgendamento({ cliente: c })) aoMudar(); } }, icone('calendario'), 'Agendar'),
      el('button', { class: 'btn', onclick: async () => { fechar(); if (await editar(c)) aoMudar(); } }, icone('editar'), 'Editar'),
      c.telefone ? el('a', { class: 'btn', href: `#/whatsapp?tel=${c.telefone}`, onclick: () => fechar() }, icone('whatsapp'), 'Conversa') : null,
      admin ? el('button', { class: 'btn perigo', onclick: async () => {
        if (await confirmar('Excluir cliente', `Excluir ${c.nome}? O histórico de atendimentos é mantido.`, 'Excluir', true)) {
          await acao(null, async () => { await api.del(`/clientes/${c.id}`); toast('Cliente excluído.'); fechar(); aoMudar(); });
        }
      } }, icone('lixo'), 'Excluir') : null),
    el('h3', { style: { marginBottom: '8px' } }, 'Histórico'),
    c.historico.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, c.historico.map((h) => el('tr', { class: 'clicavel', onclick: () => abrirAgendamento(h.id) },
      el('td', { class: 'num' }, `${dataBr(h.data)} ${hhmm(h.inicio_min)}`), el('td', {}, h.itens), el('td', { class: 'mudo' }, h.profissional_nome),
      el('td', {}, etiqueta(h.status)), el('td', { class: 'direita num' }, dinheiro(h.total_centavos))))))) : vazio('Nenhum atendimento ainda.'),
  ], { largura: 'largo' });
}
