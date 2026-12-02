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
// Ficou Marcado — multi-clientes com painel master.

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
# Multi-clientes (padrão): painel master + um banco por salão. Use SALAO_MULTI=0 para um salão só.
SALAO_MULTI=1
# Usuário do painel master, criado no primeiro acesso.
SALAO_MASTER_EMAIL=master@ficoumarcado.com.br
SALAO_MASTER_SENHA=${senhaAdmin}
SALAO_MASTER_NOME=Master Ficou Marcado
# Contato mostrado em "Precisa de ajuda?" no login (também ajustável no painel master).
# SALAO_SUPORTE=WhatsApp (11) 4000-0000
# Atrás de Nginx/Apache/Caddy: confia no proxy para obter o IP e o protocolo reais.
SALAO_TRUST_PROXY=1
# Fuso do salão (agenda e lembretes).
SALAO_FUSO=America/Sao_Paulo
# Evolution API (opcional aqui: também se configura pelo menu WhatsApp).
# EVOLUTION_URL=https://evolution.seudominio.com.br
# EVOLUTION_APIKEY=
# EVOLUTION_INSTANCIA=salao
# Bancos de dados em ./data (master.db e saloes/<id>.db). Faça cópia desta pasta.
# SALAO_DADOS=/caminho/para/data
`;
fs.writeFileSync(path.join(pasta, '.env'), env, { mode: 0o600 });
fs.copyFileSync(path.join(raiz, 'scripts', 'LEIA-ME.txt'), path.join(pasta, 'LEIA-ME.txt'));
fs.mkdirSync(path.join(pasta, 'data'), { recursive: true });

const zip = path.join(saida, 'salao-barbearia.zip');
execFileSync('zip', ['-qr', zip, 'salao'], { cwd: saida });
console.log(`Pacote: ${zip}`);
console.log(`Senha inicial do painel master (master@ficoumarcado.com.br): ${senhaAdmin}`);
