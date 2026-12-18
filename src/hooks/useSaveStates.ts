import { useCallback, useEffect, useRef, useState } from 'react';
import { getEmulatorGameManager, isEmulatorReady, primeRamCacheAfterStateChange } from '../lib/emulatorBridge';
import { clearAIKnowledge, readAIKnowledge, upsertAIKnowledge } from '../lib/saveDb';
import { getSaveSummary, readSaveSlot, writeSaveSlot } from '../lib/saveDb';
import type { EncounterKnowledgeRecord, SaveSlotSummary } from '../types/emulator';

const EMPTY_SLOTS: [SaveSlotSummary, SaveSlotSummary] = [
  { slot: 1, savedAt: null, byteLength: 0 },
  { slot: 2, savedAt: null, byteLength: 0 },
];

export function useSaveStates(
  gameKey: string,
  onNotify: (message: string) => void,
  noteSaveLoaded: () => void,
) {
  const [slots, setSlots] = useState<[SaveSlotSummary, SaveSlotSummary]>(EMPTY_SLOTS);
  const [slotsStatus, setSlotsStatus] = useState<'checking' | 'ready' | 'error'>('checking');
  const [pendingOverwriteSlot, setPendingOverwriteSlot] = useState<1 | 2 | null>(null);
  const [knowledgeLog, setKnowledgeLog] = useState<EncounterKnowledgeRecord[]>([]);
  const knowledgeGameKey = `anonymous::${gameKey}`;
  const currentGameKey = useRef(gameKey);
  const requestId = useRef(0);
  currentGameKey.current = gameKey;

  useEffect(() => {
    requestId.current += 1;
    setSlots(EMPTY_SLOTS);
    setSlotsStatus('checking');
    return () => {
      requestId.current += 1;
    };
  }, [gameKey]);

  const refreshSlots = useCallback(async () => {
    const request = ++requestId.current;
    try {
      const summary = await getSaveSummary(gameKey);
      if (request !== requestId.current || currentGameKey.current !== gameKey) return false;
      setSlots(summary);
      setSlotsStatus('ready');
      return true;
    } catch {
      if (request !== requestId.current || currentGameKey.current !== gameKey) return false;
      setSlotsStatus('error');
      onNotify('Não foi possível acessar os saves deste navegador. Verifique se o armazenamento do navegador está habilitado.');
      return false;
    }
  }, [gameKey, onNotify]);

  const loadKnowledge = useCallback(async () => readAIKnowledge(knowledgeGameKey), [knowledgeGameKey]);

  const saveSlot = useCallback(async (slot: 1 | 2, force = false) => {
    if (!isEmulatorReady()) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    try {
      const existing = await readSaveSlot(gameKey, slot);
      if (existing && !force) {
        if (currentGameKey.current !== gameKey) return;
        setPendingOverwriteSlot(slot);
        return;
      }
      if (currentGameKey.current !== gameKey) return;
      const gm = getEmulatorGameManager();
      if (!gm || typeof gm.getState !== 'function') {
        onNotify('Núcleo sem suporte a save state.');
        return;
      }
      const state = await Promise.resolve(gm.getState());
      if (currentGameKey.current !== gameKey) return;
      if (!state) {
        onNotify('Nenhum dado retornado para salvar.');
        return;
      }
      const bytes = state instanceof Uint8Array ? state : new Uint8Array(state);
      await writeSaveSlot(gameKey, slot, bytes);
      if (currentGameKey.current !== gameKey) return;
      setPendingOverwriteSlot(null);
      const refreshed = await refreshSlots();
      onNotify(
        refreshed
          ? `Slot ${slot} salvo neste navegador.`
          : `Slot ${slot} salvo, mas a lista local não pôde ser atualizada.`,
      );
    } catch (error) {
      onNotify(
        `Não foi possível salvar o Slot ${slot} neste navegador: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }, [gameKey, onNotify, refreshSlots]);

  const loadSlot = useCallback(async (slot: 1 | 2) => {
    if (!isEmulatorReady()) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    try {
      const saved = await readSaveSlot(gameKey, slot);
      if (currentGameKey.current !== gameKey) return;
      if (!saved) {
        onNotify(`O Slot ${slot} está vazio neste navegador.`);
        return;
      }
      const gm = getEmulatorGameManager();
      if (!gm || typeof gm.loadState !== 'function') {
        onNotify('Núcleo sem suporte para carregar save state.');
        return;
      }
      await gm.loadState(saved.state instanceof Uint8Array ? saved.state : new Uint8Array(saved.state));
      if (currentGameKey.current !== gameKey) return;
      primeRamCacheAfterStateChange();
      noteSaveLoaded();
      onNotify(`Slot ${slot} carregado do navegador.`);
    } catch (error) {
      onNotify(
        `Não foi possível carregar o Slot ${slot}: ${error instanceof Error ? error.message : String(error)}. O save foi mantido.`,
      );
    }
  }, [gameKey, noteSaveLoaded, onNotify]);

  const addKnowledge = useCallback(
    async (entry: Omit<EncounterKnowledgeRecord, 'id' | 'game' | 'defeatedCount' | 'observedAt'>) =>
      setKnowledgeLog(await upsertAIKnowledge(knowledgeGameKey, entry)),
    [knowledgeGameKey],
  );

  const clearKnowledge = useCallback(async () => {
    await clearAIKnowledge(knowledgeGameKey);
    setKnowledgeLog([]);
  }, [knowledgeGameKey]);

  return {
    slots,
    slotsStatus,
    pendingOverwriteSlot,
    setPendingOverwriteSlot,
    knowledgeLog,
    setKnowledgeLog,
    refreshSlots,
    loadKnowledge,
    saveSlot,
    loadSlot,
    addKnowledge,
    clearKnowledge,
  };
}
