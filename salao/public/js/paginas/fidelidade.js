/** Programa de fidelidade: recompensas e saldo de pontos dos clientes. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dinheiro, paraCentavos, reais, vazio, telefone, dataHora } from '../ui.js';

const TIPOS = { ganho: 'Ganho', resgate: 'Resgate', estorno: 'Estorno', ajuste: 'Ajuste' };

export async function render(raiz, ctx) {
  const admin = ctx.usuario.perfil === 'admin';
  const corpo = el('div', { class: 'pilha', style: { gap: '16px' } });
  raiz.append(cabecalho('Fidelidade', 'O cliente ganha pontos a cada atendimento pago e troca por recompensas na baixa.',
    admin ? el('button', { class: 'btn primario', onclick: async () => { if (await editar()) carregar(); } }, icone('mais'), 'Nova recompensa') : null), corpo);

  async function carregar() {
    const [resumo, recompensas, cfg] = await Promise.all([api.get('/fidelidade/resumo'), api.get('/fidelidade/recompensas'), api.get('/configuracoes')]);
    const k = (r, v, d, cl = '') => el('div', { class: `cartao vidro kpi ${cl}` }, el('div', { class: 'rotulo' }, r), el('div', { class: 'valor' }, v), d ? el('div', { class: 'det' }, d) : null);
    limpar(corpo,
      el('div', { class: 'grade g4' },
        k('Regra', `${cfg.fidelidade_pontos_por_real} pt / R$ 1`, 'Pontos por real pago', 'destaque'),
        k('Pontos emitidos', resumo.emitidos.toLocaleString('pt-BR'), 'desde o início'),
        k('Resgates', resumo.resgates, `${resumo.resgatados.toLocaleString('pt-BR')} pontos trocados`),
        k('Pontos em circulação', resumo.em_circulacao.toLocaleString('pt-BR'), `${resumo.clientes.length} cliente(s) com saldo`)),
      el('div', { class: 'grade g2' },
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('presente'), 'Recompensas')),
          recompensas.length ? el('div', { class: 'tabela-rolagem' }, el('table', {},
            el('thead', {}, el('tr', {}, ['Recompensa', 'Pontos', 'Vale', 'Resgates', ''].map((t, i) => el('th', { class: i && i < 4 ? 'direita' : '' }, t)))),
            el('tbody', {}, recompensas.map((r) => el('tr', { style: { opacity: r.ativo ? 1 : 0.5 } },
              el('td', {}, el('b', {}, r.nome), r.ativo ? null : el('span', { class: 'etiqueta erro', style: { marginLeft: '6px' } }, 'Inativa')),
              el('td', { class: 'direita num' }, r.pontos.toLocaleString('pt-BR')),
              el('td', { class: 'direita' }, r.tipo === 'servico' ? `${r.servico_nome} grátis` : dinheiro(r.valor_centavos)),
              el('td', { class: 'direita num' }, r.resgates),
              el('td', { class: 'direita' }, admin ? el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editar(r)) carregar(); } }, icone('editar')) : null))))))
            : vazio('Nenhuma recompensa cadastrada. Crie a primeira, por exemplo "Corte grátis por 500 pontos".', 'presente')),
        el('div', { class: 'cartao vidro' }, el('div', { class: 'titulo' }, el('h3', {}, icone('usuarios'), 'Clientes com pontos')),
          resumo.clientes.length ? el('div', { class: 'tabela-rolagem', style: { maxHeight: '460px', overflowY: 'auto' } }, el('table', {}, el('tbody', {}, resumo.clientes.map((c) => el('tr', { class: 'clicavel', onclick: () => extrato(c, admin, carregar) },
            el('td', {}, el('b', {}, c.nome), el('div', { class: 'mudo pequeno' }, telefone(c.telefone))),
            el('td', { class: 'direita' }, el('span', { class: 'selo-plano' }, icone('estrela'), `${c.saldo.toLocaleString('pt-BR')} pts`)))))))
            : vazio('Os pontos aparecem aqui depois das primeiras baixas.', 'estrela'))));
  }

  async function editar(r = null) {
    const servicos = await api.get('/servicos');
    return modal(r ? 'Editar recompensa' : 'Nova recompensa', (fechar) => {
      const tipo = selecao('tipo', [['desconto', 'Desconto em R$'], ['servico', 'Serviço grátis']], r?.tipo ?? 'desconto');
      const valor = campo('Valor do desconto (R$)', el('input', { name: 'valor', inputmode: 'decimal', value: r?.tipo === 'desconto' ? reais(r.valor_centavos) : '' }));
      const serv = campo('Serviço', selecao('servico_id', servicos.map((s) => [s.id, `${s.nome} (${dinheiro(s.preco_centavos)})`]), r?.servico_id));
      const atualizar = () => { valor.hidden = tipo.value !== 'desconto'; serv.hidden = tipo.value !== 'servico'; };
      tipo.addEventListener('change', atualizar);
      atualizar();
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = { nome: f.nome, pontos: Number(f.pontos), tipo: f.tipo, valor_centavos: paraCentavos(f.valor), servico_id: Number(f.servico_id), ativo: form.ativo.checked };
          if (r) await api.put(`/fidelidade/recompensas/${r.id}`, corpo); else await api.post('/fidelidade/recompensas', corpo);
          toast('Recompensa salva.');
          fechar(true);
        });
      } },
      campo('Nome', el('input', { name: 'nome', required: true, maxlength: 80, value: r?.nome ?? '', placeholder: 'Ex.: Corte grátis' })),
      el('div', { class: 'duas' }, campo('Pontos necessários', el('input', { name: 'pontos', type: 'number', min: 1, required: true, value: r?.pontos ?? '' })), campo('Tipo', tipo)),
      valor, serv,
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: r ? Boolean(r.ativo) : true }), 'Ativa'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }

  await carregar();
  return null;
}

/** Extrato de pontos do cliente, com ajuste manual (administrador). */
export async function extrato(c, admin, aoMudar) {
  const d = await api.get(`/fidelidade/clientes/${c.id}`);
  await modal(`Pontos — ${c.nome}`, (fechar) => {
    const pontos = el('input', { type: 'number', placeholder: 'Ex.: 50 ou -20' });
    const motivo = el('input', { maxlength: 160, placeholder: 'Motivo (ex.: indicou uma amiga)' });
    return [
      el('div', { class: 'beneficio', style: { marginBottom: '14px' } }, el('span', { class: 'bolha' }, icone('estrela')),
        el('div', {}, el('div', { class: 'mudo pequeno' }, 'Saldo atual'), el('b', { style: { fontSize: '22px' } }, `${d.saldo.toLocaleString('pt-BR')} pontos`))),
      admin ? el('form', { class: 'linha', style: { flexWrap: 'nowrap', marginBottom: '14px' }, onsubmit: (e) => {
        e.preventDefault();
        acao(e.currentTarget.querySelector('button'), async () => {
          await api.post(`/fidelidade/clientes/${c.id}/ajuste`, { pontos: Number(pontos.value), descricao: motivo.value });
          toast('Pontos ajustados.');
          fechar(); aoMudar?.();
        });
      } }, el('div', { style: { width: '130px' } }, pontos), motivo, el('button', { class: 'btn' }, 'Ajustar')) : null,
      d.extrato.length ? el('table', {}, el('tbody', {}, d.extrato.map((m) => el('tr', {},
        el('td', { class: 'num mudo' }, dataHora(m.criado_em)), el('td', {}, el('span', { class: 'etiqueta' }, TIPOS[m.tipo])), el('td', {}, m.descricao),
        el('td', { class: 'direita num', style: { color: m.pontos >= 0 ? 'var(--verde)' : 'var(--vermelho)', fontWeight: 700 } }, `${m.pontos > 0 ? '+' : ''}${m.pontos}`))))) : vazio('Sem movimentos.', 'estrela'),
    ];
  }, { largura: 'largo' });
}
