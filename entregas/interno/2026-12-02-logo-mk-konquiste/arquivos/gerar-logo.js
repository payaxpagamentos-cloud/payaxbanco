const fs = require('fs');
const path = require('path');
const OUT = process.argv[2];
const fonte = fs.readFileSync('/home/user/payaxbanco/agencia/public/fonts/manrope.woff2').toString('base64');
const AM = '#F5C400', PR = '#141414';
const estilo = (cor) => `<style>@font-face{font-family:M;src:url(data:font/woff2;base64,${fonte}) format('woff2');font-weight:200 800}text{font-family:M,sans-serif}</style>`;

// tx: cor do texto principal (preto no fundo claro, branco no escuro)
const opcoes = {
  // 1. Clássico: anel amarelo como o logo atual, MK dentro, "Konquiste" ao lado, MARKETING entre linhas amarelas
  'opcao-1-classico': (tx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 400">${estilo()}
    <circle cx="200" cy="200" r="150" fill="none" stroke="${AM}" stroke-width="26"/>
    <path d="M300 312 L372 372" stroke="${AM}" stroke-width="26" stroke-linecap="round"/>
    <text x="200" y="246" text-anchor="middle" font-size="138" font-weight="800" fill="${tx}" letter-spacing="-6">M<tspan fill="${AM}">K</tspan></text>
    <text x="410" y="236" font-size="150" font-weight="800" fill="${tx}" letter-spacing="-4">Konquiste</text>
    <line x1="414" y1="300" x2="520" y2="300" stroke="${AM}" stroke-width="5"/>
    <text x="795" y="314" text-anchor="middle" font-size="40" font-weight="600" fill="${tx}" letter-spacing="22">MARKETING</text>
    <line x1="1070" y1="300" x2="1176" y2="300" stroke="${AM}" stroke-width="5"/></svg>`,
  // 2. Selo: círculo amarelo cheio com MK preto, KONQUISTE em caixa alta
  'opcao-2-selo': (tx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 400">${estilo()}
    <circle cx="200" cy="200" r="160" fill="${AM}"/>
    <text x="200" y="250" text-anchor="middle" font-size="150" font-weight="800" fill="${PR}" letter-spacing="-8">MK</text>
    <text x="410" y="222" font-size="124" font-weight="800" fill="${tx}" letter-spacing="6">KONQUISTE</text>
    <text x="414" y="296" font-size="46" font-weight="700" fill="${AM}" letter-spacing="30">MARKETING</text></svg>`,
  // 3. Moderno: quadrado arredondado preto com MK amarelo, nome numa linha
  'opcao-3-moderno': (tx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 400">${estilo()}
    <rect x="50" y="50" width="300" height="300" rx="70" fill="${PR}" stroke="${tx === PR ? 'none' : AM}" stroke-width="${tx === PR ? 0 : 6}"/>
    <text x="200" y="252" text-anchor="middle" font-size="150" font-weight="800" fill="${AM}" letter-spacing="-8">MK</text>
    <rect x="96" y="290" width="208" height="14" rx="7" fill="${AM}"/>
    <text x="396" y="226" font-size="112" font-weight="800" fill="${tx}" letter-spacing="-3"><tspan fill="${AM}">MK </tspan>Konquiste</text>
    <text x="400" y="292" font-size="31" font-weight="600" fill="${tx}" opacity=".75" letter-spacing="9">MARKETING QUE CONQUISTA</text></svg>`,
};
for (const [nome, svg] of Object.entries(opcoes)) {
  fs.writeFileSync(path.join(OUT, `${nome}.svg`), svg(PR));
  fs.writeFileSync(path.join(OUT, `${nome}-fundo-escuro.svg`), svg('#FFFFFF'));
}
// Ícones quadrados (perfil do Instagram, favicon)
const icone = {
  'icone-1-classico': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${estilo()}<rect width="400" height="400" fill="#fff"/><circle cx="200" cy="200" r="150" fill="none" stroke="${AM}" stroke-width="26"/><text x="200" y="246" text-anchor="middle" font-size="138" font-weight="800" fill="${PR}" letter-spacing="-6">M<tspan fill="${AM}">K</tspan></text></svg>`,
  'icone-2-selo': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${estilo()}<rect width="400" height="400" fill="${PR}"/><circle cx="200" cy="200" r="160" fill="${AM}"/><text x="200" y="250" text-anchor="middle" font-size="150" font-weight="800" fill="${PR}" letter-spacing="-8">MK</text></svg>`,
  'icone-3-moderno': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${estilo()}<rect width="400" height="400" fill="${PR}"/><text x="200" y="252" text-anchor="middle" font-size="150" font-weight="800" fill="${AM}" letter-spacing="-8">MK</text><rect x="96" y="290" width="208" height="14" rx="7" fill="${AM}"/></svg>`,
};
for (const [nome, svg] of Object.entries(icone)) fs.writeFileSync(path.join(OUT, `${nome}.svg`), svg);
console.log('ok');
