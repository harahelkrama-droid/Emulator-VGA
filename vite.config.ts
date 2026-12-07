import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: './',
    plugins: [
      react(),
      tailwindcss(),
      // Endurece a CSP no BUILD (não no dev): o app publicado não tem nenhum
      // <script> inline (eles foram para public/boot-guard.js), então o
      // 'unsafe-inline' do script-src pode sair da <meta> de CSP. O dev server
      // mantém a meta original porque o Vite injeta scripts inline (React
      // Refresh) que precisam dele. Os exports standalone removem a meta
      // inteira (vite.config.standalone.ts) — eles são 100% inline por design.
      {
        name: 'security-meta-csp-tighten',
        apply: 'build',
        transformIndexHtml(html: string) {
          return html.replace(/(content="[^"]*?script-src 'self') 'unsafe-inline'/, '$1');
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      // O bundle principal passava de 500 kB (React + lucide + o app) e o build cuspia aviso.
      // Na v8 a divisão é por `codeSplitting` (o `rollupOptions.output.advancedChunks` está
      // deprecated). Isto só vale para o build do app: o standalone força um único arquivo.
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'react-vendor', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              { name: 'icons', test: /node_modules[\\/]lucide-react[\\/]/ },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // Aceita o host do preview (porta-*) além de localhost; sem isso o dev server
      // responde 403 para qualquer URL externa.
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
