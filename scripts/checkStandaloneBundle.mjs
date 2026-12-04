import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
const file = resolve('dist/standalone-export/index.html');
if (!existsSync(file)) throw new Error(`Standalone bundle ausente: ${file}`);
const html = readFileSync(file, 'utf8');
if (!html.includes('<html') || !html.includes('</html>') || !html.includes('<script')) throw new Error('HTML standalone incompleto');
if (/<script[^>]+src=["']https?:\/\//i.test(html) || /<link[^>]+href=["']https?:\/\//i.test(html)) throw new Error('Dependência externa não embutida no standalone');
if (/<script[^>]+src=["'](?!data:|#)/i.test(html) || /<link[^>]+href=["'](?!data:|#)/i.test(html)) throw new Error('Bundle contém dependência local não embutida');
console.log(`Bundle standalone válido (${Buffer.byteLength(html)} bytes)`);
