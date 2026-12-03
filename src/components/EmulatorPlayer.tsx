import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Camera, Gamepad2, Maximize2, Power, Save, Video, X } from 'lucide-react';
import { startGameRecording, type GameRecording } from '../lib/gameRecording';
import { captureGameScreenshot, screenshotFileName } from '../lib/gameScreenshot';
import {
  getEmulatorGameManager,
  clearEmulatorInputs,
  getEmulatorFailureMessage,
  hasEmulatorFailed,
  isEmulatorReady,
  mountEmulator,
  refreshEmulatorLayout,
  restartEmulatorGame,
} from '../lib/emulatorBridge';
import { getSaveSummary, readSaveSlot, writeSaveSlot } from '../lib/saveDb';
import { AiController, type AiControllerStatus } from '../lib/aiController';
import type { GameItem, SaveSlotSummary } from '../types/emulator';
import { systemForGame, systemLabel } from '../lib/rom';
import { TouchControls } from './TouchControls';
import { InternalAiPanel } from './InternalAiPanel';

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
  // O botão nativo do EmulatorJS usa um filho do player como elemento fullscreen.
  const [nativeFullscreenHost, setNativeFullscreenHost] = useState<HTMLElement | null>(null);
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
  const [showFullscreenTouchPad, setShowFullscreenTouchPad] = useState(true);
  const [aiActive, setAiActive] = useState(false);
  const [showAiPanel, setShowAiPanel] = useState(true);
  const [aiStatus, setAiStatus] = useState<AiControllerStatus | null>(null);
  const [recordingState, setRecordingState] = useState<'idle' | 'recording' | 'finalizing'>('idle');
  const [recordingMessage, setRecordingMessage] = useState('');
  const [video, setVideo] = useState<{ url: string; filename: string } | null>(null);
  const [screenshot, setScreenshot] = useState<{ url: string; filename: string } | null>(null);
  const recordingRef = useRef<GameRecording | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const screenshotUrlRef = useRef<string | null>(null);

  const aiControllerRef = useRef<AiController | null>(null);
  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;

  // Nome original do arquivo (com extensão) — não o URL blob:, que não preserva
  // a extensão. Usado para detectar o formato/núcleo.
  const romName = game.fileName ?? game.file;
  const fileName = romName;
  const system = systemForGame(game);
  const saveKey = game.saveKey ?? game.file;

  // Uma gravação pertence ao jogo aberto. Ao trocar ou fechar, libera câmera virtual e URL.
  useEffect(() => {
    setRecordingState('idle');
    setRecordingMessage('');
    setVideo(null);
    setScreenshot(null);
    return () => {
      recordingRef.current?.discard();
      recordingRef.current = null;
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
      if (screenshotUrlRef.current) URL.revokeObjectURL(screenshotUrlRef.current);
      screenshotUrlRef.current = null;
    };
  }, [game.file]);

  const toggleRecording = () => {
    const showRecordingMessage = (message: string) => { setRecordingMessage(message); notifyRef.current(message); };
    if (recordingRef.current) {
      setRecordingState('finalizing');
      setRecordingMessage('Finalizando vídeo…');
      recordingRef.current.stop();
      return;
    }
    if (!ready) { showRecordingMessage('Aguarde o jogo iniciar para gravar.'); return; }
    const canvas = mountRef.current?.querySelector('canvas');
    if (!canvas) { showRecordingMessage('Não foi possível localizar a imagem do jogo.'); return; }
    try {
      recordingRef.current = startGameRecording(canvas, (blob) => {
        recordingRef.current = null;
        if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
        const url = URL.createObjectURL(blob);
        videoUrlRef.current = url;
        const extension = blob.type.startsWith('video/mp4') ? 'mp4' : 'webm';
        setVideo({ url, filename: `jogo-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}` });
        setRecordingState('idle');
        showRecordingMessage('Gravação pronta. Toque em Baixar vídeo, envie o arquivo na conversa (ou suba no seu Drive/YouTube e mande o link).');
      }, (message) => {
        recordingRef.current?.discard();
        recordingRef.current = null;
        setRecordingState('idle');
        showRecordingMessage(message);
      });
      setRecordingState('recording');
      showRecordingMessage('Gravando somente a imagem do jogo, sem áudio.');
    } catch (error) {
      showRecordingMessage(error instanceof Error ? error.message : 'Não foi possível iniciar a gravação.');
    }
  };

  // Print do instante atual: é o material mais direto para conferir alvos e saltos.
  const takeScreenshot = () => {
    const showRecordingMessage = (message: string) => { setRecordingMessage(message); notifyRef.current(message); };
    const canvas = mountRef.current?.querySelector('canvas');
    if (!canvas) { showRecordingMessage('Não foi possível localizar a imagem do jogo.'); return; }
    void captureGameScreenshot(canvas).then((blob) => {
      if (screenshotUrlRef.current) URL.revokeObjectURL(screenshotUrlRef.current);
      const url = URL.createObjectURL(blob);
      screenshotUrlRef.current = url;
      setScreenshot({ url, filename: screenshotFileName(new Date()) });
      showRecordingMessage('Print pronto. Toque em Baixar print e envie na conversa.');
    }).catch((error: unknown) => {
      showRecordingMessage(error instanceof Error ? error.message : 'Falha ao capturar a imagem.');
    });
  };

  const refreshSlots = async () => {
    try {
      const summary = await getSaveSummary(saveKey);
      setSlots(summary);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    const syncLayout = () => {
      const fullscreenElement = document.fullscreenElement;
      const activeFs = Boolean(fullscreenElement && screenWrapRef.current?.contains(fullscreenElement));
      setIsFullscreen(activeFs);
      setNativeFullscreenHost(activeFs && fullscreenElement instanceof HTMLElement &&
        mountRef.current?.contains(fullscreenElement) ? fullscreenElement : null);
      setIsPortraitViewport(window.innerHeight > window.innerWidth);
      if (!activeFs) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {
          // Ignore unlock errors
        }
      }
    };
    const onFullscreenChange = () => {
      if (document.fullscreenElement && screenWrapRef.current?.contains(document.fullscreenElement)) {
        setShowFullscreenTouchPad(true);
      }
      syncLayout();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('orientationchange', syncLayout);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('orientationchange', syncLayout);
    };
  }, []);

  // O canvas do EmulatorJS só é criado quando o núcleo inicia e o runtime
  // calcula o tamanho no momento do `start`. Sem um "empurrão" de resize ao
  // entrar/sair de tela cheia e ao girar o celular, o jogo pode ficar
  // desenhado num quadro pequeno até o próximo evento de janela.
  useEffect(() => {
    const bump = window.setTimeout(() => refreshEmulatorLayout(), 250);
    return () => window.clearTimeout(bump);
  }, [isFullscreen, isPortraitViewport, ready]);

  // Inicializa o controlador da IA uma vez (100% interna, no navegador).
  useEffect(() => {
    const controller = new AiController();
    controller.onStatus = (s) => setAiStatus(s);
    controller.onNotify = (m) => notifyRef.current(m);
    aiControllerRef.current = controller;
    return () => {
      controller.dispose();
      aiControllerRef.current = null;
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
    // Trava a orientação PAISAGEM (jogo em tela cheia horizontal). Retesta
    // uma vez se o navegador rejeitar; se ainda falhar, o CSS
    // (fs-landscape-rotated) rotaciona o jogo para paisagem automaticamente.
    const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      try {
        await orientation.lock('landscape');
      } catch {
        try {
          await orientation.lock('landscape');
        } catch {
          // Sem lock nativo: a classe CSS trata a rotação.
        }
      }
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

    // Watchdog: se em 45s o núcleo não ficar pronto, mostramos o motivo real
    // (ROM ausente, núcleo faltando, WebGL bloqueado…) em vez de deixar o
    // jogador olhando "Inicializando…" para sempre.
    const watchdog = window.setTimeout(() => {
      if (disposed || isEmulatorReady()) return;
      const msg = hasEmulatorFailed()
        ? getEmulatorFailureMessage('O emulador não conseguiu iniciar este jogo.')
        : 'O emulador está demorando para iniciar. Verifique a conexão (o núcleo é baixado do próprio site) e tente Reiniciar jogo.';
      setReady(false);
      setFootMessage(msg);
      notifyRef.current(msg);
    }, 45000);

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
        system,
        gameName: game.saveKey ? `${game.saveKey}.${fileName.split('.').pop()?.toLowerCase()}` : undefined,
        onReady: () => {
          window.clearTimeout(watchdog);
          setReady(true);
          setFootMessage('Pronto · Setas, Z(A), X(B), A(X), S(Y), Enter(Start), V(Select)');
        },
        onError: (msg) => {
          window.clearTimeout(watchdog);
          setReady(false);
          setFootMessage(msg);
          onNotify(msg);
        },
      });
    };

    void boot();

    return () => {
      disposed = true;
      window.clearTimeout(watchdog);
      if (cleanupEmu) cleanupEmu();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.file]);

  const performSaveSlot = async (slot: 1 | 2, force = false) => {
    try {
      if (!isEmulatorReady()) {
        onNotify('Aguarde o emulador terminar de iniciar.');
        return;
      }
      const existing = await readSaveSlot(saveKey, slot);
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
      await writeSaveSlot(saveKey, slot, bytes);
      await refreshSlots();
      onNotify(`Slot ${slot} salvo neste navegador.`);
    } catch {
      onNotify('Não foi possível salvar. Verifique o armazenamento do navegador.');
    }
  };

  const performLoadSlot = async (slot: 1 | 2) => {
    try {
      if (!isEmulatorReady()) {
        onNotify('Aguarde o emulador terminar de iniciar.');
        return;
      }
      const saved = await readSaveSlot(saveKey, slot);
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
      if (aiStatus?.running) clearEmulatorInputs();
      onNotify(`Slot ${slot} carregado.`);
    } catch {
      onNotify('Não foi possível carregar o save neste navegador.');
    }
  };


  const handleFullscreenToggle = () => {
    if (document.fullscreenElement) {
      void exitFullscreen();
    } else {
      setShowFullscreenTouchPad(true);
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

  const handleAiPlay = async () => {
    if (!ready) {
      onNotify('Aguarde o emulador terminar de iniciar.');
      return;
    }
    // Entra em tela cheia paisagem e inicia a IA interna. A rede salva é
    // carregada antes de começar, para a IA continuar de onde parou.
    setShowFullscreenTouchPad(true);
    await enterFullscreen();
    setShowAiPanel(false);
    const controller = aiControllerRef.current;
    if (controller) {
      await controller.loadBrain();
      controller.start();
    }
    setAiActive(true);
    onNotify('IA interna iniciada em tela cheia.');
  };

  const handleManualPlay = () => {
    aiControllerRef.current?.stop();
    setAiActive(false);
    setShowAiPanel(true);
    void exitFullscreen();
    onNotify('Voltando ao controle manual.');
  };

  const fullscreenControls = (
    <>
      {showFullscreenTouchPad && <TouchControls fullscreen />}
      <div className="fullscreen-toolbar" onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => setShowFullscreenTouchPad((value) => !value)}
          aria-pressed={showFullscreenTouchPad}>
          {showFullscreenTouchPad ? 'Ocultar controles' : 'Mostrar controles'}
        </button>
        {aiActive && <button type="button" onClick={() => setShowAiPanel((value) => !value)}>
          {showAiPanel ? 'Ocultar IA' : 'Mostrar IA'}
        </button>}
        <button type="button" onClick={toggleRecording} disabled={recordingState === 'finalizing' || (!ready && recordingState !== 'recording')}
          aria-pressed={recordingState === 'recording'}>
          {recordingState === 'recording' ? 'Parar gravação' : recordingState === 'finalizing' ? 'Finalizando…' : 'Gravar vídeo'}
        </button>
        <button type="button" onClick={takeScreenshot} disabled={!ready}>Print</button>
        {video && <a href={video.url} download={video.filename}>Baixar vídeo</a>}
        {screenshot && <a href={screenshot.url} download={screenshot.filename}>Baixar print</a>}
        <button type="button" onClick={() => void exitFullscreen()}>Sair da tela cheia</button>
        {recordingMessage && <span className="recording-message" role="status">{recordingMessage}</span>}
      </div>
    </>
  );
  const aiPanel = (
    <div className="pointer-events-auto absolute right-2 top-2 z-30 w-[300px] max-w-[86vw] overflow-hidden rounded-2xl border border-[#24314a] bg-[#111827]/95 p-3 shadow-2xl backdrop-blur-md sm:right-3 sm:top-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-bold text-[#6ee7b7]">
          <Bot className="h-3.5 w-3.5" /> IA Interna
        </span>
        <button type="button" onClick={() => setShowAiPanel(false)}
          className="rounded-md bg-[#172033] px-2 py-0.5 text-[10px] font-semibold text-[#eef3fb]">
          Recolher
        </button>
      </div>
      <InternalAiPanel controller={aiControllerRef.current!} onNotify={onNotify} onStop={handleManualPlay} />
    </div>
  );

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
            {systemLabel(system)} ·{' '}
            {ready ? 'Núcleo ativo' : 'Carregando núcleo'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTouchPad((v) => !v)}
            aria-pressed={showTouchPad}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold whitespace-nowrap text-[#eef3fb] transition-colors hover:border-[#3c5078]"
          >
            <Gamepad2 className="h-4 w-4" />
            Controle Touch
          </button>

          <button
            type="button"
            onClick={handleAiPlay}
            disabled={!ready}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#6ee7b7] bg-[#0d2420] px-3 text-xs font-bold whitespace-nowrap text-[#6ee7b7] transition-colors hover:bg-[#103029] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Bot className="h-4 w-4" />
            Jogar com IA (Tela Cheia)
          </button>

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
            disabled={recordingState === 'finalizing' || (!ready && recordingState !== 'recording')}
            onClick={toggleRecording}
            aria-pressed={recordingState === 'recording'}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:opacity-45"
          >
            <Video className="h-4 w-4" />
            {recordingState === 'recording' ? 'Parar gravação' : recordingState === 'finalizing' ? 'Finalizando…' : 'Gravar vídeo'}
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={takeScreenshot}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:opacity-45"
          >
            <Camera className="h-4 w-4" />
            Print
          </button>
          {video && <a href={video.url} download={video.filename}
            className="inline-flex min-h-[40px] items-center rounded-lg border border-[#6ee7b7] bg-[#0d2420] px-3 text-xs font-bold text-[#6ee7b7]">
            Baixar vídeo
          </a>}
          {screenshot && <a href={screenshot.url} download={screenshot.filename}
            className="inline-flex min-h-[40px] items-center rounded-lg border border-[#6ee7b7] bg-[#0d2420] px-3 text-xs font-bold text-[#6ee7b7]">
            Baixar print
          </a>}
          <button
            type="button"
            onClick={() => {
              if ((recordingState !== 'idle' || video) && !window.confirm('A gravação ainda pode não ter sido baixada. Fechar o jogo?')) return;
              onClose();
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078]"
          >
            <X className="h-4 w-4" />
            Fechar
          </button>
        </div>
      </div>

      {/* Palco centralizado, com controles opcionais nas bordas em tela cheia. */}
      <div className="flex justify-center bg-[#050811] p-2 sm:p-4">
        <div
          ref={screenWrapRef}
          onDoubleClick={() => {
            if (isFullscreen) void exitFullscreen();
          }}
          className={`relative flex items-center justify-center overflow-hidden bg-black ${
            isFullscreen ? 'fs-clean-controls' : showTouchPad ? 'custom-touch-controls' : ''
          } ${
            isFullscreen
              ? 'h-screen w-screen'
              : 'aspect-[4/3] max-h-[58dvh] w-full max-w-[880px] rounded-lg sm:max-h-[70vh]'
          }`}
        >
          <div className={`game-stage ${isFullscreen ? isPortraitViewport ? 'fs-landscape-rotated' : 'fs-landscape-fill' : ''}`}>
            <div id="emulator-mount" ref={mountRef} className={isFullscreen ? 'fs-game-mount' : ''} />
            {isFullscreen && !nativeFullscreenHost && fullscreenControls}
          </div>

          {nativeFullscreenHost && isFullscreen && createPortal(
            <div className="fullscreen-portal">
              {fullscreenControls}
              {aiActive && showAiPanel && aiPanel}
            </div>, nativeFullscreenHost,
          )}
          {aiActive && showAiPanel && !nativeFullscreenHost && aiPanel}
          {aiActive && !showAiPanel && !isFullscreen && (
            <button type="button" onClick={() => setShowAiPanel(true)}
              className="absolute right-3 top-3 z-30 rounded-full border border-[#24314a] bg-[#111827]/90 p-2 text-[#6ee7b7] shadow-xl backdrop-blur-md"
              aria-label="Mostrar painel da IA">
              <Bot className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {showTouchPad && !isFullscreen && <TouchControls />}

      {/* Barra de controles */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span>{footMessage}{recordingMessage && <> · <span role="status">{recordingMessage}</span></>}</span>
        <span className="font-mono-data text-[11px]">{system === 'gba' ? 'GBA' : system === 'snes' ? 'SNES' : '—'}</span>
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
