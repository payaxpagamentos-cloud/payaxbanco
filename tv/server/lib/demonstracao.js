'use strict';

/**
 * Os títulos de demonstração que a instalação cadastra (server/seed.js): os curtas do Blender
 * Studio e os filmes e séries fictícios de reserva.
 *
 * Eles existem para a plataforma não abrir vazia, mas não são o catálogo da operação. Numa
 * instalação com canais ao vivo, as fileiras automáticas da tela inicial ("Top 10 de hoje",
 * "Novidades"…) ficavam cheias deles — no PC, abaixo da vitrine dos canais, o assinante via
 * "Top 10" de curtas que ninguém escolheu oferecer. A tela inicial passa a deixá-los de fora;
 * quando a operação cadastrar títulos próprios, as fileiras voltam sozinhas com eles.
 *
 * Eles continuam em Filmes e Séries (o catálogo inteiro) e no que a própria pessoa fez com
 * eles ("Continuar assistindo", "Minha lista"). Fileira escolhida à mão no painel também fica.
 *
 * A lista é pelo nome, como o seed grava (o endereço do título sai do nome).
 */

const { slug } = require('../db');

const NOMES = [
  // Curtas do Blender Studio (FILMES_REAIS e SERIES_REAIS no seed)
  'Charge', 'Wing It!', 'Sprite Fright', 'Spring', 'Hero', 'Agente 327: Operação Barbearia', 'Cosmos Laundromat',
  'Meio Copo', 'Caminandes',
  // Filmes e séries de reserva (sem internet na instalação)
  'A Noite do Sertão', 'Capital Sul', 'Último Trem para Olinda', 'Maré Alta', 'O Vale dos Inventores', 'Samba no Asfalto',
  'Linha de Frente', 'Serra da Garoa', 'Praia Grande', 'Carnaval Fora de Época', 'Pantanal Secreto', 'Noite de São João',
  'O Último Ônibus', 'Cerrado em Chamas', 'Minha Rua, Meu Time', 'Hotel Beira-Mar',
  'Capital Norte', 'Cozinha de Bairro', 'Plantão 24h', 'Mata Adentro', 'Clube da Esquina', 'Fronteira Seca',
];

const SLUGS = new Set(NOMES.map((n) => slug(n)));

/** Este título é um dos de demonstração da instalação? (pelo endereço, que sai do nome) */
const ehDemonstracao = (titulo) => SLUGS.has(String(titulo?.slug ?? ''));

module.exports = { ehDemonstracao, NOMES };
