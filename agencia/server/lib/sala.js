'use strict';

/**
 * Sala de Operação — os funcionários-robôs da agência (os agentes de .claude/agents).
 * Em construção: por enquanto só cadastra os funcionários; tarefas, entregas e aprovações vêm a seguir.
 */
const FUNCIONARIOS = [
  { chave: 'gerente', nome: 'Gil', cargo: 'Gerente de contas', cor: '#5457E8', descricao: 'Recebe os pedidos, divide o trabalho, revisa contra a base da marca e monta as aprovações.' },
  { chave: 'trafego-pago', nome: 'Tati', cargo: 'Tráfego pago', cor: '#E8590C', descricao: 'Revisa campanhas, acha desperdício de verba e propõe ajustes (nada sem aprovação).' },
  { chave: 'criativos', nome: 'Caio', cargo: 'Criativos', cor: '#D6336C', descricao: 'Escreve copies de anúncio, roteiros de Reels/TikTok e briefs de imagem.' },
  { chave: 'social-media', nome: 'Sol', cargo: 'Social media', cor: '#0CA678', descricao: 'Monta o calendário e os posts orgânicos da semana.' },
  { chave: 'relatorios', nome: 'Rui', cargo: 'Relatórios', cor: '#1C7ED6', descricao: 'Puxa os números e escreve o relatório semanal com a próxima ação.' },
];

function criarFuncionarios(db) {
  const inserir = db.prepare('INSERT OR IGNORE INTO funcionarios (chave, nome, cargo, cor, descricao, ordem) VALUES (?, ?, ?, ?, ?, ?)');
  FUNCIONARIOS.forEach((f, i) => inserir.run(f.chave, f.nome, f.cargo, f.cor, f.descricao, i));
}

module.exports = { FUNCIONARIOS, criarFuncionarios };
