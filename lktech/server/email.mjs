// Contas de e-mail (caixas @dominio) gerenciadas pelo painel.
// O site guarda as contas no próprio banco e exporta três arquivos para o servidor de e-mail:
//   dovecot-users  (login e senha, formato passwd-file do Dovecot, senha em SHA512-CRYPT)
//   vmailbox       (caixas que o Postfix aceita receber)
//   virtual        (apelidos: postmaster@ e abuse@ vão para a primeira conta)
// Um serviço do sistema (lktech-email-sync) copia esses arquivos para o Postfix/Dovecot quando mudam.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { HttpError } from './validation.mjs';

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ORDEM = [[0, 21, 42], [22, 43, 1], [44, 2, 23], [3, 24, 45], [25, 46, 4], [47, 5, 26], [6, 27, 48], [28, 49, 7], [50, 8, 29], [9, 30, 51], [31, 52, 10], [53, 11, 32], [12, 33, 54], [34, 55, 13], [56, 14, 35], [15, 36, 57], [37, 58, 16], [59, 17, 38], [18, 39, 60], [40, 61, 19], [62, 20, 41]];
const sha = (...partes) => { const h = createHash('sha512'); for (const p of partes) h.update(p); return h.digest(); };
const repetir = (bloco, tamanho) => { const out = Buffer.alloc(tamanho); for (let i = 0; i < tamanho; i += 64) bloco.copy(out, i, 0, Math.min(64, tamanho - i)); return out; };

// SHA512-CRYPT ($6$), o mesmo algoritmo do crypt(3) do Linux, entendido pelo Dovecot.
export function sha512crypt(senha, sal = null, rodadas = 20000) {
  const P = Buffer.from(String(senha), 'utf8');
  const salTexto = sal ?? Array.from(randomBytes(16), b => ITOA64[b & 63]).join('');
  const S = Buffer.from(salTexto.slice(0, 16), 'utf8');
  const B = sha(P, S, P);
  const a = createHash('sha512'); a.update(P); a.update(S);
  let i; for (i = P.length; i > 64; i -= 64) a.update(B); a.update(B.subarray(0, i));
  for (i = P.length; i > 0; i >>= 1) a.update(i & 1 ? B : P);
  let C = a.digest();
  const dp = createHash('sha512'); for (i = 0; i < P.length; i++) dp.update(P); const Pl = repetir(dp.digest(), P.length);
  const ds = createHash('sha512'); for (i = 0; i < 16 + C[0]; i++) ds.update(S); const Sl = repetir(ds.digest(), S.length);
  for (let r = 0; r < rodadas; r++) {
    const h = createHash('sha512');
    h.update(r & 1 ? Pl : C); if (r % 3) h.update(Sl); if (r % 7) h.update(Pl); h.update(r & 1 ? C : Pl);
    C = h.digest();
  }
  const b64 = (b2, b1, b0, n) => { let w = (b2 << 16) | (b1 << 8) | b0, s = ''; while (n-- > 0) { s += ITOA64[w & 63]; w >>= 6; } return s; };
  let hash = ORDEM.map(([x, y, z]) => b64(C[x], C[y], C[z], 4)).join('') + b64(0, 0, C[63], 2);
  return `$6$${rodadas === 5000 ? '' : `rounds=${rodadas}$`}${S.toString('utf8')}$${hash}`;
}

const NOME = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
export const LIMITE_CONTAS = 300;

export function configEmail(env = process.env) {
  const dominio = String(env.EMAIL_DOMAIN || '').trim().toLowerCase();
  const pasta = env.EMAIL_DIR ? resolve(env.EMAIL_DIR) : '';
  const ativo = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dominio) && !!pasta;
  return { ativo, dominio, pasta, webmail: ativo ? `https://mail.${dominio}` : '' };
}

function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < 8 || senha.length > 128) throw new HttpError(400, 'Use uma senha entre 8 e 128 caracteres.');
  if (/[\s:]/.test(senha)) throw new HttpError(400, 'A senha não pode ter espaços nem dois-pontos.');
}

export function criarEmail(store, cfg, nome, senha) {
  if (!cfg.ativo) throw new HttpError(409, 'O servidor de e-mail ainda não foi instalado.');
  nome = String(nome || '').trim().toLowerCase().replace(new RegExp(`@${cfg.dominio.replace(/\./g, '\\.')}$`), '');
  if (!NOME.test(nome) || nome.includes('..')) throw new HttpError(400, 'Use no nome só letras minúsculas, números, ponto, hífen ou sublinhado (ex.: contato, joao.silva).');
  validarSenha(senha);
  const email = `${nome}@${cfg.dominio}`;
  if (store.db.prepare('SELECT 1 FROM email_contas WHERE email=?').get(email)) throw new HttpError(409, 'Esse e-mail já existe.');
  if (store.db.prepare('SELECT COUNT(*) n FROM email_contas').get().n >= LIMITE_CONTAS) throw new HttpError(400, `Limite de ${LIMITE_CONTAS} contas atingido.`);
  store.db.prepare('INSERT INTO email_contas(email,hash,created_at) VALUES(?,?,?)').run(email, sha512crypt(senha), new Date().toISOString());
  exportarEmail(store, cfg);
  return email;
}

