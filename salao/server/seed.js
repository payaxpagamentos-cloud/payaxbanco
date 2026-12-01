'use strict';

// Dados de demonstração: equipe, serviços, produtos, clientes e agenda de alguns dias (com baixas).
// Uso: npm run seed   (só roda com o banco sem profissionais)

const { abrir } = require('./db');
const { hashSenha } = require('./lib/senha');
const agenda = require('./lib/agenda');
const { local, somarDias, diaSemana } = require('./lib/datas');

function semear(db, { agora = local() } = {}) {
  if (db.prepare('SELECT 1 FROM profissionais LIMIT 1').get()) return false;
  const iso = new Date().toISOString();
  const servicos = [
    ['Corte masculino', 'Barbearia', 30, 4500], ['Barba completa', 'Barbearia', 30, 3500], ['Corte + barba', 'Barbearia', 60, 7000],
    ['Pezinho / acabamento', 'Barbearia', 15, 1500], ['Corte feminino', 'Cabelo', 60, 9000], ['Escova', 'Cabelo', 45, 6000],
    ['Hidratação', 'Cabelo', 45, 8000], ['Coloração', 'Cabelo', 120, 18000], ['Mechas / luzes', 'Cabelo', 180, 35000],
    ['Manicure', 'Unhas', 45, 3500], ['Pedicure', 'Unhas', 45, 4000], ['Pé e mão', 'Unhas', 90, 7000],
    ['Design de sobrancelha', 'Estética', 30, 4000], ['Limpeza de pele', 'Estética', 60, 12000],
  ].map(([nome, categoria, duracao, preco]) => Number(db.prepare(`INSERT INTO servicos (nome, categoria, duracao_min, preco_centavos, criado_em) VALUES (?, ?, ?, ?, ?)`)
    .run(nome, categoria, duracao, preco, iso).lastInsertRowid));
  const [corte, barba, corteBarba, pezinho, corteF, escova, hidrat, color, mechas, mani, pedi, peMao, sobr, limpeza] = servicos;

  const equipe = [
    { nome: 'Rafael Lima', esp: 'Barbeiro', cor: '#38bdf8', com: 45, servs: [corte, barba, corteBarba, pezinho, sobr], dias: [2, 3, 4, 5, 6], ini: 540, fim: 1140 },
    { nome: 'Diego Santos', esp: 'Barbeiro', cor: '#34d399', com: 45, servs: [corte, barba, corteBarba, pezinho], dias: [1, 2, 3, 4, 5, 6], ini: 600, fim: 1200 },
    { nome: 'Camila Rocha', esp: 'Cabeleireira', cor: '#f472b6', com: 40, servs: [corteF, escova, hidrat, color, mechas], dias: [2, 3, 4, 5, 6], ini: 540, fim: 1080 },
    { nome: 'Juliana Alves', esp: 'Manicure', cor: '#fbbf24', com: 50, servs: [mani, pedi, peMao], dias: [1, 2, 3, 4, 5, 6], ini: 540, fim: 1080 },
    { nome: 'Bianca Moura', esp: 'Esteticista', cor: '#a78bfa', com: 40, servs: [sobr, limpeza, escova], dias: [2, 4, 6], ini: 600, fim: 1140 },
  ].map((p, i) => {
    const id = Number(db.prepare(`INSERT INTO profissionais (nome, especialidade, cor, comissao_pct, ordem, criado_em) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(p.nome, p.esp, p.cor, p.com, i, iso).lastInsertRowid);
    for (const s of p.servs) db.prepare('INSERT INTO profissional_servicos (profissional_id, servico_id) VALUES (?, ?)').run(id, s);
    for (const d of p.dias) {
      db.prepare('INSERT INTO expedientes (profissional_id, dia_semana, inicio_min, fim_min, pausa_inicio_min, pausa_fim_min) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, d, p.ini, p.fim, 720, 780);
    }
    return { ...p, id };
  });

  for (const [nome, marca, preco, custo, estoque, minimo] of [
    ['Pomada modeladora', 'Barber Pro', 4500, 2000, 18, 5], ['Óleo para barba', 'Barber Pro', 3900, 1600, 12, 4],
    ['Shampoo hidratante 300 ml', 'Lumière', 5900, 2500, 3, 5], ['Máscara de hidratação', 'Lumière', 7900, 3500, 9, 3],
    ['Esmalte', 'Colorama', 1200, 450, 40, 10],
  ]) {
    db.prepare(`INSERT INTO produtos (nome, marca, preco_centavos, custo_centavos, estoque, estoque_minimo, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(nome, marca, preco, custo, estoque, minimo, iso);
  }

  const clientes = [
    ['Ana Paula Ferreira', '11987650001', '1990-12-03'], ['Bruno Carvalho', '11987650002', '1985-04-11'], ['Carla Mendes', '11987650003', null],
    ['Daniel Souza', '11987650004', '1993-12-06'], ['Eduarda Lima', '11987650005', '2000-07-21'], ['Felipe Araújo', '11987650006', null],
    ['Gabriela Torres', '11987650007', '1988-02-14'], ['Henrique Costa', '11987650008', null], ['Isabela Martins', '11987650009', '1997-09-30'],
    ['João Pedro Nunes', '11987650010', null], ['Larissa Dias', '11987650011', '1995-05-05'], ['Marcos Vieira', '11987650012', null],
  ].map(([nome, tel, nasc]) => Number(db.prepare('INSERT INTO clientes (nome, telefone, nascimento, criado_em) VALUES (?, ?, ?, ?)')
    .run(nome, `55${tel}`, nasc, iso).lastInsertRowid));

  const usuario = (nome, email, perfil, profissionalId = null) => db.prepare(`INSERT OR IGNORE INTO usuarios (nome, email, senha_hash, perfil, profissional_id, criado_em)
    VALUES (?, ?, ?, ?, ?, ?)`).run(nome, email, hashSenha('salao2026'), perfil, profissionalId, iso);
  usuario('Recepção', 'recepcao@salao.com.br', 'recepcao');
  usuario('Rafael Lima', 'rafael@salao.com.br', 'profissional', equipe[0].id);

  // Agenda: últimos 6 dias (com baixa) e os próximos 3 dias.
  let n = 0;
  const formas = ['pix', 'credito', 'debito', 'dinheiro'];
  for (let off = -6; off <= 3; off++) {
    const data = somarDias(agora.data, off);
    for (const p of equipe) {
      if (!p.dias.includes(diaSemana(data))) continue;
      let t = p.ini + (n % 2) * 30;
      while (t < p.fim - 60) {
        n++;
        if (n % 3 === 0) { t += 30; continue; } // deixa horários vagos
        const servico = p.servs[n % p.servs.length];
        const dur = db.prepare('SELECT duracao_min FROM servicos WHERE id = ?').get(servico).duracao_min;
        if (t < 780 && t + dur > 720) { t = 780; continue; }
        if (t + dur > p.fim) break;
        const passado = off < 0 || (off === 0 && t + dur <= agora.minutos);
        const status = off < 0 || passado ? 'em_atendimento' : off === 0 && t <= agora.minutos ? 'em_atendimento' : n % 4 === 0 ? 'confirmado' : 'agendado';
        try {
          const id = agenda.criar(db, {
            cliente_id: clientes[n % clientes.length], profissional_id: p.id, data, inicio_min: t, servicos: [servico],
            origem: n % 5 === 0 ? 'whatsapp' : 'sistema', status, forcar: true,
          });
          if (passado) {
            if (n % 11 === 0) agenda.mudarStatus(db, id, 'confirmado');
            if (n % 11 === 0) { agenda.mudarStatus(db, id, 'faltou'); } else {
              const total = db.prepare('SELECT total_centavos FROM agendamentos WHERE id = ?').get(id).total_centavos;
              agenda.darBaixa(db, id, { pagamentos: [{ forma: formas[n % 4], valor_centavos: total }], data });
            }
          }
        } catch { /* horário ocupado: segue */ }
        t += dur + (n % 4 === 1 ? 30 : 0);
      }
    }
  }
  db.prepare("INSERT INTO caixa (data, tipo, forma, valor_centavos, descricao, categoria, criado_em) VALUES (?, 'saida', 'dinheiro', 3500, 'Café e água para clientes', 'despesa', ?)").run(agora.data, iso);
  return true;
}

module.exports = { semear };

if (require.main === module) {
  const db = abrir();
  const feito = semear(db);
  console.log(feito
    ? '[Salão] Dados de demonstração criados. Recepção: recepcao@salao.com.br · Profissional: rafael@salao.com.br (senha salao2026).'
    : '[Salão] O banco já tem profissionais: nada foi alterado.');
}
