// v9: runtime/núcleos/fontes/idioma servidos 100% pelo próprio site (sem CDN).
// O service worker guarda esses arquivos na primeira visita, então o emulador
// abre mesmo com a rede filtrada, lenta ou offline.
const CACHE_NAME = 'retroplay-offline-v9';
const APP_SHELL = [
  './',
  './index.html',
  './games.json',
  './manifest.webmanifest',
  './app-icon.svg',
  './fonts/plus-jakarta-sans-latin-variable.woff2',
  './fonts/jetbrains-mono-latin-400.woff2',
  './fonts/jetbrains-mono-latin-600.woff2',
  './data/loader.js',
  './data/emulator.min.js',
  './data/emulator.min.css',
  './data/localization/pt-BR.json',
  './data/localization/en-US.json',
];

// Núcleos são grandes (~1 MB cada). Não entram no pré-cache para não pesar a
// primeira visita; são guardados sob demanda (cache-first) no primeiro jogo.
const CORE_PATH = /\/data\/cores\//;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Promise.allSettled: um arquivo opcional ausente não quebra toda a instalação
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

async function saveResponse(cache, request, response) {
  if (
    response &&
    (response.ok || response.type === 'opaque') &&
    request.method === 'GET' &&
    !request.headers.has('range')
  ) {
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

  // Só o próprio site é interceptado. Nada de CDNs externos: o app não depende
  // deles e assim nenhuma requisição vaza para domínios bloqueados.
  const isSameOrigin = url.origin === self.location.origin;
  if (!isSameOrigin) return;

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

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      // O HTML/JSON sempre tenta a rede primeiro (para pegar versões novas);
      // núcleos e fontes são imutáveis e vão direto do cache.
      const networkFirst =
        req.mode === 'navigate' || url.pathname.endsWith('/games.json') || url.pathname.endsWith('/index.html');

      if (cached && !networkFirst) return cached;

      try {
        const response = await fetch(req);
        // Só guarda respostas boas; 404 de núcleo não deve virar cache permanente.
        if (CORE_PATH.test(url.pathname) && !(response && response.ok)) return response;
        return await saveResponse(cache, req, response);
      } catch (_) {
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return (
            (await cache.match('./index.html')) ||
            (await cache.match('./')) ||
            Response.error()
          );
        }
        return Response.error();
      }
    })(),
  );
});
