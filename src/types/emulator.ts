import type { GameSystem } from '../lib/rom';

export interface GameItem {
  title: string;
  file: string;
  /** Nome original do arquivo (com extensão). Usado para detectar o formato
   *  quando `file` é um URL `blob:` (o URL não preserva a extensão). */
  fileName?: string;
  cover?: string;
  description?: string;
  isLocalBlob?: boolean;
  /** Sistema explícito, obrigatório para arquivos compactados no catálogo. */
  system?: GameSystem;
  /** Identificador estável dos saves de ROMs locais. */
  saveKey?: string;
}

/** Teclas que o emulador entende (mapeadas no `src/lib/emulatorBridge.ts`). */
export type GameKey =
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
  | 'SELECT'
  | 'NONE';

export interface SaveSlotSummary {
  slot: 1 | 2;
  savedAt: number | null;
  byteLength: number;
}
