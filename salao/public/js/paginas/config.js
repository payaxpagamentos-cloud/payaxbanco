import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, selecao, acao, toast, dataHora, vazio } from '../ui.js';

const PERFIS = { admin: 'Administrador', recepcao: 'Recepção', profissional: 'Profissional' };

export async function render(raiz) {
  let aba = 'salao';
  const abas = el('div', { class: 'abas' });
  const corpo = el('div');
  raiz.append(cabecalho('Configurações', 'Dados do salão, regras da agenda, usuários do sistema e registro de alterações.'), abas, el('div', { style: { height: '14px' } }), corpo);
  const desenharAbas = () => limpar(abas, [['salao', 'Salão e agenda'], ['modulos', 'Módulos opcionais'], ['usuarios', 'Usuários'], ['auditoria', 'Registro de alterações']].map(([k, t]) =>
    el('button', { class: aba === k ? 'ativo' : '', onclick: () => { aba = k; desenharAbas(); carregar(); } }, t)));
  desenharAbas();

  async function carregar() {
    if (aba === 'salao') return salao();
    if (aba === 'usuarios') return usuarios();
    if (aba === 'modulos') return modulos();
    const lista = await api.get('/auditoria');
    limpar(corpo, el('div', { class: 'cartao vidro' }, lista.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, lista.map((a) => el('tr', {},
      el('td', { class: 'num' }, dataHora(a.criado_em)), el('td', {}, a.usuario_nome ?? 'sistema'), el('td', {}, el('code', {}, a.acao)), el('td', { class: 'mudo pequeno' }, a.detalhes ?? '')))))) : vazio('Nada registrado ainda.')));
  }

  async function salao() {
    const c = await api.get('/configuracoes');
    const ok = el('button', { class: 'btn primario' }, icone('check'), 'Salvar');
    const form = el('form', { class: 'form cartao vidro', style: { maxWidth: '760px' }, onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => { await api.put('/configuracoes', Object.fromEntries(new FormData(form))); toast('Configurações salvas. Recarregue a página para ver o novo nome.'); });
    } },
    el('h3', {}, 'Salão'),
    el('div', { class: 'duas' }, campo('Nome do salão', el('input', { name: 'salao_nome', required: true, maxlength: 80, value: c.salao_nome })),
      campo('Telefone', el('input', { name: 'salao_telefone', value: c.salao_telefone }))),
    campo('Endereço', el('input', { name: 'salao_endereco', maxlength: 200, value: c.salao_endereco }), 'Aparece nas mensagens do WhatsApp.'),
    el('h3', { style: { marginTop: '8px' } }, 'Agenda'),
    el('div', { class: 'tres' },
      campo('Intervalo dos horários', selecao('intervalo_agenda_min', [[10, '10 min'], [15, '15 min'], [20, '20 min'], [30, '30 min'], [45, '45 min'], [60, '1 hora']], c.intervalo_agenda_min)),
      campo('Antecedência mínima (min)', el('input', { name: 'antecedencia_min', type: 'number', min: 0, value: c.antecedencia_min }), 'Para agendar no mesmo dia.'),
      campo('Agendar até (dias)', el('input', { name: 'dias_agendamento', type: 'number', min: 1, max: 90, value: c.dias_agendamento }), 'Pelo WhatsApp.')),
    el('div', { class: 'acoes' }, ok));
    limpar(corpo, form);
  }

  async function modulos() {
    const c = await api.get('/configuracoes');
    const ok = el('button', { class: 'btn primario' }, icone('check'), 'Salvar');
    const liga = (nome, titulo, texto, ic) => el('label', { class: 'modulo-opcao' },
      el('span', { class: 'bolha' }, icone(ic)), el('span', { class: 'espaco' }, el('b', {}, titulo), el('span', { class: 'mudo pequeno' }, texto)),
      el('input', { type: 'checkbox', name: nome, class: 'interruptor', checked: c[nome] === '1' }));
    const form = el('form', { class: 'grade g2', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => {
        const d = Object.fromEntries(new FormData(form));
        for (const k of ['modulo_fidelidade', 'fidelidade_avisar', 'modulo_assinatura']) d[k] = form.elements[k].checked;
        await api.put('/configuracoes', d);
        toast('Módulos salvos.');
        setTimeout(() => location.reload(), 600);
      });
    } },
    el('div', { class: 'cartao vidro form' },
      liga('modulo_fidelidade', 'Programa de fidelidade', 'O cliente acumula pontos a cada atendimento pago e troca por descontos ou serviços grátis.', 'estrela'),
      el('div', { class: 'duas' },
        campo('Pontos por R$ 1,00 pago', el('input', { name: 'fidelidade_pontos_por_real', type: 'number', min: 0, max: 100, value: c.fidelidade_pontos_por_real })),
        el('label', { class: 'check', style: { alignSelf: 'end', paddingBottom: '10px' } }, el('input', { type: 'checkbox', name: 'fidelidade_avisar', checked: c.fidelidade_avisar === '1' }), 'Avisar no WhatsApp quando ganhar pontos')),
      el('p', { class: 'mudo pequeno', style: { margin: 0 } }, 'As recompensas são cadastradas em Cadastros › Fidelidade. O resgate é feito na baixa do atendimento e o cliente consulta o saldo pelo robô do WhatsApp.')),
    el('div', { class: 'cartao vidro form' },
      liga('modulo_assinatura', 'Planos de assinatura', 'Clube mensal: serviços inclusos por mês (ou ilimitados) e desconto no resto, com controle das mensalidades.', 'diamante'),
      el('div', { class: 'duas' },
        campo('Tolerância de atraso (dias)', el('input', { name: 'assinatura_tolerancia_dias', type: 'number', min: 0, max: 60, value: c.assinatura_tolerancia_dias }), 'Depois disso, os benefícios ficam suspensos até pagar.'),
        campo('Comissão em serviço coberto pelo plano', selecao('assinatura_comissao', [['tabela', 'Sobre o preço de tabela'], ['nenhuma', 'Sem comissão']], c.assinatura_comissao))),
      el('p', { class: 'mudo pequeno', style: { margin: 0 } }, 'Os planos e os assinantes ficam em Cadastros › Planos de assinatura. O pagamento da mensalidade entra no caixa.')),
    el('div', { class: 'acoes', style: { gridColumn: '1 / -1' } }, ok));
    limpar(corpo, form);
  }

  async function usuarios() {
    const [lista, profs] = await Promise.all([api.get('/usuarios'), api.get('/profissionais')]);
    limpar(corpo, el('div', { class: 'cartao vidro' },
      el('div', { class: 'titulo' }, el('h3', {}, 'Usuários do sistema'), el('button', { class: 'btn primario pequeno', onclick: async () => { if (await editar(null, profs)) usuarios(); } }, icone('mais'), 'Novo usuário')),
      el('div', { class: 'aviso-caixa info', style: { marginBottom: '12px' } }, icone('alerta'), el('span', {}, 'Recepção: agenda, clientes, caixa e WhatsApp. Profissional: só a própria agenda e as próprias comissões. Administrador: tudo.')),
      el('div', { class: 'tabela-rolagem' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Nome', 'E-mail', 'Perfil', 'Último acesso', ''].map((t) => el('th', {}, t)))),
        el('tbody', {}, lista.map((u) => el('tr', { style: { opacity: u.ativo ? 1 : 0.5 } }, el('td', {}, el('b', {}, u.nome)), el('td', {}, u.email),
          el('td', {}, el('span', { class: 'etiqueta roxo' }, PERFIS[u.perfil]), u.profissional_nome ? el('span', { class: 'mudo pequeno' }, ` ${u.profissional_nome}`) : null),
          el('td', { class: 'num' }, dataHora(u.ultimo_acesso)),
          el('td', { class: 'direita' }, el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editar(u, profs)) usuarios(); } }, icone('editar'))))))))));
  }

  function editar(u, profs) {
    return modal(u ? 'Editar usuário' : 'Novo usuário', (fechar) => {
      const perfil = selecao('perfil', Object.entries(PERFIS), u?.perfil ?? 'recepcao');
      const prof = campo('Profissional', selecao('profissional_id', profs.map((p) => [p.id, p.nome]), u?.profissional_id));
      const atualizar = () => { prof.hidden = perfil.value !== 'profissional'; };
      perfil.addEventListener('change', atualizar);
      atualizar();
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const corpo = { ...f, ativo: form.ativo.checked, profissional_id: f.perfil === 'profissional' ? Number(f.profissional_id) : null };
          if (!corpo.senha) delete corpo.senha;
          if (u) await api.put(`/usuarios/${u.id}`, corpo); else await api.post('/usuarios', corpo);
          toast('Usuário salvo.');
          fechar(true);
        });
      } },
      el('div', { class: 'duas' }, campo('Nome', el('input', { name: 'nome', required: true, value: u?.nome ?? '' })), campo('E-mail', el('input', { name: 'email', type: 'email', required: true, value: u?.email ?? '' }))),
      el('div', { class: 'duas' }, campo('Perfil', perfil), prof),
      campo(u ? 'Nova senha (opcional)' : 'Senha', el('input', { name: 'senha', type: 'password', minlength: 8, required: !u, autocomplete: 'new-password' }), 'Pelo menos 8 caracteres.'),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: u ? Boolean(u.ativo) : true }), 'Ativo'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }
  await carregar();
  return null;
}
