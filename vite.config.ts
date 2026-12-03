import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

// As fontes moram em public/fonts (servidas com caminho absoluto `/fonts/...` no
// CSS). Como o site é publicado em subpasta no GitHub Pages (base `./`), o build
// reescreve esses arquivos para `fonts/` ao lado do index.html — assim o
// `../fonts/...` gerado pelo Vite resolve para a pasta certa.
const fontMirror = viteStaticCopy({
  targets: [
    { src: 'public/fonts/*', dest: 'fonts' },
    { src: 'node_modules/tesseract.js/dist/worker.min.js', dest: 'ocr' },
    { src: 'node_modules/tesseract.js-core/tesseract-core{,-simd,-relaxedsimd}-lstm.wasm.js', dest: 'ocr' },
  ],
  silent: true,
});

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), fontMirror],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  server: {
    // Aceita o host do preview (porta-*) além de localhost; sem isso o dev server
    // responde 403 para qualquer URL externa.
    allowedHosts: true as const,
  },
});
