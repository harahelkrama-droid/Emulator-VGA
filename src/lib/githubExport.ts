/**
 * Exportação do `index.html` único para o GitHub Pages.
 *
 * Regra de ouro: o que sai daqui tem que rodar sozinho num host estático — sem
 * `/src/main.tsx`, sem `/@vite/client`, sem nenhum `<script src>` local.
 *
 * Antes isso era um único `fetch('./standalone-export/index.html')`. O problema:
 * `standalone-export/` só existe como pasta depois de um `npm run build` local; num
 * servidor de desenvolvimento (ou em qualquer host estático que só publique `public/`
 * + o dev server, como o preview deste repositório) a rota cai no *fallback do SPA* e
 * devolve o próprio `index.html` (200, `text/html`) — HTML "válido", com `<script>` e
 * `</html>`, mas com `<script type="module" src="/src/main.tsx">` e `/@vite/client`
 * dentro. O `.zip` era gerado com sucesso e entregava um index.html branco no Pages.
 *
 * Por isso a ordem é:
 *   1. os bundles de fato gerados pelo build (`standalone-export/`, `dist-standalone/`);
 *   2. o fallback versionado `public/standalone.html` — também é uma página autossuficiente,
 *      é justamente o que o `index.html` usa quando o módulo do app não monta.
 *
 * Validação: qualquer candidato com dependência local (`src/main.tsx`, `/@vite`,
 * `@react-refresh`) é recusado, não importa de onde veio.
 */

const LOCAL_DEP_PATTERN =
  /<script[^>]+src=["'](?!(?:data:|https?:|#))[^"']*["']|<script[^>]+src=["'][^"']*\/@vite|<link[^>]+href=["'][^"']*\/@vite/i;

export interface StandaloneHtmlSource {
  html: string;
  /** de onde o HTML veio, para a mensagem de sucesso/erro */
  origin: string;
  /**
   * `true` quando veio da cópia leve (`public/standalone.html`) e não do bundle completo do
   * `npm run build`. Serve para avisar o usuário em vez de entregar silenciosamente uma
   * versão com menos recursos no Pages.
   */
  light: boolean;
}

function looksStandalone(html: string): boolean {
  if (!html.includes('<html') || !html.includes('</html>')) return false;
  if (!/<script/i.test(html)) return false;
  // Só atributos contam: este mesmo arquivo vai embutido no bundle, então procurar os
  // tokens do Vite no texto do HTML daria falso positivo no nosso próprio código.
  if (LOCAL_DEP_PATTERN.test(html)) return false;
  // Cinto de segurança: o shell de desenvolvimento do Vite põe os tokens logo no <head>.
  // Olhamos só o texto FORA dos <script> inline (o bundle embutido contém a versão minificada
  // deste próprio arquivo, e procurar ali dentro daria falso positivo).
  const outsideScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  if (outsideScripts.includes('/@vite/client') || outsideScripts.includes('/@react-refresh')) return false;
  // Um standalone de verdade carrega todo o app dentro de um <script> inline:
  // sem isso é só o shell do index.html e o download não serve para nada.
  const biggestInline = Math.max(
    0,
    ...Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), (m) => m[1]?.length ?? 0),
  );
  return biggestInline > 20_000;
}

export async function loadStandaloneHtml(): Promise<StandaloneHtmlSource> {
  const candidates = [
    './standalone-export/index.html',
    './dist-standalone/index.html',
    './standalone.html',
    // Deploy servido direto da raiz do repositório mantém o app na subpasta `public/`.
    './public/standalone.html',
  ];
  const seenFingerprints = new Set<string>();
  for (const url of candidates) {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) continue;
      const html = await response.text();
      const fingerprint = `${html.length}:${html.slice(0, 400)}`;
      if (seenFingerprints.has(fingerprint)) continue; // fallback do SPA devolvendo a mesma página
      seenFingerprints.add(fingerprint);
      if (!looksStandalone(html)) continue;
      return { html, origin: url, light: url.endsWith('standalone.html') };
    } catch {
      // tenta o próximo candidato
    }
  }
  throw new Error(
    'Bundle standalone indisponível. Rode `npm run build` e publique a pasta `standalone-export/` (ou mantenha `public/standalone.html` no ar) antes de exportar.',
  );
}

/** Mantido para quem só precisa do HTML. */
export async function buildStandaloneGitHubHtml(): Promise<string> {
  return (await loadStandaloneHtml()).html;
}
