'use strict';

/** Permissões por perfil, verificadas no servidor em cada rota. Esconder um botão na tela não substitui esta tabela. */
const PERFIS = {
  admin: 'Administrador',
  analista: 'Analista de segurança',
  consulta: 'Consulta',
};

const TODOS = Object.keys(PERFIS);
const P = {
  'painel.ver': TODOS,
  'clientes.ver': TODOS,
  'clientes.editar': ['admin', 'analista'],
  'alvos.ver': TODOS,
  'alvos.editar': ['admin', 'analista'],
  'autorizacoes.ver': TODOS,
  'autorizacoes.registrar': ['admin'],
  'scans.ver': TODOS,
  'scans.executar': ['admin', 'analista'],
  'achados.ver': TODOS,
  'achados.triar': ['admin', 'analista'],
  'escudo.ver': TODOS,
  'escudo.operar': ['admin', 'analista'],
  'escudo.configurar': ['admin'],
  'usuarios.gerenciar': ['admin'],
  'auditoria.ver': ['admin'],
};

const pode = (perfil, permissao) => Boolean(P[permissao]?.includes(perfil));
const permissoesDo = (perfil) => Object.keys(P).filter((p) => pode(perfil, p));

module.exports = { PERFIS, pode, permissoesDo };
