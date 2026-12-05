import { useEffect, useRef, useState } from 'react';
import { Cpu, Gamepad2, Maximize2, Power, Save, X } from 'lucide-react';
import { AutonomousGamePlayer } from '../ai-player.js';
import {
  mountEmulator,
  releaseAllGameInputs,
  restartEmulatorGame,
  setEmulatorFastForward,
  setHeldGameInputs,
} from '../lib/emulatorBridge';
import { useSaveStates } from '../hooks/useSaveStates';
import { setSnesRomHeader } from '../lib/snesWram';
import type { AIKey, GameItem } from '../types/emulator';
import { TouchControls } from './TouchControls';

interface EmulatorPlayerProps {
  game: GameItem;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

interface AutonomousStatus {
  state: string;
  motion: number;
  action: string;
  keys: AIKey[];
}

const INITIAL_STATUS: AutonomousStatus = {
  state: 'Aguardando início',
  motion: 0,
  action: 'Ative a IA para começar',
  keys: [],
};

export function EmulatorPlayer({ game, onClose, onNotify }: EmulatorPlayerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const screenWrapRef = useRef<HTMLDivElement | null>(null);
  const aiPlayerRef = useRef<AutonomousGamePlayer | null>(null);
  const [ready, setReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false,
  );
  const [footMessage, setFootMessage] = useState('Inicializando núcleo do emulador…');
  const [showTouchPad, setShowTouchPad] = useState(false);
  const [aiActive, setAiActive] = useState(false);
  const [aiStatus, setAiStatus] = useState<AutonomousStatus>(INITIAL_STATUS);
  const fileName = `${game.title}.${game.file.split('.').pop()?.toLowerCase() === 'gba' ? 'gba' : 'sfc'}`;
  const isGba = /\.gba$/i.test(game.file);
  const {
    slots,
    pendingOverwriteSlot,
    setPendingOverwriteSlot,
    refreshSlots,
    saveSlot,
    loadSlot,
  } = useSaveStates(game.file, onNotify, () => {});

  const stopAI = () => {
    aiPlayerRef.current?.stop();
    aiPlayerRef.current = null;
    releaseAllGameInputs();
    setEmulatorFastForward(null);
    setAiActive(false);
  };

  useEffect(() => {
    const syncLayout = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setIsPortraitViewport(window.innerHeight > window.innerWidth);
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

  useEffect(() => {
    if (isGba) return;
    let cancelled = false;
    const romUrl = game.isLocalBlob ? game.file : encodeURI(game.file);
    void fetch(romUrl)
      .then(async (response) => {
        if (!response.ok) return;
        const rom = new Uint8Array(await response.arrayBuffer());
        if (!cancelled && rom.length >= 0x8000) setSnesRomHeader(rom);
      })
      .catch(() => {
        // Outros jogos SNES não usam a leitura específica de menu do Super Metroid.
      });
    return () => {
      cancelled = true;
    };
  }, [game.file, game.isLocalBlob, isGba]);

  useEffect(() => {
    setReady(false);
    setFootMessage('Inicializando núcleo do emulador…');
    void refreshSlots();
    if (!mountRef.current) return;

    let disposed = false;
    let cleanupEmulator: (() => void) | null = null;
    const targetUrl = game.isLocalBlob ? game.file : encodeURI(game.file);

    const boot = async () => {
      if (!game.isLocalBlob) {
        try {
          const response = await fetch(targetUrl, { method: 'HEAD', cache: 'no-store' });
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          if (response.status === 404 || contentType.includes('text/html')) {
            if (!disposed) {
              const message = `ROM não encontrada (${game.file}). Envie o arquivo para public/games/ ou clique em "Abrir ROM".`;
              setFootMessage(message);
              onNotify(message);
            }
            return;
          }
        } catch {
          // Continua o boot quando o servidor ou o navegador não aceita HEAD.
        }
      }

      if (disposed || !mountRef.current) return;
      cleanupEmulator = mountEmulator({
        mountElement: mountRef.current,
        gameUrl: targetUrl,
        fileName,
        onReady: () => {
          if (disposed) return;
          setReady(true);
          setFootMessage('Pronto · Setas, Z(A), X(B), A(X), S(Y), Enter(Start), V(Select)');
        },
        onError: (message) => {
          if (disposed) return;
          setReady(false);
          setFootMessage(message);
          onNotify(message);
        },
      });
    };

    void boot();
    return () => {
      disposed = true;
      stopAI();
      cleanupEmulator?.();
    };
  }, [game.file]);

  const enterFullscreen = async () => {
    const element = screenWrapRef.current;
    if (!element || document.fullscreenElement) return;
    try {
      await element.requestFullscreen?.();
      const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
      await orientation?.lock?.('landscape');
    } catch {
      // Fullscreen e orientação são opcionais em navegadores que não os suportam.
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void enterFullscreen();
    }
  };

  const startAI = () => {
    if (!ready) {
      onNotify('Aguarde o jogo iniciar antes de ativar a IA.');
      return;
    }

    stopAI();
    setShowTouchPad(false);
    setAiStatus(INITIAL_STATUS);
    void enterFullscreen();
    const player = new AutonomousGamePlayer({
      onStatus: (status: AutonomousStatus) => setAiStatus(status),
      setInputs: (keys: AIKey[]) => setHeldGameInputs(keys),
      onFastForward: (multiplier: number | null) => setEmulatorFastForward(multiplier),
    });
    aiPlayerRef.current = player;
    player.start();
    setAiActive(true);
  };

  const handleRestartGame = () => {
    if (!ready) return;
    stopAI();
    const restarted = restartEmulatorGame();
    onNotify(
      restarted
        ? 'Jogo e energia reiniciados para o estado inicial.'
        : 'Núcleo sem reinício rápido; recarregue o jogo para zerar a energia.',
    );
  };

  return (
    <section
      id="active-player"
      className="mt-8 overflow-hidden rounded-2xl border border-[#24314a] bg-[#111827] shadow-xl"
    >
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
            onClick={() => setShowTouchPad((visible) => !visible)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap ${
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
            onClick={toggleFullscreen}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
          >
            <Maximize2 className="h-4 w-4" />
            Tela cheia
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
          >
            <X className="h-4 w-4" />
            Fechar
          </button>
        </div>
      </div>

      <div className="flex justify-center bg-[#050811] p-2 sm:p-4">
        <div
          ref={screenWrapRef}
          className={`relative flex items-center justify-center overflow-hidden bg-black ${
            isFullscreen || aiActive ? 'fs-clean-controls' : ''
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

      {showTouchPad && !aiActive && !isFullscreen && <TouchControls />}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span>{footMessage}</span>
        <span className="font-mono-data text-[11px]">{isGba ? 'GBA' : 'SNES'}</span>
      </div>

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
              onClick={() => void saveSlot(slot)}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Salvar {slot}
            </button>
          ))}
          {([1, 2] as const).map((slot) => (
            <button
              key={`load-${slot}`}
              type="button"
              disabled={!ready || !slots[slot - 1].savedAt}
              onClick={() => {
                stopAI();
                void loadSlot(slot);
              }}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Carregar {slot}
            </button>
          ))}
          <button
            type="button"
            disabled={!ready}
            onClick={handleRestartGame}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Power className="h-4 w-4" />
            Reiniciar jogo
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => (aiActive ? stopAI() : startAI())}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-4 text-xs font-bold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45 ${
              aiActive ? 'bg-[#f59e0b] text-[#111827]' : 'bg-[#6ee7b7] text-[#07151a] hover:brightness-105'
            }`}
          >
            <Cpu className="h-4 w-4" />
            {aiActive ? 'Pausar IA Autônoma' : 'Ativar IA Autônoma'}
          </button>
        </div>
      </div>

      {pendingOverwriteSlot !== null && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#24314a] bg-[#172033] px-4 py-3 text-xs sm:px-5">
          <span className="text-[#eef3fb]">
            O Slot {pendingOverwriteSlot} já possui um save salvo. Deseja substituir?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void saveSlot(pendingOverwriteSlot, true)}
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

      <div className="border-t border-[#24314a] bg-[#0c1322] px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
          <span className={`font-semibold ${aiActive ? 'text-[#6ee7b7]' : 'text-[#94a3bf]'}`}>
            {aiActive ? 'IA autônoma ativa' : 'IA autônoma pausada'}
          </span>
          <span className="text-[#94a3bf]">· Tela:</span>
          <strong className="text-[#eef3fb]">{aiStatus.state}</strong>
          <span className="text-[#94a3bf]">· Movimento:</span>
          <span className="font-mono-data text-[#eef3fb]">{aiStatus.motion}%</span>
          <span className="text-[#94a3bf]">· Teclas:</span>
          <strong className="font-mono-data text-[#6ee7b7]">{aiStatus.keys.join('+') || 'nenhuma'}</strong>
        </div>
        <p className="mt-1 text-xs text-[#94a3bf]">{aiStatus.action}</p>
      </div>
    </section>
  );
}
