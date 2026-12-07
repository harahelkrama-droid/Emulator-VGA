import fs from 'node:fs';
import path from 'node:path';
import { viteSingleFile } from 'vite-plugin-singlefile';
import type { ConfigEnv } from 'vite';
import baseConfig from './vite.config.ts';

export default async (env: ConfigEnv) => {
  const base = typeof baseConfig === 'function' ? await baseConfig(env) : baseConfig;
  return {
    ...base,
    plugins: [
      ...(base.plugins ?? []),
      {
        name: 'standalone-drop-external-shell-links',
        transformIndexHtml(html: string) {
          // rel="canonical" também sai: o checkStandaloneBundle exige que o arquivo
          // exportado não tenha NENHUM <link href> sobrando (dependência externa/local).
          html = html.replace(/<link\b(?=[^>]*(?:fonts\.googleapis|fonts\.gstatic|app-icon\.svg|rel=["']manifest["']|rel=["']canonical["']))[^>]*>/gi, '');
          // A meta de CSP sai: o export é 100% JS inline (single-file) e não pode
          // ficar sob uma política que exige script externo. Quem hospedar o
          // export define a própria CSP nos headers (ver /standalone-export/* em
          // vercel.json / netlify.toml / _headers).
          html = html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/gi, '');
          // boot-guard.js é asset do public/ (fora do grafo do bundle): embute o
          // conteúdo para o export não depender de arquivo externo.
          const guardPath = path.resolve(import.meta.dirname, 'public/boot-guard.js');
          const guard = fs.readFileSync(guardPath, 'utf8');
          html = html.replace(
            '<script src="./boot-guard.js"></script>',
            () => `<script>\n${guard}\n</script>`,
          );
          return html;
        },
      },
      viteSingleFile(),
    ],
    build: {
      ...(base.build ?? {}),
      outDir: 'dist-standalone',
      emptyOutDir: true,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: { ...(base.build?.rollupOptions ?? {}) },
    },
  };
};
