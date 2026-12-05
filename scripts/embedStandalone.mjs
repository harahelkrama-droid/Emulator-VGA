#!/usr/bin/env node
/**
 * Publica o bundle standalone para o app e para o GitHub Pages.
 *
 * Antes o build fazia `mkdir -p dist/standalone-export && cp dist-standalone/index.html ...`
 * e o botão "Baixar .zip p/ GitHub" buscava `./standalone-export/index.html` em tempo de
 * execução. Isso tinha dois furos:
 *
 *   1. `standalone-export/` nunca era copiado para `public/`, então no `npm run dev`
 *      (e em qualquer host servido direto de `public/`) a rota não existia;
 *   2. num servidor com fallback de SPA a rota respondia 200 com o próprio `index.html`
 *      de desenvolvimento — HTML "válido" e inútil como página publicada.
 *
 * Este script grava duas cópias, ambas com o nome que o front procura:
 *   - `dist/standalone-export/index.html` (o deploy do Pages publica `dist/`);
 *   - `public/standalone-export/index.html` (dev server e hosts servidos de `public/`).
 *
 * Assim o que o usuário baixa é sempre o mesmo arquivo que o CI validou.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const source = resolve(root, 'dist-standalone/index.html');
if (!existsSync(source)) {
  throw new Error(`Bundle standalone ausente: ${source} (rode vite build --config vite.config.standalone.ts)`);
}

const bytes = statSync(source).size;
if (bytes < 100_000) {
  throw new Error(`Bundle standalone suspeito: ${bytes} bytes — o app não foi embutido como esperado.`);
}

const targets = [
  resolve(root, 'dist/standalone-export/index.html'),
  resolve(root, 'public/standalone-export/index.html'),
];

for (const target of targets) {
  mkdirSync(resolve(target, '..'), { recursive: true });
  copyFileSync(source, target);
  console.log(`standalone → ${target.replace(root + '/', '')} (${bytes} bytes)`);
}
