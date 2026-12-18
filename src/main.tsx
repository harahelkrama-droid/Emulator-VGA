import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

// E11: a flag de "montado" só é marcada depois do primeiro commit/render (rAF). Se o
// React throw durante a renderização, o fallback de tela preta do index.html continua
// tendo chance de disparar — antes a flag subia antes do render e mascarava a falha.
requestAnimationFrame(() => {
  (window as unknown as { __RETROPLAY_VITE_MOUNTED?: boolean }).__RETROPLAY_VITE_MOUNTED = true;
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const serviceWorkerUrl = /\/standalone-export(?:\/index\.html)?\/?$/.test(window.location.pathname)
      ? '../service-worker.js'
      : './service-worker.js';
    navigator.serviceWorker.register(serviceWorkerUrl, { updateViaCache: 'none' }).catch(() => {
      // Ignora erro de registro se bloqueado pelo ambiente
    });
  });
}
