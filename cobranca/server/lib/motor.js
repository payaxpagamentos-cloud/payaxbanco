'use strict';

/**
 * Motor da cobrança, rodado a cada poucos minutos para cada empresa ativa:
 * promessas e acordos vencidos, régua de cobrança, birôs (inclusão/baixa), devolução de carteira das parceiras e score.
 */
const { lerConfig, modulosDe, transacao } = require('../db');
const { agora, hoje, somarDias, diasEntre } = require('./util');
const { ocorrencia } = require('./registro');
const { quebrarAcordo } = require('./financeiro');
const { enfileirar } = require('./canais');
const { variaveis, renderizar } = require('./textos');
const neg = require('./negativacao');
const { emitir } = require('./notificacoes');
const ixc = require('./ixc');

/** Score de recuperação (0 a 1000): quanto maior, mais provável que pague. */
function calcularScore(db, clienteId) {
  const h = hoje();
  const r = db.prepare(`SELECT
      COALESCE(MAX(CASE WHEN status = 'aberto' AND vencimento < ? THEN julianday(?) - julianday(vencimento) END), 0) atraso,
      SUM(CASE WHEN status = 'aberto' AND vencimento < ? THEN 1 ELSE 0 END) vencidos,
      SUM(CASE WHEN status = 'pago' AND pago_em <= vencimento THEN 1 ELSE 0 END) em_dia,
      SUM(CASE WHEN status = 'pago' AND pago_em > vencimento THEN 1 ELSE 0 END) atrasados
    FROM titulos WHERE cliente_id = ?`).get(h, h, h, clienteId);
  const p = db.prepare("SELECT SUM(status = 'cumprida') ok, SUM(status = 'quebrada') ruim FROM promessas WHERE cliente_id = ?").get(clienteId);
  const a = db.prepare("SELECT SUM(status = 'quebrado') q, SUM(status = 'quitado') ok FROM acordos WHERE cliente_id = ?").get(clienteId);
  const resp = db.prepare("SELECT COUNT(*) n FROM mensagens WHERE cliente_id = ? AND direcao = 'entrada' AND criado_em >= ?").get(clienteId, somarDias(h, -30)).n;
  let s = 820;
  s -= Math.min(420, Math.round(r.atraso * 2.2));
  s -= Math.min(150, (r.vencidos ?? 0) * 20);
  s += Math.min(120, (r.em_dia ?? 0) * 8) - Math.min(80, (r.atrasados ?? 0) * 4);
  s += (p.ok ?? 0) * 40 - (p.ruim ?? 0) * 60 + (a.ok ?? 0) * 60 - (a.q ?? 0) * 110;
  s += resp ? 40 : 0;
  return Math.max(0, Math.min(1000, s));
}

const ACOES_SO_DIVIDA = ['negativar', 'oferta', 'bloqueio_ixc', 'parceiro', 'juridico', 'notificacao'];
const MODULO_DA_ACAO = { whatsapp: 'whatsapp', email: 'email_sms', sms: 'email_sms', notificacao: 'notificacoes', negativar: 'negativacao', oferta: 'ofertas', bloqueio_ixc: 'ixc' };

