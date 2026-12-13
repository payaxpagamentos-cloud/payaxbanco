'use strict';

/**
 * Integração com o IXC Provedor (API REST /webservice/v1, token "id:hash" de um usuário técnico em Basic).
 * Sincroniza clientes e faturas em aberto (fn_areceber), dá baixa no que foi recebido no IXC,
 * pede bloqueio e desbloqueio de confiança do contrato. Os nomes de recursos e campos são os do IXC atual
 * e estão concentrados aqui para conferir na instância de cada provedor.
 */
const { transacao, lerConfig, novoToken } = require('../db');
const { agora, hoje, digitos, somarDias } = require('./util');
const { registrarPagamento } = require('./financeiro');
const { ocorrencia } = require('./registro');

const RECURSOS = { cliente: 'cliente', contrato: 'cliente_contrato', receber: 'fn_areceber', desbloqueio: 'desbloqueio_confianca' };
const ACESSO = { A: 'liberado', D: 'desativado', CM: 'bloqueio_manual', CA: 'bloqueio_automatico', FA: 'financeiro_em_atraso', AA: 'aguardando_assinatura' };

class ErroIxc extends Error {}

function criarIxc({ url, token }, timeoutMs = 20_000) {
  if (!url || !token) throw new ErroIxc('Configure o endereço e o token do IXC.');
  const base = `${String(url).replace(/\/+$/, '').replace(/\/webservice\/v1$/, '')}/webservice/v1`;
  const auth = `Basic ${Buffer.from(String(token)).toString('base64')}`;
  async function chamar(recurso, corpo, listar = false) {
    let resp;
    try {
      resp = await fetch(`${base}/${recurso}`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', ...(listar ? { ixcsoft: 'listar' } : {}) },
        body: JSON.stringify(corpo),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ErroIxc(err.name === 'TimeoutError' ? 'O IXC não respondeu a tempo.' : 'Sem conexão com o IXC.');
    }
    if (resp.status === 401 || resp.status === 403) throw new ErroIxc('O IXC recusou o token.');
    if (!resp.ok) throw new ErroIxc(`O IXC respondeu com erro ${resp.status}.`);
    let d;
    try { d = await resp.json(); } catch { throw new ErroIxc('O IXC respondeu algo que não é JSON (confira o endereço).'); }
    if (d?.type === 'error') throw new ErroIxc(String(d.message ?? 'O IXC recusou a operação.').replace(/<[^>]+>/g, '').trim());
    return d;
  }
  const listar = async (recurso, qtype, query, { oper = '=', page = 1, rp = 500, sortname } = {}) => {
    const d = await chamar(recurso, { qtype, query: String(query), oper, page: String(page), rp: String(rp), sortname: sortname ?? qtype, sortorder: 'asc' }, true);
    return { registros: Array.isArray(d?.registros) ? d.registros : [], total: Number(d?.total ?? 0) };
  };
  return {
    async testar() { const r = await listar(RECURSOS.cliente, 'cliente.id', '0', { oper: '>', rp: 1 }); return `Conectado. ${r.total} clientes no IXC.`; },
    async faturasAbertas(page) { return listar(RECURSOS.receber, 'fn_areceber.status', 'A', { page, sortname: 'fn_areceber.id' }); },
    async fatura(id) { return (await listar(RECURSOS.receber, 'fn_areceber.id', id, { rp: 1 })).registros[0] ?? null; },
    async cliente(id) { return (await listar(RECURSOS.cliente, 'cliente.id', id, { rp: 1 })).registros[0] ?? null; },
    async contratos(clienteId) { return (await listar(RECURSOS.contrato, 'cliente_contrato.id_cliente', clienteId, { rp: 50 })).registros; },
    async desbloqueio(contratoId) { const d = await chamar(RECURSOS.desbloqueio, { id: String(contratoId) }); return String(d?.mensagem ?? d?.message ?? 'Desbloqueado.').replace(/<[^>]+>/g, ''); },
    async bloqueio(recurso, contratoId) { const d = await chamar(recurso, { id: String(contratoId) }); return String(d?.mensagem ?? d?.message ?? 'Bloqueio solicitado.').replace(/<[^>]+>/g, ''); },
  };
}

/** Escolhe o cobrador para um cliente novo conforme a regra de distribuição da empresa. */
function escolherCobrador(db, empresaId, regra) {
  if (regra === 'manual') return null;
  const lista = db.prepare(`SELECT u.id, (SELECT COUNT(*) FROM clientes c WHERE c.cobrador_id = u.id) n FROM usuarios u
    WHERE u.empresa_id = ? AND u.perfil = 'cobrador' AND u.ativo = 1 AND u.recebe_carteira = 1 ORDER BY n, u.id`).all(empresaId);
  if (!lista.length) return null;
  if (regra === 'rodizio') {
    const ultimo = db.prepare('SELECT cobrador_id FROM clientes WHERE empresa_id = ? AND cobrador_id IS NOT NULL ORDER BY id DESC LIMIT 1').get(empresaId)?.cobrador_id;
    const ids = lista.map((x) => x.id).sort((a, b) => a - b);
    return ids.find((i) => i > (ultimo ?? 0)) ?? ids[0];
  }
  return lista[0].id;
}

function salvarCliente(db, empresaId, c, cfg, contrato) {
  const existe = db.prepare('SELECT id FROM clientes WHERE empresa_id = ? AND ixc_id = ?').get(empresaId, String(c.id));
  const dados = {
    nome: c.razao || c.nome || `Cliente IXC ${c.id}`, documento: digitos(c.cnpj_cpf) || `IXC${c.id}`, email: c.email || null,
    telefone: c.fone || c.telefone_comercial || null, whatsapp: c.whatsapp || c.telefone_celular || null,
    cep: c.cep || null, endereco: c.endereco || null, numero: c.numero || null, bairro: c.bairro || null, cidade: c.cidade_nome || c.cidade || null, uf: c.uf || null,
    contrato: contrato?.id ? String(contrato.id) : null, plano: contrato?.contrato ?? null, status_acesso: contrato ? (ACESSO[contrato.status_internet] ?? contrato.status_internet) : null,
  };
  if (existe) {
    db.prepare(`UPDATE clientes SET nome=?, documento=?, email=?, telefone=?, whatsapp=?, cep=?, endereco=?, numero=?, bairro=?, cidade=?, uf=?,
      contrato=COALESCE(?, contrato), plano=COALESCE(?, plano), status_acesso=COALESCE(?, status_acesso), atualizado_em=? WHERE id=?`)
      .run(dados.nome, dados.documento, dados.email, dados.telefone, dados.whatsapp, dados.cep, dados.endereco, dados.numero, dados.bairro, dados.cidade, dados.uf,
        dados.contrato, dados.plano, dados.status_acesso, agora(), existe.id);
    return existe.id;
  }
  const porDoc = db.prepare('SELECT id FROM clientes WHERE empresa_id = ? AND documento = ? AND credor_id IS NULL').get(empresaId, dados.documento);
  if (porDoc) {
    db.prepare('UPDATE clientes SET ixc_id = ?, atualizado_em = ? WHERE id = ?').run(String(c.id), agora(), porDoc.id);
    return porDoc.id;
  }
  return Number(db.prepare(`INSERT INTO clientes (empresa_id, ixc_id, nome, documento, email, telefone, whatsapp, cep, endereco, numero, bairro, cidade, uf, contrato, plano, status_acesso, cobrador_id, portal_token, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(empresaId, String(c.id), dados.nome, dados.documento, dados.email, dados.telefone, dados.whatsapp,
    dados.cep, dados.endereco, dados.numero, dados.bairro, dados.cidade, dados.uf, dados.contrato, dados.plano, dados.status_acesso,
    escolherCobrador(db, empresaId, cfg.distribuicao), novoToken(), agora(), agora()).lastInsertRowid);
}

const rodando = new Set();
/** Sincronização completa: faturas em aberto (com os clientes) e baixa das que saíram do aberto no IXC. */
async function sincronizar(db, empresaId) {
  if (rodando.has(empresaId)) throw new ErroIxc('Já existe uma sincronização em andamento.');
  rodando.add(empresaId);
  const cfg = lerConfig(db, empresaId);
  const sid = Number(db.prepare("INSERT INTO sincronizacoes (empresa_id, inicio, status) VALUES (?, ?, 'rodando')").run(empresaId, agora()).lastInsertRowid);
  const cont = { clientes: 0, titulos: 0, pagos: 0 };
  try {
    const ixc = criarIxc(cfg.ixc);
    const vistos = new Set();
    const clientesCache = new Map();
    const limite = somarDias(hoje(), 15); // faturas a vencer em até 15 dias entram para o lembrete
    for (let page = 1; page <= 200; page++) {
      const { registros } = await ixc.faturasAbertas(page);
      if (!registros.length) break;
      for (const f of registros) {
        const venc = String(f.data_vencimento ?? '').slice(0, 10);
        const valor = Math.round(Number(f.valor_aberto ?? f.valor ?? 0) * 100);
        if (!venc || venc > limite || valor <= 0) continue;
        vistos.add(String(f.id));
        let cid = clientesCache.get(String(f.id_cliente));
        if (!cid) {
          const c = await ixc.cliente(f.id_cliente);
          if (!c) continue;
          const contratos = await ixc.contratos(f.id_cliente).catch(() => []);
          const contrato = contratos.find((x) => String(x.id) === String(f.id_contrato)) ?? contratos[0];
          cid = transacao(db, () => salvarCliente(db, empresaId, c, cfg, contrato));
          clientesCache.set(String(f.id_cliente), cid);
          cont.clientes++;
        }
        const existe = db.prepare('SELECT id, status FROM titulos WHERE empresa_id = ? AND ixc_id = ?').get(empresaId, String(f.id));
        if (existe) {
          if (existe.status === 'aberto') db.prepare('UPDATE titulos SET valor_centavos = ?, vencimento = ?, linha_digitavel = COALESCE(?, linha_digitavel) WHERE id = ?').run(valor, venc, f.linha_digitavel || null, existe.id);
        } else {
          db.prepare(`INSERT INTO titulos (empresa_id, cliente_id, ixc_id, descricao, valor_centavos, vencimento, origem, linha_digitavel, criado_em) VALUES (?, ?, ?, ?, ?, ?, 'ixc', ?, ?)`)
            .run(empresaId, cid, String(f.id), `Fatura IXC ${f.id}`, valor, venc, f.linha_digitavel || null, agora());
          cont.titulos++;
        }
      }
      if (registros.length < 500) break;
    }
    // Títulos do IXC que estavam abertos aqui e não vieram como abertos: recebidos ou cancelados no IXC.
    for (const t of db.prepare("SELECT id, ixc_id FROM titulos WHERE empresa_id = ? AND origem = 'ixc' AND status = 'aberto'").all(empresaId)) {
      if (vistos.has(t.ixc_id)) continue;
      const f = await ixc.fatura(t.ixc_id).catch(() => null);
      if (!f || f.status === 'A') continue;
      if (f.status === 'R') {
        registrarPagamento(db, { tituloId: t.id, valorCentavos: Math.round(Number(f.valor_recebido || f.valor) * 100) || undefined, data: String(f.pagamento_data || hoje()).slice(0, 10), forma: 'ixc' });
        cont.pagos++;
      } else if (f.status === 'C') db.prepare("UPDATE titulos SET status = 'cancelado' WHERE id = ?").run(t.id);
    }
    db.prepare("UPDATE sincronizacoes SET fim = ?, status = 'ok', clientes = ?, titulos = ?, pagos = ? WHERE id = ?").run(agora(), cont.clientes, cont.titulos, cont.pagos, sid);
    return cont;
  } catch (err) {
    db.prepare("UPDATE sincronizacoes SET fim = ?, status = 'falha', erro = ?, clientes = ?, titulos = ?, pagos = ? WHERE id = ?").run(agora(), String(err.message).slice(0, 500), cont.clientes, cont.titulos, cont.pagos, sid);
    throw err;
  } finally {
    rodando.delete(empresaId);
  }
}

/** Bloqueio do contrato no IXC (régua ou manual). Sem recurso de bloqueio configurado, vira tarefa para a equipe. */
async function bloquear(db, cliente, usuarioId = null) {
  const cfg = lerConfig(db, cliente.empresa_id);
  if (!cliente.contrato) throw new ErroIxc('Cliente sem contrato do IXC.');
  if (!cfg.ixc.url || !cfg.ixc.bloqueio_recurso) {
    db.prepare("INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, 'ixc', ?)")
      .run(cliente.empresa_id, cliente.id, cliente.cobrador_id, `Bloquear o contrato ${cliente.contrato} no IXC`, hoje(), agora());
    ocorrencia(db, cliente.id, 'bloqueio', `Bloqueio do contrato ${cliente.contrato} encaminhado à equipe (tarefa).`, { usuarioId });
    return 'Tarefa de bloqueio criada.';
  }
  const msg = await criarIxc(cfg.ixc).bloqueio(cfg.ixc.bloqueio_recurso, cliente.contrato);
  db.prepare("UPDATE clientes SET status_acesso = 'bloqueio_manual', atualizado_em = ? WHERE id = ?").run(agora(), cliente.id);
  ocorrencia(db, cliente.id, 'bloqueio', `Contrato ${cliente.contrato} bloqueado no IXC: ${msg}`, { usuarioId });
  return msg;
}

async function desbloquear(db, cliente, usuarioId = null) {
  const cfg = lerConfig(db, cliente.empresa_id);
  if (!cliente.contrato) throw new ErroIxc('Cliente sem contrato do IXC.');
  const msg = await criarIxc(cfg.ixc).desbloqueio(cliente.contrato);
  db.prepare("UPDATE clientes SET status_acesso = 'liberado', atualizado_em = ? WHERE id = ?").run(agora(), cliente.id);
  ocorrencia(db, cliente.id, 'bloqueio', `Desbloqueio de confiança no IXC: ${msg}`, { usuarioId });
  return msg;
}

module.exports = { criarIxc, sincronizar, bloquear, desbloquear, escolherCobrador, ErroIxc };
