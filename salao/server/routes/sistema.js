'use strict';

const express = require('express');
const { permitir } = require('../auth');
const { lerConfig, salvarConfig, auditar, PADROES } = require('../db');
const { ErroNegocio } = require('../lib/erros');

// Chaves que a tela de configurações pode alterar (a chave da Evolution e o token do webhook ficam de fora).
const EDITAVEIS = ['salao_nome', 'salao_endereco', 'salao_telefone', 'intervalo_agenda_min', 'antecedencia_min', 'dias_agendamento', 'formas_pagamento',
  'robo_ativo', 'confirmar_automatico', 'avisar_agendamento', 'lembrete_ativo', 'lembrete_horas', 'pos_atendimento_ativo',
  'encaixe_whatsapp', 'falta_automatica', 'falta_tolerancia_min', 'msg_encaixe_pedido', 'msg_encaixe_aprovado', 'msg_encaixe_recusado', 'msg_falta',
  'msg_boas_vindas', 'msg_confirmacao', 'msg_lembrete', 'msg_cancelamento', 'msg_pos_atendimento', 'msg_pontos',
  'modulo_fidelidade', 'fidelidade_pontos_por_real', 'fidelidade_avisar', 'modulo_assinatura', 'assinatura_tolerancia_dias', 'assinatura_comissao'];
const NUMERICAS = { intervalo_agenda_min: [5, 120], antecedencia_min: [0, 2880], dias_agendamento: [1, 90], lembrete_horas: [1, 72], falta_tolerancia_min: [5, 120], fidelidade_pontos_por_real: [0, 100], assinatura_tolerancia_dias: [0, 60] };
const BOOLEANAS = ['encaixe_whatsapp', 'falta_automatica', 'robo_ativo', 'confirmar_automatico', 'avisar_agendamento', 'lembrete_ativo', 'pos_atendimento_ativo', 'modulo_fidelidade', 'fidelidade_avisar', 'modulo_assinatura'];

module.exports = (db) => {
  const r = express.Router();

  r.get('/configuracoes', (_req, res) => {
    const cfg = lerConfig(db);
    const publico = Object.fromEntries(EDITAVEIS.map((k) => [k, cfg[k]]));
    res.json({ ...publico, padroes: Object.fromEntries(EDITAVEIS.map((k) => [k, PADROES[k]])) });
  });

  r.put('/configuracoes', permitir('admin'), (req, res) => {
    const b = req.body ?? {};
    for (const k of EDITAVEIS) {
      if (b[k] === undefined) continue;
      let valor = String(b[k]).trim();
      if (NUMERICAS[k]) {
        const n = Number(valor);
        if (!Number.isInteger(n) || n < NUMERICAS[k][0] || n > NUMERICAS[k][1]) throw new ErroNegocio(`Valor inválido em ${k} (${NUMERICAS[k][0]} a ${NUMERICAS[k][1]}).`);
      }
      if (k === 'salao_nome' && !valor) throw new ErroNegocio('Informe o nome do salão.');
      if (valor.length > 2000) throw new ErroNegocio('Texto longo demais.');
      if (k === 'assinatura_comissao' && !['tabela', 'nenhuma'].includes(valor)) throw new ErroNegocio('Comissão da assinatura inválida.');
      if (BOOLEANAS.includes(k)) valor = b[k] === true || valor === '1' || valor === 'true' ? '1' : '0';
      salvarConfig(db, k, valor);
      if (k === 'salao_nome') db.contexto?.renomear(valor);
    }
    auditar(db, req.usuario.id, 'configuracoes.salvar', Object.keys(b).filter((k) => EDITAVEIS.includes(k)));
    res.json({ ok: true });
  });

  r.get('/auditoria', permitir('admin'), (_req, res) => res.json(db.prepare(`SELECT a.*, u.nome AS usuario_nome FROM auditoria a LEFT JOIN usuarios u ON u.id = a.usuario_id
    ORDER BY a.id DESC LIMIT 200`).all()));

  return r;
};
