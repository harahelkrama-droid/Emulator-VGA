import type { SaveSlotSummary } from '../types/emulator';

const DB_NAME = 'RetroPlaySaves';
const DB_VERSION = 2;
const STORE_NAME = 'states';

interface StoredStateRecord {
  id: string;
  game: string;
  slot: 1 | 2;
  state: Uint8Array;
  updated: number;
}

function openSaveDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB indisponível.'));
  });
}

/**
 * Chave estável do jogo nos saves.
 *
 * A chave era o `file` do `GameItem`. Para ROM local isso é uma URL de blob
 * (`blob:https://host/uuid`) que muda a cada carregamento — ou seja, o save do slot 1 sumia
 * quando o usuário reabria o mesmo arquivo. Nome + tamanho do arquivo é o que sobra de
 * estável para uma ROM aberta do aparelho.
 */
export function makeSaveGameKey(game: { title: string; file: string; sizeBytes?: number }): string {
  if (game.sizeBytes) return `${game.title}::${game.sizeBytes}`;
  return game.file;
}

function makeSlotId(gameKey: string, slot: 1 | 2): string {
  return `${gameKey}::slot-${slot}`;
}

export async function readSaveSlot(gameKey: string, slot: 1 | 2): Promise<StoredStateRecord | null> {
  const db = await openSaveDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(makeSlotId(gameKey, slot));
    req.onsuccess = () => resolve((req.result as StoredStateRecord | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Falha ao ler slot.'));
  });
}

export async function getSaveSummary(gameKey: string): Promise<[SaveSlotSummary, SaveSlotSummary]> {
  const [s1, s2] = await Promise.all([readSaveSlot(gameKey, 1), readSaveSlot(gameKey, 2)]);
  return [
    { slot: 1, savedAt: s1?.updated ?? null, byteLength: s1?.state?.byteLength ?? 0 },
    { slot: 2, savedAt: s2?.updated ?? null, byteLength: s2?.state?.byteLength ?? 0 },
  ];
}

export async function writeSaveSlot(gameKey: string, slot: 1 | 2, bytes: Uint8Array): Promise<void> {
  const db = await openSaveDB();
  const payload: StoredStateRecord = {
    id: makeSlotId(gameKey, slot),
    game: gameKey,
    slot,
    state: bytes.slice(),
    updated: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Falha ao gravar save state.'));
  });
}

