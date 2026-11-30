import { useEffect, useRef, useState } from 'react';
import { Bot, Eye, Gamepad2, Maximize2, Power, Save, X } from 'lucide-react';
import {
  getEmulatorGameManager,
  isEmulatorReady,
  mountEmulator,
  restartEmulatorGame,
} from '../lib/emulatorBridge';
import { getSaveSummary, readSaveSlot, writeSaveSlot } from '../lib/saveDb';
import { AiController } from '../lib/aiController';
import type { AiStats } from '../lib/aiController';
import { VisionAiController } from '../lib/visionAiController';
import type { VisionAiStats } from '../lib/visionAiController';
import { DEFAULT_VISION_CONFIG, loadVisionConfig, saveVisionConfig } from '../lib/visionAi';
import type { VisionAiConfig } from '../lib/visionAi';
import type { GameItem, SaveSlotSummary } from '../types/emulator';
import { TouchControls } from './TouchControls';

interface EmulatorPlayerProps {
  game: GameItem;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function EmulatorPlayer({ game, onClose, onNotify }: EmulatorPlayerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const screenWrapRef = useRef<HTMLDivElement | null>(null);

  const [ready, setReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false,
  );
  const [footMessage, setFootMessage] = useState('Inicializando núcleo do emulador…');
  const [slots, setSlots] = useState<[SaveSlotSummary, SaveSlotSummary]>([
    { slot: 1, savedAt: null, byteLength: 0 },
    { slot: 2, savedAt: null, byteLength: 0 },
  ]);
  const [pendingOverwriteSlot, setPendingOverwriteSlot] = useState<1 | 2 | null>(null);
  const [showTouchPad, setShowTouchPad] = useState(false);
  const [aiActive, setAiActive] = useState(false);
  const [aiStats, setAiStats] = useState<AiStats | null>(null);
  const aiControllerRef = useRef<AiController | null>(null);

  const [visionActive, setVisionActive] = useState(false);
  const [visionStats, setVisionStats] = useState<VisionAiStats | null>(null);
  const [visionConfig, setVisionConfig] = useState<VisionAiConfig>(() => loadVisionConfig());
  const [showVisionSettings, setShowVisionSettings] = useState(false);
  const visionControllerRef = useRef<VisionAiController | null>(null);

  const toggleAi = () => {
    if (aiActive) {
      aiControllerRef.current?.stop();
      aiControllerRef.current = null;
      setAiActive(false);
      setAiStats(null);
      onNotify('IA pausada.');
      return;
    }
    if (!ready) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    const controller = new AiController((stats) => setAiStats(stats));
    controller.start();
    aiControllerRef.current = controller;
    setAiActive(true);
    // Stats iniciais: o indicador aparece imediatamente, antes da primeira decisão.
    setAiStats({
      active: true,
      decisions: 0,
      states: 0,
      captureOk: 0,
      captureMiss: 0,
      lastAction: 'iniciando',
      phase: 'boot',
      hpRatio: 1,
      pickups: 0,
      lowHpTicks: 0,
      morphTicks: 0,
      selectTicks: 0,
      mapOpens: 0,
      stagnations: 0,
      menuAdvances: 0,
      movementTicks: 0,
      gameplayTicks: 0,
    });
    onNotify('IA jogando o jogo.');
  };

  const toggleVision = () => {
    if (visionActive) {
      visionControllerRef.current?.stop();
      visionControllerRef.current = null;
      setVisionActive(false);
      setVisionStats(null);
      onNotify('IA de visão pausada.');
      return;
    }
    if (!ready) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    if (!visionConfig.apiKey) {
      setShowVisionSettings(true);
      onNotify('Configure a IA de visão (endpoint, chave, modelo) para iniciar.');
      return;
    }
    saveVisionConfig(visionConfig);
    const controller = new VisionAiController(
      (stats) => setVisionStats(stats),
      visionConfig,
    );
    controller.start();
    visionControllerRef.current = controller;
    setVisionActive(true);
    setVisionStats({
      active: true,
      decisions: 0,
      states: 0,
      captureOk: 0,
      captureMiss: 0,
      lastAction: 'iniciando',
      phase: 'boot',
      hpRatio: 1,
      pickups: 0,
      lowHpTicks: 0,
      morphTicks: 0,
      selectTicks: 0,
      mapOpens: 0,
      stagnations: 0,
      menuAdvances: 0,
      movementTicks: 0,
      gameplayTicks: 0,
      vision: true,
      visionStatus: 'sending',
      visionAction: '-',
      visionLatencyMs: 0,
    });
    onNotify('IA de visão ligada — enviando print a cada 1s.');
  };

  const saveVisionSettings = () => {
    saveVisionConfig(visionConfig);
    setShowVisionSettings(false);
    onNotify('Configuração da IA de visão salva.');
  };

  const fileName = `${game.title}.${game.file.split('.').pop()?.toLowerCase() === 'gba' ? 'gba' : 'sfc'}`;
  const isGba = /\.gba$/i.test(game.file);

  const refreshSlots = async () => {
    try {
      const summary = await getSaveSummary(game.file);
      setSlots(summary);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    const syncLayout = () => {
      const activeFs = Boolean(document.fullscreenElement);
      setIsFullscreen(activeFs);
      setIsPortraitViewport(window.innerHeight > window.innerWidth);
      if (!activeFs) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {
          // Ignore unlock errors
        }
      }
    };
    document.addEventListener('fullscreenchange', syncLayout);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('orientationchange', syncLayout);
    return () => {
      document.removeEventListener('fullscreenchange', syncLayout);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('orientationchange', syncLayout);
    };
  }, []);

