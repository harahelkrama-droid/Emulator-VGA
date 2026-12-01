import { useEffect, useRef, useState } from 'react';
import { Bot, Gamepad2, Maximize2, Power, Save, X } from 'lucide-react';
import {
  getEmulatorGameManager,
  isEmulatorReady,
  mountEmulator,
  pauseEmulatorLoop,
  resumeEmulatorLoop,
  restartEmulatorGame,
} from '../lib/emulatorBridge';
import { getSaveSummary, readSaveSlot, writeSaveSlot } from '../lib/saveDb';
import { loadColabUrl, saveColabUrl } from '../lib/colabUrlStore';
import type { GameItem, SaveSlotSummary } from '../types/emulator';
import { TouchControls } from './TouchControls';
import { ColabAiPlayer } from './ColabAiPlayer';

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
  const [aiMode, setAiMode] = useState(false);
  const [aiUrl, setAiUrl] = useState<string>(() => loadColabUrl());

  const fileName = `${game.title}.${game.file.split('.').pop()?.toLowerCase() === 'gba' ? 'gba' : 'sfc'}`;
  const isGba = /\.gba$/i.test(game.file);

  const activateAi = (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    // Persiste a URL para não precisar colar de novo na próxima visita.
    saveColabUrl(trimmed);
    setAiUrl(trimmed);
    setAiMode(true);
    setFootMessage('IA Colab conectando… (o emulador local está pausado)');
    onNotify(`Conectando à IA Colab: ${trimmed}`);
    // Entra em tela cheia **paisagem** logo no clique (gesto do usuário),
    // garantindo o "jogo em paisagem cheia" pedido.
    void enterFullscreen();
  };

  const toggleAiMode = (on: boolean) => {
    if (on) {
      const trimmed = aiUrl.trim();
      if (!trimmed) {
        onNotify('Informe a URL pública do Colab (túnel ngrok/cloudflared) no campo abaixo.');
        setFootMessage('Informe a URL do Colab para ativar a IA.');
        return;
      }
      activateAi(trimmed);
    } else {
      setAiMode(false);
      setFootMessage('Pronto · Setas, Z(A), X(B), A(X), S(Y), Enter(Start), V(Select)');
    }
  };

  // Pausa/resume do núcleo local conforme o estado do modo IA.
  useEffect(() => {
    if (aiMode && ready) pauseEmulatorLoop();
    else if (!aiMode && ready) resumeEmulatorLoop();
  }, [aiMode, ready]);

  // Link automático: se o URL vier com #colab=<url>, ativa o modo IA sozinho
  // (botão "Jogar com IA" no topo ou link direto). O player escuta hashchange
  // para ativar mesmo se já estiver montado.
  useEffect(() => {
    const activateFromHash = () => {
      const m = window.location.hash.match(/colab=([^&]+)/);
      if (!m) return;
      const url = decodeURIComponent(m[1]).trim();
      if (!url) return;
      activateAi(url);
      // Limpa o hash para não reativar de novo em recarregamentos.
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    };
    activateFromHash();
    window.addEventListener('hashchange', activateFromHash);
    return () => window.removeEventListener('hashchange', activateFromHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tela cheia automática quando o modo IA é ativado (fallback: se o clique
  // não conseguiu pedir fullscreen, o effect tenta de novo — com lock de
  // paisagem, para o jogo ficar em paisagem cheia).
  useEffect(() => {
    if (!aiMode) return;
    const el = screenWrapRef.current;
    if (!el || document.fullscreenElement) return;
    const req = el.requestFullscreen?.();
    if (req && typeof req.catch === 'function') req.catch(() => {});
    // Trava a orientação paisagem (sempre que possível).
    const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      orientation.lock('landscape').catch(() => {});
    }
  }, [aiMode]);

  const handleSaveUrl = () => {
    const trimmed = aiUrl.trim();
    if (!trimmed) {
      onNotify('Coloque a URL do Colab antes de salvar.');
      return;
    }
    saveColabUrl(trimmed);
    onNotify('URL do Colab salva neste navegador.');
    setFootMessage('URL do Colab salva — será lembrada na próxima visita.');
  };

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

    // Intenção de IA (deep link #colab=): não monta o emulator local, para
    // evitar baixar/executar o snes9x-wasm + ROM em paralelo com a IA Colab.
    // A IA controla o jogo remotamente via stream.
    if (/colab=/.test(window.location.hash)) {
      setFootMessage('IA Colab — emulator local não iniciado (jogo controlado remotamente).');
      return;
    }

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
            {isGba ? 'Game Boy Advance' : 'Super Nintendo'} ·{' '}
            {aiMode ? 'IA Colab · emulador local pausado' : ready ? 'Núcleo ativo' : 'Carregando núcleo'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTouchPad((v) => !v)}
            disabled={aiMode}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
              showTouchPad
                ? 'border-[#6ee7b7]/60 bg-[#6ee7b7]/15 text-[#6ee7b7]'
                : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
            } ${aiMode ? 'opacity-45 cursor-not-allowed' : ''}`}
          >
            <Gamepad2 className="h-4 w-4" />
            Controle Touch
          </button>

          <button
            type="button"
            onClick={() => toggleAiMode(!aiMode)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors ${
              aiMode
                ? 'border-[#6ee7b7]/60 bg-[#6ee7b7]/15 text-[#6ee7b7]'
                : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
            }`}
          >
            <Bot className="h-4 w-4" />
            {aiMode ? 'Voltar ao modo humano' : 'IA Jogar (Colab)'}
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
            className={`${aiMode ? 'hidden' : ''} ${
              isFullscreen
                ? isPortraitViewport
                  ? 'fs-landscape-rotated shrink-0'
                  : 'fs-landscape-fill'
                : ''
            }`}
          />
          {aiMode && (
            <ColabAiPlayer
              url={aiUrl.trim()}
              onNotify={onNotify}
              fullscreen={isFullscreen}
              landscapeRotated={isFullscreen && isPortraitViewport}
              onStatus={(s) => {
                if (s === 'connecting') {
                  setFootMessage('IA Colab conectando… (o emulador local está pausado)');
                } else if (s === 'live') {
                  setFootMessage('IA Colab jogando… (o emulador local está pausado)');
                } else if (s === 'idle') {
                  setFootMessage('IA Colab inativo — o emulador local ainda está pausado.');
                } else {
                  setFootMessage(
                    'Não conseguiu conectar à IA Colab — verifique se o notebook está ativo e a URL do túnel está correta.',
                  );
                }
              }}
            />
          )}
        </div>
      </div>

      {showTouchPad && !isFullscreen && !aiMode && <TouchControls />}

      {/* Barra de controles */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span>{footMessage}</span>
        <div className="flex items-center gap-2">
          <input
            type="url"
            value={aiUrl}
            onChange={(e) => setAiUrl(e.target.value)}
            placeholder="URL pública do Colab (túnel)"
            disabled={aiMode}
            className="w-40 min-w-0 rounded-md border border-[#24314a] bg-[#0c1322] px-2 py-1 text-[11px] text-[#eef3fb] placeholder:text-[#6b7a99] focus:border-[#6ee7b7] focus:outline-none disabled:opacity-45"
          />
          <button
            type="button"
            onClick={handleSaveUrl}
            disabled={aiMode}
            className="min-h-[30px] rounded-md border border-[#24314a] bg-[#172033] px-2.5 text-[11px] font-semibold text-[#eef3fb] hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
          >
            Salvar URL
          </button>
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
              disabled={!ready || aiMode}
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
              disabled={!ready || aiMode || !slots[slot - 1].savedAt}
              onClick={() => performLoadSlot(slot)}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap transition-colors hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Carregar {slot}
            </button>
          ))}
          <button
            type="button"
            disabled={!ready || aiMode}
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
