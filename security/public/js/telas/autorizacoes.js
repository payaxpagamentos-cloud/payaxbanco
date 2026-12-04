import { api } from '../api.js';
import { h, limpar, toast, modal, confirmar, fmtDataCurta, icones } from '../ui.js';
import { pode } from '../app.js';

export async function telaAutorizacoes(root) {
  const [lista, clientes] = await Promise.all([api.get('autorizacoes'), api.get('clientes')]);
  limpar(root);

  root.append(
    h('div', { class: 'cabecalho' }, [
      h('div', {}, [h('h1', { text: 'Autorizações' }), h('div', { class: 'sub', text: 'O contrato que libera cada teste. Sem autorização vigente, o scan não roda.' })]),
      h('div', { class: 'acoes' }, [
        pode('autorizacoes.registrar') ? h('button', { class: 'btn', html: `${icones.mais}<span>Registrar autorização</span>`, onclick: () => formulario() }) : null,
      ]),
    ]),
  );

  if (!lista.length) {
    root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [
      h('div', { html: icones.autorizacoes }), h('p', { text: 'Nenhuma autorização registrada.' }),
      pode('autorizacoes.registrar') ? h('button', { class: 'btn', text: 'Registrar a primeira', onclick: () => formulario() }) : null,
    ])]));
    return;
  }

  const selo = (z) => z.revogada_em ? h('span', { class: 'selo perigo', text: 'Revogada' })
    : z.vigente ? h('span', { class: 'selo ok', text: 'Vigente' })
      : (z.inicio > new Date().toISOString() ? h('span', { class: 'selo neutro', text: 'Futura' }) : h('span', { class: 'selo neutro', text: 'Expirada' }));

  root.append(h('table', { class: 'tabela' }, [
    h('thead', {}, h('tr', {}, ['Cliente', 'Tipo', 'Nível', 'Alvos', 'Vigência', 'Status', ''].map((t) => h('th', { text: t })))),
    h('tbody', {}, lista.map((z) => h('tr', {}, [
      h('td', {}, [h('div', { style: 'font-weight:600', text: z.cliente_nome }),
        h('div', { style: 'font-size:12.5px; color:var(--suave)', text: `por ${z.signatario_nome}` })]),
      h('td', {}, [h('span', { class: 'pilula', text: z.tipo === 'contrato' ? 'Contrato' : 'Aceite eletrônico' })]),
      h('td', {}, [h('span', { class: `selo ${z.nivel === 'ativo' ? 'sev-alta' : 'baixa'}`, text: z.nivel === 'ativo' ? 'Ativo' : 'Passivo' })]),
      h('td', { class: 'num', text: String(z.alvos.length) }),
      h('td', { style: 'font-size:13px', text: `${fmtDataCurta(z.inicio)} – ${fmtDataCurta(z.fim)}` }),
      h('td', {}, selo(z)),
      h('td', { style: 'text-align:right; white-space:nowrap' }, [
        h('button', { class: 'btn fantasma pequeno', text: 'Ver', onclick: () => ver(z) }),
        (pode('autorizacoes.registrar') && !z.revogada_em)
          ? h('button', { class: 'btn fantasma pequeno', style: 'margin-left:6px', text: 'Revogar', onclick: () => revogar(z) }) : null,
      ]),
    ]))),
  ]));

  function ver(z) {
    const info = (r, v) => h('div', {}, [h('span', { text: r }), h('b', { text: v || '—' })]);
    modal({
      titulo: `Autorização #${z.id}`, largo: true,
      conteudo: [
        h('div', { class: 'linha-info', style: 'margin-bottom:14px' }, [
          info('Cliente', z.cliente_nome), info('Tipo', z.tipo === 'contrato' ? 'Contrato assinado' : 'Aceite eletrônico'),
          info('Nível', z.nivel === 'ativo' ? 'Ativo' : 'Passivo'), info('Intensidade', z.intensidade),
          info('Signatário', `${z.signatario_nome}${z.signatario_cargo ? ' · ' + z.signatario_cargo : ''}`),
          info('Assinado em', fmtDataCurta(z.assinado_em)),
          info('Vigência', `${fmtDataCurta(z.inicio)} a ${fmtDataCurta(z.fim)}`),
          z.janela_inicio ? info('Janela horária', `${z.janela_inicio}–${z.janela_fim}`) : null,
          z.documento_referencia ? info('Referência do documento', z.documento_referencia) : null,
          z.documento_sha256 ? info('SHA-256 do documento', z.documento_sha256) : null,
        ]),
        h('fieldset', {}, [h('legend', { text: 'Alvos cobertos' }),
          h('ul', { style: 'margin:0; padding-left:18px' }, z.alvos.map((a) => h('li', { text: a.url })))]),
        z.observacoes ? h('p', { style: 'color:var(--suave); font-size:13.5px', text: z.observacoes }) : null,
        z.revogada_em ? h('div', { class: 'aviso-legal', style: 'background:var(--critica-bg); border-color:#f0c4bd; color:#7a1a12' }, [h('div', { html: icones.alerta }),
          h('div', { text: `Revogada em ${fmtDataCurta(z.revogada_em)}. Motivo: ${z.motivo_revogacao || '—'}` })]) : null,
      ],
    });
  }

  async function revogar(z) {
    const motivo = h('input', { placeholder: 'Por que está revogando?' });
    const m = modal({
      titulo: 'Revogar autorização',
      conteudo: [h('p', { text: `Revogar a autorização #${z.id} de ${z.cliente_nome}? Scans ainda na fila com ela não vão rodar.` }),
        h('label', { class: 'campo' }, ['Motivo *', motivo])],
      rodape: [h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn perigo', text: 'Revogar', onclick: async (ev) => {
          if (!motivo.value.trim()) return toast('Informe o motivo.', 'erro');
          ev.target.disabled = true;
          try { await api.post(`autorizacoes/${z.id}/revogar`, { motivo: motivo.value.trim() }); m.fechar(); toast('Autorização revogada.', 'ok'); telaAutorizacoes(root); }
          catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } })],
    });
  }

  // ---- Registrar ----
  async function formulario() {
    const ativos = clientes.filter((c) => c.ativo);
    if (!ativos.length) return toast('Cadastre um cliente ativo primeiro.', 'erro');
    const cliente = h('select', {}, ativos.map((c) => h('option', { value: c.id, text: c.nome })));
    const caixaAlvos = h('div', { style: 'max-height:150px; overflow:auto; border:1px solid var(--linha); border-radius:8px; padding:8px' });
    const tipo = h('select', {}, [h('option', { value: 'contrato', text: 'Contrato assinado' }), h('option', { value: 'aceite_eletronico', text: 'Aceite eletrônico' })]);
    const nivel = h('select', {}, [h('option', { value: 'passivo', text: 'Passivo (leitura)' }), h('option', { value: 'ativo', text: 'Ativo (login/injeção)' })]);
    const campos = {};
    const f = (nome, attrs = {}) => (campos[nome] = h('input', attrs));
    const hoje = new Date().toISOString().slice(0, 10);
    const daqui90 = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);

    async function carregarAlvos() {
      limpar(caixaAlvos);
      caixaAlvos.append(h('div', { style: 'color:var(--suave); font-size:13px', text: 'Carregando…' }));
      const alvos = await api.get(`alvos?cliente_id=${cliente.value}`);
      limpar(caixaAlvos);
      if (!alvos.length) return caixaAlvos.append(h('div', { style: 'color:var(--suave); font-size:13px', text: 'Este cliente não tem alvos cadastrados.' }));
      alvos.forEach((a) => caixaAlvos.append(h('label', { class: 'check', style: 'margin:3px 0' }, [
        h('input', { type: 'checkbox', value: a.id }), `${a.url}`, a.verificacao_vigente ? h('span', { class: 'selo ok', style: 'transform:scale(.85)', text: 'verif.' }) : h('span', { class: 'selo aviso', style: 'transform:scale(.85)', text: 'não verif.' })])));
    }
    cliente.addEventListener('change', carregarAlvos);

    const avisoAtivo = h('div', { class: 'aviso-legal oculto' }, [h('div', { html: icones.alerta }), h('div', { text: 'Teste ativo exige tipo "Contrato assinado" e referência/SHA-256 do documento.' })]);
    nivel.addEventListener('change', () => { if (nivel.value === 'ativo') { tipo.value = 'contrato'; avisoAtivo.classList.remove('oculto'); } else avisoAtivo.classList.add('oculto'); });

    const m = modal({
      titulo: 'Registrar autorização', largo: true,
      conteudo: [
        h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Cliente', cliente]),
          h('label', { class: 'campo' }, ['Tipo', tipo])]),
        h('label', { class: 'campo' }, ['Alvos cobertos *', h('span', { class: 'dica', text: 'Marque os endereços que o cliente autorizou.' }), caixaAlvos]),
        h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Nível', nivel]),
          h('label', { class: 'campo' }, ['Intensidade', h('select', { name: 'intensidade' }, ['baixa', 'media', 'alta'].map((x) => h('option', { value: x, text: x })))])]),
        avisoAtivo,
        h('fieldset', {}, [h('legend', { text: 'Quem autorizou' }),
          h('label', { class: 'campo' }, ['Nome de quem assinou *', f('signatario_nome', { maxlength: 160 })]),
          h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Cargo', f('signatario_cargo', { maxlength: 80 })]),
            h('label', { class: 'campo' }, ['E-mail', f('signatario_email', { type: 'email' })])]),
          h('label', { class: 'campo' }, ['Documento (CPF/CNPJ)', f('signatario_documento', { maxlength: 20 })]),
        ]),
        h('fieldset', {}, [h('legend', { text: 'Vigência' }),
          h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Assinado em *', f('assinado_em', { type: 'date', value: hoje })]),
            h('label', { class: 'campo' }, ['', h('span', {})])]),
          h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Início *', f('inicio', { type: 'date', value: hoje })]),
            h('label', { class: 'campo' }, ['Fim *', f('fim', { type: 'date', value: daqui90 })])]),
          h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Janela — início', f('janela_inicio', { type: 'time' })]),
            h('label', { class: 'campo' }, ['Janela — fim', f('janela_fim', { type: 'time' })])]),
          h('p', { style: 'margin:0; font-size:12.5px; color:var(--suave)', text: 'Janela horária (fuso do cliente) em que o teste ATIVO pode rodar — ex.: 02:00–05:00 para só mexer de madrugada. Um scan pedido fora dela fica agendado e dispara sozinho quando a janela abre. Deixe em branco para liberar a qualquer hora.' }),
        ]),
        h('fieldset', {}, [h('legend', { text: 'Documento' }),
          h('label', { class: 'campo' }, ['Referência (onde está o contrato)', f('documento_referencia', { maxlength: 300, placeholder: 'Ex.: Contrato 2026-014, pasta Jurídico' })]),
          h('label', { class: 'campo' }, ['SHA-256 do arquivo (opcional)', f('documento_sha256', { maxlength: 64, placeholder: '64 caracteres hexadecimais' })]),
          h('label', { class: 'campo' }, ['Observações', campos.observacoes = h('textarea', { maxlength: 2000 })]),
        ]),
      ],
      rodape: [
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', { class: 'btn', text: 'Registrar', onclick: async (ev) => {
          const alvosMarcados = [...caixaAlvos.querySelectorAll('input:checked')].map((c) => Number(c.value));
          if (!alvosMarcados.length) return toast('Marque pelo menos um alvo.', 'erro');
          const corpo = {
            cliente_id: Number(cliente.value), tipo: tipo.value, nivel: nivel.value, alvos: alvosMarcados,
            intensidade: m.cortina.querySelector('[name=intensidade]').value,
            signatario_nome: campos.signatario_nome.value.trim(),
            signatario_cargo: campos.signatario_cargo.value.trim() || undefined,
            signatario_email: campos.signatario_email.value.trim() || undefined,
            signatario_documento: campos.signatario_documento.value.trim() || undefined,
            assinado_em: isoDe(campos.assinado_em.value), inicio: isoDe(campos.inicio.value), fim: isoDe(campos.fim.value, true),
            janela_inicio: campos.janela_inicio.value || undefined, janela_fim: campos.janela_fim.value || undefined,
            documento_referencia: campos.documento_referencia.value.trim() || undefined,
            documento_sha256: campos.documento_sha256.value.trim().toLowerCase() || undefined,
            observacoes: campos.observacoes.value.trim() || undefined,
          };
          if (!corpo.signatario_nome) return toast('Informe quem assinou.', 'erro');
          ev.target.disabled = true;
          try { await api.post('autorizacoes', corpo); m.fechar(); toast('Autorização registrada.', 'ok'); telaAutorizacoes(root); }
          catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
        } }),
      ],
    });
    carregarAlvos();
  }
}

function isoDe(data, fimDoDia) {
  if (!data) return undefined;
  return new Date(`${data}T${fimDoDia ? '23:59:59' : '00:00:00'}`).toISOString();
}