  const enterFullscreen = async () => {
    const el = screenWrapRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      try {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        }
      } catch {
        // Fallback em navegadores que bloqueiam fullscreen programático
      }
    }
    try {
      const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
      if (orientation && typeof orientation.lock === 'function') {
        await orientation.lock('landscape');
      }
    } catch {
      // Caso o dispositivo não suporte lock() nativo, a classe CSS rotaciona para paisagem automaticamente
    }
    setIsPortraitViewport(window.innerHeight > window.innerWidth);
  };

  const exitFullscreen = async () => {
    try {
      (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
    } catch {
      // Ignore
    }
    if (!document.fullscreenElement) return;
    try {
      await document.exitFullscreen();
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    setReady(false);
    setFootMessage('Inicializando núcleo do emulador…');
    void refreshSlots();

    if (!mountRef.current) return;
    let disposed = false;
    let cleanupEmu: (() => void) | null = null;
    const targetUrl = game.isLocalBlob ? game.file : encodeURI(game.file);

    const boot = async () => {
      if (!game.isLocalBlob) {
        try {
          const probe = await fetch(targetUrl, { method: 'HEAD', cache: 'no-store' });
          const ct = (probe.headers.get('content-type') || '').toLowerCase();
          if (probe.status === 404 || ct.includes('text/html')) {
            if (!disposed) {
              const msg = `ROM não encontrada (${game.file}). Envie o arquivo para public/games/ ou clique em "Abrir ROM".`;
              setReady(false);
              setFootMessage(msg);
              onNotify(msg);
            }
            return;
          }
        } catch {
          // Segue carregamento normal se HEAD for bloqueado offline/CORS
        }
      }
      if (disposed || !mountRef.current) return;
      cleanupEmu = mountEmulator({
        mountElement: mountRef.current,
        gameUrl: targetUrl,
        fileName,
        onReady: () => {
          setReady(true);
          setFootMessage('Pronto · Setas, Z(A), X(B), A(X), S(Y), Enter(Start), V(Select)');
        },
        onError: (msg) => {
          setReady(false);
          setFootMessage(msg);
          onNotify(msg);
        },
      });
    };

    void boot();

    return () => {
      disposed = true;
      aiControllerRef.current?.stop();
      aiControllerRef.current = null;
      visionControllerRef.current?.stop();
      visionControllerRef.current = null;
      setAiActive(false);
      setVisionActive(false);
      if (cleanupEmu) cleanupEmu();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.file]);

  const performSaveSlot = async (slot: 1 | 2, force = false) => {
    if (!isEmulatorReady()) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    const existing = await readSaveSlot(game.file, slot);
    if (existing && !force) {
      setPendingOverwriteSlot(slot);
      return;
    }
    setPendingOverwriteSlot(null);
    const gm = getEmulatorGameManager();
    if (!gm || typeof gm.getState !== 'function') {
      onNotify('Núcleo sem suporte a save state.');
      return;
    }
    const resolvedState = await Promise.resolve(gm.getState());
    if (!resolvedState) {
      onNotify('Nenhum dado retornado para salvar.');
      return;
    }
    const bytes = resolvedState instanceof Uint8Array ? resolvedState : new Uint8Array(resolvedState);
    await writeSaveSlot(game.file, slot, bytes);
    await refreshSlots();
    onNotify(`Slot ${slot} salvo neste navegador.`);
  };

  const performLoadSlot = async (slot: 1 | 2) => {
    if (!isEmulatorReady()) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    const saved = await readSaveSlot(game.file, slot);
    if (!saved) {
      onNotify(`O slot ${slot} está vazio.`);
      return;
    }
    const gm = getEmulatorGameManager();
    if (!gm || typeof gm.loadState !== 'function') {
      onNotify('Núcleo sem suporte para carregar save state.');
      return;
    }
    const bytes = saved.state instanceof Uint8Array ? saved.state : new Uint8Array(saved.state);
    await gm.loadState(bytes);
    onNotify(`Slot ${slot} carregado.`);
  };

  const handleFullscreenToggle = () => {
    if (document.fullscreenElement) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  };

  const handleRestartGame = () => {
    if (!ready) return;
    const restarted = restartEmulatorGame();
    onNotify(
      restarted
        ? 'Jogo reiniciado para o estado inicial.'
        : 'Núcleo sem reinício rápido; recarregue o jogo para zerar a energia.',
    );
  };

  return (
    <section
      id="active-player"
      className="mt-8 overflow-hidden rounded-2xl border border-[#24314a] bg-[#111827] shadow-xl"
    >
      {/* Cabeçalho do Player */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#24314a] px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="truncate text-base font-bold text-[#eef3fb]">{game.title}</h2>
          <p className="text-xs text-[#94a3bf]">
            {isGba ? 'Game Boy Advance' : 'Super Nintendo'} · {ready ? 'Núcleo ativo' : 'Carregando núcleo'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTouchPad((v) => !v)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
              showTouchPad
                ? 'border-[#6ee7b7]/60 bg-[#6ee7b7]/15 text-[#6ee7b7]'
                : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
            }`}
          >
            <Gamepad2 className="h-4 w-4" />
            Controle Touch
          </button>

          <button
            type="button"
            onClick={toggleAi}
            disabled={!ready}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
              aiActive
                ? 'border-[#f59e0b]/70 bg-[#f59e0b]/15 text-[#fbbf24]'
                : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
            } disabled:cursor-not-allowed disabled:opacity-45`}
          >
            <Bot className="h-4 w-4" />
            {aiActive ? 'Parar IA' : 'IA Jogar'}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => (visionActive ? toggleVision() : setShowVisionSettings((v) => !v))}
              disabled={!ready}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                visionActive
                  ? 'border-[#6ee7b7]/70 bg-[#6ee7b7]/15 text-[#6ee7b7]'
                  : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
              } disabled:cursor-not-allowed disabled:opacity-45`}
            >
              <Eye className="h-4 w-4" />
              {visionActive ? 'Parar Visão' : 'IA Visão'}
            </button>

            {showVisionSettings && (
              <div className="absolute right-0 z-20 mt-2 w-72 rounded-lg border border-[#24314a] bg-[#111827] p-3 shadow-xl">
                <div className="mb-2 text-xs font-semibold text-[#eef3fb]">
                  IA de visão (OpenAI-compatible)
                </div>
                <label className="mb-1 block text-[11px] text-[#94a3bf]">Endpoint</label>
                <input
                  type="text"
                  value={visionConfig.endpoint}
                  onChange={(e) => setVisionConfig((c) => ({ ...c, endpoint: e.target.value }))}
                  className="mb-2 w-full rounded-md border border-[#24314a] bg-[#0b1220] px-2 py-1.5 text-xs text-[#eef3fb] outline-none focus:border-[#3c5078]"
                />
                <label className="mb-1 block text-[11px] text-[#94a3bf]">Chave API</label>
                <input
                  type="password"
                  value={visionConfig.apiKey}
                  onChange={(e) => setVisionConfig((c) => ({ ...c, apiKey: e.target.value }))}
                  className="mb-2 w-full rounded-md border border-[#24314a] bg-[#0b1220] px-2 py-1.5 text-xs text-[#eef3fb] outline-none focus:border-[#3c5078]"
                />
                <label className="mb-1 block text-[11px] text-[#94a3bf]">Modelo</label>
                <input
                  type="text"
                  value={visionConfig.model}
                  onChange={(e) => setVisionConfig((c) => ({ ...c, model: e.target.value }))}
                  className="mb-2 w-full rounded-md border border-[#24314a] bg-[#0b1220] px-2 py-1.5 text-xs text-[#eef3fb] outline-none focus:border-[#3c5078]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowVisionSettings(false)}
                    className="min-h-[32px] rounded-md border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb]"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={saveVisionSettings}
                    className="min-h-[32px] rounded-md bg-[#6ee7b7] px-3 text-xs font-bold text-[#07151a]"
                  >
                    Salvar
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleFullscreenToggle}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078]"
          >
            <Maximize2 className="h-4 w-4" />
            Tela cheia
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078]"
          >
            <X className="h-4 w-4" />
            Fechar
          </button>
        </div>
      </div>

      {/* Palco 4:3 centralizado em paisagem limpa sem botões flutuantes em Tela Cheia */}
      <div className="flex justify-center bg-[#050811] p-2 sm:p-4">
        <div
          ref={screenWrapRef}
          onDoubleClick={() => {
            if (isFullscreen) void exitFullscreen();
          }}
          className={`relative flex items-center justify-center overflow-hidden bg-black ${
            isFullscreen ? 'fs-clean-controls' : ''
          } ${
            isFullscreen
              ? 'h-screen w-screen'
              : 'aspect-[4/3] max-h-[58dvh] w-full max-w-[880px] rounded-lg sm:max-h-[70vh]'
          }`}
        >
          <div
            id="emulator-mount"
            ref={mountRef}
            className={
              isFullscreen
                ? isPortraitViewport
                  ? 'fs-landscape-rotated shrink-0'
                  : 'h-full w-full max-w-[133.33vh]'
                : ''
            }
          />
        </div>
      </div>

      {showTouchPad && !isFullscreen && <TouchControls />}

      {/* Barra de controles */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span>{footMessage}</span>
        <div className="flex items-center gap-3">
          {aiStats && (
            <span className="font-mono-data text-[11px] text-[#fbbf24]">
              IA [{aiStats.phase}] {aiStats.lastAction} · decisões {aiStats.decisions} · itens{' '}
              {aiStats.pickups} · HP {Math.round(aiStats.hpRatio * 100)}% · movimentos{' '}
              {aiStats.movementTicks} · morfo {aiStats.morphTicks} · slot {aiStats.selectTicks} · mapas{' '}
              {aiStats.mapOpens} · capOK {aiStats.captureOk}/miss {aiStats.captureMiss}
            </span>
          )}
          {visionStats && (
            <span className="font-mono-data text-[11px] text-[#6ee7b7]">
              VISION: {visionStats.visionStatus} · {visionStats.visionAction} · {visionStats.visionLatencyMs}ms
            </span>
          )}
          <span className="font-mono-data text-[11px]">{isGba ? 'GBA' : 'SNES'}</span>
        </div>
      </div>

      {/* Save States locais + reinício do jogo */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#24314a] px-4 py-3.5 sm:px-5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef3fb]">
            <Save className="h-4 w-4 text-[#6ee7b7]" />
            Save States locais
          </div>
          <p className="mt-0.5 text-xs text-[#94a3bf]">
            Slot 1 {slots[0].savedAt ? 'salvo' : 'vazio'} · Slot 2 {slots[1].savedAt ? 'salvo' : 'vazio'} · neste navegador
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {([1, 2] as const).map((slot) => (
            <button
              key={`save-${slot}`}
              type="button"
              disabled={!ready}
              onClick={() => performSaveSlot(slot)}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Salvar {slot}
            </button>
          ))}
          {([1, 2] as const).map((slot) => (
            <button
              key={`load-${slot}`}
              type="button"
              disabled={!ready || !slots[slot - 1].savedAt}
              onClick={() => performLoadSlot(slot)}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Carregar {slot}
            </button>
          ))}
          <button
            type="button"
            disabled={!ready}
            onClick={handleRestartGame}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Power className="h-3.5 w-3.5" />
            Reiniciar jogo
          </button>
        </div>
      </div>

      {/* Confirmações inline */}
      {pendingOverwriteSlot !== null && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#24314a] bg-[#172033] px-4 py-3 text-xs sm:px-5">
          <span className="text-[#eef3fb]">
            O Slot {pendingOverwriteSlot} já possui um save salvo. Deseja substituir?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => performSaveSlot(pendingOverwriteSlot, true)}
              className="min-h-[36px] rounded-lg bg-[#6ee7b7] px-3 font-bold text-[#07151a]"
            >
              Confirmar
            </button>
            <button
              type="button"
              onClick={() => setPendingOverwriteSlot(null)}
              className="min-h-[36px] rounded-lg border border-[#24314a] bg-[#111827] px-3 font-semibold text-[#eef3fb]"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
