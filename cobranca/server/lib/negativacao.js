'use strict';

const { lerConfig } = require('../db');
const { ErroNegocio } = require('./erros');
const { agora, hoje, somarDias, moeda, dataBr } = require('./util');
const { ocorrencia } = require('./registro');
const { resumoDivida } = require('./financeiro');
const { criar, NOMES } = require('./bureaus');
const { enfileirar } = require('./canais');
const { variaveis, renderizar } = require('./textos');

/**
 * Pede a negativação dos títulos vencidos do cliente num birô. Antes, envia a notificação prévia
 * (WhatsApp e e-mail) e só inclui depois do prazo configurado (CDC, art. 43, § 2º).
 */
function solicitar(db, cliente, bureau, { usuarioId = null, tituloIds = null } = {}) {
  if (!NOMES[bureau]) throw new ErroNegocio('Birô inválido.', 422);
  const cfg = lerConfig(db, cliente.empresa_id);
  const titulos = db.prepare("SELECT * FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ? ORDER BY vencimento").all(cliente.id, hoje())
    .filter((t) => (!tituloIds || tituloIds.includes(t.id)) && t.valor_centavos >= cfg.negativacao_valor_minimo_centavos);
  if (!titulos.length) throw new ErroNegocio(`Nenhum título vencido acima do mínimo (${moeda(cfg.negativacao_valor_minimo_centavos)}) para negativar.`, 422);
  const incluirEm = somarDias(hoje(), cfg.negativacao_prazo_dias);
  let n = 0;
  for (const t of titulos) {
    if (db.prepare("SELECT 1 FROM negativacoes WHERE titulo_id = ? AND bureau = ? AND status IN ('aguardando_prazo','incluida','baixa_pendente')").get(t.id, bureau)) continue;
    db.prepare(`INSERT INTO negativacoes (empresa_id, cliente_id, titulo_id, bureau, status, valor_centavos, notificado_em, incluir_em, usuario_id, criado_em)
      VALUES (?, ?, ?, ?, 'aguardando_prazo', ?, ?, ?, ?, ?)`).run(cliente.empresa_id, cliente.id, t.id, bureau, t.valor_centavos, agora(), incluirEm, usuarioId, agora());
    n++;
  }
  if (!n) throw new ErroNegocio(`Os títulos já estão em negativação no ${NOMES[bureau]}.`, 409);
  const vars = variaveis(db, cliente);
  const aviso = renderizar(`{{primeiro_nome}}, comunicamos que o débito de {{valor_atualizado}} com {{credor}} será registrado no ${NOMES[bureau]} em ${dataBr(incluirEm)}, conforme o art. 43, § 2º, do CDC. Para evitar o registro, regularize ou negocie: {{link}}`, vars);
  const modulos = require('../db').modulosDe(db.prepare('SELECT modulos FROM empresas WHERE id = ?').get(cliente.empresa_id));
  if (cliente.whatsapp || cliente.telefone) enfileirar(db, { empresaId: cliente.empresa_id, clienteId: cliente.id, canal: 'whatsapp', destino: cliente.whatsapp || cliente.telefone, conteudo: aviso, waTemplate: modulos.whatsapp ? 'aviso_negativacao' : null, waParametros: [vars.primeiro_nome, vars.valor_atualizado, vars.credor, String(cfg.negativacao_prazo_dias), vars.link] });
  if (cliente.email) enfileirar(db, { empresaId: cliente.empresa_id, clienteId: cliente.id, canal: 'email', destino: cliente.email, assunto: `Aviso de registro no ${NOMES[bureau]}`, conteudo: aviso });
  ocorrencia(db, cliente.id, 'negativacao', `Notificação prévia enviada: ${n} título(s) serão incluídos no ${NOMES[bureau]} em ${dataBr(incluirEm)}.`, { usuarioId });
  return { titulos: n, incluir_em: incluirEm };
}

