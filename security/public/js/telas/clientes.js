import { api } from '../api.js';
import { h, limpar, toast, modal, haQuanto, icones } from '../ui.js';
import { pode } from '../app.js';

const SEGMENTOS = { provedor: 'Provedor de internet (ISP)', sistema_ia: 'Cria sistemas com IA', empresa: 'Empresa', outro: 'Outro' };

export async function telaClientes(root) {
  const lista = await api.get('clientes');
  limpar(root);
  root.append(
    h('div', { class: 'cabecalho' }, [
      h('div', {}, [h('h1', { text: 'Clientes' }), h('div', { class: 'sub', text: 'Empresas para quem você presta o serviço.' })]),
      h('div', { class: 'acoes' }, [
        pode('clientes.editar') ? h('button', { class: 'btn', html: `${icones.mais}<span>Novo cliente</span>`, onclick: () => formulario() }) : null,
      ]),
    ]),
  );

  if (!lista.length) {
    root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [
      h('div', { html: icones.clientes }), h('p', { text: 'Nenhum cliente cadastrado ainda.' }),
      pode('clientes.editar') ? h('button', { class: 'btn', text: 'Cadastrar o primeiro', onclick: () => formulario() }) : null,
    ])]));
    return;
  }

  const linha = (c) => h('tr', { class: pode('clientes.editar') ? 'clicavel' : '', onclick: pode('clientes.editar') ? () => formulario(c) : null }, [
    h('td', {}, [h('div', { style: 'font-weight:600', text: c.nome }),
      c.segmento ? h('div', { style: 'font-size:12.5px; color:var(--suave)', text: SEGMENTOS[c.segmento] || c.segmento }) : null]),
    h('td', { text: c.documento || '—' }),
    h('td', { class: 'num', text: String(c.alvos) }),
    h('td', { class: 'num' }, [c.graves ? h('span', { class: 'selo sev-alta', text: String(c.graves) }) : h('span', { class: 'org', text: '0' })]),
    h('td', { class: 'num', text: String(c.autorizacoes_vigentes) }),
    h('td', {}, [c.ativo ? h('span', { class: 'selo ok', text: 'Ativo' }) : h('span', { class: 'selo neutro', text: 'Inativo' })]),
  ]);

  root.append(h('table', { class: 'tabela' }, [
    h('thead', {}, h('tr', {}, [
      h('th', { text: 'Cliente' }), h('th', { text: 'Documento' }), h('th', { class: 'num', text: 'Alvos' }),
      h('th', { class: 'num', text: 'Graves' }), h('th', { class: 'num', text: 'Autoriz.' }), h('th', { text: 'Status' }),
    ])),
    h('tbody', {}, lista.map(linha)),
  ]));

  function formulario(c = null) {
    const campos = {};
    const inp = (nome, rotulo, attrs = {}) => {
      const el = h(attrs.textarea ? 'textarea' : 'input', { value: c?.[nome] ?? '', ...attrs });
      campos[nome] = el;
      return h('label', { class: 'campo' }, [rotulo, attrs.dica ? h('span', { class: 'dica', text: attrs.dica }) : null, el]);
    };
    const segmento = h('select', {}, Object.entries(SEGMENTOS).map(([v, t]) => h('option', { value: v, text: t, selected: (c?.segmento || 'outro') === v })));
    campos.segmento = segmento;
    const m = modal({
      titulo: c ? 'Editar cliente' : 'Novo cliente',
      conteudo: [
        inp('nome', 'Nome *', { required: true, maxlength: 160 }),
        h('div', { class: 'dupla' }, [inp('documento', 'CNPJ/CPF', { maxlength: 20 }), h('label', { class: 'campo' }, ['Segmento', segmento])]),
        h('div', { class: 'dupla' }, [inp('contato', 'Contato', { maxlength: 120 }), inp('telefone', 'Telefone', { maxlength: 40 })]),
        inp('email', 'E-mail', { type: 'email' }),
        inp('observacoes', 'Observações', { textarea: true, maxlength: 2000 }),
      ],
      rodape: [
        c && pode('clientes.editar') ? h('button', {
          class: 'btn fantasma', style: 'margin-right:auto', text: c.ativo ? 'Desativar' : 'Reativar',
          onclick: async () => { try { await api.patch(`clientes/${c.id}`, { versao: c.versao, ativo: !c.ativo }); m.fechar(); toast('Cliente atualizado.', 'ok'); telaClientes(root); } catch (e) { toast(e.message, 'erro'); } },
        }) : null,
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', {
          class: 'btn', text: 'Salvar',
          onclick: async (ev) => {
            const corpo = Object.fromEntries(Object.entries(campos).map(([k, el]) => [k, el.value.trim()]));
            if (!corpo.nome) return toast('Informe o nome.', 'erro');
            ev.target.disabled = true;
            try {
              if (c) await api.patch(`clientes/${c.id}`, { ...corpo, versao: c.versao });
              else await api.post('clientes', corpo);
              m.fechar(); toast('Cliente salvo.', 'ok'); telaClientes(root);
            } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
          },
        }),
      ],
    });
  }
}
