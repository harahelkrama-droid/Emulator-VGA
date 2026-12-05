import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
const file = resolve('dist/standalone-export/index.html');
const publishedCopy = resolve('public/standalone-export/index.html');
if (!existsSync(file)) throw new Error(`Standalone bundle ausente: ${file}`);
const html = readFileSync(file, 'utf8');
if (!html.includes('<html') || !html.includes('</html>') || !html.includes('<script')) throw new Error('HTML standalone incompleto');
const outsideScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
if (/<script[^>]+src=["']https?:\/\//i.test(outsideScripts) || /<link[^>]+href=["']https?:\/\//i.test(outsideScripts)) throw new Error('Dependência externa não embutida no standalone');
if (/<script[^>]+src=["'](?!data:|#)/i.test(outsideScripts) || /<link[^>]+href=["'](?!data:|#)/i.test(outsideScripts)) throw new Error('Bundle contém dependência local não embutida');
// O botão de exportação busca ./standalone-export/index.html: a cópia servida em public/ tem que
// ser byte a byte igual à que o CI acabou de validar, senão o Pages recebe outro arquivo.
if (!existsSync(publishedCopy)) throw new Error(`Cópia publicável ausente: ${publishedCopy} (rode scripts/embedStandalone.mjs)`);
if (readFileSync(publishedCopy, 'utf8') !== html) throw new Error('public/standalone-export/index.html difere de dist/standalone-export/index.html');
console.log(`Bundle standalone válido (${Buffer.byteLength(html)} bytes) e idêntico em dist/ e public/`);
