/**
 * Service worker da PLAY TECH VIP — o que faz o app instalado no celular abrir rápido
 * e não ficar em branco quando a rede oscila.
 *
 * Regras:
 *  - API (`/api/…`): sempre rede. Token, catálogo e reprodução nunca saem do cache.
 *  - Artes (capas, fotos e logos): a guardada, sem ir à rede. Cada imagem tem um número só
 *    dela e nunca muda (trocar a foto gera outro número), então a guardada é sempre a certa.
 *  - A página do app do assinante: a guardada (abre sem esperar a rede). As outras páginas:
 *    tenta a rede e, sem rede, abre a última versão guardada.
 *  - Arquivos do app (css, js, fontes, ícones): guardados na instalação.
 *  - Vídeo nunca é guardado (são arquivos grandes e com link assinado de curta validade).
 *
 * Ao publicar uma versão nova do app, mude VERSAO: o navegador troca tudo na próxima abertura.
 */

const VERSAO = 'v41';
const CASCA = `playtechvip-casca-${VERSAO}`;
// O cache das artes NÃO leva a versão no nome. Levava, e cada atualização do app jogava fora
// todas as imagens guardadas: o assinante baixava de novo fotos e logos que não tinham mudado.
const ARTES = 'playtechvip-artes-fixo-1';
// A tela inicial sozinha tem 116 logos e dezenas de fotos; com 150 o cache vivia se esvaziando.
const ARTES_MAX = 600;

const BASE = new URL('./', self.location).pathname;
const arquivo = (caminho) => new URL(caminho, self.location).pathname;

const DO_APP = [
  './',
  './index.html',
  './app.webmanifest',
  './privacidade.html',
  './termos.html',
  './css/tv.css',
  './fonts/manrope.woff2',
  './img/favicon.svg',
  './img/icone-192.png',
  './img/icone-512.png',
  // TODOS os módulos do app do assinante. A lista é conferida por teste (test/pwa.test.js):
  // módulo novo que não entre aqui faz o app instalado abrir em branco sem rede, porque o
  // primeiro `import` dele falha e derruba a cadeia inteira. Já aconteceu — faltavam sete.
  // Os `admin*` ficam de fora de propósito: o painel é outra página e não funciona sem rede.
  ...['api', 'app', 'autoplay', 'cartazes-demo', 'cartoes', 'conta', 'diagnostico', 'entrada', 'envio',
    'excluir-conta', 'inicio-tv', 'instalar', 'loja', 'login-icones', 'mascotes', 'motor-nativo', 'no-ar', 'perfis',
    'player', 'ritmo', 'titulo', 'transmitir', 'tv', 'ui', 'vigia', 'vitrine', 'zapear']
    .map((n) => `./js/${n}.js`),
].map(arquivo);
const DO_APP_SET = new Set(DO_APP);

