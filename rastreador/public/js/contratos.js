/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/
/**
 * Contratos: qual motorista está com qual veículo, a data da retirada e o prazo (3 meses, 6 meses, 1 ano...).
 * O alto da tela mostra quantos estão vigentes, quantos vencem em breve e quantos venceram e precisam ser renovados.
 */
import { api, qs } from './api.js';
import { el, limpar, dinheiro, inteiro, data, placa, toast, formModal, confirmar, campo, area, escolha, marcar, etiqueta, hojeLocal, reaisCampo, centavos } from './ui.js';
import { cartao, indicador, tabela, td, botaoIcone, acoesTopo } from './comum.js';
import { arquivosDoFormulario, abrirAnexo } from './anexos.js';

const base = (ctx) => `/empresas/${ctx.empresaId}`;
const pode = (ctx) => !ctx.somenteLeitura;
const CICLOS = { semanal: 'Semanal', quinzenal: 'Quinzenal', mensal: 'Mensal' };
const TOM = { aguardando_aceite: 'aviso', agendado: 'info', vigente: 'ok', vencendo: 'aviso', vencido: 'erro', encerrado: '' };
const quando = (c) => (c.renovar_auto && ['vigente', 'vencendo'].includes(c.situacao) && !c.renovado ? `renova sozinho em ${data(c.fim)}` : c.renovado && c.situacao !== 'encerrado' ? `já renovado; este termina em ${data(c.fim)}` : c.situacao === 'encerrado' ? (c.motivo_fim === 'renovado' ? 'renovado' : `devolvido em ${data(c.encerrado_em)}`)
  : c.situacao === 'aguardando_aceite' ? 'entra em vigor quando o motorista aceitar no app'
  : c.situacao === 'agendado' ? `começa em ${data(c.inicio)}`
    : c.dias < 0 ? `venceu há ${-c.dias} dia(s)` : c.dias === 0 ? 'vence hoje' : `vence em ${c.dias} dia(s)`);
/** Fim do contrato a partir da retirada e do prazo em meses (o servidor refaz a conta ao salvar). */
function fimPrevisto(inicio, meses) {
  if (!inicio || !meses) return '';
  const [a, m, d] = inicio.split('-').map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + Number(meses), 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  return `${alvo.getUTCFullYear()}-${String(alvo.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`;
}

/** Os três campos do prazo: a duração (ou "outra data"), e a data de término calculada ou digitada. */
function camposPrazo(cat, { inicio, prazo, fim }) {
  const selPrazo = escolha('Prazo do contrato', 'prazo_meses', { ...cat.prazos, '': 'Outro (informar a data de término)' }, prazo ?? '');
  const cFim = campo('Término', { name: 'fim', type: 'date', value: fim ?? '', required: true });
  const ajustar = (f) => {
    const meses = selPrazo.querySelector('select').value;
    const entrada = cFim.querySelector('input');
    entrada.readOnly = Boolean(meses);
    const ini = typeof inicio === 'string' ? inicio : f?.querySelector('[name=inicio]')?.value;
    if (meses) entrada.value = fimPrevisto(ini, meses);
  };
  return { selPrazo, cFim, ajustar };
}

