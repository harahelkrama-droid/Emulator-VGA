import { useCallback, useEffect, useRef, useState } from 'react';
import { getEmulatorGameManager, isEmulatorReady, primeRamCacheAfterStateChange } from '../lib/emulatorBridge';
import { cloudSaveExists, getCloudSaveSummary, readCloudSave, writeCloudSave } from '../lib/cloudSaveDb';
import { clearAIKnowledge, readAIKnowledge, upsertAIKnowledge } from '../lib/saveDb';
import type { SaveAccount } from './useSaveAccount';
import type { EncounterKnowledgeRecord, SaveSlotSummary } from '../types/emulator';

const EMPTY_SLOTS: [SaveSlotSummary, SaveSlotSummary] = [
  { slot: 1, savedAt: null, byteLength: 0 }, { slot: 2, savedAt: null, byteLength: 0 },
];

export function useSaveStates(
  gameFile: string,
  account: SaveAccount | null,
  onNotify: (message: string) => void,
  noteSaveLoaded: () => void,
) {
  const [slots, setSlots] = useState<[SaveSlotSummary, SaveSlotSummary]>(EMPTY_SLOTS);
  const [slotsStatus, setSlotsStatus] = useState<'checking' | 'ready' | 'error' | 'signed-out'>(
    account ? 'checking' : 'signed-out',
  );
  const [pendingOverwriteSlot, setPendingOverwriteSlot] = useState<1 | 2 | null>(null);
  const [knowledgeLog, setKnowledgeLog] = useState<EncounterKnowledgeRecord[]>([]);
  const knowledgeGameKey = account ? `${account.id}::${gameFile}` : `anonymous::${gameFile}`;
  const scope = account
    ? `${account.id}::${account.displayName}::${gameFile}`
    : `anonymous::${gameFile}`;
  const currentScope = useRef(scope);
  const requestId = useRef(0);
  currentScope.current = scope;

  useEffect(() => {
    requestId.current += 1;
    setSlots(EMPTY_SLOTS);
    setSlotsStatus(account ? 'checking' : 'signed-out');
    return () => {
      requestId.current += 1;
    };
  }, [scope]);

  const refreshSlots = useCallback(async () => {
    if (!account) {
      setSlots(EMPTY_SLOTS);
      setSlotsStatus('signed-out');
      return false;
    }
    const request = ++requestId.current;
    try {
      const summary = await getCloudSaveSummary(account, gameFile);
      if (request !== requestId.current || currentScope.current !== scope) return false;
      setSlots(summary);
      setSlotsStatus('ready');
      return true;
    } catch {
      if (request !== requestId.current || currentScope.current !== scope) return false;
      setSlotsStatus('error');
      onNotify('Não foi possível acessar os saves online. Os dados existentes não foram alterados.');
      return false;
    }
  }, [account, gameFile, onNotify, scope]);
  const loadKnowledge = useCallback(async () => readAIKnowledge(knowledgeGameKey), [knowledgeGameKey]);
  const saveSlot = useCallback(async (slot: 1 | 2, force = false) => {
    if (!account) { onNotify('Entre ou crie uma conta para salvar na nuvem.'); return; }
    if (!isEmulatorReady()) { onNotify('Aguarde o emulador terminar de iniciar.'); return; }
    try {
      if (await cloudSaveExists(account, gameFile, slot) && !force) {
        if (currentScope.current !== scope) return;
        setPendingOverwriteSlot(slot);
        return;
      }
      if (currentScope.current !== scope) return;
      setPendingOverwriteSlot(null);
      const gm = getEmulatorGameManager();
      if (!gm || typeof gm.getState !== 'function') { onNotify('Núcleo sem suporte a save state.'); return; }
      const state = await Promise.resolve(gm.getState());
      if (currentScope.current !== scope) return;
      if (!state) { onNotify('Nenhum dado retornado para salvar.'); return; }
      const bytes = state instanceof Uint8Array ? state : new Uint8Array(state);
      await writeCloudSave(account, gameFile, slot, bytes);
      if (currentScope.current !== scope) return;
      const refreshed = await refreshSlots();
      onNotify(
        refreshed
          ? `Slot ${slot} salvo na sua conta online.`
          : `Slot ${slot} salvo, mas a lista de saves não pôde ser atualizada.`,
      );
    } catch {
      onNotify(`Não foi possível salvar o slot ${slot} na nuvem. Verifique a conexão e tente novamente.`);
    }
  }, [account, gameFile, onNotify, refreshSlots, scope]);
  const loadSlot = useCallback(async (slot: 1 | 2) => {
    if (!account) { onNotify('Entre na sua conta para acessar os saves online.'); return; }
    if (!isEmulatorReady()) { onNotify('Aguarde o emulador terminar de iniciar.'); return; }
    try {
      const saved = await readCloudSave(account, gameFile, slot);
      if (currentScope.current !== scope) return;
      if (!saved) { onNotify(`O slot ${slot} está vazio.`); return; }
      const gm = getEmulatorGameManager();
      if (!gm || typeof gm.loadState !== 'function') { onNotify('Núcleo sem suporte para carregar save state.'); return; }
      await gm.loadState(saved.state instanceof Uint8Array ? saved.state : new Uint8Array(saved.state));
      // o mundo mudou inteiro: sem isso a IA segue com a RAM, o offset e o mapa da partida anterior
      primeRamCacheAfterStateChange();
      noteSaveLoaded(); onNotify(`Slot ${slot} carregado.`);
    } catch {
      onNotify(`Não foi possível carregar o slot ${slot}. Os dados salvos foram mantidos.`);
    }
  }, [account, gameFile, noteSaveLoaded, onNotify, scope]);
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
