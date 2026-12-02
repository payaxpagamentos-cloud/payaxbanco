// Contas de e-mail pelo terminal do servidor (o mesmo que o menu "E-mails" do painel).
// Uso: lktech-email listar | criar NOME | senha EMAIL | remover EMAIL
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { openStore } from '../server/store.mjs';
import { configEmail, criarEmail, senhaEmail, removerEmail, listarEmails, exportarEmail } from '../server/email.mjs';

const [acao, alvo] = process.argv.slice(2);
const cfg = configEmail();
let mudo = false;
const saida = new Writable({ write(c, e, cb) { if (!mudo) process.stdout.write(c, e); cb(); } });
const rl = createInterface({ input: process.stdin, output: saida, terminal: Boolean(process.stdin.isTTY) });
async function pedirSenha() {
  if (process.env.LK_EMAIL_PASSWORD) return process.env.LK_EMAIL_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('Use um terminal interativo para digitar a senha.');
  const ler = async texto => { const p = rl.question(texto); mudo = true; const v = await p; mudo = false; process.stdout.write('\n'); return v; };
  const a = await ler('Senha (mínimo de 8 caracteres; não aparece na tela): '), b = await ler('Repita a senha: ');
  if (a !== b) throw new Error('As senhas não conferem.');
  return a;
}
const store = openStore();
try {
  if (!cfg.ativo) throw new Error('O servidor de e-mail não está configurado (EMAIL_DOMAIN e EMAIL_DIR).');
  if (acao === 'listar') { const l = listarEmails(store); console.log(l.length ? l.map(c => `${c.email}  (criado em ${new Date(c.created_at).toLocaleDateString('pt-BR')})`).join('\n') : 'Nenhum e-mail criado.'); }
  else if (acao === 'criar' && alvo) console.log('E-mail criado: ' + criarEmail(store, cfg, alvo, await pedirSenha()));
  else if (acao === 'senha' && alvo) { senhaEmail(store, cfg, alvo, await pedirSenha()); console.log('Senha trocada.'); }
  else if (acao === 'remover' && alvo) { removerEmail(store, cfg, alvo); console.log('E-mail removido.'); }
  else if (acao === 'exportar') { exportarEmail(store, cfg); console.log('Arquivos do servidor de e-mail atualizados.'); }
  else console.log(`Uso:\n  lktech-email listar\n  lktech-email criar NOME        (ex.: contato  ->  contato@${cfg.dominio || 'dominio'})\n  lktech-email senha EMAIL\n  lktech-email remover EMAIL`);
} catch (e) { mudo = false; console.error(e.message); process.exitCode = 1; }
finally { rl.close(); store.db.close(); }
