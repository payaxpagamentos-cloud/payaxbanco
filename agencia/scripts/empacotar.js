'use strict';

// Gera o pacote de instalação: <saída>/agencia.zip com a pasta agencia/ pronta para enviar ao servidor
// (código, dependências de produção já instaladas, .env com segredos novos, a pasta de entregas e o LEIA-ME).
// Uso: node scripts/empacotar.js [pasta de saída]   (padrão: dist)

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const raiz = path.join(__dirname, '..');
const saida = path.resolve(process.argv[2] || path.join(raiz, 'dist'));
const pasta = path.join(saida, 'agencia');

fs.rmSync(saida, { recursive: true, force: true });
fs.mkdirSync(pasta, { recursive: true });
for (const item of ['server', 'public', 'package.json', 'package-lock.json', 'Dockerfile', 'README.md']) {
  fs.cpSync(path.join(raiz, item), path.join(pasta, item), { recursive: true });
}
// Dependências só de produção (todas em JavaScript: o mesmo pacote serve para Linux e Windows).
execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: pasta, stdio: 'inherit' });

// Entregas atuais dos robôs (a Sala de Operação lê esta pasta).
const entregas = path.join(raiz, '..', 'entregas');
if (fs.existsSync(entregas)) fs.cpSync(entregas, path.join(pasta, 'entregas'), { recursive: true });
else fs.mkdirSync(path.join(pasta, 'entregas'), { recursive: true });

// Administração: AGENCIA_ADMIN_EMAIL / AGENCIA_ADMIN_SENHA / AGENCIA_ADMIN_NOME no ambiente de quem empacota; sem eles, senha nova.
const emailAdmin = process.env.AGENCIA_ADMIN_EMAIL || 'admin@agencia.com.br';
const senhaAdmin = process.env.AGENCIA_ADMIN_SENHA || crypto.randomBytes(12).toString('base64url');
const nomeAdmin = process.env.AGENCIA_ADMIN_NOME || 'Administração';
if (senhaAdmin.length < 12) throw new Error('AGENCIA_ADMIN_SENHA deve ter pelo menos 12 caracteres (o servidor recusa senha menor em produção).');
const basePath = process.env.AGENCIA_BASE_PATH ?? '/agencia';
const env = `# Konquiste Soluções — Portal da Agência — configuração do servidor
NODE_ENV=production
PORT=3500
# Endereço do portal: https://SEU-DOMINIO${basePath || ''}/   (vazio = raiz de um domínio ou subdomínio próprio)
AGENCIA_BASE_PATH=${basePath}
# Segredo das sessões (gerado agora). Não compartilhe e não troque depois de instalado.
AGENCIA_SECRET=${crypto.randomBytes(32).toString('hex')}
# Administração (a dona da agência: confirma recargas e aprova), criada no primeiro acesso.
AGENCIA_ADMIN_EMAIL=${emailAdmin}
AGENCIA_ADMIN_SENHA=${senhaAdmin}
AGENCIA_ADMIN_NOME=${nomeAdmin}
# Chave da API dos robôs (métricas e Sala de Operação). Use a mesma em AGENCIA_API_KEY onde o Claude roda.
AGENCIA_API_KEY=${crypto.randomBytes(24).toString('base64url')}
# Pasta das entregas dos robôs, lida pela Sala de Operação.
AGENCIA_ENTREGAS_DIR=./entregas
# Atrás de Nginx/Apache: confia no proxy para obter o IP real dos acessos.
AGENCIA_TRUST_PROXY=1
# PIX que recebe as recargas (também dá para preencher depois em Configurações).
AGENCIA_PIX_CHAVE=
AGENCIA_PIX_RECEBEDOR=
AGENCIA_PIX_CIDADE=
# Banco de dados em ./data (faça cópia desta pasta).
# AGENCIA_DB=/caminho/para/agencia.db
`;
fs.writeFileSync(path.join(pasta, '.env'), env, { mode: 0o600 });
fs.copyFileSync(path.join(raiz, 'scripts', 'LEIA-ME.txt'), path.join(pasta, 'LEIA-ME.txt'));
fs.mkdirSync(path.join(pasta, 'data'), { recursive: true });

// Versão: data + commit, gravada no pacote (aparece em /api/publico).
let commit = 'sem-git';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: raiz }).toString().trim(); } catch { /* fora do git */ }
const versao = `${new Date().toISOString().slice(0, 10)}-${commit}`;
fs.writeFileSync(path.join(pasta, 'server', 'versao.json'), `${JSON.stringify({ versao })}\n`);

const zip = path.join(saida, 'agencia.zip');
execFileSync('zip', ['-qr', zip, 'agencia'], { cwd: saida });
console.log(`Pacote completo (instalação nova): ${zip} (versão ${versao})`);

// Pacote só de atualização: código (server e public), package*.json e o LEIA-ME da atualização.
// Não leva .env, data (banco), entregas nem node_modules: nada do que já está no servidor é apagado.
fs.copyFileSync(path.join(raiz, 'scripts', 'LEIA-ME-ATUALIZACAO.txt'), path.join(pasta, 'LEIA-ME-ATUALIZACAO.txt'));
const zipAtualizacao = path.join(saida, `atualizacao-agencia-${versao}.zip`);
execFileSync('zip', ['-qr', zipAtualizacao, 'agencia/server', 'agencia/public', 'agencia/package.json', 'agencia/package-lock.json', 'agencia/LEIA-ME-ATUALIZACAO.txt'], { cwd: saida });
console.log(`Atualização: ${zipAtualizacao} (${Math.round(fs.statSync(zipAtualizacao).size / 1024)} KB)`);
console.log(`Endereço: ${process.env.AGENCIA_ENDERECO || `https://SEU-DOMINIO${basePath}`}/`);
console.log(`Administração: ${emailAdmin}${process.env.AGENCIA_ADMIN_SENHA ? '' : ` · senha inicial: ${senhaAdmin}`}`);
