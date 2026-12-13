'use strict';

/**
 * Dados de demonstração: uma empresa em cada modalidade, equipes, carteira com histórico de oito meses,
 * mensagens, acordos, promessas, negativações, ofertas nos birôs, notificações, credores, parceiras e processos.
 * Uso: npm run seed  (cria data/cobranca.db se não existir; não roda duas vezes).
 */
const crypto = require('node:crypto');
const { abrir, transacao, prepararEmpresa, gravarConfig, novoToken } = require('./db');
const { hashSenha } = require('./lib/senha');
const { hoje, somarDias, somarMeses, diasEntre } = require('./lib/util');
const { regraComissao, criarAcordo, registrarPagamento } = require('./lib/financeiro');
const { calcularScore } = require('./lib/motor');

const db = abrir(process.argv[2]);
if (db.prepare("SELECT 1 FROM empresas WHERE nome = 'Conecta Fibra Telecom'").get()) {
  console.log('Os dados de demonstração já existem.');
  process.exit(0);
}

// mulberry32: aleatório reprodutível.
let semente = 20261213;
const rnd = () => {
  semente = (semente + 0x6d2b79f5) | 0;
  let t = Math.imul(semente ^ (semente >>> 15), 1 | semente);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ent = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const um = (l) => l[Math.floor(rnd() * l.length)];
const H = hoje();
const iso = (d, h = ent(8, 19), m = ent(0, 59)) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-03:00`).toISOString();

const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Karina', 'Lucas', 'Mariana', 'Nicolas', 'Olívia', 'Pedro', 'Queila', 'Rafael', 'Sabrina', 'Thiago', 'Úrsula', 'Vinícius', 'Wesley', 'Yasmin', 'Zeca', 'Letícia', 'Marcos', 'Patrícia', 'Rodrigo', 'Tatiane', 'Fernanda', 'Gustavo', 'Juliana', 'Leandro', 'Priscila', 'Renato', 'Simone', 'Vanessa', 'Alex', 'Camila'];
const SOBRENOMES = ['Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves', 'Pereira', 'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho', 'Almeida', 'Lopes', 'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Rocha', 'Dias', 'Nascimento', 'Andrade', 'Moreira', 'Nunes', 'Marques', 'Machado', 'Mendes', 'Freitas'];
const CIDADES = [['Campinas', 'SP'], ['Sumaré', 'SP'], ['Hortolândia', 'SP'], ['Valinhos', 'SP'], ['Paulínia', 'SP'], ['Indaiatuba', 'SP'], ['Americana', 'SP']];
const BAIRROS = ['Centro', 'Jardim América', 'Vila Nova', 'Parque das Flores', 'Jardim Europa', 'Vila Industrial', 'Cambuí', 'Taquaral'];
const RESPOSTAS = ['Oi, vou pagar amanhã sem falta', 'Consigo pagar só dia 20, pode ser?', 'Já paguei, segue o comprovante', 'Tem como parcelar?', 'Me manda o PIX por favor', 'Estou desempregado, preciso de um acordo', 'Quem é?', 'Pode mandar o boleto atualizado?', 'Ok, obrigado', 'Vou ver e te retorno', 'Qual o valor com desconto à vista?', 'Paguei agora pelo link 👍'];

function cpf() {
  const n = Array.from({ length: 9 }, () => ent(0, 9));
  for (const t of [9, 10]) {
    let s = 0;
    for (let i = 0; i < t; i++) s += n[i] * (t + 1 - i);
    n.push(((s * 10) % 11) % 10);
  }
  return n.join('');
}
const tel = () => `5519${ent(97000, 99999)}${String(ent(0, 9999)).padStart(4, '0')}`;

function usuario(empresaId, nome, email, perfil, meta = 0, extra = {}) {
  return Number(db.prepare('INSERT INTO usuarios (empresa_id, nome, email, senha_hash, perfil, meta_mensal_centavos, recebe_carteira, oab, telefone, ultimo_acesso, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(empresaId, nome, email, hashSenha('demo1234'), perfil, meta, ['cobrador', 'advogado'].includes(perfil) ? 1 : 0, extra.oab ?? null, tel(), iso(somarDias(H, -ent(0, 2))), iso(somarDias(H, -240))).lastInsertRowid);
}

function empresa(nome, documento, modalidade, plano, mensalidade, modulos = {}) {
  const id = Number(db.prepare('INSERT INTO empresas (nome, documento, email, telefone, modalidade, modulos, plano, mensalidade_centavos, limite_usuarios, criada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(nome, documento, `financeiro@${nome.split(' ')[0].toLowerCase()}.com.br`, '(19) 3232-0000', modalidade, JSON.stringify(modulos), plano, mensalidade, 25, iso(somarDias(H, -260))).lastInsertRowid);
  prepararEmpresa(db, id);
  return id;
}

/** Carteira: clientes com faturas mensais; perfil do pagador define atraso e inadimplência. */
function carteira(eid, qtd, { cobradores, credores = [], mensal = [7990, 9990, 12990, 14990, 19990], meses = 8, ixc = false }) {
  const regras = new Map();
  const clientes = [];
  for (let i = 0; i < qtd; i++) {
    const [cidade, uf] = um(CIDADES);
    const nome = `${um(NOMES)} ${um(SOBRENOMES)} ${um(SOBRENOMES)}`;
    const perfil = rnd() < 0.62 ? 'bom' : rnd() < 0.6 ? 'atrasa' : 'inadimplente';
    const credor = credores.length ? um(credores) : null;
    const cob = cobradores.length ? cobradores[i % cobradores.length] : null;
    const cid = Number(db.prepare(`INSERT INTO clientes (empresa_id, credor_id, ixc_id, nome, documento, email, telefone, whatsapp, cep, endereco, numero, bairro, cidade, uf, contrato, plano, status_acesso, cobrador_id, portal_token, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(eid, credor, ixc ? String(1000 + i) : null, nome, cpf(),
      rnd() < 0.7 ? `${nome.split(' ')[0].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}.${ent(10, 99)}@email.com` : null, null, tel(), `130${ent(10, 99)}-${ent(100, 999)}`,
      `Rua ${um(SOBRENOMES)}`, String(ent(10, 2000)), um(BAIRROS), cidade, uf, ixc ? String(5000 + i) : `CT-${ent(10000, 99999)}`, ixc ? um(['Fibra 300 Mega', 'Fibra 500 Mega', 'Fibra 1 Giga']) : null,
      ixc ? 'liberado' : null, cob, novoToken(), iso(somarDias(H, -ent(200, 250))), iso(H)).lastInsertRowid);
    const valor = credor ? ent(20000, 450000) : um(mensal);
    const inicio = somarMeses(`${H.slice(0, 7)}-${String(ent(5, 25)).padStart(2, '0')}`, -meses);
    const nParcelas = credor ? ent(1, 3) : meses + 1;
    for (let m = 0; m < nParcelas; m++) {
      const venc = credor ? somarDias(H, -ent(20, 400)) : somarMeses(inicio, m);
      const tid = Number(db.prepare("INSERT INTO titulos (empresa_id, cliente_id, ixc_id, descricao, valor_centavos, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(eid, cid, ixc ? String(90000 + cid * 20 + m) : null, credor ? `Contrato ${ent(1000, 9999)} - parcela ${m + 1}` : `Mensalidade ${venc.slice(5, 7)}/${venc.slice(0, 4)}`, valor, venc, ixc ? 'ixc' : credor ? 'importacao' : 'manual', iso(somarDias(venc, -10))).lastInsertRowid);
      if (venc >= H) continue;
      const idade = diasEntre(venc, H);
      let atraso = null;
      if (perfil === 'bom') atraso = rnd() < 0.85 ? -ent(0, 3) : ent(1, 12);
      else if (perfil === 'atrasa') atraso = rnd() < 0.75 ? ent(2, 45) : null;
      else atraso = credor ? (rnd() < 0.18 ? ent(30, 200) : null) : (idade > 120 && rnd() < 0.45 ? ent(5, 60) : null);
      if (credor && atraso !== null && atraso < 15) atraso = ent(15, 120);
      if (atraso === null || atraso > idade) continue;
      const data = somarDias(venc, atraso);
      const dias = Math.max(0, atraso);
      let regra = null;
      if (dias > 0) {
        const k = `${eid}:${dias}`;
        if (!regras.has(k)) regras.set(k, regraComissao(db, eid, dias));
        regra = regras.get(k);
      }
      const bp = dias > 0 && cob && regra ? regra.percentual_bp : 0;
      db.prepare(`INSERT INTO pagamentos (empresa_id, titulo_id, cliente_id, valor_centavos, data, forma, dias_atraso, cobrador_id, comissao_centavos, comissao_bp, credor_id, criado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(eid, tid, cid, valor, data, ixc ? 'ixc' : um(['pix', 'pix', 'pix', 'boleto', 'cartao']), dias, dias > 0 ? cob : null, Math.round((valor * bp) / 10000), bp, credor, iso(data));
      db.prepare("UPDATE titulos SET status = 'pago', pago_em = ?, valor_pago_centavos = ? WHERE id = ?").run(data, valor, tid);
    }
    clientes.push({ id: cid, perfil, cob });
  }
  return clientes;
}

function ocorr(eid, cid, uid, tipo, resultado, descricao, quando) {
  db.prepare('INSERT INTO ocorrencias (empresa_id, cliente_id, usuario_id, tipo, resultado, descricao, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)').run(eid, cid, uid, tipo, resultado, descricao, quando);
}

/** Preenche as variáveis do modelo com os dados da fatura (só para a demonstração). */
function preencherSeed(texto, cli, t, quando, eid) {
  const atraso = Math.max(0, Math.round((Date.parse(quando) - Date.parse(t.vencimento)) / 864e5));
  const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const emp = db.prepare('SELECT nome FROM empresas WHERE id = ?').get(eid)?.nome ?? '';
  const v = {
    nome: cli.nome, primeiro_nome: cli.nome.split(' ')[0], valor: brl(t.valor_centavos), valor_atualizado: brl(Math.round(t.valor_centavos * (1 + (atraso ? 0.02 + atraso * 0.00033 : 0)))),
    vencimento: t.vencimento.split('-').reverse().join('/'), dias_atraso: String(atraso), qtd_titulos: '1', contrato: cli.contrato ?? '', empresa: emp, credor: emp,
    link: `https://cobranca.exemplo.com.br/pagar/?t=${cli.portal_token}`, prazo_negativacao: '10 dias', data_hoje: quando.split('-').reverse().join('/'),
  };
  return texto.replace(/\{\{([a-z_]+)\}\}/g, (_, k) => v[k] ?? '');
}

/** Mensagens da régua, contatos, respostas, promessas, acordos, negativações, ofertas e notificações. */
function movimento(eid, clientes, { negativar = true, ofertas = true }) {
  const etapas = db.prepare("SELECT * FROM regua_etapas WHERE empresa_id = ? AND acao IN ('whatsapp','email')").all(eid);
  const modelos = Object.fromEntries(db.prepare('SELECT id, conteudo, assunto FROM modelos WHERE empresa_id = ?').all(eid).map((m) => [m.id, m]));
  const insMsg = db.prepare(`INSERT INTO mensagens (empresa_id, cliente_id, direcao, canal, destino, assunto, conteudo, modelo_id, status, etapa_id, usuario_id, provedor_id, agendada_para, enviada_em, lida_em, criado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insExec = db.prepare('INSERT OR IGNORE INTO regua_execucoes (empresa_id, etapa_id, titulo_id, cliente_id, status, detalhe, executado_em) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const c of clientes) {
    const cli = db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id);
    const tits = db.prepare('SELECT * FROM titulos WHERE cliente_id = ? AND vencimento >= ?').all(c.id, somarDias(H, -75));
    for (const t of tits) {
      for (const e of etapas) {
        const quando = somarDias(t.vencimento, e.dias);
        if (quando > H || quando < somarDias(H, -75)) continue;
        if (t.status === 'pago' && t.pago_em < quando) continue;
        const m = modelos[e.modelo_id];
        const st = rnd() < 0.05 ? 'falha' : rnd() < 0.55 ? 'lida' : rnd() < 0.85 ? 'entregue' : 'enviada';
        const ts = iso(quando, ent(8, 11));
        insMsg.run(eid, c.id, 'saida', e.acao, e.acao === 'email' ? (cli.email || 'sem@email') : cli.whatsapp, m?.assunto ?? null,
          preencherSeed(m?.conteudo ?? '', cli, t, quando, eid), e.modelo_id, e.acao === 'email' && !cli.email ? 'falha' : st, e.id, null, `sim-${crypto.randomUUID()}`, ts, ts, st === 'lida' ? ts : null, ts);
        insExec.run(eid, e.id, t.id, c.id, 'executada', 'Mensagem na fila.', ts);
        if (e.acao === 'whatsapp' && c.perfil !== 'bom' && rnd() < 0.22) {
          const rt = iso(quando, ent(12, 21));
          insMsg.run(eid, c.id, 'entrada', 'whatsapp', cli.whatsapp, null, um(RESPOSTAS), null, 'recebida', null, null, `in-${crypto.randomUUID()}`, rt, null, quando >= somarDias(H, -2) && rnd() < 0.6 ? null : rt, rt);
          if (c.cob && rnd() < 0.7) {
            const rr = iso(quando, 21, ent(0, 50));
            insMsg.run(eid, c.id, 'saida', 'whatsapp', cli.whatsapp, null, um(['Perfeito! Segue o link com o PIX atualizado 👇', 'Claro, consigo parcelar em até 6x. Posso gerar o acordo?', 'Obrigado pelo retorno! Fico no aguardo.', 'Recebido, vou conferir e dou baixa.']), null, 'lida', null, c.cob, `sim-${crypto.randomUUID()}`, rr, rr, rr, rr);
          }
        }
      }
    }
    // Ligações e contatos do cobrador.
    if (c.cob && c.perfil !== 'bom') {
      for (let k = 0; k < ent(1, 4); k++) {
        const d = somarDias(H, -ent(0, 45));
        const res = um(['contato', 'sem_resposta', 'sem_resposta', 'promessa', 'retornar', 'recusa']);
        ocorr(eid, c.id, c.cob, 'ligacao', res, { contato: 'Falou com o titular, vai verificar o pagamento.', sem_resposta: 'Chamou até cair.', promessa: 'Prometeu pagar no fim da semana.', retornar: 'Pediu retorno à tarde.', recusa: 'Contesta o valor cobrado.' }[res], iso(d));
      }
      db.prepare('UPDATE clientes SET ultimo_contato_em = ? WHERE id = ?').run(iso(somarDias(H, -ent(0, 10))), c.id);
    }
  }
  const vencidos = clientes.filter((c) => db.prepare("SELECT 1 FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ?").get(c.id, H));
  // Promessas.
  for (const c of vencidos.filter(() => rnd() < 0.22)) {
    const st = um(['pendente', 'pendente', 'cumprida', 'quebrada']);
    const d = st === 'pendente' ? somarDias(H, ent(0, 8)) : somarDias(H, -ent(2, 30));
    db.prepare('INSERT INTO promessas (empresa_id, cliente_id, usuario_id, valor_centavos, data_prometida, status, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(eid, c.id, c.cob, ent(8000, 40000), d, st, iso(somarDias(d, -ent(2, 6))));
    ocorr(eid, c.id, c.cob, 'promessa', 'promessa', `Promessa de pagamento para ${d.split('-').reverse().join('/')}.`, iso(somarDias(d, -3)));
  }
  // Acordos (alguns pela autonegociação), com parcelas pagas.
  for (const c of vencidos.filter(() => rnd() < 0.2)) {
    try {
      const cobr = c.cob ? db.prepare('SELECT * FROM usuarios WHERE id = ?').get(c.cob) : null;
      const recuo = ent(5, 80);
      const parcelas = um([1, 2, 3, 4, 6]);
      const origem = rnd() < 0.3 ? 'portal' : 'cobrador';
      const a = criarAcordo(db, { clienteId: c.id, parcelas, descontoBp: um([0, 500, 1000]), primeiroVencimento: somarDias(H, -recuo + 2), usuario: origem === 'portal' ? null : cobr, origem });
      const criado = iso(somarDias(H, -recuo));
      db.prepare('UPDATE acordos SET criado_em = ? WHERE id = ?').run(criado, a.id);
      db.prepare("UPDATE ocorrencias SET criado_em = ? WHERE cliente_id = ? AND tipo = 'acordo' AND criado_em > ?").run(criado, c.id, criado);
      for (const p of db.prepare("SELECT * FROM titulos WHERE acordo_id = ? ORDER BY parcela").all(a.id)) {
        if (p.vencimento > H || rnd() < 0.15) break;
        registrarPagamento(db, { tituloId: p.id, data: somarDias(p.vencimento, ent(0, 3)) > H ? H : somarDias(p.vencimento, ent(0, 3)), forma: 'pix' });
      }
    } catch { /* parcela mínima */ }
  }
  // Negativações e ofertas.
  const antigos = vencidos.filter((c) => db.prepare("SELECT 1 FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ?").get(c.id, somarDias(H, -40)));
  if (negativar) {
    for (const c of antigos) {
      const t = db.prepare("SELECT * FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ? ORDER BY vencimento LIMIT 1").get(c.id, somarDias(H, -40));
      if (!t) continue;
      const b = um(['spc', 'spc', 'boavista', 'serasa']);
      const st = rnd() < 0.7 ? 'incluida' : 'aguardando_prazo';
      const not = somarDias(H, st === 'incluida' ? -ent(12, 60) : -ent(0, 8));
      db.prepare(`INSERT INTO negativacoes (empresa_id, cliente_id, titulo_id, bureau, status, valor_centavos, protocolo, notificado_em, incluir_em, incluida_em, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(eid, c.id, t.id, b, st, t.valor_centavos, st === 'incluida' ? `INC-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : null, iso(not), somarDias(not, 10), st === 'incluida' ? iso(somarDias(not, 10)) : null, iso(not));
      ocorr(eid, c.id, null, 'negativacao', null, st === 'incluida' ? `Incluído no ${{ spc: 'SPC Brasil', boavista: 'Boa Vista', serasa: 'Serasa' }[b]}.` : 'Notificação prévia de negativação enviada.', iso(not));
    }
    // Algumas baixas por pagamento.
    for (const n of db.prepare("SELECT n.* FROM negativacoes n WHERE n.empresa_id = ? AND n.status = 'incluida' ORDER BY n.id LIMIT 12").all(eid)) {
      db.prepare("UPDATE negativacoes SET status = 'baixada', baixada_em = ?, motivo_baixa = 'Pagamento' WHERE id = ?").run(iso(somarDias(H, -ent(1, 20))), n.id);
    }
  }
  if (ofertas) {
    for (const c of antigos.filter(() => rnd() < 0.35)) {
      const r = db.prepare("SELECT COALESCE(SUM(valor_centavos),0) v, json_group_array(id) ids FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ? AND acordo_id IS NULL").get(c.id, H);
      if (!r.v) continue;
      const b = um(['serasa', 'serasa', 'spc', 'boavista']);
      const st = um(['publicada', 'publicada', 'publicada', 'acordo', 'paga', 'retirada']);
      db.prepare(`INSERT INTO ofertas (empresa_id, cliente_id, bureau, status, valor_original_centavos, valor_oferta_centavos, desconto_bp, parcelas_max, validade, titulos, protocolo, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, 3000, 10, ?, ?, ?, ?, ?)`).run(eid, c.id, b, st, r.v, Math.round(r.v * 0.7), somarDias(H, ent(10, 50)), r.ids, `OFE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, iso(somarDias(H, -ent(5, 40))), iso(H));
    }
  }
  // Notificações extrajudiciais.
  const modeloNot = db.prepare("SELECT id FROM modelos WHERE empresa_id = ? AND canal = 'notificacao' ORDER BY id LIMIT 1").get(eid);
  let seq = 0;
  for (const c of antigos.filter(() => rnd() < 0.4)) {
    seq++;
    const quando = iso(somarDias(H, -ent(1, 40)));
    const txt = `NOTIFICAÇÃO EXTRAJUDICIAL Nº ${H.slice(0, 4)}/${String(seq).padStart(5, '0')}\n\n(Documento de demonstração.)`;
    db.prepare(`INSERT INTO notificacoes (empresa_id, numero, cliente_id, modelo_id, titulo, conteudo, valor_centavos, hash, token, enviada_whatsapp_em, enviada_email_em, lida_em, criado_em)
      VALUES (?, ?, ?, ?, 'NOTIFICAÇÃO EXTRAJUDICIAL', ?, ?, ?, ?, ?, ?, ?, ?)`).run(eid, `${H.slice(0, 4)}/${String(seq).padStart(5, '0')}`, c.id, modeloNot.id, txt, ent(20000, 90000),
      crypto.createHash('sha256').update(txt).digest('hex'), novoToken(), quando, rnd() < 0.6 ? quando : null, rnd() < 0.55 ? quando : null, quando);
  }
  // Tarefas para hoje.
  for (const c of vencidos.slice(0, 14)) {
    db.prepare("INSERT INTO tarefas (empresa_id, cliente_id, usuario_id, titulo, vencimento, origem, criado_em) VALUES (?, ?, ?, ?, ?, 'regua', ?)").run(eid, c.id, c.cob, `Ligação do cobrador: ${db.prepare('SELECT nome FROM clientes WHERE id = ?').get(c.id).nome}`, somarDias(H, -ent(0, 1)), iso(H));
  }
  // Campanhas de disparo.
  const mod = db.prepare("SELECT id FROM modelos WHERE empresa_id = ? AND canal = 'whatsapp' ORDER BY id DESC LIMIT 1").get(eid);
  for (const [nome, dias] of [['Black Friday da Quitação', 18], ['Mutirão 60+ dias', 6], ['Lembrete coletivo vencidos', 2]]) {
    const cid = Number(db.prepare("INSERT INTO campanhas (empresa_id, nome, modelo_id, filtro, status, total, criado_em, iniciada_em, concluida_em) VALUES (?, ?, ?, '{\"atraso_min\":30}', 'concluida', 0, ?, ?, ?)")
      .run(eid, nome, mod.id, iso(somarDias(H, -dias)), iso(somarDias(H, -dias)), iso(somarDias(H, -dias), 18)).lastInsertRowid);
    let total = 0;
    for (const c of vencidos.filter(() => rnd() < 0.5)) {
      const cli = db.prepare('SELECT whatsapp, nome FROM clientes WHERE id = ?').get(c.id);
      const st = rnd() < 0.04 ? 'falha' : rnd() < 0.5 ? 'lida' : 'entregue';
      const ts = iso(somarDias(H, -dias), ent(9, 16));
      insMsg.run(eid, c.id, 'saida', 'whatsapp', cli.whatsapp, null, `${cli.nome.split(' ')[0]}, condição especial para quitar seu débito hoje! Acesse o link e veja.`, mod.id, st, null, null, `sim-${crypto.randomUUID()}`, ts, ts, st === 'lida' ? ts : null, ts);
      db.prepare('UPDATE mensagens SET campanha_id = ? WHERE id = last_insert_rowid()').run(cid);
      total++;
    }
    db.prepare('UPDATE campanhas SET total = ? WHERE id = ?').run(total, cid);
  }
  // Score.
  for (const c of clientes) db.prepare('UPDATE clientes SET score = ? WHERE id = ?').run(calcularScore(db, c.id), c.id);
}

transacao(db, () => {
  db.prepare("UPDATE plataforma SET valor = 'Manager Cob' WHERE chave = 'nome'").run();
  usuario(null, 'Equipe de Suporte', 'suporte@managercob.com.br', 'suporte');

  // 1. Departamento de cobrança (provedor de internet com IXC).
  const e1 = empresa('Conecta Fibra Telecom', '11222333000181', 'departamento', 'Enterprise', 189900);
  gravarConfig(db, e1, { pix_chave: '11222333000181', pix_nome: 'CONECTA FIBRA', pix_cidade: 'CAMPINAS', empresa_telefone: '(19) 3232-4000', empresa_endereco: 'Av. Norte-Sul, 1500 - Campinas/SP', ixc: { url: 'https://ixc.conectafibra.com.br', token: '', sincronizar_horas: 1, bloqueio_recurso: '', ativo: false } });
  usuario(e1, 'Carolina Mendes', 'gestor@conectafibra.com.br', 'gestor');
  usuario(e1, 'Roberto Lima', 'supervisor@conectafibra.com.br', 'supervisor');
  const cob1 = [
    usuario(e1, 'Amanda Rocha', 'amanda@conectafibra.com.br', 'cobrador', 2500000),
    usuario(e1, 'Bruno Teixeira', 'bruno@conectafibra.com.br', 'cobrador', 2500000),
    usuario(e1, 'Camila Duarte', 'camila@conectafibra.com.br', 'cobrador', 2200000),
    usuario(e1, 'Diego Farias', 'diego@conectafibra.com.br', 'cobrador', 2000000),
    usuario(e1, 'Elisa Prado', 'elisa@conectafibra.com.br', 'cobrador', 1800000),
  ];
  movimento(e1, carteira(e1, 420, { cobradores: cob1, ixc: true }), {});

  // 2. Assessoria de cobrança (vários credores).
  const e2 = empresa('Resolve Assessoria de Cobrança', '22333444000172', 'assessoria', 'Pro', 129900, { ixc: false });
  gravarConfig(db, e2, { pix_chave: 'financeiro@resolve.com.br', pix_nome: 'RESOLVE ASSESSORIA', pix_cidade: 'CAMPINAS', distribuicao: 'rodizio' });
  usuario(e2, 'Marcelo Antunes', 'gestor@resolve.com.br', 'gestor');
  const cob2 = [usuario(e2, 'Paula Reis', 'paula@resolve.com.br', 'cobrador', 6000000), usuario(e2, 'Sérgio Nunes', 'sergio@resolve.com.br', 'cobrador', 6000000), usuario(e2, 'Talita Gomes', 'talita@resolve.com.br', 'cobrador', 5000000)];
  const cr = (nome, doc, taxa) => Number(db.prepare('INSERT INTO credores (empresa_id, nome, documento, contato, email, taxa_exito_bp, honorarios_bp, desconto_max_bp, criado_em) VALUES (?, ?, ?, ?, ?, ?, 1000, 4000, ?)')
    .run(e2, nome, doc, 'Financeiro', `cobranca@${nome.split(' ')[0].toLowerCase()}.com.br`, taxa, iso(somarDias(H, -200))).lastInsertRowid);
  const credores = [cr('Colégio Horizonte', '33444555000163', 2000), cr('Clínica Vida Plena', '44555666000154', 1800), cr('Imobiliária Lar Seguro', '55666777000145', 1500), cr('Loja Eletro Mais', '66777888000136', 2500)];
  movimento(e2, carteira(e2, 240, { cobradores: cob2, credores, meses: 1 }), {});

  // 3. Escritório jurídico.
  const e3 = empresa('Almeida & Castro Advogados', '77888999000127', 'juridico', 'Pro', 149900, { ixc: false });
  gravarConfig(db, e3, { pix_chave: '77888999000127', pix_nome: 'ALMEIDA CASTRO ADV', pix_cidade: 'SAO PAULO' });
  usuario(e3, 'Dra. Helena Castro', 'gestor@almeidacastro.adv.br', 'gestor');
  const adv = [usuario(e3, 'Dr. Ricardo Almeida', 'ricardo@almeidacastro.adv.br', 'advogado', 8000000, { oab: 'OAB/SP 123.456' }), usuario(e3, 'Dra. Fernanda Luz', 'fernanda@almeidacastro.adv.br', 'advogado', 7000000, { oab: 'OAB/SP 234.567' })];
  const cobJ = usuario(e3, 'Igor Santana', 'igor@almeidacastro.adv.br', 'cobrador', 3000000);
  const credJ = [db.prepare("INSERT INTO credores (empresa_id, nome, documento, taxa_exito_bp, honorarios_bp, criado_em) VALUES (?, 'Banco Regional Cooperativo', '88999000000118', 1500, 2000, ?)").run(e3, iso(H)).lastInsertRowid,
    db.prepare("INSERT INTO credores (empresa_id, nome, documento, taxa_exito_bp, honorarios_bp, criado_em) VALUES (?, 'Construtora Alicerce', '99000111000109', 1500, 2000, ?)").run(e3, iso(H)).lastInsertRowid].map(Number);
  const cliJ = carteira(e3, 140, { cobradores: [cobJ, ...adv], credores: credJ, meses: 1 });
  movimento(e3, cliJ, {});
  const FASES = ['pre_ajuizamento', 'notificado', 'ajuizado', 'citacao', 'audiencia', 'sentenca', 'execucao', 'penhora'];
  for (const c of cliJ.filter(() => rnd() < 0.3)) {
    const v = db.prepare("SELECT COALESCE(SUM(valor_centavos),0) v FROM titulos WHERE cliente_id = ? AND status = 'aberto'").get(c.id).v;
    if (!v) continue;
    const fase = um(FASES);
    const prazo = rnd() < 0.7 ? somarDias(H, ent(-2, 25)) : null;
    const pid = Number(db.prepare(`INSERT INTO processos (empresa_id, cliente_id, credor_id, advogado_id, numero, tipo, fase, vara, comarca, valor_causa_centavos, custas_centavos, honorarios_bp, distribuido_em, proximo_prazo, proximo_prazo_desc, criado_em, atualizado_em)
      VALUES (?, ?, (SELECT credor_id FROM clientes WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, 2000, ?, ?, ?, ?, ?)`).run(e3, c.id, c.id, um(adv), fase === 'pre_ajuizamento' ? null : `${ent(1000000, 9999999)}-${ent(10, 99)}.2026.8.26.${String(ent(1, 999)).padStart(4, '0')}`,
      um(['cobranca', 'monitoria', 'execucao', 'juizado']), fase, `${ent(1, 12)}ª Vara Cível`, um(['Campinas', 'São Paulo', 'Sumaré']), Math.round(v * 1.2), ent(20000, 120000), fase === 'pre_ajuizamento' ? null : somarDias(H, -ent(30, 300)),
      prazo, prazo ? um(['Réplica à contestação', 'Audiência de conciliação', 'Manifestação sobre penhora', 'Recolher custas', 'Juntar planilha atualizada']) : null, iso(somarDias(H, -ent(30, 300))), iso(H)).lastInsertRowid);
    db.prepare('INSERT INTO andamentos (processo_id, data, descricao, criado_em) VALUES (?, ?, ?, ?)').run(pid, somarDias(H, -ent(5, 60)), um(['Petição inicial protocolada.', 'Citação positiva.', 'Audiência designada.', 'Juntada de contestação.', 'Sentença de procedência publicada.']), iso(H));
  }

  // 4. Cobrança terceirizada (varejo que distribui a carteira entre assessorias).
  const e4 = empresa('MegaStore Varejo', '10111222000190', 'terceirizada', 'Enterprise', 249900, { ixc: false });
  gravarConfig(db, e4, { pix_chave: '10111222000190', pix_nome: 'MEGASTORE', pix_cidade: 'CAMPINAS' });
  usuario(e4, 'Patrícia Moura', 'gestor@megastore.com.br', 'gestor');
  const cob4 = [usuario(e4, 'Lucas Prado', 'lucas@megastore.com.br', 'cobrador', 3000000), usuario(e4, 'Renata Alves', 'renata@megastore.com.br', 'cobrador', 3000000)];
  const parc = (nome, rem, min, max, peso) => Number(db.prepare('INSERT INTO parceiros (empresa_id, nome, documento, contato, email, remuneracao_bp, prazo_dias, atraso_min_dias, atraso_max_dias, peso, criado_em) VALUES (?, ?, ?, ?, ?, ?, 90, ?, ?, ?, ?)')
    .run(e4, nome, `${ent(10, 99)}${ent(100000, 999999)}000100`, 'Coordenação', `contato@${nome.split(' ')[0].toLowerCase()}.com.br`, rem, min, max, peso, iso(somarDias(H, -200))).lastInsertRowid);
  const parceiros = [parc('Recupera Já Assessoria', 1200, 60, 180, 2), parc('Crédito Certo Cobranças', 1500, 60, 365, 1), parc('Ativos Jurídica Cobrança', 2200, 181, null, 1)];
  const cli4 = carteira(e4, 260, { cobradores: cob4, mensal: [15990, 24990, 39990, 59990] });
  movimento(e4, cli4, {});
  for (const c of cli4) {
    const r = db.prepare("SELECT COALESCE(SUM(valor_centavos),0) v, MIN(vencimento) m FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ?").get(c.id, somarDias(H, -60));
    if (!r.v || rnd() < 0.3) continue;
    const p = um(parceiros);
    const env = somarDias(H, -ent(5, 80));
    db.prepare('INSERT INTO parceiro_envios (empresa_id, parceiro_id, cliente_id, valor_centavos, enviado_em, devolver_em, status) VALUES (?, ?, ?, ?, ?, ?, ?)').run(e4, p, c.id, r.v, iso(env), somarDias(env, 90), rnd() < 0.15 ? 'recuperado' : 'ativo');
    db.prepare('UPDATE clientes SET parceiro_id = ? WHERE id = ?').run(p, c.id);
    if (rnd() < 0.3) {
      db.prepare(`INSERT INTO pagamentos (empresa_id, titulo_id, cliente_id, valor_centavos, data, forma, dias_atraso, parceiro_id, criado_em)
        SELECT empresa_id, id, cliente_id, valor_centavos, ?, 'pix', CAST(julianday(?) - julianday(vencimento) AS INTEGER), ?, ? FROM titulos WHERE cliente_id = ? AND status = 'aberto' AND vencimento < ? ORDER BY vencimento LIMIT 1`)
        .run(somarDias(env, ent(3, 30)) > H ? H : somarDias(env, ent(3, 30)), H, p, iso(H), c.id, somarDias(H, -60));
      db.prepare("UPDATE titulos SET status = 'pago', pago_em = ?, valor_pago_centavos = valor_centavos WHERE id IN (SELECT titulo_id FROM pagamentos WHERE cliente_id = ? AND parceiro_id IS NOT NULL)").run(H, c.id);
    }
  }
});

console.log('Dados de demonstração criados. Senha de todos os usuários de demonstração: demo1234');
console.log('Master: master@managercob.com.br (senha do COB_ADMIN_SENHA ou master123)');
console.log('Empresas: gestor@conectafibra.com.br, gestor@resolve.com.br, gestor@almeidacastro.adv.br, gestor@megastore.com.br');
