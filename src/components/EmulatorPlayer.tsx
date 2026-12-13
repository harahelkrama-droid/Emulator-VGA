import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Copy,
  Cpu,
  Gamepad2,
  Keyboard,
  LoaderCircle,
  Maximize2,
  Power,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { AutonomousGamePlayer } from '../ai-player.js';
import {
  mountEmulator,
  releaseAllGameInputs,
  restartEmulatorGame,
  setEmulatorFastForward,
  setHeldGameInputs,
  type BootErrorKind,
} from '../lib/emulatorBridge';
import { useSaveStates } from '../hooks/useSaveStates';
import { makeSaveGameKey } from '../lib/saveDb';
import { resetSnesRomHeader, setSnesRomHeader } from '../lib/snesWram';
import { toAssetUrl } from '../lib/urls';
import type { AIKey, AIStatusSnapshot, EncounterKnowledgeRecord, GameItem } from '../types/emulator';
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
  snapshot?: AIStatusSnapshot;
  learnedKnowledge?: Array<
    Omit<EncounterKnowledgeRecord, 'id' | 'game' | 'defeatedCount' | 'observedAt'>
  >;
}

interface AIActivityEntry {
  id: number;
  at: string;
  elapsedMs: number;
  state: string;
  motion: number;
  action: string;
  keys: AIKey[];
  context?: {
    mode: AIStatusSnapshot['mode'];
    behaviorLabel: string;
    sceneLabel: string;
    reason: string;
    roomId?: number;
    health?: number;
    maxHealth?: number;
    detectedEntity?: AIStatusSnapshot['detectedEntity'];
    detectedEntityLabel?: string;
    coreXStage?: AIStatusSnapshot['coreXStage'];
    countdownActive?: boolean;
    countdownSeconds?: number;
    bossFight?: AIStatusSnapshot['bossFight'];
    itemGate?: AIStatusSnapshot['itemGate'];
    deathState?: AIStatusSnapshot['deathState'];
    navTrace?: AIStatusSnapshot['navTrace'];
  };
}

const MAX_AI_ACTIVITY_ENTRIES = 5000;
const VISIBLE_AI_ACTIVITY_ENTRIES = 80;
type PlayerInputMode = 'keyboard' | 'gamepad';

