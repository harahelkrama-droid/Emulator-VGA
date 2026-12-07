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
          return html.replace(/<link\b(?=[^>]*(?:fonts\.googleapis|fonts\.gstatic|app-icon\.svg|rel=["']manifest["']|rel=["']canonical["']))[^>]*>/gi, '');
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
