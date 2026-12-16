/*
 * Monta a pasta www/ do app a partir da Área do Cliente (cliente/ e comum/), sem copiar à mão:
 * o app usa as mesmas telas do site. Endereço da API: PAYAX_APP_API ou https://payax.com.br/cliente.
 *
 *   npm run montar                                   (produção)
 *   PAYAX_APP_API=http://192.168.0.10:3600/cliente npm run montar   (teste com servidor local)
 */
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const aqui = dirname(fileURLToPath(import.meta.url));
const app = join(aqui, '..');
const sistema = join(app, '..');
const www = join(app, 'www');
const base = String(process.env.PAYAX_APP_API || 'https://payax.com.br/cliente').replace(/\/+$/, '');
if (!/^https:\/\//.test(base) && !process.env.PAYAX_APP_API) throw new Error('Endereço da API precisa ser https.');
const origemApi = new URL(base).origin;

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
// As telas ficam na raiz do app; "../comum/..." nas telas cai em /comum/, como no servidor.
cpSync(join(sistema, 'cliente'), www, { recursive: true });
cpSync(join(sistema, 'comum'), join(www, 'comum'), { recursive: true });
rmSync(join(www, 'app.webmanifest'), { force: true });

await build({
  entryPoints: [join(app, 'fonte', 'nativo.js')],
  bundle: true, format: 'iife', target: ['safari15', 'chrome100'], minify: true, legalComments: 'none',
  define: { __PAYAX_BASE__: JSON.stringify(base) },
  outfile: join(www, 'nativo.js'),
});
cpSync(join(app, 'fonte', 'nativo.css'), join(www, 'nativo.css'));

const csp = [`default-src 'self'`, `img-src 'self' data: blob:`, `style-src 'self' 'unsafe-inline'`, `font-src 'self'`,
  `script-src 'self'`, `connect-src 'self' ${origemApi}`, `base-uri 'self'`, `form-action 'none'`].join('; ');
let html = readFileSync(join(www, 'index.html'), 'utf8');
const trocar = (de, para) => { if (!html.includes(de)) throw new Error(`index.html mudou: não achei ${de}`); html = html.replace(de, para); };
trocar('<html lang="pt-BR"', '<html lang="pt-BR" data-app="nativo"');
trocar('content="width=device-width, initial-scale=1"', 'content="width=device-width, initial-scale=1, viewport-fit=cover"');
trocar('  <link rel="manifest" href="app.webmanifest">\n', '');
trocar('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`);
trocar('<script type="module" src="js/app.js"></script>',
  '<link rel="stylesheet" href="nativo.css">\n  <script src="nativo.js"></script>\n  <script type="module" src="js/app.js"></script>');
writeFileSync(join(www, 'index.html'), html);

if (!existsSync(join(www, 'comum', 'api.js'))) throw new Error('comum/api.js não foi copiado.');
console.log(`www/ montada. API: ${base}`);