function readGamepadInputs(gamepad: Gamepad): AIKey[] {
  const keys = new Set<AIKey>();
  // Layout padrão de botões (Gamepad API "standard"): vale mesmo quando o navegador
  // reporta `mapping` vazio — a maioria dos controles Bluetooth genéricos segue essa
  // ordem (0-3 botões de ação, 4-5 ombros, 8-9 select/start, 12-15 direcional).
  const buttonMap: Array<[number, AIKey]> = [
    [0, 'B'],
    [1, 'A'],
    [2, 'Y'],
    [3, 'X'],
    [4, 'L'],
    [5, 'R'],
    [8, 'SELECT'],
    [9, 'START'],
    [12, 'UP'],
    [13, 'DOWN'],
    [14, 'LEFT'],
    [15, 'RIGHT'],
  ];

  for (const [index, key] of buttonMap) {
    if (gamepad.buttons[index]?.pressed) keys.add(key);
  }

  const [horizontal = 0, vertical = 0] = gamepad.axes;
  if (vertical < -0.5) keys.add('UP');
  if (vertical > 0.5) keys.add('DOWN');
  if (horizontal < -0.5) keys.add('LEFT');
  if (horizontal > 0.5) keys.add('RIGHT');

  return [...keys];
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
  const snesRomHeaderRef = useRef<Uint8Array | null>(null);
  const [ready, setReady] = useState(false);
  const [inputMode, setInputMode] = useState<PlayerInputMode | null>(null);
  const [gamepadStatus, setGamepadStatus] = useState('Conecte um controle Bluetooth e pressione qualquer botão.');
  const [bootError, setBootError] = useState<{ message: string; kind: BootErrorKind } | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false,
  );
  const [footMessage, setFootMessage] = useState('Aguardando escolha do controle…');
  const [showTouchPad, setShowTouchPad] = useState(false);
  const [aiActive, setAiActive] = useState(false);
  const [aiStatus, setAiStatus] = useState<AutonomousStatus>(INITIAL_STATUS);
  const [aiActivity, setAiActivity] = useState<AIActivityEntry[]>([]);
  const [aiActivityTruncated, setAiActivityTruncated] = useState(false);
  const aiActivityRef = useRef<AIActivityEntry[]>([]);
  const aiActivityStartedAtRef = useRef<number | null>(null);
  const aiActivityIdRef = useRef(0);
  // `blob:` não tem extensão: usar o nome do arquivo escolhido, e não `file.split('.')`.
  const rawExt = (game.fileExt || game.file.split('.').pop() || '').toLowerCase();
  const isGba = rawExt === 'gba';
  const fileName = `${game.title}.${isGba ? 'gba' : rawExt === 'smc' || rawExt === 'fig' ? 'smc' : 'sfc'}`;
  const supportsGamepad = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  const noteSaveLoaded = useCallback(() => {
    aiPlayerRef.current?.reset();
  }, []);
  const {
    slots,
    slotsStatus,
    pendingOverwriteSlot,
    setPendingOverwriteSlot,
    refreshSlots,
    saveSlot,
    loadSlot,
    knowledgeLog,
    setKnowledgeLog,
    loadKnowledge,
    addKnowledge,
    clearKnowledge,
  } = useSaveStates(makeSaveGameKey(game), onNotify, noteSaveLoaded);

  useEffect(() => {
    let active = true;
    setKnowledgeLog([]);
    void loadKnowledge().then((entries) => {
      if (active) setKnowledgeLog(entries);
    });
    return () => {
      active = false;
    };
  }, [loadKnowledge, setKnowledgeLog]);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

  const stopAI = () => {
    aiPlayerRef.current?.stop();
    aiPlayerRef.current = null;
    releaseAllGameInputs();
    setEmulatorFastForward(null);
    setAiActive(false);
  };

  const recordAIActivity = (status: AutonomousStatus) => {
    const now = Date.now();
    const startedAt = aiActivityStartedAtRef.current ?? now;
    const snapshot = status.snapshot;
    const entry: AIActivityEntry = {
      id: aiActivityIdRef.current++,
      at: new Date(now).toISOString(),
      elapsedMs: now - startedAt,
      state: status.state,
      motion: status.motion,
      action: status.action,
      keys: [...status.keys],
      ...(snapshot
        ? {
            context: {
              mode: snapshot.mode,
              behaviorLabel: snapshot.behaviorLabel,
              sceneLabel: snapshot.sceneLabel,
              reason: snapshot.reason,
              roomId: snapshot.roomId,
              health: snapshot.health,
              maxHealth: snapshot.maxHealth,
              detectedEntity: snapshot.detectedEntity,
              detectedEntityLabel: snapshot.detectedEntityLabel,
              coreXStage: snapshot.coreXStage,
              countdownActive: snapshot.countdownActive,
              countdownSeconds: snapshot.countdownSeconds,
              bossFight: snapshot.bossFight,
              itemGate: snapshot.itemGate,
              deathState: snapshot.deathState,
              navTrace: snapshot.navTrace?.slice(-3),
            },
          }
        : {}),
    };
    const combined = [...aiActivityRef.current, entry];
    if (combined.length > MAX_AI_ACTIVITY_ENTRIES) {
      combined.splice(0, combined.length - MAX_AI_ACTIVITY_ENTRIES);
      setAiActivityTruncated(true);
    }
    aiActivityRef.current = combined;
    setAiActivity(combined);
  };

  const copyAIActivity = async () => {
    const entries = aiActivityRef.current;
    if (entries.length === 0) {
      onNotify('Ainda não há ações da IA para copiar.');
      return;
    }
    const startedAt = aiActivityStartedAtRef.current;
    const report = [
      'RetroPlay — registro da IA',
      `Jogo: ${game.title}`,
      `Início: ${startedAt ? new Date(startedAt).toISOString() : 'desconhecido'}`,
      `Decisões registradas: ${entries.length}${aiActivityTruncated ? ` (somente as últimas ${MAX_AI_ACTIVITY_ENTRIES}; registro truncado)` : ''}`,
      '',
      ...entries.map((entry) => JSON.stringify(entry)),
    ].join('\n');

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = report;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.select();
          if (!document.execCommand('copy')) {
            throw new Error('O navegador recusou a cópia para a área de transferência.');
          }
        } finally {
          textarea.remove();
        }
      }
      onNotify(`Registro copiado (${entries.length} decisões). Cole-o aqui na conversa.`);
    } catch (error) {
      onNotify(`Não foi possível copiar o registro: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const clearAIActivity = () => {
    aiActivityRef.current = [];
    setAiActivity([]);
    setAiActivityTruncated(false);
    aiActivityIdRef.current = 0;
  };

  useEffect(() => {
    // Tecla presa: se o foco sair da janela (alt-tab, troca de app no celular) com uma seta
    // apertada, o `keyup` nunca chega e o emulador continua andando sozinho ao voltar.
    const release = () => releaseAllGameInputs();
    const onVisibility = () => {
      if (document.hidden) release();
    };
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', release);
    };
  }, []);

  useEffect(() => {
    const syncLayout = () => {
      setIsFullscreen(Boolean(document.fullscreenElement) || isPseudoFullscreen);
      setIsPortraitViewport(window.innerHeight > window.innerWidth);
    };
    syncLayout();
    document.addEventListener('fullscreenchange', syncLayout);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('orientationchange', syncLayout);
    return () => {
      document.removeEventListener('fullscreenchange', syncLayout);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('orientationchange', syncLayout);
    };
  }, [isPseudoFullscreen]);

  useEffect(() => {
    let firstFrame = 0;
    let secondFrame = 0;
    const refreshEmulatorLayout = () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
      firstFrame = window.requestAnimationFrame(() => {
        secondFrame = window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event('resize'));
        });
      });
    };

    document.addEventListener('fullscreenchange', refreshEmulatorLayout);
    window.addEventListener('orientationchange', refreshEmulatorLayout);
    return () => {
      document.removeEventListener('fullscreenchange', refreshEmulatorLayout);
      window.removeEventListener('orientationchange', refreshEmulatorLayout);
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, []);

  useEffect(() => {
    if (!isPseudoFullscreen) return;
    const exitOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsPseudoFullscreen(false);
    };
    window.addEventListener('keydown', exitOnEscape);
    return () => window.removeEventListener('keydown', exitOnEscape);
  }, [isPseudoFullscreen]);

  useEffect(() => {
    resetSnesRomHeader();
    snesRomHeaderRef.current = null;
    if (isGba) return;
    let cancelled = false;
    const romUrl = game.isLocalBlob ? game.file : toAssetUrl(game.file);
    void fetch(romUrl)
      .then(async (response) => {
        if (!response.ok) return;
        const rom = new Uint8Array(await response.arrayBuffer());
        if (cancelled || rom.length < 0x8000) return;
        snesRomHeaderRef.current = rom;
        // Tenta o header no offset do arquivo escolhido (inclusive `.smc` com copier header de
        // 512 bytes). Se nada casar, o jogo pode não ser Super Metroid — a IA cai no modo visual.
        setSnesRomHeader(rom);
      })
      .catch(() => {
        // Outros jogos SNES não usam a leitura específica de menu do Super Metroid.
      });
    return () => {
      cancelled = true;
    };
  }, [game.file, game.isLocalBlob, isGba]);

  const retryBoot = () => {
    stopAI();
    setBootError(null);
    setFootMessage('Inicializando núcleo do emulador…');
    setRetryKey((k) => k + 1);
  };

  useEffect(() => {
    setReady(false);
    setBootError(null);
    if (!inputMode) return;
    setFootMessage('Preparando o carregamento do jogo…');
    if (!mountRef.current) return;

    let disposed = false;
    let cleanupEmulator: (() => void) | null = null;
    const targetUrl = game.isLocalBlob ? game.file : toAssetUrl(game.file);

    const boot = async () => {
      if (!game.isLocalBlob) {
        setFootMessage('Verificando o arquivo do jogo…');
        try {
          const response = await fetch(targetUrl, { method: 'HEAD', cache: 'no-store' });
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          const headUnsupported = response.status === 405 || response.status === 501;
          if (
            response.status === 404 ||
            (!response.ok && !headUnsupported) ||
            contentType.includes('text/html') ||
            response.headers.get('content-length') === '0'
          ) {
            if (!disposed) {
              const message =
                response.status === 404 || contentType.includes('text/html')
                  ? `O arquivo do jogo não foi encontrado (${game.file}). Verifique o catálogo ou selecione a ROM no aparelho.`
                  : `Não foi possível acessar a ROM (${game.file}, HTTP ${response.status}).`;
              setFootMessage(message);
              setBootError({ message, kind: 'format' });
              onNotify(message);
            }
            return;
          }
        } catch {
          if (!disposed) setFootMessage('Não foi possível verificar a ROM; tentando iniciar o núcleo…');
        }
      }

      if (disposed || !mountRef.current) return;
      setFootMessage('Carregando o núcleo e iniciando o jogo…');
      cleanupEmulator = mountEmulator({
        mountElement: mountRef.current,
        gameUrl: targetUrl,
        fileName,
        onReady: () => {
          if (disposed) return;
          setReady(true);
          setBootError(null);
          setFootMessage(
            inputMode === 'keyboard'
              ? 'Jogo pronto · Setas, Z(A), X(B), A(X), S(Y), Q(L), E(R), Enter(Start), V(Select)'
              : 'Jogo pronto · Controle Bluetooth selecionado',
          );
        },
        onError: (message, kind) => {
          if (disposed) return;
          setReady(false);
          setBootError({ message, kind: kind ?? 'unknown' });
          setFootMessage(message);
          onNotify(message);
        },
      });
      if (snesRomHeaderRef.current) setSnesRomHeader(snesRomHeaderRef.current);
    };

    void boot();
    return () => {
      disposed = true;
      stopAI();
      cleanupEmulator?.();
    };
  }, [game.file, inputMode, retryKey]);

  useEffect(() => {
    if (inputMode !== 'gamepad' || !ready || aiActive) return;

    let frameId = 0;
    let lastStatus = '';
    const updateStatus = (status: string) => {
      // Evita re-render a cada frame: só atualiza quando o texto muda.
      if (status !== lastStatus) {
        lastStatus = status;
        setGamepadStatus(status);
      }
    };
    const pollGamepad = () => {
      const connected = Array.from(navigator.getGamepads()).find((gamepad) => gamepad?.connected);
      if (!connected) {
        setHeldGameInputs([]);
        updateStatus('Nenhum controle detectado. Conecte-o e pressione qualquer botão.');
      } else {
        setHeldGameInputs(readGamepadInputs(connected));
        updateStatus(`Controle conectado: ${connected.id}`);
      }
      frameId = window.requestAnimationFrame(pollGamepad);
    };

    // Feedback imediato ao conectar/desconectar (o polling cobre o resto).
    const onConnected = (event: GamepadEvent) => {
      updateStatus(`Controle conectado: ${event.gamepad.id}`);
    };
    const onDisconnected = () => {
      setHeldGameInputs([]);
      updateStatus('Controle desconectado. Reconecte-o e pressione qualquer botão.');
    };
    window.addEventListener('gamepadconnected', onConnected);
    window.addEventListener('gamepaddisconnected', onDisconnected);

    frameId = window.requestAnimationFrame(pollGamepad);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('gamepadconnected', onConnected);
      window.removeEventListener('gamepaddisconnected', onDisconnected);
      setHeldGameInputs([]);
    };
  }, [aiActive, inputMode, ready]);

  const enterFullscreen = async () => {
    const element = screenWrapRef.current;
    if (!element || document.fullscreenElement) return;
    try {
      if (typeof element.requestFullscreen !== 'function') {
        setIsPseudoFullscreen(true);
        onNotify('Tela cheia nativa indisponível; usando modo tela cheia compatível.');
        return;
      }
      await element.requestFullscreen();
      const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
      try {
        await orientation?.lock?.('landscape');
      } catch {
        // A trava de orientação não é necessária para entrar em tela cheia.
      }
    } catch {
      setIsPseudoFullscreen(true);
      onNotify('Não foi possível abrir a tela cheia nativa; usando modo tela cheia compatível.');
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (isPseudoFullscreen) {
      setIsPseudoFullscreen(false);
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
    clearAIActivity();
    aiActivityStartedAtRef.current = Date.now();
    setShowTouchPad(false);
    setAiStatus(INITIAL_STATUS);
    recordAIActivity({ ...INITIAL_STATUS, action: 'Sessão da IA iniciada' });
    void enterFullscreen();
    const player = new AutonomousGamePlayer({
      onStatus: (status: AutonomousStatus) => {
        setAiStatus(status);
        recordAIActivity(status);
        for (const learnedKnowledge of status.learnedKnowledge ?? []) {
          void addKnowledge(learnedKnowledge).catch((error: unknown) => {
            onNotify(
              `Não foi possível salvar o conhecimento aprendido: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
        }
      },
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

  const aiSnapshot = aiStatus.snapshot;
  const bossFight = aiSnapshot?.bossFight;
  const armorAnalysis = aiSnapshot?.armorAnalysis;
  const guardian = aiSnapshot?.guardian;

  return (
    <section
      id="active-player"
      className="mt-10 overflow-hidden rounded-[1.75rem] border border-white/[0.09] bg-[#0e1624]/95 shadow-2xl shadow-black/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-gradient-to-r from-[#121d2d] to-[#0e1624] px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-extrabold tracking-tight text-white">{game.title}</h2>
          <p className="mt-1 flex items-center gap-2 text-[11px] font-medium text-[#91a0b6]">
            {isGba ? 'Game Boy Advance' : 'Super Nintendo'}
            <span aria-hidden="true">·</span>
            <span
              className={
                ready
                  ? 'text-[#8df3d0]'
                  : bootError
                    ? 'text-red-300'
                    : 'text-amber-200'
              }
            >
              {!inputMode
                ? 'Escolha como jogar'
                : ready
                  ? 'Pronto para jogar'
                  : bootError
                    ? 'Falha ao carregar'
                    : 'Iniciando jogo…'}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTouchPad((visible) => !visible)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
              showTouchPad
                ? 'border-[#8df3d0]/35 bg-[#8df3d0]/10 text-[#9af2d7]'
                : 'border-white/10 bg-white/[0.035] text-[#c5cfdd] hover:border-white/20 hover:bg-white/[0.07]'
            }`}
          >
            <Gamepad2 className="h-4 w-4" />
            Controle Touch
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.035] px-3.5 text-xs font-semibold text-[#c5cfdd] transition-colors hover:border-white/20 hover:bg-white/[0.07]"
          >
            <Maximize2 className="h-4 w-4" />
            Tela cheia
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.035] px-3.5 text-xs font-semibold text-[#c5cfdd] transition-colors hover:border-white/20 hover:bg-white/[0.07]"
          >
            <X className="h-4 w-4" />
            Fechar
          </button>
        </div>
      </div>

      <div className="flex justify-center bg-[radial-gradient(ellipse_at_50%_0%,rgba(49,90,103,.14),transparent_58%),#070b14] p-2 sm:p-6">
        <div
          ref={screenWrapRef}
          className={`relative flex items-center justify-center overflow-hidden bg-black ${
            isPseudoFullscreen ? 'fs-pseudo-fullscreen' : ''
          } ${
            aiActive || isFullscreen ? 'fs-clean-controls' : ''
          } ${
            isFullscreen
              ? 'h-screen w-screen'
              : 'emulator-screen max-w-[880px] rounded-xl border border-white/[0.07] shadow-[0_24px_70px_rgba(0,0,0,.45)]'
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
          {!inputMode && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[radial-gradient(ellipse_at_50%_35%,rgba(36,74,78,.32),transparent_56%),rgba(5,8,17,.97)] px-5 py-8 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#8df3d0]/20 bg-[#8df3d0]/[0.07] text-[#9af2d7] shadow-lg shadow-[#55d4b0]/[0.08]">
                <Gamepad2 className="h-7 w-7" />
              </span>
              <h3 className="mt-4 text-xl font-extrabold tracking-tight text-white">Escolha como deseja jogar</h3>
              <p className="mt-2 max-w-lg text-sm leading-relaxed text-[#a2b0c3]">
                Selecione o controle antes de iniciar {game.title}.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setInputMode('keyboard')}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-5 text-sm font-bold text-[#071915] shadow-lg shadow-[#55d4b0]/15 transition-transform hover:-translate-y-0.5"
                >
                  <Keyboard className="h-4 w-4" />
                  Teclado
                </button>
                <button
                  type="button"
                  disabled={!supportsGamepad}
                  onClick={() => {
                    setGamepadStatus('Conecte um controle Bluetooth e pressione qualquer botão.');
                    setInputMode('gamepad');
                  }}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-5 text-sm font-bold text-[#e2e8f0] transition-colors hover:border-[#8df3d0]/30 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Gamepad2 className="h-4 w-4" />
                  Controle Bluetooth
                </button>
              </div>
              <p className="mt-4 max-w-lg text-xs leading-relaxed text-[#7f8ea4]">
                Emparelhe o controle nas configurações do dispositivo antes de selecioná-lo. O navegador o detecta
                como um gamepad compatível.
              </p>
              {!supportsGamepad && (
                <p className="mt-2 text-xs text-amber-300">
                  Este navegador não oferece suporte a controles externos.
                </p>
              )}
            </div>
          )}
          {inputMode && !ready && (
            <div
              role={bootError ? 'alert' : 'status'}
              className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#050811]/95 px-6 py-8 text-center"
            >
              {bootError ? (
                <>
                  <AlertCircle className="h-10 w-10 text-red-300" />
                  <h3 className="mt-4 text-lg font-bold text-[#eef3fb]">Não foi possível iniciar o jogo</h3>
                  <p className="mt-2 max-w-lg text-sm leading-relaxed text-[#b8c5dc]">{bootError.message}</p>
                  <button
                    type="button"
                    onClick={retryBoot}
                    className="mt-5 inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#6ee7b7] px-4 text-sm font-bold text-[#07151a] hover:brightness-105"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Tentar novamente
                  </button>
                  {bootError.kind === 'webgl' && (
                    <a
                      href="https://get.webgl.org/"
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 text-xs font-semibold text-[#6ee7b7] underline underline-offset-4"
                    >
                      Testar suporte a WebGL
                    </a>
                  )}
                </>
              ) : (
                <>
                  <LoaderCircle className="h-10 w-10 animate-spin text-[#6ee7b7]" />
                  <h3 className="mt-4 text-lg font-bold text-[#eef3fb]">Preparando {game.title}</h3>
                  <p className="mt-2 max-w-lg text-sm text-[#b8c5dc]">{footMessage}</p>
                  <p className="mt-1 text-xs text-[#71819d]">
                    O primeiro carregamento pode levar alguns segundos.
                  </p>
                </>
              )}
            </div>
          )}
          {isFullscreen && (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="absolute left-2 top-2 z-30 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/25 bg-black/75 px-3 text-xs font-bold text-white shadow-lg"
            >
              <X className="h-4 w-4" />
              Sair da tela cheia
            </button>
          )}
          {showTouchPad && !aiActive && isFullscreen && <TouchControls overlay />}
          {aiActive && (
            <button
              type="button"
              onClick={() => void copyAIActivity()}
              className="absolute right-2 top-2 z-20 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/25 bg-black/75 px-3 text-xs font-bold text-white shadow-lg"
            >
              <Copy className="h-4 w-4" />
              Copiar registro
            </button>
          )}
        </div>
      </div>

      {showTouchPad && !aiActive && !isFullscreen && <TouchControls />}

      {bootError?.kind === 'webgl' && !ready && (
        <div className="border-t border-red-900/40 bg-[#2a1418] px-4 py-3 text-xs text-red-100 sm:px-5">
          <p className="font-semibold text-red-200">Como ativar o WebGL neste navegador</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-red-100/90">
            <li>
              Chrome / Edge no PC: Configurações → Sistema → ligue <strong>“Usar aceleração de hardware”</strong> e
              reinicie o navegador.
            </li>
            <li>Celular/tablet: atualize o Chrome ou Edge; WebViews antigas sem GPU não rodam o núcleo.</li>
            <li>Modo de economia de energia, VPN embutida ou GPU desativada também bloqueiam o WebGL.</li>
          </ul>
          <a
            href="https://get.webgl.org/"
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-300/40 bg-red-950/40 px-3 font-semibold text-red-100 hover:bg-red-900/40"
          >
            Testar suporte a WebGL (get.webgl.org)
          </a>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span className={bootError && !ready ? 'font-semibold text-red-300' : ''}>{footMessage}</span>
        {inputMode === 'gamepad' && <span>{gamepadStatus}</span>}
        <span className="font-mono-data text-[11px]">{isGba ? 'GBA' : 'SNES'}</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#24314a] px-4 py-3.5 sm:px-5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef3fb]">
            <Save className="h-4 w-4 text-[#6ee7b7]" />
            Save States neste navegador
          </div>
          <p className="mt-0.5 text-xs text-[#94a3bf]">
            {slotsStatus === 'checking'
              ? 'Verificando os saves locais…'
              : slotsStatus === 'error'
                ? 'Não foi possível acessar os saves deste navegador.'
                : `Salvos somente neste navegador · Slot 1 ${slots[0].savedAt ? 'salvo' : 'vazio'} · Slot 2 ${slots[1].savedAt ? 'salvo' : 'vazio'}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {([1, 2] as const).map((slot) => (
            <button
              key={`save-${slot}`}
              type="button"
              disabled={!ready || slotsStatus !== 'ready'}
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
              disabled={!ready || slotsStatus !== 'ready' || !slots[slot - 1].savedAt}
              onClick={() => {
                void loadSlot(slot);
              }}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Carregar {slot}
            </button>
          ))}
          <button
            type="button"
            disabled={!aiActive}
            onClick={() => {
              aiPlayerRef.current?.reset();
              onNotify('Memória da IA zerada. O agente continuará com um contexto novo.');
            }}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Cpu className="h-4 w-4" />
            Zerar memória da IA
          </button>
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
            onClick={() => {
              if (aiActive) {
                recordAIActivity({ ...aiStatus, action: 'IA pausada pelo usuário', keys: [] });
                stopAI();
              } else {
                startAI();
              }
            }}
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
            O Slot {pendingOverwriteSlot} já possui um save neste navegador. Deseja substituí-lo?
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

      <details className="border-t border-[#24314a] bg-[#0c1322]">
        <summary className="cursor-pointer px-4 py-3.5 text-sm font-bold text-[#eef3fb] sm:px-5">
          Banco de Conhecimento <span className="font-mono-data text-[#6ee7b7]">({knowledgeLog.length})</span>
          <span className="ml-2 text-xs font-normal text-[#94a3bf]">
            Aprendizados registrados para este jogo
          </span>
        </summary>
        <div className="px-4 pb-3.5 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs text-[#94a3bf]">Memória persistida neste navegador para este jogo.</p>
            </div>
            <button
              type="button"
              disabled={knowledgeLog.length === 0}
              onClick={() => {
                if (!window.confirm('Apagar todo o conhecimento salvo para este jogo?')) return;
                void clearKnowledge()
                  .then(() => onNotify('Conhecimento da IA apagado para este jogo.'))
                  .catch((error: unknown) =>
                    onNotify(
                      `Não foi possível apagar o conhecimento: ${
                        error instanceof Error ? error.message : String(error)
                      }`,
                    ),
                  );
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Trash2 className="h-4 w-4" />
              Limpar conhecimento
            </button>
          </div>
          {knowledgeLog.length > 0 && (
            <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto text-xs text-[#94a3bf]">
              {knowledgeLog.slice(0, 12).map((entry) => (
                <li key={entry.id} className="truncate">
                  <span className="text-[#eef3fb]">{entry.powerName}</span>
                  {' · '}
                  {entry.entityLabel}
                  {' · '}
                  {entry.defeatedCount} registro{entry.defeatedCount === 1 ? '' : 's'}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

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

      <details
        open={Boolean(bossFight)}
        className="border-t border-[#24314a] bg-[#111827]"
      >
        <summary className="cursor-pointer px-4 py-3.5 text-sm font-bold text-[#eef3fb] sm:px-5">
          <span>Dados da IA</span>
          <span className="ml-2 text-xs font-normal text-[#94a3bf]">
            {bossFight ? `Plano do Chefe · ${bossFight.bossName}` : 'armadura, munição, guarda e exploração'}
          </span>
        </summary>
        <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 sm:px-5">
          {bossFight && (
            <section className="rounded-xl border border-[#6ee7b7]/25 bg-[#0c1322] p-3 sm:col-span-2">
              <h3 className="text-sm font-bold text-[#6ee7b7]">Plano do Chefe · {bossFight.bossName}</h3>
              <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <p className="text-[#94a3bf]">Fase</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">{bossFight.phaseLabel}</p>
                </div>
                <div>
                  <p className="text-[#94a3bf]">Arma</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">{bossFight.ammoLabel || bossFight.ammo}</p>
                </div>
                <div>
                  <p className="text-[#94a3bf]">Ponto fraco</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">{bossFight.weakPoint}</p>
                </div>
                <div>
                  <p className="text-[#94a3bf]">Janela</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">
                    {bossFight.windowOpen ? 'Aberta' : 'Fechada'} · {bossFight.windowLabel}
                  </p>
                </div>
                <div>
                  <p className="text-[#94a3bf]">Dano causado</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">{bossFight.damageDealt}</p>
                </div>
                <div>
                  <p className="text-[#94a3bf]">Acertos</p>
                  <p className="mt-0.5 font-semibold text-[#eef3fb]">{bossFight.hits}</p>
                </div>
              </div>
            </section>
          )}

          <section className="rounded-xl border border-[#24314a] bg-[#0c1322] p-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#eef3fb]">Armadura e munição</h3>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              <p className="text-[#94a3bf]">
                Traje <strong className="text-[#eef3fb]">{armorAnalysis?.suitTier ?? '—'}</strong>
              </p>
              <p className="text-[#94a3bf]">
                Redução{' '}
                <strong className="text-[#eef3fb]">
                  {armorAnalysis ? `${armorAnalysis.damageReductionPct}%` : '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                HP{' '}
                <strong className="text-[#eef3fb]">
                  {aiSnapshot?.health ?? '—'} / {aiSnapshot?.maxHealth ?? '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                Reserva{' '}
                <strong className="text-[#eef3fb]">
                  {aiSnapshot?.reserveEnergy ?? '—'} / {aiSnapshot?.reserveMax ?? '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                Mísseis{' '}
                <strong className="text-[#eef3fb]">
                  {aiSnapshot?.missiles ?? '—'} / {aiSnapshot?.maxMissiles ?? '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                Supers{' '}
                <strong className="text-[#eef3fb]">
                  {aiSnapshot?.supers ?? '—'} / {aiSnapshot?.maxSupers ?? '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                Power Bombs{' '}
                <strong className="text-[#eef3fb]">
                  {aiSnapshot?.powerBombs ?? '—'} / {aiSnapshot?.maxPowerBombs ?? '—'}
                </strong>
              </p>
              <p className="text-[#94a3bf]">
                Peças equipadas{' '}
                <strong className="text-[#eef3fb]">
                  {armorAnalysis ? `${armorAnalysis.equippedCount}/${armorAnalysis.totalPieces}` : '—'}
                </strong>
              </p>
            </div>
            {armorAnalysis && (
              <p className="mt-2 text-xs text-[#94a3bf]">
                HP efetivo {armorAnalysis.effectiveHp} · térmica{' '}
                {armorAnalysis.thermalProtected ? 'protegida' : 'sem proteção'} · líquidos{' '}
                {armorAnalysis.liquidMobility ? 'mobilidade' : 'limitada'}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-[#24314a] bg-[#0c1322] p-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#eef3fb]">Guarda e navegação</h3>
            {guardian ? (
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                <p className="text-[#94a3bf]">
                  Severidade <strong className="text-[#eef3fb]">{guardian.severity}</strong>
                </p>
                <p className="text-[#94a3bf]">
                  Travamento <strong className="text-[#eef3fb]">{guardian.stallTicks} ticks</strong>
                </p>
                <p className="text-[#94a3bf]">
                  Sala <strong className="text-[#eef3fb]">{guardian.roomTicks} ticks</strong>
                </p>
                <p className="text-[#94a3bf]">
                  Degrau <strong className="text-[#eef3fb]">{guardian.escapeRung} · {guardian.escapeStep}</strong>
                </p>
                <p className="text-[#94a3bf]">
                  Hipóteses descartadas <strong className="text-[#eef3fb]">{guardian.deadHypotheses}</strong>
                </p>
                <p className="text-[#94a3bf]">
                  Inventário{' '}
                  <strong className="text-[#eef3fb]">
                    {guardian.inventoryTrusted ? 'confiável' : guardian.inventoryIssue || 'não confiável'}
                  </strong>
                </p>
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#94a3bf]">Sem dados da guarda.</p>
            )}
            {aiSnapshot?.spatialRecovery && (
              <p className="mt-2 rounded-lg bg-[#172033] p-2 text-xs text-[#94a3bf]">
                Recuperação espacial · {aiSnapshot.spatialRecovery.phase} para {aiSnapshot.spatialRecovery.dir} ·{' '}
                {aiSnapshot.spatialRecovery.region} — {aiSnapshot.spatialRecovery.reason}
              </p>
            )}
            {aiSnapshot?.mapExploration?.checklistSummary && (
              <p className="mt-2 text-xs text-[#94a3bf]">
                <span className="font-semibold text-[#eef3fb]">Objetivos: </span>
                {aiSnapshot.mapExploration.checklistSummary}
              </p>
            )}
          </section>
        </div>
      </details>

      <div className="border-t border-[#24314a] bg-[#111827] px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#eef3fb]">
              Registro da IA <span className="font-mono-data text-[#6ee7b7]">({aiActivity.length})</span>
            </h3>
            <p className="mt-1 text-xs text-[#94a3bf]">
              Guarda cada decisão, tela, tecla e contexto para você copiar e enviar.
              {aiActivityTruncated ? ` Limite: últimas ${MAX_AI_ACTIVITY_ENTRIES} decisões.` : ''}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={aiActivity.length === 0}
              onClick={() => void copyAIActivity()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6ee7b7] px-3 text-xs font-bold text-[#07151a] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Copy className="h-4 w-4" />
              Copiar tudo
            </button>
            <button
              type="button"
              disabled={aiActivity.length === 0}
              onClick={clearAIActivity}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Trash2 className="h-4 w-4" />
              Limpar
            </button>
          </div>
        </div>
        <div className="mt-3 max-h-64 space-y-2 overflow-y-auto rounded-lg border border-[#24314a] bg-[#0c1322] p-3">
          {aiActivity.length === 0 ? (
            <p className="text-xs text-[#94a3bf]">Inicie a IA para começar a registrar as ações.</p>
          ) : (
            aiActivity.slice(-VISIBLE_AI_ACTIVITY_ENTRIES).reverse().map((entry) => (
              <div key={entry.id} className="border-b border-[#24314a] pb-2 text-xs last:border-0 last:pb-0">
                <div className="flex flex-wrap gap-x-2 text-[#94a3bf]">
                  <span>{new Date(entry.at).toLocaleTimeString()}</span>
                  <span>+{(entry.elapsedMs / 1000).toFixed(1)}s</span>
                  <span>{entry.state}</span>
                  <span className="font-mono-data text-[#6ee7b7]">{entry.keys.join('+') || 'sem teclas'}</span>
                </div>
                <p className="mt-0.5 text-[#eef3fb]">{entry.action}</p>
                {entry.context && (
                  <p className="mt-0.5 text-[#94a3bf]">
                    {entry.context.mode} · {entry.context.behaviorLabel}
                    {entry.context.roomId !== undefined ? ` · sala ${entry.context.roomId}` : ''}
                    {entry.context.detectedEntityLabel ? ` · ${entry.context.detectedEntityLabel}` : ''}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