function escolherParceiro(db, empresaId, atraso) {
  const lista = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM parceiro_envios e WHERE e.parceiro_id = p.id AND e.status = 'ativo') ativos
    FROM parceiros p WHERE p.empresa_id = ? AND p.ativo = 1 AND p.atraso_min_dias <= ? AND (p.atraso_max_dias IS NULL OR p.atraso_max_dias >= ?)`).all(empresaId, atraso, atraso);
  if (!lista.length) return null;
  // Distribuição proporcional ao peso: vai para quem está mais abaixo da sua fatia.
  return lista.sort((a, b) => a.ativos / a.peso - b.ativos / b.peso)[0];
}

function enviarParaParceiro(db, cliente, parceiro, valor) {
  return transacao(db, () => {
    db.prepare("UPDATE parceiro_envios SET status = 'devolvido', encerrado_em = ? WHERE cliente_id = ? AND status = 'ativo'").run(agora(), cliente.id);
    db.prepare('INSERT INTO parceiro_envios (empresa_id, parceiro_id, cliente_id, valor_centavos, enviado_em, devolver_em) VALUES (?, ?, ?, ?, ?, ?)')
      .run(cliente.empresa_id, parceiro.id, cliente.id, valor, agora(), somarDias(hoje(), parceiro.prazo_dias));
    db.prepare('UPDATE clientes SET parceiro_id = ?, atualizado_em = ? WHERE id = ?').run(parceiro.id, agora(), cliente.id);
    ocorrencia(db, cliente.id, 'parceiro', `Carteira enviada para a assessoria ${parceiro.nome} por ${parceiro.prazo_dias} dias.`);
  });
}

async function executarEtapa(db, emp, cfg, etapa, cliente, titulos) {
  const valor = titulos.reduce((s, t) => s + t.valor_centavos, 0);
  const modelo = etapa.modelo_id ? db.prepare('SELECT * FROM modelos WHERE id = ?').get(etapa.modelo_id) : null;
  switch (etapa.acao) {
    case 'whatsapp': case 'email': case 'sms': {
      if (!modelo) return 'Etapa sem modelo.';
      const vars = variaveis(db, cliente);
      const destino = etapa.acao === 'email' ? cliente.email : (cliente.whatsapp || cliente.telefone);
      const oficial = etapa.acao === 'whatsapp' && cfg.whatsapp.provedor === 'oficial' && modelo.wa_template;
      const r = enfileirar(db, {
        empresaId: emp.id, clienteId: cliente.id, canal: etapa.acao, destino, assunto: renderizar(modelo.assunto, vars), conteudo: renderizar(modelo.conteudo, vars),
        modeloId: modelo.id, waTemplate: oficial ? modelo.wa_template : null, waParametros: oficial ? JSON.parse(modelo.wa_parametros).map((k) => vars[k] ?? '') : null, etapaId: etapa.id,
      });
      if (r.erro) throw new Error(r.erro);
      return 'Mensagem na fila.';
    }
    case 'tarefa':
      db.prepare("INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, 'regua', ?)")
        .run(emp.id, cliente.id, cliente.cobrador_id, `${etapa.nome}: ${cliente.nome}`, hoje(), agora());
      return 'Tarefa criada.';
    case 'notificacao':
      if (!modelo) return 'Etapa sem modelo.';
      return `Notificação ${emitir(db, cliente, modelo.id).numero} emitida.`;
    case 'negativar': {
      const r = neg.solicitar(db, cliente, etapa.bureau || 'spc', { tituloIds: titulos.map((t) => t.id) });
      return `${r.titulos} título(s) aguardando o prazo até ${r.incluir_em}.`;
    }
    case 'oferta':
      return `Oferta ${(await neg.publicarOferta(db, cliente, etapa.bureau || 'serasa', {})).protocolo}.`;
    case 'bloqueio_ixc':
      return ixc.bloquear(db, cliente);
    case 'parceiro': {
      if (cliente.parceiro_id) return 'Já está com uma parceira.';
      const atraso = Math.max(...titulos.map((t) => diasEntre(t.vencimento, hoje())));
      const p = escolherParceiro(db, emp.id, atraso);
      if (!p) throw new Error('Nenhuma assessoria parceira atende essa faixa de atraso.');
      enviarParaParceiro(db, cliente, p, valor);
      return `Enviado para ${p.nome}.`;
    }
    case 'juridico': {
      if (db.prepare("SELECT 1 FROM processos WHERE cliente_id = ? AND fase <> 'encerrado'").get(cliente.id)) return 'Já existe processo.';
      const adv = db.prepare("SELECT id FROM usuarios WHERE empresa_id = ? AND perfil = 'advogado' AND ativo = 1 ORDER BY (SELECT COUNT(*) FROM processos p WHERE p.advogado_id = usuarios.id) LIMIT 1").get(emp.id);
      db.prepare(`INSERT INTO processos (empresa_id, cliente_id, credor_id, advogado_id, valor_causa_centavos, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(emp.id, cliente.id, cliente.credor_id, adv?.id ?? null, valor, agora(), agora());
      ocorrencia(db, cliente.id, 'juridico', 'Encaminhado para ajuizamento (pré-ajuizamento).');
      return 'Processo aberto.';
    }
    default: return 'Ação desconhecida.';
  }
}

