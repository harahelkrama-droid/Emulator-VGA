#!/usr/bin/env node
/**
 * Guard de postura de segurança/reputação — roda após o build (e no CI).
 *
 * A auditoria de 07/12/2026 (docs/auditoria-seguranca.md) estabeleceu um conjunto
 * de sinais que filtros web e auditores esperam ver no site publicado. Este script
 * garante que nenhum commit futuro remova esses sinais sem que o CI reclame:
 *
 *   1. arquivos de transparência presentes em dist/ (robots, sitemap, páginas
 *      institucionais, _headers);
 *   2. meta de CSP endurecida no app (script-src SEM 'unsafe-inline');
 *   3. boot-guard.js externo presente e referenciado (motivo da CSP poder fechar);
 *   4. export standalone sem meta de CSP (ele é inline por design) e com o
 *      guard embutido;
 *   5. cabeçalhos de segurança declarados nos 3 arquivos de provedor
 *      (vercel.json / netlify.toml / public/_headers).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dist = resolve('dist');
let failed = 0;
const ok = (msg) => console.log(`✓ ${msg}`);
const bad = (msg) => {
  failed += 1;
  console.error(`✗ ${msg}`);
};

// 1. Arquivos de transparência
for (const f of [
  'robots.txt',
  'sitemap.xml',
  '_headers',
  'privacidade.html',
  'termos.html',
  'contato.html',
  'atualizacoes.html',
  'boot-guard.js',
]) {
  existsSync(resolve(dist, f)) ? ok(`dist/${f} presente`) : bad(`dist/${f} AUSENTE`);
}

// 2. CSP endurecida no app publicado
const index = existsSync(resolve(dist, 'index.html')) ? readFileSync(resolve(dist, 'index.html'), 'utf8') : '';
const cspMatch = index.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
if (!cspMatch) {
  bad('dist/index.html sem meta de CSP');
} else {
  const csp = cspMatch[1];
  const scriptSrc = (csp.match(/script-src[^;]*/) || [''])[0];
  if (!scriptSrc.includes("'self'")) bad(`script-src sem 'self': ${scriptSrc}`);
  else if (scriptSrc.includes("'unsafe-inline'")) bad(`script-src ainda tem 'unsafe-inline': ${scriptSrc}`);
  else ok('CSP do app endurecida (script-src sem unsafe-inline)');
  for (const host of ['cdn.emulatorjs.org', 'cdn.jsdelivr.net']) {
    csp.includes(host) ? ok(`CSP permite ${host}`) : bad(`CSP NÃO permite ${host}`);
  }
}
for (const [needle, label] of [
  ['rel="canonical"', 'canonical'],
  ['name="description"', 'meta description'],
  ['property="og:url"', 'og:url'],
]) {
  index.includes(needle) ? ok(`index.html tem ${label}`) : bad(`index.html SEM ${label}`);
}

// 3. boot-guard externo (o que justifica a CSP fechada)
index.includes('src="./boot-guard.js"') ? ok('index.html referencia ./boot-guard.js') : bad('index.html NÃO referencia ./boot-guard.js');
const guard = existsSync(resolve(dist, 'boot-guard.js')) ? readFileSync(resolve(dist, 'boot-guard.js'), 'utf8') : '';
guard.includes('rp-fresh-recovery-v1') ? ok('boot-guard.js completo (fallback + recovery)') : bad('boot-guard.js incompleto');

// 4. Export standalone
const standaloneExportPath = resolve(dist, 'standalone-export/index.html');
if (!existsSync(standaloneExportPath)) {
  bad('dist/standalone-export/index.html ausente');
} else {
  const exp = readFileSync(standaloneExportPath, 'utf8');
  if (exp.includes('http-equiv="Content-Security-Policy"')) bad('export standalone NÃO deve carregar meta de CSP (é inline por design)');
  else ok('export standalone sem meta de CSP');
  if (exp.includes('rp-fresh-recovery-v1')) ok('export standalone tem o boot-guard embutido');
  else bad('export standalone SEM o boot-guard embutido');
}

// 5. Cabeçalhos nos arquivos de provedor
const REQUIRED_HEADERS = [
  'Strict-Transport-Security',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Referrer-Policy',
  'Content-Security-Policy',
  'Permissions-Policy',
];
for (const f of ['vercel.json', 'netlify.toml', '_headers']) {
  const text = readFileSync(resolve(f === '_headers' ? 'public/_headers' : f), 'utf8');
  const missing = REQUIRED_HEADERS.filter((h) => !text.includes(h));
  if (missing.length) bad(`${f} sem cabeçalhos: ${missing.join(', ')}`);
  else ok(`${f} declara todos os cabeçalhos obrigatórios`);
  if (!text.includes("script-src 'self' 'unsafe-eval'")) bad(`${f}: CSP principal não está na versão endurecida (sem unsafe-inline)`);
  if (!text.includes('/standalone')) bad(`${f} sem override de CSP para as rotas standalone`);
}

if (failed > 0) {
  console.error(`\nPOSTURA DE SEGURANÇA FALHOU · ${failed} problema(s)`);
  process.exit(1);
}
console.log('\nPOSTURA DE SEGURANÇA OK · todos os sinais presentes no build publicado');
