/**
 * Caminho de ROM/capa vindo do `games.json` → URL segura.
 *
 * `encodeURI` NÃO escapa `?`, `#` nem `%`. Com o catálogo real (`games/Super Metroid.sfc`,
 * 1) o `%` de um nome já codificado vira `%25` (404);
 * 2) um `#` no nome faz o navegador cortar o resto do caminho e pedir outro arquivo.
 * O certo é codificar segmento a segmento.
 */
export function toAssetUrl(path: string): string {
  if (/^(?:[a-z]+:)?\/\//i.test(path) || path.startsWith('blob:') || path.startsWith('data:')) return path;
  return path
    .split('/')
    .map((segment) => {
      try {
        // segmento que já veio codificado não é codificado duas vezes
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return encodeURIComponent(segment);
      }
    })
    .join('/');
}
