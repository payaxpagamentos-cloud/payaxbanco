'use strict';

// Gera o pacote de instalação: <saída>/salao-barbearia.zip com a pasta salao/ pronta para enviar ao servidor
// (código, dependências de produção já instaladas, .env com segredos novos e LEIA-ME).
// Uso: node scripts/empacotar.js [pasta de saída]   (padrão: dist)

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const raiz = path.join(__dirname, '..');
const saida = path.resolve(process.argv[2] || path.join(raiz, 'dist'));
const pasta = path.join(saida, 'salao');

fs.rmSync(saida, { recursive: true, force: true });
fs.mkdirSync(pasta, { recursive: true });
for (const item of ['server', 'public', 'package.json', 'package-lock.json', 'Dockerfile', 'README.md']) {
  fs.cpSync(path.join(raiz, item), path.join(pasta, item), { recursive: true });
}
execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: pasta, stdio: 'inherit' });

const senhaAdmin = crypto.randomBytes(12).toString('base64url');
const env = `# Salão & Barbearia — configuração do servidor
NODE_ENV=production
PORT=3400
# Endereço do sistema: https://SEU-DOMINIO/salao/  (vazio = raiz do domínio)
SALAO_BASE_PATH=/salao
# Segredo das sessões (gerado agora). Não compartilhe e não troque depois de instalado.
SALAO_SECRET=${crypto.randomBytes(32).toString('hex')}
# Administrador, criado no primeiro acesso.
SALAO_ADMIN_EMAIL=admin@salao.com.br
SALAO_ADMIN_SENHA=${senhaAdmin}
SALAO_ADMIN_NOME=Administrador
# Atrás de Nginx/Apache/Caddy: confia no proxy para obter o IP e o protocolo reais.
SALAO_TRUST_PROXY=1
# Fuso do salão (agenda e lembretes).
SALAO_FUSO=America/Sao_Paulo
# Evolution API (opcional aqui: também se configura pelo menu WhatsApp).
# EVOLUTION_URL=https://evolution.seudominio.com.br
# EVOLUTION_APIKEY=
# EVOLUTION_INSTANCIA=salao
# Banco de dados em ./data (faça cópia desta pasta).
# SALAO_DB=/caminho/para/salao.db
`;
fs.writeFileSync(path.join(pasta, '.env'), env, { mode: 0o600 });
fs.copyFileSync(path.join(raiz, 'scripts', 'LEIA-ME.txt'), path.join(pasta, 'LEIA-ME.txt'));
fs.mkdirSync(path.join(pasta, 'data'), { recursive: true });

const zip = path.join(saida, 'salao-barbearia.zip');
execFileSync('zip', ['-qr', zip, 'salao'], { cwd: saida });
console.log(`Pacote: ${zip}`);
console.log(`Senha inicial do administrador (admin@salao.com.br): ${senhaAdmin}`);
