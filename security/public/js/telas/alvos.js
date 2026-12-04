import { api } from '../api.js';
import { h, limpar, toast, modal, confirmar, haQuanto, icones } from '../ui.js';
import { pode, irPara } from '../app.js';

const TIPOS = { site: 'Site', api: 'API', painel_isp: 'Painel ISP', outro: 'Outro' };

export async function telaAlvos(root) {
  const [lista, clientes] = await Promise.all([api.get('alvos'), api.get('clientes')]);
  limpar(root);
  const ativos = clientes.filter((c) => c.ativo);

  root.append(
    h('div', { class: 'cabecalho' }, [
      h('div', {}, [h('h1', { text: 'Alvos' }), h('div', { class: 'sub', text: 'Endereços que você pode escanear — depois de provar que são do cliente.' })]),
      h('div', { class: 'acoes' }, [
        pode('alvos.editar') ? h('button', { class: 'btn', html: `${icones.mais}<span>Novo alvo</span>`, onclick: () => formulario() }) : null,
      ]),
    ]),
  );

  if (!lista.length) {
    root.append(h('div', { class: 'cartao' }, [h('div', { class: 'vazio' }, [
      h('div', { html: icones.alvos }), h('p', { text: 'Nenhum alvo cadastrado.' }),
      pode('alvos.editar') ? h('button', { class: 'btn', text: 'Cadastrar alvo', onclick: () => formulario() }) : null,
    ])]));
    return;
  }

  const linha = (a) => {
    const verif = a.verificacao_vigente
      ? h('span', { class: 'selo ok' }, [h('span', { html: icones.ok, style: 'width:14px;height:14px;display:inline-flex' }), 'Verificado'])
      : h('span', { class: 'selo aviso', text: 'Não verificado' });
    return h('tr', {}, [
      h('td', {}, [h('div', { style: 'font-weight:600', text: a.nome || a.hostname }),
        h('div', { style: 'font-size:12.5px; color:var(--suave)', text: `${a.cliente_nome} · ${a.url}` })]),
      h('td', {}, [h('span', { class: 'pilula', text: TIPOS[a.tipo] || a.tipo })]),
      h('td', {}, verif),
      h('td', { class: 'num' }, [
        a.criticos ? h('span', { class: 'selo sev-critica', text: `${a.criticos}C` }) : null,
        a.altos ? h('span', { class: 'selo sev-alta', text: `${a.altos}A`, style: 'margin-left:4px' }) : null,
        (!a.criticos && !a.altos) ? h('span', { class: 'org', text: String(a.abertos || 0) }) : null,
      ]),
      h('td', { style: 'color:var(--suave); font-size:13px', text: a.ultimo_scan_em ? haQuanto(a.ultimo_scan_em) : 'nunca' }),
      h('td', { style: 'text-align:right; white-space:nowrap' }, [
        h('button', { class: 'btn fantasma pequeno', text: 'Detalhes', onclick: () => detalhe(a.id) }),
        (pode('scans.executar') && a.verificacao_vigente)
          ? h('button', { class: 'btn pequeno', style: 'margin-left:6px', html: `${icones.raio}<span>Scan</span>`, onclick: () => novoScan(a) })
          : (pode('alvos.editar') && !a.verificacao_vigente)
            ? h('button', { class: 'btn ouro pequeno', style: 'margin-left:6px', text: 'Verificar', onclick: () => detalhe(a.id) })
            : null,
      ]),
    ]);
  };

  root.append(h('table', { class: 'tabela' }, [
    h('thead', {}, h('tr', {}, ['Alvo', 'Tipo', 'Verificação', 'Abertos', 'Último scan', ''].map((t, i) =>
      h('th', { class: i === 3 ? 'num' : '', style: i === 5 ? 'text-align:right' : '', text: t })))),
    h('tbody', {}, lista.map(linha)),
  ]));

  // ---- Novo alvo ----
  function formulario() {
    if (!ativos.length) return toast('Cadastre um cliente ativo primeiro.', 'erro');
    const cliente = h('select', {}, ativos.map((c) => h('option', { value: c.id, text: c.nome })));
    const url = h('input', { placeholder: 'https://site-do-cliente.com.br', required: true });
    const nome = h('input', { placeholder: 'Apelido (opcional)', maxlength: 120 });
    const tipo = h('select', {}, Object.entries(TIPOS).map(([v, t]) => h('option', { value: v, text: t })));
    const m = modal({
      titulo: 'Novo alvo',
      conteudo: [
        h('label', { class: 'campo' }, ['Cliente', cliente]),
        h('label', { class: 'campo' }, ['Endereço (URL) *', url]),
        h('div', { class: 'dupla' }, [h('label', { class: 'campo' }, ['Apelido', nome]), h('label', { class: 'campo' }, ['Tipo', tipo])]),
        h('div', { class: 'aviso-legal' }, [h('div', { html: icones.alerta }),
          h('div', { text: 'Depois de cadastrar, você precisa provar que o domínio é do cliente (registro DNS ou arquivo) antes de qualquer scan.' })]),
      ],
      rodape: [
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', {
          class: 'btn', text: 'Cadastrar',
          onclick: async (ev) => {
            if (!url.value.trim()) return toast('Informe o endereço.', 'erro');
            ev.target.disabled = true;
            try {
              const a = await api.post('alvos', { cliente_id: Number(cliente.value), url: url.value.trim(), nome: nome.value.trim() || undefined, tipo: tipo.value });
              m.fechar(); toast('Alvo criado. Agora verifique o domínio.', 'ok');
              await telaAlvos(root); detalhe(a.id);
            } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
          },
        }),
      ],
    });
  }

  // ---- Detalhe + verificação ----
  async function detalhe(id) {
    const a = await api.get(`alvos/${id}`);
    const ins = a.instrucoes;
    const vigente = a.verificacao_vigente;
    const estadoVerif = h('div', {});
    const desenharEstado = () => {
      limpar(estadoVerif);
      if (vigente || a.verificado_em) {
        estadoVerif.append(h('div', { class: 'aviso-legal', style: 'background:var(--ok-bg); border-color:#bfe3cd; color:#135c33' }, [
          h('div', { html: icones.ok }),
          h('div', { text: `Domínio verificado por ${a.verificado_metodo === 'dns' ? 'DNS' : 'arquivo'} em ${new Date(a.verificado_em).toLocaleDateString('pt-BR')}. Os scans estão liberados.` }),
        ]));
      } else {
        estadoVerif.append(h('div', { class: 'aviso-legal' }, [h('div', { html: icones.alerta }),
          h('div', {}, [h('b', { text: 'Ainda não verificado. ' }), 'Publique UM dos dois abaixo e clique em "Verificar agora". Sem isso, nenhum scan roda.',
            a.ultima_tentativa_erro ? h('div', { style: 'margin-top:6px; font-size:12.5px', text: `Última tentativa: ${a.ultima_tentativa_erro}` }) : null])]));
      }
    };
    desenharEstado();

    const bloco = (titulo, descr, linhas) => h('fieldset', {}, [h('legend', { text: titulo }), h('p', { style: 'margin:0 0 8px; font-size:13px; color:var(--suave)', text: descr }), ...linhas]);
    const campoCopia = (rotulo, valor) => h('div', { style: 'margin-bottom:8px' }, [
      h('div', { style: 'font-size:12px; color:var(--suave)', text: rotulo }),
      h('div', { style: 'display:flex; gap:6px; align-items:center' }, [
        h('code', { style: 'flex:1; background:#f3f0ea; padding:6px 9px; border-radius:6px; word-break:break-all; font-size:12.5px', text: valor }),
        h('button', { class: 'btn fantasma pequeno', text: 'Copiar', onclick: () => { navigator.clipboard.writeText(valor); toast('Copiado.'); } }),
      ]),
    ]);

    const botaoVerif = h('button', { class: 'btn ouro', html: `${icones.ok}<span>Verificar agora</span>` });
    botaoVerif.addEventListener('click', async () => {
      botaoVerif.disabled = true; botaoVerif.querySelector('span').textContent = 'Verificando…';
      try {
        const r = await api.post(`alvos/${id}/verificar`, {});
        if (r.ok) { toast('Domínio verificado! Scans liberados.', 'ok'); m.fechar(); telaAlvos(root); }
        else { toast(`Ainda não encontrado: ${r.detalhe}`, 'erro'); botaoVerif.disabled = false; botaoVerif.querySelector('span').textContent = 'Verificar agora'; }
      } catch (e) { toast(e.message, 'erro'); botaoVerif.disabled = false; botaoVerif.querySelector('span').textContent = 'Verificar agora'; }
    });

    const m = modal({
      titulo: a.nome || a.hostname, largo: true,
      conteudo: [
        estadoVerif,
        h('div', { class: 'linha-info', style: 'margin:14px 0' }, [
          h('div', {}, [h('span', { text: 'Endereço' }), h('b', { text: a.url })]),
          h('div', {}, [h('span', { text: 'Tipo' }), h('b', { text: TIPOS[a.tipo] || a.tipo })]),
        ]),
        !vigente ? bloco('Opção 1 — Registro DNS (recomendado)', ins.dns.ajuda, [
          campoCopia('Nome / Host', ins.dns.nome), campoCopia('Tipo', ins.dns.tipo), campoCopia('Valor', ins.dns.valor),
        ]) : null,
        !vigente ? bloco('Opção 2 — Arquivo no site', ins.arquivo.ajuda, [
          campoCopia('Publique em', ins.arquivo.url), campoCopia('Com o conteúdo', ins.arquivo.conteudo),
        ]) : null,
      ],
      rodape: [
        (pode('scans.executar') && vigente) ? h('button', { class: 'btn', style: 'margin-right:auto', html: `${icones.raio}<span>Escanear agora</span>`, onclick: () => { m.fechar(); novoScan(a); } }) : null,
        h('button', { class: 'btn fantasma', text: 'Fechar', onclick: () => m.fechar() }),
        !vigente && pode('alvos.editar') ? botaoVerif : null,
      ],
    });
  }

  // ---- Novo scan ----
  function novoScan(a) {
    const nivel = h('select', {}, [h('option', { value: 'passivo', text: 'Passivo — só leitura, seguro em produção' }), h('option', { value: 'ativo', text: 'Ativo — login/injeção (exige contrato)' })]);
    const m = modal({
      titulo: `Escanear ${a.nome || a.hostname}`,
      conteudo: [
        h('p', { style: 'color:var(--suave); font-size:13.5px', text: 'O scan só roda se houver uma autorização vigente que cubra este alvo e o nível escolhido.' }),
        h('label', { class: 'campo' }, ['Nível do teste', nivel]),
        h('div', { class: 'aviso-legal' }, [h('div', { html: icones.alerta }),
          h('div', { text: 'O teste ativo tenta login e injeções e só é permitido com contrato assinado e dentro da janela autorizada.' })]),
      ],
      rodape: [
        h('button', { class: 'btn fantasma', text: 'Cancelar', onclick: () => m.fechar() }),
        h('button', {
          class: 'btn', html: `${icones.raio}<span>Iniciar scan</span>`,
          onclick: async (ev) => {
            ev.target.disabled = true;
            try {
              const s = await api.post('scans', { alvo_id: a.id, nivel: nivel.value });
              m.fechar();
              toast(s.aguardando_janela ? `Scan agendado: roda sozinho na janela ${s.janela_inicio}–${s.janela_fim}.` : 'Scan na fila.', 'ok');
              irPara(`scans/${s.id}`);
            } catch (e) { toast(e.message, 'erro'); ev.target.disabled = false; }
          },
        }),
      ],
    });
  }
}
