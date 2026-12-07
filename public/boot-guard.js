// RetroPlay · boot-guard.js
//
// Guardas de bootstrap do index.html, mantidas FORA do HTML de propósito:
// com este arquivo externo o app publicado roda sem nenhum <script> inline,
// e a CSP pode ficar sem 'unsafe-inline' no script-src (endurecida no build;
// ver vite.config.ts → plugin 'security-meta-csp-tighten').
//
// O conteúdo é embutido no bundle standalone pelo vite.config.standalone.ts
// (o export single-file precisa de JS inline e por isso usa uma CSP própria).
//
// ---------------------------------------------------------------------------
// Fallback: se o bundle do app não montar (página aberta sem build, módulo
// quebrado), não deixar a tela branca — entregar a versão standalone.
//
// É desta linha que vinha o "não aplicou a gravação": a troca era feita por
// temporizador em QUALQUER host `*.github.io` (450 ms, depois 1800 ms), sem
// olhar se o React montou. Quem abria o site publicado — ou o dev server numa
// primeira carga lenta — caía na cópia leve (public/standalone.html), e lá não
// existe a interface do app: nem botão de gravar, nem HUD, nem o "Pausar IA".
//
// Regras de agora:
//   1) só vale enquanto a página ainda é o `index.html` de origem (script
//      `/src/main.tsx`); num `npm run build` real o Vite injeta ./assets/*.js e
//      não há o que trocar;
//   2) espera até 2,5 s pelo mount (em vez de 450 ms), então uma carga fria do
//      Vite não é mais interrompida;
//   3) testa qual caminho existe de fato: no deploy o Vite copia public/* para
//      dist/*, então é ./standalone.html (o ./public/... do jeito antigo dava
//      404 no Pages); num servidor do repositório bruto ainda é ./public/standalone.html;
//   4) `?app` no endereço desliga o fallback para dá para testar o deploy.
(function () {
  if (!document.querySelector('script[src="/src/main.tsx"]')) return;
  var mounted = function () {
    if (window.__RETROPLAY_VITE_MOUNTED) return true;
    var root = document.getElementById('root');
    return !!(root && root.children.length > 0);
  };
  if (/(^|[?&])app($|&|=)/.test(location.search.replace(/^\?/, ''))) return;
  var candidates = ['./standalone.html', './public/standalone.html'];
  var goStandalone = function () {
    if (mounted()) return;
    var i = 0;
    var tryNext = function () {
      if (i >= candidates.length) return;
      var url = candidates[i++];
      fetch(url, { cache: 'no-store' })
        .then(function (r) {
          if (r && r.ok) location.replace(new URL(url, location.href).href);
          else tryNext();
        })
        .catch(tryNext);
    };
    tryNext();
  };
  // Este listener substitui o antigo atributo inline onerror="window.__rpMainErr=true"
  // do <script type="module">: o flag agora é setado aqui (mesmo código de antes,
  // só que sem handler inline — exigência da CSP sem 'unsafe-inline').
  window.addEventListener(
    'error',
    function (e) {
      if (e && e.target && e.target.tagName === 'SCRIPT') {
        window.__rpMainErr = true;
        goStandalone();
      }
    },
    true
  );
  var deadline = Date.now() + 2500;
  var check = function () {
    if (mounted()) return;
    if (Date.now() < deadline) {
      setTimeout(check, 120);
      return;
    }
    if (window.__rpMainErr) goStandalone();
  };
  setTimeout(check, 120);
})();

// ---------------------------------------------------------------------------
// Recuperação de tela preta após deploy: um service worker antigo pode entregar este
// HTML cujo bundle com hash já saiu do Pages. Se em 4 s o React não montou, apaga todos
// os SW/caches da origem e recarrega da rede uma vez (o sinal no sessionStorage impede
// loop). O carregamento fresco instala então o service worker atualizado.
(function () {
  var FLAG = 'rp-fresh-recovery-v1';
  setTimeout(function () {
    if (window.__RETROPLAY_VITE_MOUNTED) return;
    var root = document.getElementById('root');
    if (root && root.childElementCount > 0) return;
    if (sessionStorage.getItem(FLAG)) return;
    sessionStorage.setItem(FLAG, '1');
    var done = function () {
      var sep = location.pathname.indexOf('?') >= 0 ? '&' : '?';
      location.replace(location.pathname + sep + 'fresh=' + Date.now());
    };
    var jobs = [];
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      jobs.push(
        navigator.serviceWorker.getRegistrations().then(function (list) {
          return Promise.all(
            list.map(function (registration) {
              return registration.unregister();
            }),
          );
        }),
      );
    }
    if (window.caches && caches.keys) {
      jobs.push(
        caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (key) { return caches.delete(key); }));
        }),
      );
    }
    Promise.all(jobs).then(done, done);
  }, 4000);
})();
