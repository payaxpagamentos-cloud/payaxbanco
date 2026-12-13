'use strict';

const config = require('../config');
const { lerConfig } = require('../db');
const { resumoDivida } = require('./financeiro');
const { moeda, dataBr, hoje, primeiroNome, formatarDocumento } = require('./util');

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const UNIDADES = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const extenso = (n) => (n < 20 ? UNIDADES[n] : n < 100 ? DEZENAS[Math.floor(n / 10)] + (n % 10 ? ` e ${UNIDADES[n % 10]}` : '') : String(n));

function dataExtenso(d = hoje()) {
  const [a, m, dia] = d.split('-').map(Number);
  return `${dia} de ${MESES[m - 1]} de ${a}`;
}

/** Link de autonegociação do cliente (página pública com PIX e acordo). */
function linkPortal(cliente) {
  return `${config.urlPublica || `http://localhost:${config.port}`}${config.basePath}/pagar/?t=${cliente.portal_token}`;
}

const VARIAVEIS = [
  ['nome', 'Nome completo'], ['primeiro_nome', 'Primeiro nome'], ['documento', 'CPF/CNPJ'], ['contrato', 'Contrato'],
  ['valor', 'Valor original em aberto'], ['valor_atualizado', 'Valor com multa e juros'], ['vencimento', 'Vencimento mais antigo'],
  ['dias_atraso', 'Dias de atraso'], ['qtd_titulos', 'Quantidade de faturas'], ['link', 'Link de pagamento/negociação'],
  ['pix', 'PIX copia e cola do total'], ['empresa', 'Nome da empresa'], ['empresa_telefone', 'Telefone da empresa'],
  ['prazo_negativacao', 'Prazo até a negativação'], ['data_hoje', 'Data de hoje'], ['cobrador', 'Nome do cobrador'],
  ['credor', 'Credor (assessoria/jurídico) ou a empresa'], ['tabela_titulos', 'Lista das faturas (documentos)'], ['endereco_completo', 'Endereço do cliente'], ['data_extenso', 'Data por extenso'],
  ['numero_notificacao', 'Número da notificação'],
];

/** Valores das variáveis para um cliente. */
function variaveis(db, cliente, extra = {}) {
  const cfg = lerConfig(db, cliente.empresa_id);
  const credor = cliente.credor_id ? db.prepare('SELECT nome FROM credores WHERE id = ?').get(cliente.credor_id)?.nome : null;
  const r = resumoDivida(db, cliente.id, cfg);
  const cobrador = cliente.cobrador_id ? db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(cliente.cobrador_id)?.nome : '';
  const base = r.qtd_vencidos ? r.titulos.filter((t) => t.atraso > 0) : r.titulos;
  const prazoNot = Number(extra.prazo_notificacao ?? 10);
  const cidadeEmp = (cfg.empresa_endereco.split('-').at(-1) || cfg.pix_cidade || '').trim();
  return {
    nome: cliente.nome,
    primeiro_nome: primeiroNome(cliente.nome),
    documento: formatarDocumento(cliente.documento),
    contrato: cliente.contrato || '-',
    valor: moeda(base.reduce((s, t) => s + t.valor_centavos, 0)),
    valor_atualizado: moeda(base.reduce((s, t) => s + t.total, 0)),
    vencimento: dataBr(base[0]?.vencimento),
    dias_atraso: String(r.maior_atraso),
    qtd_titulos: String(base.length),
    link: linkPortal(cliente),
    pix: '',
    empresa: cfg.empresa_nome,
    credor: credor || cfg.empresa_nome,
    empresa_documento: cfg.empresa_documento ? formatarDocumento(cfg.empresa_documento) : '-',
    empresa_endereco: cfg.empresa_endereco || '-',
    empresa_telefone: cfg.empresa_telefone || '',
    cidade_empresa: cidadeEmp || 'Brasil',
    prazo_negativacao: String(cfg.negativacao_prazo_dias),
    prazo_notificacao: String(prazoNot),
    prazo_notificacao_extenso: extenso(prazoNot),
    data_hoje: dataBr(hoje()),
    data_extenso: dataExtenso(),
    cobrador: cobrador || cfg.empresa_nome,
    endereco_completo: [cliente.endereco && `${cliente.endereco}${cliente.numero ? `, ${cliente.numero}` : ''}`, cliente.bairro, cliente.cidade && `${cliente.cidade}${cliente.uf ? `/${cliente.uf}` : ''}`, cliente.cep && `CEP ${cliente.cep}`].filter(Boolean).join(' - ') || 'endereço não informado',
    tabela_titulos: base.map((t) => `  • ${t.descricao || `Fatura #${t.id}`} - venc. ${dataBr(t.vencimento)} - ${moeda(t.valor_centavos)} (atualizado ${moeda(t.total)})`).join('\n') || '  (sem faturas vencidas)',
    numero_notificacao: '',
    ...extra,
  };
}

const renderizar = (texto, vars) => String(texto ?? '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

module.exports = { variaveis, renderizar, linkPortal, VARIAVEIS, dataExtenso };
