'use strict';
/*
 Rastreador de Veículos — © 2026 Adriano Almeida. Todos os direitos reservados.
 Software proprietário. Uso mediante licença. É proibida a reprodução, distribuição, engenharia reversa ou
 criação de obra derivada sem autorização expressa do titular (Leis 9.609/98 e 9.610/98 — Brasil).
*/

/**
 * Arquivos guardados no cadastro: o documento do veículo (CRLV) e, do motorista, a foto, a CNH, o comprovante de endereço,
 * a foto dele com o documento e o comprovante do caução. Um arquivo por tipo (enviar outro substitui o anterior).
 * Ficam no disco do servidor, na pasta da empresa, com nome sorteado; só foto (JPEG, PNG, WEBP) ou PDF, conferidos pelo
 * conteúdo do arquivo e não pelo nome.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { agora, transacao } = require('../db');
const { ErroNegocio } = require('./erros');
const v = require('./validacao');

const TIPOS = {
  veiculo: { crlv: 'Documento do veículo (CRLV)' },
  contrato: { contrato: 'Contrato assinado' },
  motorista: { foto: 'Foto do motorista', cnh: 'CNH', endereco: 'Comprovante de endereço', foto_documento: 'Foto com o documento', caucao: 'Comprovante do caução' },
};
/** O que a documentação precisa ter para estar completa. */
const EXIGIDOS = { veiculo: ['crlv'], motorista: ['cnh', 'endereco', 'foto_documento'] };
const SO_IMAGEM = ['foto'];
const MAX_BYTES = 8_000_000;
const FORMATOS = [
  ['image/jpeg', 'jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', 'png', (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
  ['image/webp', 'webp', (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'],
  ['application/pdf', 'pdf', (b) => b.subarray(0, 5).toString() === '%PDF-'],
];
const TABELA = { veiculo: 'veiculos', motorista: 'motoristas', contrato: 'contratos' };

function donoDa(db, empresaId, dono, id) {
  v.exigir(TABELA[dono], 'Cadastro inválido.');
  const x = Number.isInteger(Number(id)) ? db.prepare(`SELECT id FROM ${TABELA[dono]} WHERE id = ? AND empresa_id = ?`).get(Number(id), empresaId) : null;
  if (!x) throw new ErroNegocio({ veiculo: 'Veículo não encontrado.', motorista: 'Motorista não encontrado.' }[dono] ?? 'Contrato não encontrado.', 404);
  return x.id;
}
function decodificar(texto, tipo) {
  const m = /^data:(?:image|application)\/[\w+.-]+;base64,(.+)$/s.exec(String(texto ?? ''));
  const b = Buffer.from(m ? m[1] : String(texto ?? ''), 'base64');
  const f = FORMATOS.find(([mime, , ok]) => b.length > 12 && ok(b) && (!SO_IMAGEM.includes(tipo) || mime !== 'application/pdf'));
  if (!f) throw new ErroNegocio(SO_IMAGEM.includes(tipo) ? 'Envie uma foto (JPEG, PNG ou WEBP).' : 'Arquivo inválido: envie uma foto (JPEG, PNG, WEBP) ou um PDF.', 422);
  if (b.length > MAX_BYTES) throw new ErroNegocio(`Arquivo grande demais (máximo ${MAX_BYTES / 1_000_000} MB).`, 422);
  return { buffer: b, mime: f[0], extensao: f[1] };
}
const caminhoDe = (arquivo) => {
  const completo = path.resolve(config.fotosDir, arquivo);
  return completo.startsWith(path.resolve(config.fotosDir) + path.sep) ? completo : null;
};
const apagarArquivo = (arquivo) => { const c = caminhoDe(arquivo); if (c) { try { fs.rmSync(c, { force: true }); } catch { /* já não existe */ } } };

/** Guarda o arquivo daquele tipo no cadastro; se já havia um, o novo entra no lugar. */
function salvar(db, empresaId, dono, donoId, d, usuarioId) {
  const id = donoDa(db, empresaId, dono, donoId);
  const tipo = v.opcao(d.tipo, 'o tipo do arquivo', Object.keys(TIPOS[dono]));
  const f = decodificar(d.arquivo, tipo);
  const pasta = path.join(config.fotosDir, String(empresaId));
  fs.mkdirSync(pasta, { recursive: true });
  const nome = `anexo-${dono}-${id}-${tipo}-${crypto.randomBytes(8).toString('hex')}.${f.extensao}`;
  fs.writeFileSync(path.join(pasta, nome), f.buffer);
  const anterior = db.prepare('SELECT id, arquivo FROM anexos WHERE empresa_id = ? AND dono = ? AND dono_id = ? AND tipo = ?').all(empresaId, dono, id, tipo);
  const novo = transacao(db, () => {
    db.prepare('DELETE FROM anexos WHERE empresa_id = ? AND dono = ? AND dono_id = ? AND tipo = ?').run(empresaId, dono, id, tipo);
    return Number(db.prepare('INSERT INTO anexos (empresa_id, dono, dono_id, tipo, arquivo, mime, tamanho, nome_original, criado_por, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(empresaId, dono, id, tipo, path.join(String(empresaId), nome), f.mime, f.buffer.length, v.opcional(d.nome, 'o nome do arquivo', 120), usuarioId ?? null, agora()).lastInsertRowid);
  });
  for (const a of anterior) apagarArquivo(a.arquivo);
  return novo;
}

const publico = (a) => ({ id: a.id, dono: a.dono, dono_id: a.dono_id, tipo: a.tipo, nome_tipo: TIPOS[a.dono]?.[a.tipo] ?? a.tipo, mime: a.mime, tamanho: a.tamanho, nome_original: a.nome_original, criado_em: a.criado_em });
function listar(db, empresaId, dono, donoId) {
  return db.prepare('SELECT * FROM anexos WHERE empresa_id = ? AND dono = ? AND dono_id = ? ORDER BY tipo').all(empresaId, dono, donoDa(db, empresaId, dono, donoId)).map(publico);
}
/** Os tipos de arquivo que cada cadastro da empresa já tem: { id do cadastro: { tipo: id do anexo } }. */
function porDono(db, empresaId, dono) {
  const mapa = {};
  for (const a of db.prepare('SELECT id, dono_id, tipo FROM anexos WHERE empresa_id = ? AND dono = ?').all(empresaId, dono)) (mapa[a.dono_id] ??= {})[a.tipo] = a.id;
  return mapa;
}
/** Todos os arquivos da empresa, com a placa ou o nome de quem é (aba Documentos). */
function todos(db, empresaId) {
  return db.prepare(`SELECT a.*, COALESCE(v.placa, vc.placa) AS placa, COALESCE(m.nome, mc.nome) AS motorista FROM anexos a LEFT JOIN veiculos v ON a.dono = 'veiculo' AND v.id = a.dono_id
    LEFT JOIN motoristas m ON a.dono = 'motorista' AND m.id = a.dono_id LEFT JOIN contratos c ON a.dono = 'contrato' AND c.id = a.dono_id
    LEFT JOIN veiculos vc ON vc.id = c.veiculo_id LEFT JOIN motoristas mc ON mc.id = c.motorista_id WHERE a.empresa_id = ? AND a.tipo <> 'foto' ORDER BY a.dono DESC, v.placa, m.nome, a.tipo`).all(empresaId)
    .map((a) => ({ ...publico(a), placa: a.placa, motorista: a.motorista }));
}
function arquivo(db, empresaId, id) {
  const a = db.prepare('SELECT * FROM anexos WHERE id = ? AND empresa_id = ?').get(Number(id), empresaId);
  const c = a ? caminhoDe(a.arquivo) : null;
  return c && fs.existsSync(c) ? { caminho: c, mime: a.mime, nome: a.nome_original } : null;
}
function excluir(db, empresaId, id) {
  const a = db.prepare('SELECT * FROM anexos WHERE id = ? AND empresa_id = ?').get(Number(id), empresaId);
  if (!a) throw new ErroNegocio('Arquivo não encontrado.', 404);
  db.prepare('DELETE FROM anexos WHERE id = ?').run(a.id);
  apagarArquivo(a.arquivo);
  return publico(a);
}
/** Ao excluir o cadastro, os arquivos dele saem do banco e do disco. */
function excluirDoDono(db, empresaId, dono, donoId) {
  const l = db.prepare('SELECT id, arquivo FROM anexos WHERE empresa_id = ? AND dono = ? AND dono_id = ?').all(empresaId, dono, Number(donoId));
  db.prepare('DELETE FROM anexos WHERE empresa_id = ? AND dono = ? AND dono_id = ?').run(empresaId, dono, Number(donoId));
  for (const a of l) apagarArquivo(a.arquivo);
}

module.exports = { TIPOS, EXIGIDOS, MAX_BYTES, salvar, listar, porDono, todos, arquivo, excluir, excluirDoDono };