async function formContrato(ctx, cat, c, aoSalvar) {
  const [veiculos, motoristas] = await Promise.all([api.get(`${base(ctx)}/veiculos`), api.get(`${base(ctx)}/motoristas`)]);
  if (!veiculos.length || !motoristas.length) return toast('Cadastre o veículo e o motorista antes de fazer o contrato.', true);
  const arquivos = arquivosDoFormulario(ctx, c?.anexo_id ? { contrato: c.anexo_id } : {});
  const { selPrazo, cFim, ajustar } = camposPrazo(cat, { prazo: c ? c.prazo_meses ?? '' : 6, fim: c?.fim });
  const r = await formModal(c ? `Editar contrato nº ${c.numero_texto} · ${placa(c.placa)}` : 'Novo contrato', (f) => {
    const cInicio = campo('Data da retirada do veículo', { name: 'inicio', type: 'date', required: true, value: c?.inicio ?? hojeLocal() });
    cInicio.querySelector('input').addEventListener('change', () => ajustar(f));
    selPrazo.querySelector('select').addEventListener('change', () => ajustar(f));
    queueMicrotask(() => ajustar(f));
    const opV = Object.fromEntries(veiculos.filter((x) => x.ativo || x.id === c?.veiculo_id).map((x) => [x.id, `${placa(x.placa)}${x.descricao ? ` · ${x.descricao}` : ''}`]));
    const opM = Object.fromEntries(motoristas.filter((m) => m.ativo || m.id === c?.motorista_id).map((m) => [m.id, m.nome]));
    return [
      el('div', { class: 'duas' }, escolha('Veículo', 'veiculo_id', opV, c?.veiculo_id ?? Object.keys(opV)[0]), escolha('Motorista', 'motorista_id', opM, c?.motorista_id ?? Object.keys(opM)[0])),
      el('div', { class: 'tres' }, cInicio, selPrazo, cFim),
      el('div', { class: 'duas' }, campo('Nº do contrato', { value: c ? c.numero_texto : 'gerado ao salvar', disabled: true }),
        campo('Km na retirada (opcional)', { name: 'km_retirada', type: 'number', min: 0, value: c?.km_retirada ?? '' })),
      el('fieldset', { class: 'grupo-arquivos' }, el('legend', {}, 'Aluguel'),
        el('div', { class: 'tres' }, campo('Valor do aluguel (R$)', { name: 'valor', inputmode: 'decimal', value: reaisCampo(c?.valor_centavos), placeholder: '0,00' }),
          escolha('Ciclo do aluguel', 'periodicidade', CICLOS, c?.periodicidade ?? 'semanal'),
          campo('Primeiro vencimento', { name: 'cobranca_inicio', type: 'date', value: c?.cobranca_inicio ?? '' })),
        el('p', { class: 'pequeno mudo', style: 'margin:0' }, ctx.modulos?.gestao_frota
          ? 'A cada ciclo o sistema lança sozinho a fatura do aluguel no Financeiro, em Contas a receber, e ela aparece para o motorista no aplicativo. A fatura nasce no dia do vencimento, uma por ciclo. Sem primeiro vencimento, o ciclo semanal sai todo domingo (a partir do primeiro domingo depois da retirada) e os outros contam do dia da retirada. A baixa é feita no Financeiro quando o motorista pagar.'
          : 'O valor fica registrado no contrato.'),
        c && c.valor_centavos && !c.cobranca_inicio && ctx.modulos?.gestao_frota ? el('p', { class: 'pequeno', style: 'margin:6px 0 0' }, 'Este contrato ainda não gera faturas: informe o primeiro vencimento para começar a cobrança automática.') : null),
      marcar('Renovar automaticamente: ao chegar ao término, o sistema cria sozinho um novo contrato com o mesmo prazo', { name: 'renovar_auto', checked: Boolean(c?.renovar_auto) }),
      el('p', { class: 'pequeno mudo', style: 'margin:0' }, c?.aceite_em
        ? `O motorista aceitou este contrato no app em ${data(c.aceite_em.slice(0, 10))}. Se mudar veículo, datas, aluguel, ciclo, caução ou renovação, ele precisa aceitar de novo.`
        : 'O motorista vê as condições no app (botão Contrato) e aceita por lá; o aceite aparece aqui na lista.'),
      el('fieldset', { class: 'grupo-arquivos' }, el('legend', {}, 'Caução'),
        el('div', { class: 'duas' }, campo('Valor do caução (R$, opcional)', { name: 'caucao', inputmode: 'decimal', value: reaisCampo(c?.caucao_herdado ? null : c?.caucao_centavos), placeholder: '0,00' }),
          campo('Data do caução', { name: 'caucao_data', type: 'date', value: c?.caucao_data ?? '' })),
        el('p', { class: 'pequeno mudo', style: 'margin:0' }, c?.caucao_herdado ? `Este contrato é uma renovação: o caução de ${dinheiro(c.caucao_centavos)} do contrato anterior continua valendo. Preencha só se houver um caução a mais.` : c?.caucao_financeiro === 'pago' ? 'Este caução já foi recebido no Financeiro: mudar o valor aqui não altera o que foi recebido.'
          : ctx.modulos?.gestao_frota ? 'O caução entra sozinho no Financeiro, em Contas a receber. Lá você dá a baixa quando o dinheiro entrar.' : 'O valor fica registrado no contrato e no cadastro do motorista.')),
      area('Observação (opcional)', { name: 'observacao', maxlength: 500, rows: 2 }, c?.observacao ?? ''),
      el('fieldset', { class: 'grupo-arquivos' }, el('legend', {}, 'Contrato assinado'), arquivos.campo('contrato', 'Arquivo do contrato', { dica: 'PDF ou foto; fica guardado em Documentos' })),
    ];
  }, async ({ valor, caucao, ...d }) => {
    const v = centavos(valor); const cau = centavos(caucao);
    if ([v, cau].some((x) => x !== undefined && !Number.isFinite(x))) throw new Error('Valor inválido.');
    const corpo = { ...d, valor_centavos: v ?? null, caucao_centavos: cau ?? null };
    const salvo = c ? await api.put(`${base(ctx)}/contratos/${c.id}`, corpo) : await api.post(`${base(ctx)}/contratos`, corpo);
    try { await arquivos.enviar('contratos', c?.id ?? salvo.id); } catch (err) { toast(`Contrato salvo, mas o arquivo não foi guardado: ${err.message}`, true); }
    return salvo ?? true;
  }, { largo: true });
  if (r) { toast('Contrato salvo.'); aoSalvar?.(); }
}

