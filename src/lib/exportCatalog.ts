import type { GameItem } from '../types/emulator';

export interface ExportCatalogOptions {
  /**
   * `true` quando a própria embalagem exportada (ZIP) contém os bytes da ROM.
   * No fluxo atual o ZIP nunca embala `.sfc/.smc/.gba/.fig`, então este valor é `false`.
   */
  romBundled: boolean;
}

export interface ExportCatalogResult {
  /** Entradas que podem entrar no `games.json` do pacote (ROM junto da embalagem). */
  bundled: GameItem[];
  /** Entradas cuja ROM fica de fora do pacote: não vão ao catálogo; apenas são relatadas no aviso. */
  external: GameItem[];
}

/**
 * Decide o catálogo do pacote exportado pela **embalagem**, não pela URL do host atual.
 *
 * O ZIP não inclui os bytes da ROM. Antes essa decisão era tomada por HEAD/GET no site
 * de origem: a ROM respondia 200 no Pages e entrava no `games.json` do ZIP, mas o arquivo
 * nunca vinha junto — ao publicar o ZIP num repositório novo, o cartão abria em 404.
 * Com `romBundled: false` o catálogo sai vazio e cada jogo é listado como `external`,
 * para o toast avisar que a ROM deve ser publicada fora do ZIP.
 */
export function buildExportCatalog(
  games: GameItem[],
  options: ExportCatalogOptions,
): ExportCatalogResult {
  const valid = games.filter(
    (game): game is GameItem =>
      typeof game === 'object' &&
      game !== null &&
      typeof game.title === 'string' &&
      typeof game.file === 'string',
  );

  if (!options.romBundled) {
    return { bundled: [], external: valid };
  }
  return { bundled: valid, external: [] };
}
