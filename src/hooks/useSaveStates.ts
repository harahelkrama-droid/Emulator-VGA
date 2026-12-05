import { useCallback, useState } from 'react';
import { getEmulatorGameManager, isEmulatorReady, primeRamCacheAfterStateChange } from '../lib/emulatorBridge';
import { clearAIKnowledge, getSaveSummary, readAIKnowledge, readSaveSlot, upsertAIKnowledge, writeSaveSlot } from '../lib/saveDb';
import type { EncounterKnowledgeRecord, SaveSlotSummary } from '../types/emulator';

const EMPTY_SLOTS: [SaveSlotSummary, SaveSlotSummary] = [
  { slot: 1, savedAt: null, byteLength: 0 }, { slot: 2, savedAt: null, byteLength: 0 },
];

export function useSaveStates(gameFile: string, onNotify: (message: string) => void, noteSaveLoaded: () => void) {
  const [slots, setSlots] = useState<[SaveSlotSummary, SaveSlotSummary]>(EMPTY_SLOTS);
  const [pendingOverwriteSlot, setPendingOverwriteSlot] = useState<1 | 2 | null>(null);
  const [knowledgeLog, setKnowledgeLog] = useState<EncounterKnowledgeRecord[]>([]);
  const refreshSlots = useCallback(async () => {
    try { setSlots(await getSaveSummary(gameFile)); } catch { /* storage is best effort */ }
  }, [gameFile]);
  const loadKnowledge = useCallback(async () => setKnowledgeLog(await readAIKnowledge(gameFile)), [gameFile]);
  const saveSlot = useCallback(async (slot: 1 | 2, force = false) => {
    if (!isEmulatorReady()) { onNotify('Aguarde o emulador terminar de iniciar.'); return; }
    const existing = await readSaveSlot(gameFile, slot);
    if (existing && !force) { setPendingOverwriteSlot(slot); return; }
    setPendingOverwriteSlot(null);
    const gm = getEmulatorGameManager();
    if (!gm || typeof gm.getState !== 'function') { onNotify('Núcleo sem suporte a save state.'); return; }
    const state = await Promise.resolve(gm.getState());
    if (!state) { onNotify('Nenhum dado retornado para salvar.'); return; }
    const bytes = state instanceof Uint8Array ? state : new Uint8Array(state);
    await writeSaveSlot(gameFile, slot, bytes); await refreshSlots(); onNotify(`Slot ${slot} salvo neste navegador.`);
  }, [gameFile, onNotify, refreshSlots]);
  const loadSlot = useCallback(async (slot: 1 | 2) => {
    if (!isEmulatorReady()) { onNotify('Aguarde o emulador terminar de iniciar.'); return; }
    const saved = await readSaveSlot(gameFile, slot);
    if (!saved) { onNotify(`O slot ${slot} está vazio.`); return; }
    const gm = getEmulatorGameManager();
    if (!gm || typeof gm.loadState !== 'function') { onNotify('Núcleo sem suporte para carregar save state.'); return; }
    await gm.loadState(saved.state instanceof Uint8Array ? saved.state : new Uint8Array(saved.state));
    // o mundo mudou inteiro: sem isso a IA segue com a RAM, o offset e o mapa da partida anterior
    primeRamCacheAfterStateChange();
    noteSaveLoaded(); onNotify(`Slot ${slot} carregado.`);
  }, [gameFile, noteSaveLoaded, onNotify]);
  const addKnowledge = useCallback(async (entry: Omit<EncounterKnowledgeRecord, 'id' | 'game' | 'defeatedCount' | 'observedAt'>) => setKnowledgeLog(await upsertAIKnowledge(gameFile, entry)), [gameFile]);
  const clearKnowledge = useCallback(async () => { await clearAIKnowledge(gameFile); setKnowledgeLog([]); }, [gameFile]);
  return { slots, pendingOverwriteSlot, setPendingOverwriteSlot, knowledgeLog, setKnowledgeLog, refreshSlots, loadKnowledge, saveSlot, loadSlot, addKnowledge, clearKnowledge };
}