self.addEventListener('install', (evento) => {
  evento.waitUntil((async () => {
    const cache = await caches.open(CASCA);
    // addAll falha inteiro se um arquivo faltar: guarda um a um para a instalação não quebrar.
    await Promise.all(DO_APP.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter((n) => n.startsWith('playtechvip-') && n !== CASCA && n !== ARTES).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

/** Mantém o cache de artes num tamanho razoável (as mais antigas saem primeiro). */
async function aparar(nome, maximo) {
  const cache = await caches.open(nome);
  const chaves = await cache.keys();
  if (chaves.length <= maximo) return;
  await Promise.all(chaves.slice(0, chaves.length - maximo).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (evento) => {
  const req = evento.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const caminho = url.pathname;
  const api = caminho.startsWith(`${BASE}api/`);

  // Artes: a guardada, e só vai à rede quando não tem. (Antes ia à rede SEMPRE, "para atualizar
  // por trás": a cada visita o celular baixava de novo todas as imagens que já tinha, disputando
  // a rede com as que faltavam. Como a imagem de um número nunca muda, não há o que atualizar.)
  if (api && caminho.startsWith(`${BASE}api/arte/`)) {
    evento.respondWith((async () => {
      const cache = await caches.open(ARTES);
      const guardada = await cache.match(req);
      if (guardada) return guardada;
      const resposta = await fetch(req);
      // Só guarda resposta inteira e DEFINITIVA: 206 é pedaço de arquivo, e a resposta sem
      // "immutable" é o original entregue enquanto o servidor ainda prepara a versão menor.
      if (resposta.status === 200 && /immutable/.test(resposta.headers.get('cache-control') ?? '')) cache.put(req, resposta.clone()).then(() => aparar(ARTES, ARTES_MAX)).catch(() => {});
      return resposta;
    })());
    return;
  }

  // Resto da API, vídeo e listas ao vivo: rede, sempre.
  if (api) return;

  // A página do app do assinante: a guardada, na hora. É o que faz o app abrir sem esperar a
  // internet (com internet ruim, só essa ida ao servidor custava quase meio segundo). A versão
  // nova da página chega como os demais arquivos do app: com o service worker novo.
  if (req.mode === 'navigate' && (caminho === BASE || caminho === `${BASE}index.html`)) {
    evento.respondWith((async () => {
      const cache = await caches.open(CASCA);
      const guardada = (await cache.match(arquivo('./'))) ?? (await cache.match(arquivo('./index.html')));
      if (guardada) return guardada;
      try {
        return await fetch(req);
      } catch {
        return Response.error();
      }
    })());
    return;
  }

  // As outras páginas (painel, política de privacidade…): rede primeiro, cache como rede de segurança.
  if (req.mode === 'navigate') {
    evento.respondWith((async () => {
      try {
        return await fetch(req);
      } catch {
        const cache = await caches.open(CASCA);
        return (await cache.match(req)) ?? (await cache.match(arquivo('./'))) ?? Response.error();
      }
    })());
    return;
  }

  // Folhas de estilo e scripts do APP DO ASSINANTE: do cache, sem ir à rede. São os arquivos
  // guardados na instalação deste service worker — todos da mesma versão, juntos. A versão nova
  // chega com o service worker novo (o servidor carimba a versão do pacote nele): ele guarda os
  // arquivos novos, assume, e a página se recarrega uma vez sozinha (instalar.js).
  //
  // Antes era "rede primeiro" para todos: cada abertura conferia uns 25 arquivos com o servidor
  // antes de mostrar qualquer coisa. O painel continua assim (abaixo): ele usa módulos que não
  // estão nesta lista, e misturar versões ali já deu problema uma vez.
  const doApp = DO_APP_SET.has(caminho);
  if ((req.destination === 'style' || req.destination === 'script') && doApp) {
    evento.respondWith((async () => {
      const cliente = evento.clientId ? await self.clients.get(evento.clientId) : null;
      const doPainel = cliente && new URL(cliente.url).pathname.startsWith(`${BASE}admin`);
      const cache = await caches.open(CASCA);
      if (!doPainel) {
        const guardado = await cache.match(req, { ignoreSearch: true });
        if (guardado) return guardado;
      }
      try {
        const r = await fetch(req);
        if (r.ok && r.type === 'basic') cache.put(req, r.clone());
        return r;
      } catch {
        return (await cache.match(req, { ignoreSearch: true })) ?? Response.error();
      }
    })());
    return;
  }

  // Folhas de estilo e scripts do painel: REDE PRIMEIRO, com o cache só como rede de segurança.
  //
  // Eles não levam versão no nome, então, servidos do cache primeiro, uma atualização só
  // aparecia na abertura seguinte — e o painel, que não tinha o service worker registrado,
  // podia ficar com o visual antigo para sempre. Foi o que aconteceu: o painel veio novo pela
  // rede e o CSS veio velho do cache, misturando as duas versões na mesma tela.
  //
  // O custo é uma ida à rede por arquivo; como o servidor manda "no-cache" com ETag nesses
  // arquivos, a resposta costuma ser um 304 sem corpo.
  if (req.destination === 'style' || req.destination === 'script') {
    evento.respondWith((async () => {
      const cache = await caches.open(CASCA);
      try {
        const r = await fetch(req);
        if (r.ok && r.type === 'basic') cache.put(req, r.clone());
        return r;
      } catch {
        return (await cache.match(req)) ?? Response.error();
      }
    })());
    return;
  }

  // Fonte, ícone e o resto do app: cache primeiro, atualizando por trás. Esses mudam pouco,
  // e a troca de VERSAO já limpa o cache antigo quando mudam de verdade.
  evento.respondWith((async () => {
    const cache = await caches.open(CASCA);
    const guardado = await cache.match(req);
    const rede = fetch(req).then((r) => {
      if (r.ok && r.type === 'basic') cache.put(req, r.clone());
      return r;
    }).catch(() => guardado);
    return guardado ?? rede;
  })());
});

// A página avisa quando quer assumir a versão nova sem esperar o próximo start.
self.addEventListener('message', (evento) => {
  if (evento.data === 'assumir') self.skipWaiting();
});
