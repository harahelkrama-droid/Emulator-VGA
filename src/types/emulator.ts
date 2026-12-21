export interface GameItem {
  title: string;
  file: string;
  cover?: string;
  description?: string;
  isLocalBlob?: boolean;
  /**
   * Extensão de verdade da ROM escolhida pelo usuário (`smc`, `fig`, `sfc`, …).
   * Uma URL de blob (`blob:https://host/uuid`) não tem extensão, então derivar o formato de
   * `file` fazia todo `.smc` local virar `.sfc` — e o leitor de WRAM só reconhece o cabeçalho
   * de Super Metroid quando sabe o que está lendo.
   */
  fileExt?: string;
  /** tamanho em bytes da ROM escolhida — vira a chave estável dos save states locais */
  sizeBytes?: number;
}

/** Botões do console (GBA/SNES) — usados pelo teclado, controle Bluetooth e botões de toque. */
export type GameInputKey =
  | 'UP'
  | 'DOWN'
  | 'LEFT'
  | 'RIGHT'
  | 'A'
  | 'B'
  | 'X'
  | 'Y'
  | 'L'
  | 'R'
  | 'START'
  | 'SELECT';

export interface SaveSlotSummary {
  slot: 1 | 2;
  savedAt: number | null;
  byteLength: number;
}