/** Publica a dívida do cliente como oferta de negociação no birô (Serasa Recupera / Limpa Nome, SPC, Boa Vista). */
async function publicarOferta(db, cliente, bureau, { descontoBp, parcelasMax, validadeDias, usuarioId = null } = {}) {
  if (!NOMES[bureau]) throw new ErroNegocio('Birô inválido.', 422);
  const cfg = lerConfig(db, cliente.empresa_id);
  const r = resumoDivida(db, cliente.id, cfg);
  const titulos = r.titulos.filter((t) => t.atraso > 0 && !t.acordo_id);
  if (!titulos.length) throw new ErroNegocio('Cliente sem títulos vencidos para ofertar.', 422);
  if (db.prepare("SELECT 1 FROM ofertas WHERE cliente_id = ? AND bureau = ? AND status IN ('publicada','acordo')").get(cliente.id, bureau)) throw new ErroNegocio(`Já existe oferta ativa no ${NOMES[bureau]}.`, 409);
  const original = titulos.reduce((s, t) => s + t.total, 0);
  const desc = Math.max(0, Math.min(9000, descontoBp ?? cfg.oferta_desconto_bp));
  const oferta = {
    valor_original_centavos: original,
    valor_oferta_centavos: original - Math.round((original * desc) / 10000),
    desconto_bp: desc,
    parcelas_max: Math.max(1, Math.min(48, parcelasMax ?? cfg.oferta_parcelas_max)),
    validade: somarDias(hoje(), validadeDias ?? cfg.oferta_validade_dias),
  };
  let protocolo = null;
  let status = 'publicada';
  let erro = null;
  try {
    protocolo = (await criar(bureau, cfg).publicarOferta(cliente, oferta)).protocolo;
  } catch (err) { status = 'falha'; erro = err.message; }
  const id = Number(db.prepare(`INSERT INTO ofertas (empresa_id, cliente_id, bureau, status, valor_original_centavos, valor_oferta_centavos, desconto_bp, parcelas_max, validade, titulos, protocolo, erro, usuario_id, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(cliente.empresa_id, cliente.id, bureau, status, oferta.valor_original_centavos, oferta.valor_oferta_centavos, oferta.desconto_bp,
    oferta.parcelas_max, oferta.validade, JSON.stringify(titulos.map((t) => t.id)), protocolo, erro, usuarioId, agora(), agora()).lastInsertRowid);
  ocorrencia(db, cliente.id, 'oferta', status === 'falha' ? `Falha ao publicar oferta no ${cfg[bureau].programa}: ${erro}` : `Oferta publicada no ${cfg[bureau].programa}: ${moeda(oferta.valor_oferta_centavos)} (${desc / 100}% de desconto, até ${oferta.parcelas_max}x).`, { usuarioId });
  if (status === 'falha') throw new ErroNegocio(erro, 502);
  return { id, protocolo, ...oferta };
}

async function retirarOferta(db, oferta, usuarioId = null) {
  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(oferta.cliente_id);
  const cfg = lerConfig(db, cliente.empresa_id);
  await criar(oferta.bureau, cfg).retirarOferta(cliente, oferta.protocolo);
  db.prepare("UPDATE ofertas SET status = 'retirada', atualizado_em = ? WHERE id = ?").run(agora(), oferta.id);
  ocorrencia(db, cliente.id, 'oferta', `Oferta retirada do ${cfg[oferta.bureau].programa}.`, { usuarioId });
}

/** Inclusões com prazo vencido e baixas pendentes: envia aos birôs. */
async function processar(db, empresaId) {
  const cfg = lerConfig(db, empresaId);
  const r = { incluidas: 0, baixadas: 0, canceladas: 0, falhas: 0 };
  const lista = db.prepare(`SELECT n.*, t.status AS titulo_status FROM negativacoes n JOIN titulos t ON t.id = n.titulo_id
    WHERE n.empresa_id = ? AND ((n.status = 'aguardando_prazo' AND n.incluir_em <= ?) OR n.status IN ('baixa_pendente','falha'))`).all(empresaId, hoje());
  for (const n of lista) {
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(n.cliente_id);
    const titulo = db.prepare('SELECT * FROM titulos WHERE id = ?').get(n.titulo_id);
    const b = criar(n.bureau, cfg);
    try {
      if (n.status === 'aguardando_prazo' || (n.status === 'falha' && !n.incluida_em)) {
        if (n.titulo_status !== 'aberto') {
          db.prepare("UPDATE negativacoes SET status = 'cancelada', motivo_baixa = 'Regularizado antes da inclusão' WHERE id = ?").run(n.id);
          r.canceladas++;
          continue;
        }
        const { protocolo } = await b.incluir(cliente, titulo);
        db.prepare("UPDATE negativacoes SET status = 'incluida', protocolo = ?, incluida_em = ?, erro = NULL WHERE id = ?").run(protocolo, agora(), n.id);
        ocorrencia(db, cliente.id, 'negativacao', `Incluído no ${b.nome}: ${titulo.descricao || `título #${titulo.id}`} (${moeda(n.valor_centavos)}). Protocolo ${protocolo}.`);
        r.incluidas++;
      } else {
        await b.baixar(cliente, titulo, n.protocolo, n.motivo_baixa);
        db.prepare("UPDATE negativacoes SET status = 'baixada', baixada_em = ?, erro = NULL WHERE id = ?").run(agora(), n.id);
        ocorrencia(db, cliente.id, 'negativacao', `Baixa no ${b.nome} (${n.motivo_baixa || 'regularizado'}). Protocolo ${n.protocolo}.`);
        r.baixadas++;
      }
    } catch (err) {
      db.prepare("UPDATE negativacoes SET status = CASE WHEN incluida_em IS NULL THEN 'falha' ELSE 'baixa_pendente' END, erro = ? WHERE id = ?").run(String(err.message).slice(0, 400), n.id);
      r.falhas++;
    }
  }
  return r;
}

/** Baixa manual (pedido da equipe): incluída vira baixa pendente; aguardando prazo é cancelada. */
function pedirBaixa(db, n, motivo, usuarioId) {
  if (n.status === 'incluida') db.prepare("UPDATE negativacoes SET status = 'baixa_pendente', motivo_baixa = ? WHERE id = ?").run(motivo, n.id);
  else if (n.status === 'aguardando_prazo' || n.status === 'falha') db.prepare("UPDATE negativacoes SET status = 'cancelada', motivo_baixa = ? WHERE id = ?").run(motivo, n.id);
  else throw new ErroNegocio('Esta negativação não está ativa.', 409);
  ocorrencia(db, n.cliente_id, 'negativacao', `Baixa solicitada no ${NOMES[n.bureau]}: ${motivo}.`, { usuarioId });
}

module.exports = { solicitar, publicarOferta, retirarOferta, processar, pedirBaixa };
