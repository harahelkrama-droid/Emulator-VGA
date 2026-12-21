// v9: além de navegação/HTML network-first, o próprio service-worker.js nunca entra no
// Cache Storage. Se o script do SW fosse cacheado pela nossa própria fetch handler, o
// update do navegador servia a versão velha para sempre e nenhum deploy novo chegava ao
// aparelho (tela preta depois que os bundles com hash antigos saem do Pages).
const CACHE_NAME = 'retroplay-offline-v11';
const APP_SHELL = [
  './',
  './index.html',
  // bundle standalone gerado pelo build; em deploy sem build (Pages «deploy from branch») mora em public/
  './standalone-export/index.html',
  './atualizacoes.html',
  './privacidade.html',
  './termos.html',
  './contato.html',
  './games.json',
  './manifest.webmanifest',
  './app-icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Usa Promise.allSettled para que um arquivo opcional ausente não quebre toda a instalação do Service Worker
      await Promise.allSettled(
        APP_SHELL.map(async (asset) => {
          try {
            const response = await fetch(asset, { cache: 'no-cache' });
            if (response && response.ok) {
              await cache.put(asset, response);
            }
          } catch (_) {
            // Ignora falha individual em pré-cache
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith('retroplay-offline-') && n !== CACHE_NAME)
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

const ROM_EXTENSION = /\.(sfc|smc|swc|gba|gbc|bin|zip)$/i;

async function saveResponse(cache, request, response) {
  if (
    response &&
    (response.ok || response.type === 'opaque') &&
    request.method === 'GET' &&
    !request.headers.has('range')
  ) {
    let url;
    try {
      url = new URL(request.url, self.location.origin);
    } catch (_) {
      return response;
    }
    // E8: ROMs e zips (16–1024 MB aqui) não entram no Cache Storage — antes o SW
    // empilhava o bundle inteiro e estourava a cota, derrubando saves e ícones.
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (ROM_EXTENSION.test(url.pathname) || (contentLength > 2_500_000 && response.type !== 'opaque')) {
      return response;
    }
    try {
      await cache.put(request, response.clone());
    } catch (_) {
      // Cota excedida ou resposta opaca não cacheável
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  const isEmulatorCDN = url.hostname === 'cdn.emulatorjs.org';
  const isSameOrigin = url.origin === self.location.origin;
  if (!isSameOrigin && !isEmulatorCDN) return;

  // Nunca intercepta endpoints internos do Vite dev ou arquivos temporários de anexo
  if (
    isSameOrigin &&
    (url.pathname.startsWith('/@vite') ||
      url.pathname.startsWith('/@react-refresh') ||
      url.pathname.startsWith('/@fs/') ||
      url.pathname.startsWith('/src/') ||
      url.pathname.startsWith('/node_modules/'))
  ) {
    return;
  }

  // O script do SW sempre vem da rede; nunca pode haver uma cópia em Cache Storage.
  if (isSameOrigin && url.pathname.endsWith('/service-worker.js')) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      // NAVEGAÇÃO E HTML SÃO NETWORK-FIRST: depois de um deploy o HTML novo pode referenciar
      // bundles com hash que não existem mais no cache; entregar o HTML antigo resulta em
      // tela branca. Sem rede, o fallback abaixo devolve o shell em cache.
      const looksLikeHtml =
        req.mode === 'navigate' ||
        url.pathname.endsWith('/index.html') ||
        url.pathname === '/' ||
        url.pathname.endsWith('/');
      const networkFirst =
        isSameOrigin && (looksLikeHtml || url.pathname.endsWith('/games.json'));

      if (cached && !networkFirst) return cached;

      try {
        const response = await fetch(req, {
          cache: networkFirst ? 'no-cache' : 'default',
        });
        return await saveResponse(cache, req, response);
      } catch (_) {
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return (
            (await cache.match('./index.html')) ||
            (await cache.match('./standalone-export/index.html')) ||
            (await cache.match('./')) ||
            Response.error()
          );
        }
        return Response.error();
      }
    })(),
  );
});
