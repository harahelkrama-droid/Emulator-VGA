/** Downloads the standalone HTML produced by the same Vite build as the application. */
export async function buildStandaloneGitHubHtml(): Promise<string> {
  const response = await fetch('./standalone-export/index.html', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error('Bundle standalone indisponível. Gere e publique a pasta standalone-export do build.');
  }
  const html = await response.text();
  if (!html.includes('<script') || !html.includes('</html>')) {
    throw new Error('O bundle standalone recebido está inválido.');
  }
  return html;
}