export function senhaEmail(store, cfg, email, senha) {
  validarSenha(senha);
  const r = store.db.prepare('UPDATE email_contas SET hash=? WHERE email=?').run(sha512crypt(senha), String(email).toLowerCase());
  if (!r.changes) throw new HttpError(404, 'E-mail não encontrado.');
  exportarEmail(store, cfg);
}

export function removerEmail(store, cfg, email) {
  const r = store.db.prepare('DELETE FROM email_contas WHERE email=?').run(String(email).toLowerCase());
  if (!r.changes) throw new HttpError(404, 'E-mail não encontrado.');
  exportarEmail(store, cfg);
}

// Auditoria ("olho"): o administrador do painel abre qualquer caixa no webmail com a senha de auditoria.
// Cada abertura fica registrada. Pelo login de auditoria não é possível enviar e-mails (o servidor recusa).
export const USUARIO_AUDITORIA = 'auditoria';
export function definirSenhaAuditoria(store, cfg, senha) {
  if (!cfg.ativo) throw new HttpError(409, 'O servidor de e-mail ainda não foi instalado.');
  validarSenha(senha);
  store.db.prepare("INSERT INTO email_config(chave,valor) VALUES('auditoria',?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor").run(sha512crypt(senha));
  exportarEmail(store, cfg);
}
export const auditoriaConfigurada = store => !!store.db.prepare("SELECT 1 FROM email_config WHERE chave='auditoria'").get();
export function abrirCaixa(store, cfg, adminEmail, email) {
  email = String(email).toLowerCase();
  if (!auditoriaConfigurada(store)) throw new HttpError(409, 'Defina primeiro a senha de auditoria.');
  if (!store.db.prepare('SELECT 1 FROM email_contas WHERE email=?').get(email)) throw new HttpError(404, 'E-mail não encontrado.');
  store.db.prepare('INSERT INTO email_auditoria(admin,caixa,created_at) VALUES(?,?,?)').run(adminEmail, email, new Date().toISOString());
  store.db.prepare('DELETE FROM email_auditoria WHERE id NOT IN (SELECT id FROM email_auditoria ORDER BY id DESC LIMIT 500)').run();
  return `${cfg.webmail}/?_task=login&_user=${encodeURIComponent(`${email}*${USUARIO_AUDITORIA}`)}`;
}
export const listarAuditoria = store => store.db.prepare('SELECT admin,caixa,created_at FROM email_auditoria ORDER BY id DESC LIMIT 50').all();

export const listarEmails = store => store.db.prepare('SELECT email,created_at FROM email_contas ORDER BY email').all();

// Grava os arquivos de uma vez (arquivo temporário + troca), e por último o aviso "sync".
export function exportarEmail(store, cfg) {
  if (!cfg.ativo) return;
  mkdirSync(cfg.pasta, { recursive: true, mode: 0o750 });
  const contas = store.db.prepare('SELECT email,hash FROM email_contas ORDER BY created_at, email').all();
  const gravar = (nome, texto) => { const alvo = resolve(cfg.pasta, nome), tmp = alvo + '.tmp'; writeFileSync(tmp, texto, { mode: 0o640 }); renameSync(tmp, alvo); };
  gravar('dovecot-users', contas.map(c => `${c.email}:{SHA512-CRYPT}${c.hash}`).join('\n') + (contas.length ? '\n' : ''));
  gravar('vmailbox', contas.map(c => `${c.email} OK`).join('\n') + (contas.length ? '\n' : ''));
  const existentes = new Set(contas.map(c => c.email)), destino = contas[0]?.email;
  const apelidos = destino ? ['postmaster', 'abuse', 'dmarc', 'root'].map(n => `${n}@${cfg.dominio}`).filter(e => !existentes.has(e)).map(e => `${e} ${destino}`) : [];
  gravar('virtual', apelidos.join('\n') + (apelidos.length ? '\n' : ''));
  const mestre = store.db.prepare("SELECT valor FROM email_config WHERE chave='auditoria'").get();
  // só IMAP (arquivo master-users.imap no servidor) e só a partir do próprio servidor (webmail)
  gravar('dovecot-master', mestre ? `${USUARIO_AUDITORIA}:{SHA512-CRYPT}${mestre.valor}::::::allow_nets=127.0.0.1/32\n` : '');
  gravar('sync', new Date().toISOString() + '\n');
}

export const emailInstalado = cfg => cfg.ativo && existsSync(cfg.pasta);
