import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Gamepad2, Keyboard, LoaderCircle, Maximize2, Power, RotateCcw, Save, X } from 'lucide-react';
import {
  mountEmulator,
  releaseAllGameInputs,
  restartEmulatorGame,
  setHeldGameInputs,
  type BootErrorKind,
} from '../lib/emulatorBridge';
import { useSaveStates } from '../hooks/useSaveStates';
import { makeSaveGameKey } from '../lib/saveDb';
import { toAssetUrl } from '../lib/urls';
import type { GameInputKey, GameItem } from '../types/emulator';
import { TouchControls } from './TouchControls';

interface EmulatorPlayerProps {
  game: GameItem;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

type PlayerInputMode = 'keyboard' | 'gamepad';

interface ScreenWakeLockSentinel {
  readonly released: boolean;
  addEventListener(type: 'release', listener: () => void): void;
  release(): Promise<void>;
}

interface ScreenWakeLockManager {
  request(type: 'screen'): Promise<ScreenWakeLockSentinel>;
}

function getScreenWakeLockManager(): ScreenWakeLockManager | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { wakeLock?: ScreenWakeLockManager }).wakeLock ?? null;
}

function readGamepadInputs(gamepad: Gamepad): GameInputKey[] {
  const keys = new Set<GameInputKey>();
  // Layout padrão de botões (Gamepad API "standard"): vale mesmo quando o navegador
  // reporta `mapping` vazio — a maioria dos controles Bluetooth genéricos segue essa
  // ordem (0-3 botões de ação, 4-5 ombros, 8-9 select/start, 12-15 direcional).
  const buttonMap: Array<[number, GameInputKey]> = [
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

export function EmulatorPlayer({ game, onClose, onNotify }: EmulatorPlayerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const screenWrapRef = useRef<HTMLDivElement | null>(null);
  const wakeLockRef = useRef<ScreenWakeLockSentinel | null>(null);
  const wakeLockRequestInFlightRef = useRef(false);
  const keepScreenOnRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [keepScreenOn, setKeepScreenOn] = useState(false);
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
  // `blob:` não tem extensão: usar o nome do arquivo escolhido, e não `file.split('.')`.
  const rawExt = (game.fileExt || game.file.split('.').pop() || '').toLowerCase();
  const isGba = rawExt === 'gba';
  const fileName = `${game.title}.${isGba ? 'gba' : rawExt === 'smc' || rawExt === 'fig' ? 'smc' : 'sfc'}`;
  const supportsGamepad = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  const supportsScreenWakeLock = getScreenWakeLockManager() !== null;
  const { slots, slotsStatus, pendingOverwriteSlot, setPendingOverwriteSlot, refreshSlots, saveSlot, loadSlot } =
    useSaveStates(makeSaveGameKey(game), onNotify);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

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

  const acquireScreenWakeLock = useCallback(async () => {
    if (
      !keepScreenOnRef.current ||
      wakeLockRef.current ||
      wakeLockRequestInFlightRef.current
    ) {
      return;
    }

    const manager = getScreenWakeLockManager();
    if (!manager) {
      keepScreenOnRef.current = false;
      setKeepScreenOn(false);
      onNotify('Este navegador não oferece suporte para manter a tela ativa.');
      return;
    }

    wakeLockRequestInFlightRef.current = true;
    try {
      const sentinel = await manager.request('screen');
      if (!keepScreenOnRef.current) {
        await sentinel.release();
        return;
      }
      wakeLockRef.current = sentinel;
      setKeepScreenOn(true);
      sentinel.addEventListener('release', () => {
        if (wakeLockRef.current !== sentinel) return;
        wakeLockRef.current = null;
        if (keepScreenOnRef.current && document.visibilityState === 'visible') {
          keepScreenOnRef.current = false;
          setKeepScreenOn(false);
          onNotify('O navegador liberou a tela ativa. Ative novamente se quiser continuar.');
        }
      });
    } catch {
      if (keepScreenOnRef.current) {
        keepScreenOnRef.current = false;
        setKeepScreenOn(false);
        onNotify('Não foi possível manter a tela ativa neste dispositivo.');
      }
    } finally {
      wakeLockRequestInFlightRef.current = false;
    }
  }, [onNotify]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void acquireScreenWakeLock();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [acquireScreenWakeLock]);

  useEffect(
    () => () => {
      keepScreenOnRef.current = false;
      const sentinel = wakeLockRef.current;
      wakeLockRef.current = null;
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
    },
    [],
  );

  const toggleKeepScreenOn = async () => {
    if (keepScreenOnRef.current) {
      keepScreenOnRef.current = false;
      setKeepScreenOn(false);
      const sentinel = wakeLockRef.current;
      wakeLockRef.current = null;
      if (sentinel && !sentinel.released) {
        try {
          await sentinel.release();
        } catch {
          onNotify('Não foi possível liberar a trava de tela; ela será encerrada pelo navegador.');
        }
      }
      return;
    }

    keepScreenOnRef.current = true;
    await acquireScreenWakeLock();
  };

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

  const retryBoot = () => {
    releaseAllGameInputs();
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
    };

    void boot();
    return () => {
      disposed = true;
      releaseAllGameInputs();
      cleanupEmulator?.();
    };
  }, [game.file, inputMode, retryKey]);

  useEffect(() => {
    if (inputMode !== 'gamepad' || !ready) return;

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
  }, [inputMode, ready]);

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

  const handleRestartGame = () => {
    if (!ready) return;
    releaseAllGameInputs();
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
            disabled={!ready || !supportsScreenWakeLock}
            onClick={() => void toggleKeepScreenOn()}
            aria-pressed={keepScreenOn}
            title={
              supportsScreenWakeLock
                ? 'Evita o bloqueio automático enquanto o jogo estiver aberto'
                : 'Este navegador não oferece suporte para manter a tela ativa'
            }
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              keepScreenOn
                ? 'border-[#8df3d0]/35 bg-[#8df3d0]/10 text-[#9af2d7]'
                : 'border-white/10 bg-white/[0.035] text-[#c5cfdd] hover:border-white/20 hover:bg-white/[0.07]'
            }`}
          >
            <Power className="h-4 w-4" />
            {keepScreenOn ? 'Tela ativa' : 'Manter tela ativa'}
          </button>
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

      <p className="border-b border-white/[0.06] px-4 py-2.5 text-xs leading-relaxed text-[#91a0b6] sm:px-6">
        Para jogar na TV, inicie <strong className="text-[#c5cfdd]">Espelhar tela</strong> nas configurações rápidas
        do Android e deixe o navegador aberto. Um PWA não continua o jogo se você bloquear o celular manualmente.
        {!supportsScreenWakeLock && ' Este navegador não suporta a opção de manter a tela ativa.'}
      </p>

      <div className="flex justify-center bg-[radial-gradient(ellipse_at_50%_0%,rgba(49,90,103,.14),transparent_58%),#070b14] p-2 sm:p-6">
        <div
          ref={screenWrapRef}
          className={`relative flex items-center justify-center overflow-hidden bg-black ${
            isPseudoFullscreen ? 'fs-pseudo-fullscreen' : ''
          } ${
            isFullscreen ? 'fs-clean-controls' : ''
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
          {showTouchPad && isFullscreen && <TouchControls overlay />}
        </div>
      </div>

      {showTouchPad && !isFullscreen && <TouchControls />}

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
            disabled={!ready}
            onClick={handleRestartGame}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Power className="h-4 w-4" />
            Reiniciar jogo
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

    </section>
  );
}