async function formRenovar(ctx, cat, c, aoSalvar) {
  const inicio = (() => { const d = new Date(`${c.fim}T12:00:00`); d.setDate(d.getDate() + 1); return d.toLocaleDateString('en-CA'); })();
  const { selPrazo, cFim, ajustar } = camposPrazo(cat, { inicio, prazo: c.prazo_meses ?? '', fim: '' });
  selPrazo.querySelector('select').addEventListener('change', () => ajustar());
  queueMicrotask(() => ajustar());
  const r = await formModal(`Renovar contrato nº ${c.numero_texto} · ${placa(c.placa)}`, () => [
    el('p', { class: 'mudo', style: 'margin:0' }, `${c.motorista} continua com o veículo. O contrato atual termina em ${data(c.fim)} e o novo, com número novo, começa em ${data(inicio)}.`),
    el('div', { class: 'duas' }, selPrazo, cFim),
    el('div', { class: 'duas' }, campo('Valor do aluguel (R$)', { name: 'valor', inputmode: 'decimal', value: reaisCampo(c.valor_centavos), placeholder: '0,00' }),
      escolha('Ciclo do aluguel', 'periodicidade', CICLOS, c.periodicidade ?? 'semanal')),
    marcar('Renovar automaticamente nos próximos vencimentos', { name: 'renovar_auto', checked: Boolean(c.renovar_auto) }),
  ], ({ valor, ...d }) => api.post(`${base(ctx)}/contratos/${c.id}/renovar`, { ...d, valor_centavos: centavos(valor) ?? null }), { rotulo: 'Renovar' });
  if (r) { toast('Contrato renovado.'); aoSalvar?.(); }
}

async function formDevolver(ctx, c, aoSalvar) {
  const cau = (await api.get(`${base(ctx)}/contratos/${c.id}`)).caucao_guardado;
  const r = await formModal(`Devolução · ${placa(c.placa)}`, () => [
    el('p', { class: 'mudo', style: 'margin:0' }, `Encerra o contrato nº ${c.numero_texto}, de ${c.motorista}, e deixa o veículo livre para outro motorista.${c.renovado ? ' A renovação que ainda não começou é cancelada.' : ''}`),
    el('div', { class: 'duas' }, campo('Data da devolução', { name: 'data', type: 'date', required: true, value: hojeLocal(), min: c.inicio, max: hojeLocal() }),
      campo('Km na devolução (opcional)', { name: 'km_devolucao', type: 'number', min: 0 })),
    cau?.status === 'pago' ? el('fieldset', { class: 'grupo-arquivos' }, el('legend', {}, 'Caução'),
      campo(`Valor a devolver ao motorista (R$) · recebido ${dinheiro(cau.valor_centavos)}`, { name: 'devolver', inputmode: 'decimal', value: reaisCampo(cau.valor_centavos) }),
      el('p', { class: 'pequeno mudo', style: 'margin:0' }, 'A devolução entra sozinha no Financeiro, em Contas a pagar, e sai do saldo de caução quando for paga. Se parte ficar retida (multa, dano), informe um valor menor; com zero, nada é devolvido.')) : null,
    cau?.status === 'aberto' ? el('p', { class: 'pequeno mudo', style: 'margin:0' }, `O caução de ${dinheiro(cau.valor_centavos)} ainda não foi recebido: a conta a receber dele será cancelada.`) : null,
  ], async ({ devolver, ...d }) => {
    const v = devolver === undefined ? undefined : centavos(devolver) ?? 0;
    if (v !== undefined && (!Number.isFinite(v) || v < 0)) throw new Error('Valor inválido.');
    await api.post(`${base(ctx)}/contratos/${c.id}/encerrar`, { ...d, devolver_caucao_centavos: v });
    return true;
  }, { rotulo: 'Encerrar contrato' });
  if (r) { toast('Contrato encerrado. Veículo livre.'); aoSalvar?.(); }
}