async function rodarEmpresa(db, emp) {
  const cfg = lerConfig(db, emp.id);
  const modulos = modulosDe(emp);
  const h = hoje();
  const res = { etapas: 0, promessas: 0, acordos: 0 };

  // Promessas vencidas sem pagamento.
  for (const p of db.prepare("SELECT * FROM promessas WHERE empresa_id = ? AND status = 'pendente' AND data_prometida < ?").all(emp.id, h)) {
    db.prepare("UPDATE promessas SET status = 'quebrada' WHERE id = ?").run(p.id);
    ocorrencia(db, p.cliente_id, 'promessa', `Promessa de pagamento para ${p.data_prometida.split('-').reverse().join('/')} não cumprida.`, { resultado: 'quebrada' });
    res.promessas++;
  }
  // Acordos com parcela vencida além do limite.
  const limite = somarDias(h, -cfg.quebra_acordo_dias);
  for (const a of db.prepare(`SELECT DISTINCT a.id FROM acordos a JOIN titulos t ON t.acordo_id = a.id
    WHERE a.empresa_id = ? AND a.status = 'ativo' AND t.status = 'aberto' AND t.vencimento < ?`).all(emp.id, limite)) {
    if (quebrarAcordo(db, a.id, `parcela com mais de ${cfg.quebra_acordo_dias} dias de atraso`)) res.acordos++;
  }

  // Régua de cobrança.
  if (modulos.regua) {
    const etapas = db.prepare('SELECT * FROM regua_etapas WHERE empresa_id = ? AND ativo = 1 ORDER BY dias').all(emp.id)
      .filter((e) => !MODULO_DA_ACAO[e.acao] || modulos[MODULO_DA_ACAO[e.acao]])
      .filter((e) => (e.acao !== 'parceiro' || emp.modalidade === 'terceirizada') && (e.acao !== 'juridico' || emp.modalidade === 'juridico'));
    for (const etapa of etapas) {
      // Janela de 3 dias para recuperar execuções perdidas (servidor parado, fim de semana).
      const de = somarDias(h, -etapa.dias - 3);
      const ate = somarDias(h, -etapa.dias);
      const titulos = db.prepare(`SELECT t.* FROM titulos t JOIN clientes c ON c.id = t.cliente_id
        WHERE t.empresa_id = ? AND t.status = 'aberto' AND t.vencimento BETWEEN ? AND ? AND t.valor_centavos >= ?
          AND (c.pausado_ate IS NULL OR c.pausado_ate < ?)
          ${ACOES_SO_DIVIDA.includes(etapa.acao) ? 'AND t.acordo_id IS NULL' : ''}
          ${etapa.acao === 'parceiro' ? '' : 'AND c.parceiro_id IS NULL'}
          AND NOT EXISTS (SELECT 1 FROM regua_execucoes x WHERE x.etapa_id = ? AND x.titulo_id = t.id)
        ORDER BY t.cliente_id`).all(emp.id, de, ate, etapa.valor_minimo_centavos, h, etapa.id);
      const porCliente = new Map();
      for (const t of titulos) porCliente.set(t.cliente_id, [...(porCliente.get(t.cliente_id) ?? []), t]);
      for (const [clienteId, lista] of porCliente) {
        const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId);
        let status = 'executada';
        let detalhe;
        try {
          detalhe = await executarEtapa(db, emp, cfg, etapa, cliente, lista);
        } catch (err) {
          status = 'falha';
          detalhe = err.message;
        }
        const ins = db.prepare('INSERT OR IGNORE INTO regua_execucoes (empresa_id, etapa_id, titulo_id, cliente_id, status, detalhe, executado_em) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const t of lista) ins.run(emp.id, etapa.id, t.id, clienteId, status, String(detalhe ?? '').slice(0, 300), agora());
        if (status === 'executada' && !['whatsapp', 'email', 'sms'].includes(etapa.acao)) ocorrencia(db, clienteId, 'regua', `Régua - ${etapa.nome}: ${detalhe}`);
        res.etapas++;
      }
    }
  }

  // Birôs: inclusões no prazo e baixas.
  if (modulos.negativacao) res.bureaus = await neg.processar(db, emp.id);

  // Ofertas vencidas saem do ar.
  db.prepare("UPDATE ofertas SET status = 'retirada', atualizado_em = ? WHERE empresa_id = ? AND status = 'publicada' AND validade < ?").run(agora(), emp.id, h);

  // Terceirizada: carteira volta da parceira no fim do prazo.
  for (const e of db.prepare("SELECT e.*, p.nome FROM parceiro_envios e JOIN parceiros p ON p.id = e.parceiro_id WHERE e.empresa_id = ? AND e.status = 'ativo' AND e.devolver_em < ?").all(emp.id, h)) {
    db.prepare("UPDATE parceiro_envios SET status = 'devolvido', encerrado_em = ? WHERE id = ?").run(agora(), e.id);
    db.prepare('UPDATE clientes SET parceiro_id = NULL WHERE id = ? AND parceiro_id = ?').run(e.cliente_id, e.parceiro_id);
    ocorrencia(db, e.cliente_id, 'parceiro', `Carteira devolvida pela assessoria ${e.nome} (fim do prazo).`);
  }

  // Score dos clientes com débito.
  const up = db.prepare('UPDATE clientes SET score = ? WHERE id = ?');
  for (const c of db.prepare("SELECT DISTINCT cliente_id id FROM titulos WHERE empresa_id = ? AND status = 'aberto'").all(emp.id)) up.run(calcularScore(db, c.id), c.id);
  return res;
}

let rodando = false;
async function rodar(db, empresaId = null) {
  if (rodando) return null;
  rodando = true;
  try {
    const lista = db.prepare(`SELECT * FROM empresas WHERE status = 'ativa' ${empresaId ? 'AND id = ?' : ''}`).all(...(empresaId ? [empresaId] : []));
    const out = {};
    for (const emp of lista) {
      try { out[emp.id] = await rodarEmpresa(db, emp); } catch (err) { console.error(`[Motor] Empresa ${emp.id}:`, err); out[emp.id] = { erro: err.message }; }
    }
    return out;
  } finally {
    rodando = false;
  }
}

module.exports = { rodar, calcularScore, enviarParaParceiro, escolherParceiro };
