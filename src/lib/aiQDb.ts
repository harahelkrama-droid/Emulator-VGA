/**
 * Persistência da tabela Q da IA do navegador no IndexedDB.
 *
 * Antes a tabela vivia só na memória da aba e se perdia ao fechar o player.
 * Aqui ela é gravada em duas ocasiões: a cada 75 decisões durante a jogatina
 * e ao parar a IA. Qualquer falha (IndexedDB indisponível, navegador privado
 * sem armazenamento, Node nos testes) degrada silenciosamente: a IA continua
 * jogando, só não lembra da sessão anterior.
 */

const DB_NAME = 'RetroPlayAI';
const DB_VERSION = 1;
const STORE_NAME = 'qtable';
const RECORD_KEY = 'main';

export interface QTableRow {
  key: string;
  values: number[];
}

interface QTableRecord {
  id: string;
  savedAt: number;
  rows: QTableRow[];
}

function openAiDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB da IA indisponível.'));
  });
}

function idbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

/** Carrega a tabela Q salva em sessões anteriores; vazio se não houver nada. */
export async function loadAiQTable(actionCount: number): Promise<Array<[string, Float32Array]>> {
  if (!idbAvailable()) return [];
  try {
    const db = await openAiDb();
    const record = await new Promise<QTableRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => resolve((req.result as QTableRecord | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Falha ao ler a tabela Q.'));
    });
    db.close();
    if (!record || !Array.isArray(record.rows)) return [];
    const out: Array<[string, Float32Array]> = [];
    for (const row of record.rows) {
      if (typeof row.key !== 'string' || !Array.isArray(row.values)) continue;
      const values = new Float32Array(actionCount);
      for (let i = 0; i < Math.min(row.values.length, actionCount); i++) {
        values[i] = typeof row.values[i] === 'number' && Number.isFinite(row.values[i]) ? row.values[i] : 0;
      }
      out.push([row.key, values]);
    }
    return out;
  } catch {
    return [];
  }
}

/** Grava a tabela Q atual. Resolve `false` quando o armazenamento não existe. */
export async function saveAiQTable(rows: Array<[string, ArrayLike<number>]>): Promise<boolean> {
  if (!idbAvailable()) return false;
  try {
    const db = await openAiDb();
    const payload: QTableRecord = {
      id: RECORD_KEY,
      savedAt: Date.now(),
      rows: rows.map(([key, values]) => ({
        key,
        values: Array.from(values, (v) => (Number.isFinite(v) ? v : 0)),
      })),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Falha ao gravar a tabela Q.'));
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}