/** Os cartões dos contratos (também usados no painel da Gestão de Frota). */
export function cartoesContratos(r) {
  return [
    indicador('Contratos vigentes', inteiro(r.vigentes), `${inteiro(r.veiculos_livres)} veículo(s) sem contrato`, r.vigentes ? 'ok' : '', 'relatorios'),
    indicador('Vencem em breve', inteiro(r.vencendo), `nos próximos ${r.aviso_dias} dias`, r.vencendo ? 'aviso' : 'ok', 'alertas'),
    indicador('Vencidos', inteiro(r.vencidos), r.vencidos ? 'precisam ser renovados ou encerrados' : 'nenhum a renovar', r.vencidos ? 'erro' : 'ok', 'multa'),
    r.aguardando_aceite ? indicador('Aguardando aceite', inteiro(r.aguardando_aceite), 'o motorista ainda não aceitou no app', 'aviso', 'motoristas') : null,
  ].filter(Boolean);
}

async function telaContratos(ctx) {
  const corpo = el('div', { class: 'coluna', style: 'gap:18px' });
  const filtros = { situacao: 'abertos', veiculo_id: '', motorista_id: '' };
  let cat = null;
  async function carregar() {
    const d = await api.get(`${base(ctx)}/contratos${qs({ situacao: filtros.situacao || undefined, veiculo_id: filtros.veiculo_id || undefined, motorista_id: filtros.motorista_id || undefined })}`);
    cat = d;
    const r = d.resumo;
    const todos = (await api.get(`${base(ctx)}/contratos`)).contratos;
    const unicos = (k, nome) => Object.fromEntries(todos.map((c) => [c[k], nome(c)]));
    const sel = (nome, opcoes, chave) => { const s = escolha(null, nome, opcoes, filtros[chave], { style: 'width:auto;max-width:100%' }); s.addEventListener('change', () => { filtros[chave] = s.value; carregar(); }); return s; };
    limpar(corpo,
      el('div', { class: 'grade' }, ...cartoesContratos(r),
        indicador('Agendados', inteiro(r.agendados), 'ainda não começaram', '', 'historico'),
        r.valor_mensal_centavos ? indicador('Aluguel dos contratos', dinheiro(r.valor_mensal_centavos), 'previsto por mês, nos contratos em andamento', '', 'carteira') : null),
      cartao(null,
        el('div', { class: 'linha', style: 'gap:8px;flex-wrap:wrap;margin-bottom:12px' },
          sel('situacao', { abertos: 'Em andamento e agendados', '': 'Todos', ...d.situacoes }, 'situacao'),
          sel('veiculo_id', { '': 'Todos os veículos', ...unicos('veiculo_id', (c) => placa(c.placa)) }, 'veiculo_id'),
          sel('motorista_id', { '': 'Todos os motoristas', ...unicos('motorista_id', (c) => c.motorista) }, 'motorista_id')),
        tabela(['Nº', 'Situação', 'Veículo', 'Motorista', 'Retirada', 'Prazo', 'Término', '>Aluguel', '>Caução', '^Ações'], d.contratos.map((c) => el('tr', { class: c.situacao === 'encerrado' ? 'inativo' : '' },
          td(el('strong', { class: 'num' }, c.numero_texto)),
          td([etiqueta(d.situacoes[c.situacao], TOM[c.situacao]), el('div', { class: 'pequeno mudo' }, quando(c))]),
          td([el('strong', {}, placa(c.placa)), c.veiculo ? el('div', { class: 'pequeno mudo' }, c.veiculo) : null]),
          td([c.motorista, c.situacao === 'encerrado' || c.renovado || c.situacao === 'aguardando_aceite' ? null : el('div', { class: 'pequeno' }, c.aceite_em
            ? etiqueta(`aceito no app em ${data(c.aceite_em.slice(0, 10))}`, 'ok')
            : etiqueta(c.vigor_em ? 'condições mudaram: novo aceite pendente' : 'sem aceite no app', 'aviso'))]),
          td([data(c.inicio), c.km_retirada !== null ? el('div', { class: 'pequeno mudo' }, `${inteiro(c.km_retirada)} km`) : null]),
          td([c.nome_prazo, c.situacao !== 'encerrado' && !c.renovado ? el('div', { class: 'pequeno' }, pode(ctx)
            ? el('button', { type: 'button', class: `btn pequeno${c.renovar_auto ? ' primario' : ''}`, title: c.renovar_auto ? 'Clique para desligar a renovação automática' : 'Clique para o contrato se renovar sozinho no término',
              onclick: async () => { await api.post(`${base(ctx)}/contratos/${c.id}/renovacao-automatica`, { ligar: !c.renovar_auto }); toast(`${c.renovar_auto ? 'Renovação automática desligada.' : 'Renovação automática ligada.'}${c.aceite_em ? ' O motorista precisa aceitar o contrato de novo no app.' : ''}`); carregar(); } },
            c.renovar_auto ? 'Renova sozinho: sim' : 'Renova sozinho: não')
            : etiqueta(c.renovar_auto ? 'renova sozinho' : 'não renova sozinho', c.renovar_auto ? 'ok' : '')) : null]), td([data(c.fim), c.km_devolucao !== null ? el('div', { class: 'pequeno mudo' }, `${inteiro(c.km_devolucao)} km`) : null]),
          td(c.valor_centavos ? [dinheiro(c.valor_centavos), el('div', { class: 'pequeno mudo' }, d.periodos[c.periodicidade])] : '—', 'dir num'),
          td(c.caucao_centavos ? [dinheiro(c.caucao_centavos), el('div', { class: 'pequeno' }, c.caucao_financeiro === 'pago' ? etiqueta('recebido', 'ok') : c.caucao_financeiro === 'aberto' ? etiqueta('a receber', 'aviso') : null)] : '—', 'dir num'),
          el('td', { class: 'acoes' },
            c.anexo_id ? botaoIcone('relatorios', 'Abrir o contrato assinado', () => abrirAnexo(ctx, c.anexo_id)) : null,
            pode(ctx) && c.situacao !== 'encerrado' ? [
              !c.renovado && ['vencendo', 'vencido', 'vigente'].includes(c.situacao) ? botaoIcone('historico', 'Renovar o contrato', () => formRenovar(ctx, cat, c, carregar)) : null,
              c.situacao !== 'agendado' ? botaoIcone('check', 'Devolução do veículo (encerrar)', () => formDevolver(ctx, c, carregar)) : null,
              !c.renovado ? botaoIcone('editar', 'Editar', () => formContrato(ctx, cat, c, carregar)) : null] : null,
            pode(ctx) ? botaoIcone('lixo', 'Excluir', async () => {
              if (!await confirmar('Excluir contrato', `Excluir o contrato nº ${c.numero_texto}, de ${c.motorista} com ${placa(c.placa)}? O histórico de quem estava com o veículo nesse período se perde. Para só encerrar, use a devolução.`, 'Excluir')) return;
              await api.del(`${base(ctx)}/contratos/${c.id}`); toast('Contrato excluído.'); carregar();
            }, 'perigo') : null))),
        todos.length ? 'Nenhum contrato com esse filtro.' : 'Nenhum contrato ainda. Clique em "Novo contrato" para registrar qual motorista retirou qual veículo.')));
  }
  limpar(ctx.conteudo, acoesTopo(el('p', { class: 'mudo', style: 'margin:0' }, 'Qual motorista está com cada veículo, desde quando e até quando. As multas são atribuídas ao motorista do contrato na data da infração.'),
    pode(ctx) ? el('button', { class: 'btn primario', onclick: () => formContrato(ctx, cat, null, carregar) }, 'Novo contrato') : null), corpo);
  await carregar();
}

export const TELAS_CONTRATOS = { contratos: telaContratos };
