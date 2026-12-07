/** Configuração da plataforma: WhatsApp, planos e serviços, usuários (master/administrador), histórico e atualização do sistema. */
import { api } from '../api.js';
import { cabecalho } from '../app.js';
import { el, limpar, icone, modal, campo, acao, toast, dataHora, vazio, dinheiro, reais, paraCentavos, selecao, confirmar } from '../ui.js';

const PAPEIS = { master: ['Master', 'Vê e altera tudo, inclusive Configuração.'], administrador: ['Administrador', 'Vê tudo, menos Configuração (planos, usuários, WhatsApp e atualização).'] };

export async function render(raiz) {
  let aba = 'plataforma';
  const abas = el('div', { class: 'abas' });
  const corpo = el('div');
  raiz.append(cabecalho('Configuração', 'WhatsApp, planos e valores, usuários do painel, histórico e atualização do sistema.'), abas, el('div', { style: { height: '14px' } }), corpo);
  const desenharAbas = () => limpar(abas, [['plataforma', 'WhatsApp e suporte'], ['planos', 'Planos e serviços'], ['usuarios', 'Usuários'], ['historico', 'Histórico'], ['atualizar', 'Atualizar o sistema']].map(([k, t]) =>
    el('button', { class: aba === k ? 'ativo' : '', onclick: () => { aba = k; desenharAbas(); carregar(); } }, t)));
  desenharAbas();

  async function carregar() {
    if (aba === 'usuarios') return usuarios();
    if (aba === 'planos') return planos();
    if (aba === 'atualizar') return atualizar();
    if (aba === 'historico') {
      const l = await api.get('/master/auditoria');
      return limpar(corpo, el('div', { class: 'cartao vidro' }, l.length ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, l.map((a) => el('tr', {},
        el('td', { class: 'num mudo pequeno' }, dataHora(a.criado_em)), el('td', {}, a.usuario_nome ?? '—'), el('td', {}, a.salao_nome ?? ''), el('td', {}, el('code', {}, a.acao)),
        el('td', { class: 'mudo pequeno' }, a.detalhes ?? '')))))) : vazio('Nada registrado ainda.')));
    }
    const c = await api.get('/master/configuracoes');
    const ok = el('button', { class: 'btn primario' }, icone('check'), 'Salvar');
    const form = el('form', { class: 'grade g2', onsubmit: (e) => {
      e.preventDefault();
      acao(ok, async () => { await api.put('/master/configuracoes', { ...Object.fromEntries(new FormData(form)), cobranca_suspender: form.elements.cobranca_suspender.checked }); toast('Configurações salvas.'); carregar(); });
    } },
    el('div', { class: 'cartao vidro form' },
      el('div', { class: 'linha' }, el('span', { class: 'wpp-logo', style: { width: '44px', height: '44px', borderRadius: '13px' } }, icone('whatsapp')),
        el('div', {}, el('h3', {}, 'Evolution API (todos os salões)'), el('div', { class: 'mudo pequeno' }, 'Cada salão ganha a própria instância (fm-<salão>) e só lê o QR Code.'))),
      campo('Endereço da Evolution API', el('input', { name: 'evolution_url', value: c.evolution_url, placeholder: 'https://evolution.seudominio.com.br' })),
      campo('API key global', el('input', { name: 'evolution_apikey', type: 'password', autocomplete: 'off', placeholder: c.evolution_apikey_definida ? '•••••••• (definida — vazio mantém)' : 'AUTHENTICATION_API_KEY' })),
      campo('Endereço público do sistema', el('input', { name: 'publico_url', value: c.publico_url, placeholder: location.origin }), 'A Evolution entrega as mensagens recebidas neste endereço (webhook).')),
    el('div', { class: 'cartao vidro form' },
      el('h3', {}, icone('dinheiro'), ' Cobrança dos salões'),
      el('div', { class: 'duas' },
        campo('Tolerância de atraso (dias)', el('input', { name: 'cobranca_tolerancia_dias', type: 'number', min: 0, max: 90, value: c.cobranca_tolerancia_dias })),
        campo('Avisar o salão antes (dias)', el('input', { name: 'cobranca_aviso_dias', type: 'number', min: 0, max: 30, value: c.cobranca_aviso_dias }))),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'cobranca_suspender', checked: c.cobranca_suspender === '1' }),
        el('span', {}, 'Suspender automaticamente quem passar da tolerância', el('div', { class: 'mudo pequeno', style: { fontWeight: 500 } }, 'Volta a funcionar sozinho quando o pagamento for registrado.'))),
      campo('Instruções de pagamento (mostradas ao salão)', el('textarea', { name: 'cobranca_instrucoes', maxlength: 500, style: { minHeight: '70px' }, placeholder: 'Ex.: PIX CNPJ 00.000.000/0001-00 — envie o comprovante para financeiro@ficoumarcado.com.br' }, c.cobranca_instrucoes ?? ''))),
    el('div', { class: 'cartao vidro form' },
      el('h3', {}, icone('balcao'), ' Plataforma'),
      campo('Nome da plataforma', el('input', { name: 'plataforma_nome', value: c.plataforma_nome, maxlength: 60 })),
      campo('Contato do suporte', el('input', { name: 'suporte_contato', value: c.suporte_contato, maxlength: 120, placeholder: 'WhatsApp (11) 4000-0000 · suporte@ficoumarcado.com.br' }),
        'Aparece em "Precisa de ajuda?" e "Esqueci minha senha" no login.'),
      el('div', { class: 'acoes', style: { marginTop: 'auto' } }, ok)));
    limpar(corpo, form);
  }

  async function usuarios() {
    const l = await api.get('/master/usuarios');
    limpar(corpo, el('div', { class: 'cartao vidro' },
      el('div', { class: 'titulo' }, el('h3', {}, 'Usuários do painel'), el('button', { class: 'btn primario pequeno', onclick: async () => { if (await editar()) usuarios(); } }, icone('mais'), 'Novo usuário')),
      el('table', {}, el('tbody', {}, l.map((u) => el('tr', { style: { opacity: u.ativo ? 1 : 0.5 } }, el('td', {}, el('b', {}, u.nome)), el('td', {}, u.email),
        el('td', {}, el('span', { class: `etiqueta ${u.papel === 'master' ? 'ok' : ''}` }, PAPEIS[u.papel]?.[0] ?? u.papel)),
        el('td', { class: 'mudo pequeno' }, dataHora(u.ultimo_acesso)),
        el('td', { class: 'direita' }, el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editar(u)) usuarios(); } }, icone('editar')))))))));
  }

  function editar(u = null) {
    return modal(u ? 'Editar usuário' : 'Novo usuário', (fechar) => {
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          if (u) await api.put(`/master/usuarios/${u.id}`, { ...f, ativo: form.ativo.checked }); else await api.post('/master/usuarios', f);
          toast('Usuário salvo.');
          fechar(true);
        });
      } },
      campo('Nome', el('input', { name: 'nome', required: true, value: u?.nome ?? '' })),
      u ? null : campo('E-mail', el('input', { name: 'email', type: 'email', required: true })),
      campo('Perfil', selecao('papel', Object.entries(PAPEIS).map(([k, [t, d]]) => [k, `${t} — ${d}`]), u?.papel ?? 'administrador')),
      campo(u ? 'Nova senha (opcional)' : 'Senha', el('input', { name: 'senha', type: 'password', minlength: 10, required: !u, autocomplete: 'new-password' }), 'Pelo menos 10 caracteres.'),
      u ? el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: Boolean(u.ativo) }), 'Ativo') : null,
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }
  async function planos() {
    const l = await api.get('/master/planos');
    const bloco = (tipo, titulo, ajuda) => el('div', { class: 'cartao vidro' },
      el('div', { class: 'titulo' }, el('div', {}, el('h3', {}, titulo), el('div', { class: 'mudo pequeno' }, ajuda)),
        el('button', { class: 'btn primario pequeno', onclick: async () => { if (await editarPlano({ tipo })) planos(); } }, icone('mais'), tipo === 'plano' ? 'Novo plano' : 'Novo serviço')),
      l.some((p) => p.tipo === tipo) ? el('div', { class: 'tabela-rolagem' }, el('table', {}, el('tbody', {}, l.filter((p) => p.tipo === tipo).map((p) => el('tr', { style: { opacity: p.ativo ? 1 : 0.5 } },
        el('td', {}, el('b', {}, p.nome), el('span', { class: 'num', style: { marginLeft: '8px', color: 'var(--menta-escuro, inherit)' } }, el('b', {}, dinheiro(p.valor_centavos)), '/mês'),
          p.descricao ? el('div', { class: 'mudo pequeno' }, p.descricao) : null,
          el('div', { class: 'mudo pequeno' }, p.ativo ? `${p.saloes} ${p.saloes === 1 ? 'salão usa' : 'salões usam'}` : 'Desativado')),
        el('td', { class: 'direita' }, el('button', { class: 'btn-icone', 'aria-label': 'Editar', onclick: async () => { if (await editarPlano(p)) planos(); } }, icone('editar')))))))) : vazio('Nada cadastrado ainda.'));
    limpar(corpo, el('div', { class: 'pilha' },
      bloco('plano', 'Planos (mensalidade do sistema)', 'Escolhido no cadastro do salão.'),
      bloco('adicional', 'Serviços adicionais', 'Somados à mensalidade do salão que contratar (site, redes sociais…).'),
      el('p', { class: 'mudo pequeno' }, 'Mudar um valor aqui vale para os próximos cadastros; a mensalidade de quem já é cliente só muda se você editar o salão.')));
  }

  function editarPlano(p) {
    return modal(p.id ? 'Editar' : p.tipo === 'plano' ? 'Novo plano' : 'Novo serviço adicional', (fechar) => {
      const ok = el('button', { class: 'btn primario' }, 'Salvar');
      const form = el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        acao(ok, async () => {
          const f = Object.fromEntries(new FormData(form));
          const dados = { ...f, valor_centavos: paraCentavos(f.valor) || 0, ativo: form.ativo.checked, ordem: Number(f.ordem) || 0 };
          if (p.id) await api.put(`/master/planos/${p.id}`, dados); else await api.post('/master/planos', dados);
          toast('Salvo.');
          fechar(true);
        });
      } },
      el('div', { class: 'duas' },
        campo('Tipo', selecao('tipo', [['plano', 'Plano'], ['adicional', 'Serviço adicional']], p.tipo)),
        campo('Valor mensal (R$)', el('input', { name: 'valor', inputmode: 'decimal', required: true, value: p.valor_centavos != null ? reais(p.valor_centavos) : '' }))),
      campo('Nome', el('input', { name: 'nome', required: true, maxlength: 60, value: p.nome ?? '' })),
      campo('Descrição (opcional)', el('input', { name: 'descricao', maxlength: 200, value: p.descricao ?? '' })),
      campo('Ordem na lista', el('input', { name: 'ordem', type: 'number', min: 0, value: p.ordem ?? 0 })),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'ativo', checked: p.ativo === undefined ? true : Boolean(p.ativo) }), 'Disponível para novos cadastros'),
      el('div', { class: 'acoes' }, el('button', { type: 'button', class: 'btn', onclick: () => fechar() }, 'Cancelar'), ok));
      return form;
    });
  }

  async function atualizar() {
    const v = await api.get('/master/versao');
    const arquivo = el('input', { type: 'file', accept: '.zip,application/zip' });
    const ok = el('button', { class: 'btn primario', onclick: async () => {
      const f = arquivo.files[0];
      if (!f) return toast('Escolha o arquivo .zip do instalador.', true);
      if (!(await confirmar("Atualizar o sistema", `Enviar "${f.name}"? O painel fica fora do ar por alguns segundos.`, "Atualizar"))) return;
      acao(ok, async () => {
        const r = await api.enviar('/master/atualizar', f);
        toast(`Atualizado para a versão ${r.nova ?? 'nova'}. Recarregando…`);
        setTimeout(() => location.reload(), 6000);
      });
    } }, icone('check'), 'Enviar e atualizar');
    limpar(corpo, el('div', { class: 'grade g2' },
      el('div', { class: 'cartao vidro form' },
        el('h3', {}, 'Atualizar o sistema'),
        el('div', { class: 'mudo pequeno' }, 'Funciona pelo celular: baixe o .zip que recebeu e envie aqui. O sistema guarda as 3 últimas versões para voltar se precisar.'),
        campo('Arquivo do instalador (.zip)', arquivo),
        el('div', { class: 'acoes' }, ok)),
      el('div', { class: 'cartao vidro form' },
        el('h3', {}, 'Versão instalada'),
        el('div', { class: 'num', style: { fontSize: '22px', fontWeight: 700 } }, v.versao ?? 'desenvolvimento'),
        v.gerado_em ? el('div', { class: 'mudo pequeno' }, `Gerada em ${dataHora(v.gerado_em)}`) : null,
        el('div', { class: 'mudo pequeno' }, v.reinicio_automatico ? 'Reinicia sozinho depois de atualizar.' : 'Atenção: reinicie o serviço depois de atualizar (rodando fora do systemd).'),
        el('div', { class: 'mudo pequeno' }, v.site ? 'O site também é atualizado.' : 'Só o sistema é atualizado (site não configurado aqui).'))));
  }

  await carregar();
  return null;
}
