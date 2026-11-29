'use strict';

// Dados de demonstração: o cliente @casaorganizacaolazer com campanhas, 45 dias de métricas, recargas e saldos.
const config = require('./config');
const { abrir, agora, hoje, lerConfig } = require('./db');
const { hashSenha } = require('./lib/senha');
const { somarDias } = require('./lib/painel');
const metricas = require('./lib/metricas');
const { lancar } = require('./lib/carteira');

if (config.producao && process.env.AGENCIA_SEED_FORCAR !== '1') {
  console.error('[Agência] Recusado: seed em produção (defina AGENCIA_SEED_FORCAR=1 se tiver certeza).');
  process.exit(1);
}

const db = abrir();
if (db.prepare("SELECT 1 FROM clientes WHERE slug = 'casaorganizacaolazer'").get()) {
  console.log('[Agência] Dados de demonstração já existem.');
  process.exit(0);
}

const set = db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor');
const cfg = lerConfig(db);
if (cfg.nome_agencia === 'Agência') set.run('nome_agencia', 'Agência IA');
if (!cfg.pix_chave) { set.run('pix_chave', 'financeiro@agencia.com.br'); set.run('pix_recebedor', 'AGENCIA IA'); set.run('pix_cidade', 'SAO PAULO'); }

const t = agora();
const cid = Number(db.prepare(`INSERT INTO clientes (nome, slug, email, alerta_dias, criado_em) VALUES ('Casa Organização e Lazer', 'casaorganizacaolazer', 'contato@casaorganizacaolazer.com.br', 3, ?)`).run(t).lastInsertRowid);
const admin = db.prepare("SELECT id FROM usuarios WHERE perfil = 'admin' ORDER BY id LIMIT 1").get();
db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, criado_em) VALUES ('Equipe', 'equipe@agencia.com.br', ?, 'equipe', ?)").run(hashSenha('equipe123'), t);
db.prepare("INSERT INTO usuarios (nome, email, senha_hash, perfil, cliente_id, criado_em) VALUES ('Casa Organização e Lazer', 'cliente@casaorganizacaolazer.com.br', ?, 'cliente', ?, ?)").run(hashSenha('cliente123'), cid, t);

const fim = hoje();
const inicio = somarDias(fim, -44);
const camp = (nome, plataforma, objetivo, diario, idExt, status = 'ativa') => Number(db.prepare(`INSERT INTO campanhas (cliente_id, nome, plataforma, objetivo, status, orcamento_diario_centavos, inicio, id_externo, criado_em)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(cid, nome, plataforma, objetivo, status, diario, inicio, idExt, t).lastInsertRowid);
const c1 = camp('Organizadores — Reels de conversão', 'meta', 'Cliques no link (Mercado Livre)', 3000, 'META-1001');
const c2 = camp('Lazer e camping — Carrossel', 'meta', 'Cliques no link (Mercado Livre)', 2000, 'META-1002');
const c3 = camp('Organização — Pesquisa', 'google', 'Cliques no link (Mercado Livre)', 2500, 'GADS-2001', 'pausada');

// Gera números estáveis (pseudoaleatórios) para a demonstração.
let semente = 42;
const rnd = () => ((semente = (semente * 16807) % 2147483647) / 2147483647);
const itens = [];
for (let i = 0; i < 45; i++) {
  const data = somarDias(inicio, i);
  for (const [id, base, ctr, conv, ticket] of [[c1, 2800, 0.021, 0.045, 7800], [c2, 1900, 0.016, 0.03, 15900], [c3, 2400, 0.06, 0.05, 6500]]) {
    if (id === c3 && i > 30) continue; // campanha pausada há duas semanas
    const gasto = Math.round(base * (0.8 + rnd() * 0.4));
    const impressoes = Math.round(gasto * (id === c3 ? 0.35 : 1.6) * (0.9 + rnd() * 0.2));
    const cliques = Math.round(impressoes * ctr * (0.8 + rnd() * 0.4));
    const conversoes = Math.round(cliques * conv * (0.6 + rnd() * 0.8));
    // Receita = comissão estimada de afiliado (aprox. 10% do valor vendido).
    itens.push({ campanha_id: id, data, impressoes, alcance: Math.round(impressoes * 0.7), cliques, conversoes, gasto_centavos: gasto, receita_centavos: Math.round(conversoes * ticket * 0.1) });
  }
}
metricas.gravar(db, itens, 'demonstracao');

const gastoDe = (id) => db.prepare('SELECT SUM(gasto_centavos) AS s FROM metricas WHERE campanha_id = ?').get(id).s;
const recarga = (valor, status, dias) => {
  const criado = new Date(Date.now() - dias * 86_400_000).toISOString();
  return Number(db.prepare(`INSERT INTO recargas (cliente_id, valor_centavos, forma, status, txid, solicitada_por, decidida_por, decidida_em, criado_em)
    VALUES (?, ?, 'transferencia', ?, ?, ?, ?, ?, ?)`).run(cid, valor, status, `DEMO${cid}${dias}${valor}`, admin.id, status === 'pendente' ? null : admin.id, status === 'pendente' ? null : criado, criado).lastInsertRowid);
};
const r1 = recarga(200000, 'confirmada', 45);
lancar(db, { cliente_id: cid, tipo: 'recarga', valor_centavos: 200000, descricao: `Recarga #${r1} (transferência)`, recarga_id: r1, usuario_id: admin.id });
const r2 = recarga(150000, 'confirmada', 20);
lancar(db, { cliente_id: cid, tipo: 'recarga', valor_centavos: 150000, descricao: `Recarga #${r2} (transferência)`, recarga_id: r2, usuario_id: admin.id });
// Aloca nas campanhas o que já foi gasto, mais uma folga (a campanha 2 fica com pouco saldo para mostrar o aviso).
for (const [id, nome, folga] of [[c1, 'Organizadores — Reels de conversão', 30000], [c2, 'Lazer e camping — Carrossel', 2500], [c3, 'Organização — Pesquisa', 10000]]) {
  const valor = gastoDe(id) + folga;
  const aid = Number(db.prepare(`INSERT INTO alocacoes (cliente_id, campanha_id, tipo, valor_centavos, status, solicitada_por, decidida_por, decidida_em, criado_em)
    VALUES (?, ?, 'alocar', ?, 'aprovada', ?, ?, ?, ?)`).run(cid, id, valor, admin.id, admin.id, t, t).lastInsertRowid);
  lancar(db, { cliente_id: cid, campanha_id: id, tipo: 'alocacao', valor_centavos: -valor, descricao: `Saldo para a campanha "${nome}"`, alocacao_id: aid, usuario_id: admin.id });
}

console.log('[Agência] Dados de demonstração criados.');
console.log(`  Agência:  ${config.admin.email} / (AGENCIA_ADMIN_SENHA ou admin123)`);
console.log('  Equipe:   equipe@agencia.com.br / equipe123');
console.log('  Cliente:  cliente@casaorganizacaolazer.com.br / cliente123');
