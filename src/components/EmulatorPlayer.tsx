import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Cpu, Database, Gamepad2, ListChecks,
  Wrench, Map as MapIcon, Maximize2, Power, RotateCcw, Save, Shield, Square, Swords, Timer, Video, X } from 'lucide-react';
import {
  captureGameFrame,
  findGameCanvas,
  getEmulatorGameManager,
  isEmulatorReady,
  mountEmulator,
  releaseAllGameInputs,
  restartEmulatorGame,
  setEmulatorFastForward,
  setHeldGameInputs,
} from '../lib/emulatorBridge';
import { askGemini, askOllama } from '../lib/externalAI';
import {
  RECORD_FPS,
  decideCaptureToggle,
  buildRecordingFileName,
  describeRecordingLength,
  downloadRecordedVideo,
  formatRecordingClock,
  formatRecordingSize,
  shouldAutoStop,
  startScreenRecording,
  type RecordingSession,
} from '../lib/screenRecorder';
import { LocalVisionAgent } from '../lib/localVisionAI';
import { clearAIKnowledge, getSaveSummary, readAIKnowledge, readSaveSlot, upsertAIKnowledge, writeSaveSlot } from '../lib/saveDb';
import { invalidateRamCache } from '../lib/emulatorBridge';
import { readMetroidWram } from '../lib/snesWram';
import type {
  AIAction,
  AIEngine,
  AIKey,
  AIProfile,
  AIStatusSnapshot,
  EncounterKnowledgeRecord,
  GameItem,
  SaveSlotSummary,
} from '../types/emulator';
import { TouchControls } from './TouchControls';

interface EmulatorPlayerProps {
  game: GameItem;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const DIFFICULTY_OPTIONS = [
  'Super / Super Fácil',
  'Easy / Fácil',
  'Normal',
  'Hard / Difícil',
  'Omega',
];

const ENGINE_STORAGE = 'retroplay_ai_engine_v2';
const PROFILE_STORAGE = 'retroplay_ai_profile_v2';
const DIFFICULTY_STORAGE = 'retroplay_ai_difficulty_v1';
const GEMINI_KEY_STORAGE = 'retroplay_gemini_api_key';
/**
 * Caderno de autocorreções da IA (threshold de lava derivado do frame, custo de perigo, cor
 * de porta corrigida). Persistir isto é o ponto: aprender a paleta do hack uma vez e reler o
 * print de novo amanhã seria o mesmo erro de sempre — decorrer e recomeçar.
 */
// o sufixo é o arquivo da ROM: a calibração que a IA derivou do X-Fusion NÃO pode ser
// importada numa sessão de Super Metroid vanilla (e vice-versa) — paletas diferentes são o
// motivo pelo qual ela foi aprendida
const selfFixKey = (gameFile: string) => `retroplay_ai_self_corrections_v1:${gameFile}`;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * Orçamento do laço de IA. O piso de 90 ms existia porque a cadência só precisava "andar e
 * atirar". Com pulo de altura variável (ver `JumpModulator` em actionGuardian) o piso precisa
 * ser um frame: é o `time` da ação que decide quando o botão é solto, e 90 ms de piso tornava
 * o pulo curto fisicamente impossível de expressar.
 */
const AI_TICK_MIN_MS = 17;
const AI_TICK_MAX_MS = 160;
/** acima disto a decisão está comendo o frame budget do render: o pump recua sozinho */
const AI_TICK_BUDGET_MS = 12;

interface AiTickResult {
  /** quando chamar o próximo tick */
  delayMs: number;
  /** soltar as teclas antes do próximo tick (engines externos disparam e largam) */
  release?: boolean;
  /** custo da decisão, para o backoff adaptativo */
  costMs?: number;
  /** encerrou a sessão de IA */
  stop?: boolean;
}

export function EmulatorPlayer({ game, onClose, onNotify }: EmulatorPlayerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const screenWrapRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewTempCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewImgDataRef = useRef<ImageData | null>(null);
  const agentRef = useRef<LocalVisionAgent>(new LocalVisionAgent());
  const aiLoopStopRef = useRef<{ active: boolean; controller: AbortController | null }>({
    active: false,
    controller: null,
  });
  const consecutiveAiErrors = useRef(0);
  const aiPumpRef = useRef<{ raf: number; running: boolean; nextAt: number; intervalMs: number }>({
    raf: 0,
    running: false,
    nextAt: 0,
    intervalMs: 125,
  });
  const previewSkipRef = useRef(0);
  // ratio atual do turbo do núcleo (3 na cutscene, null em jogo/menu); evita reenviar o
  // comando a cada tick e permite desligar no stop da IA
  const fastForwardRef = useRef<number | null>(null);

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

  // IA State
  const [aiActive, setAiActive] = useState(false);
  const [aiEngine, setAiEngine] = useState<AIEngine>(() => {
    const saved = localStorage.getItem(ENGINE_STORAGE) as AIEngine | null;
    return saved === 'ollama' || saved === 'gemini' || saved === 'local-vision' ? saved : 'local-vision';
  });
  const [aiProfile, setAiProfile] = useState<AIProfile>(() => {
    const saved = localStorage.getItem(PROFILE_STORAGE) as AIProfile | null;
    if (saved === 'rpg' || saved === 'action') return saved;
    return /pok[eé]mon|rpg|zelda|final fantasy/i.test(game.title) ? 'rpg' : 'action';
  });
  const [targetDiff, setTargetDiff] = useState<string>(() => {
    const saved = localStorage.getItem(DIFFICULTY_STORAGE);
    // Fácil é o padrão e fica lembrado entre sessões: é o que a IA escolhe no menu.
    return saved && DIFFICULTY_OPTIONS.includes(saved) ? saved : 'Easy / Fácil';
  });
  const [geminiKey, setGeminiKey] = useState(() => localStorage.getItem(GEMINI_KEY_STORAGE) || '');
  const [aiStatusText, setAiStatusText] = useState('Pronta (Sem API)');
  const [aiLastKeys, setAiLastKeys] = useState<string>('—');
  const [aiLatencyMs, setAiLatencyMs] = useState<string>('—');
  const [aiSceneLabel, setAiSceneLabel] = useState<string>('Aguardando início');
  const [aiReason, setAiReason] = useState<string>(
    'Ao ativar, o jogo entra em tela cheia e a IA joga em tempo real coletando itens e fugindo da SA-X até o confronto final.',
  );
  const [snapshot, setSnapshot] = useState<AIStatusSnapshot | null>(null);
  const selfFixCountRef = useRef(-1);

  // devolve as correções da sessão anterior ao agente, assim que ele existe
  useEffect(() => {
    try {
      const raw = localStorage.getItem(selfFixKey(game.file));
      if (!raw) return;
      agentRef.current.importSelfCorrections(JSON.parse(raw));
    } catch {
      /* JSON corrompido: o ledger ignora e o agente aprende de novo do zero */
    }
  }, []);
  const [knowledgeLog, setKnowledgeLog] = useState<EncounterKnowledgeRecord[]>([]);
  const [showArmorDetails, setShowArmorDetails] = useState(true);
  const [aiCautionApproved, setAiCautionApproved] = useState(false);
  const [aiPromptQuestion, setAiPromptQuestion] = useState<string | null>(null);

  // ── gravação de tela da sessão da IA ────────────────────────────────────────────────
  // `MediaRecorder` em cima do canvas do jogo (ver `src/lib/screenRecorder.ts`): grava em janela,
  // sem seletor de tela e sem fullscreen, porque a fonte já é um canvas nosso.
  const [recording, setRecording] = useState(false);
  const [recClockMs, setRecClockMs] = useState(0);
  const [recBytes, setRecBytes] = useState(0);
  const [recError, setRecError] = useState<string | null>(null);
  const [pendingVideo, setPendingVideo] = useState<{
    blob: Blob;
    url: string;
    name: string;
    ms: number;
    bytes: number;
    mime: string | null;
    autoStopped: boolean;
  } | null>(null);
  const recSessionRef = useRef<RecordingSession | null>(null);
  const recPendingUrlRef = useRef<string | null>(null);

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

  // Turbo só na cutscene: liga 2,5x para o jogo passar rápido até o menu e desliga ao chegar
  // nele, senão a IA escolhe idioma/dificuldade com o menu girando rápido demais.
  const applyFastForward = (multiplier: number | null) => {
    if (fastForwardRef.current === multiplier) return;
    fastForwardRef.current = multiplier;
    setEmulatorFastForward(multiplier);
  };

  const stopAI = () => {
    aiLoopStopRef.current.active = false;
    cancelAnimationFrame(aiPumpRef.current.raf);
    aiPumpRef.current.running = false;
    if (aiLoopStopRef.current.controller) {
      aiLoopStopRef.current.controller.abort();
      aiLoopStopRef.current.controller = null;
    }
    releaseAllGameInputs();
    applyFastForward(null);
    setAiActive(false);
    setAiStatusText(aiEngine === 'local-vision' ? 'Pronta (Sem API)' : 'Pausada');
  };

  // O hack X-Fusion assina o header como "SNESFOREVER.COM.BR" (o vanilla diz "SUPER
  // METROID"). É a única forma honesta de escolher os totais do checklist sem perguntar:
  // o vídeo 100% do hack provou 47 mísseis e 7 Reserve-X, e o planificador de espinho
  // aperta o passo quando o jogo pune espinho como morte.
  const [romProfile, setRomProfile] = useState<'vanilla' | 'xfusion'>('vanilla');
  useEffect(() => {
    let cancelled = false;
    const url = game.isLocalBlob ? game.file : encodeURI(game.file);
    void (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok || !res.arrayBuffer) return;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length < 0x8000) return;
        const header = new TextDecoder('latin1')
          .decode(buf.subarray(0x7fc0, 0x7fd8))
          .replace(/\0/g, '')
          .toUpperCase();
        const profile: 'vanilla' | 'xfusion' = header.includes('SNESFOREVER') ? 'xfusion' : 'vanilla';
        if (!cancelled) {
          setRomProfile(profile);
          agentRef.current.setCompletionProfile(profile);
        }
      } catch {
        /* ROM grande/CORS: segue com vanilla, nada quebra */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [game.file, game.isLocalBlob]);

  useEffect(() => {
    setReady(false);
    setFootMessage('Inicializando núcleo do emulador…');
    refreshSlots();
    void readAIKnowledge(game.file).then(setKnowledgeLog);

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
      stopAI();
      if (cleanupEmu) cleanupEmu();
    };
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
    // regra do usuário: logo depois de carregar um Save o agente pode abrir o menu (mapa)
    // para reposicionar o plano — sem esperar a janela de 3 minutos do load do jogo.
    agentRef.current.noteSaveStateLoaded();
    onNotify(`Slot ${slot} carregado.`);
  };

  const drawPreviewFrame = (rgba: Uint8ClampedArray, w: number, h: number) => {
    const pv = previewCanvasRef.current;
    if (!pv) return;
    const ctx = pv.getContext('2d');
    if (!ctx) return;
    if (!previewTempCanvasRef.current) {
      previewTempCanvasRef.current = document.createElement('canvas');
    }
    const temp = previewTempCanvasRef.current;
    if (temp.width !== w || temp.height !== h) {
      temp.width = w;
      temp.height = h;
      previewImgDataRef.current = null;
    }
    const tctx = temp.getContext('2d');
    if (!tctx) return;
    if (!previewImgDataRef.current) {
      previewImgDataRef.current = tctx.createImageData(w, h);
    }
    previewImgDataRef.current.data.set(rgba);
    tctx.putImageData(previewImgDataRef.current, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(temp, 0, 0, pv.width, pv.height);
  };

  /**
   * UMA decisão do agente. Era o corpo de um `while (ativo) { ... await sleep() }`; virou
   * função para ser puxada por um pump de `requestAnimationFrame` com trava de reentrância. O
   * laço antigo encavalava decisões quando o núcleo atrasava e serializava o estado inteiro do
   * emulador a cada tick dentro do frame de render — era isso que derrubava o FPS quando a IA
   * ligava.
   */
  const runAiTick = async (cautionAlreadyApproved: boolean): Promise<AiTickResult> => {
    try {
        const startedAt = performance.now();
        // TTL do estado: `getState()` serializa megabytes no EmulatorJS. 90 ms de cache custam
        // ~5 frames de atraso de percepção no pior caso e devolvem o frame budget ao render.
        const wram = aiEngine === 'local-vision' ? await readMetroidWram(90) : null;
        const maxCacheAgeMs =
          aiEngine === 'local-vision'
            ? wram?.valid
              ? wram.enemies.length > 0 || wram.countdownActive
                ? 260
                : document.fullscreenElement && wram.gameState === 8
                  ? 3000
                  : 800
              : 220
            : 0;
        const frame = await captureGameFrame({
          skipJpeg: aiEngine === 'local-vision',
          maxCacheAgeMs,
        });
        // o preview é decorativo: 3x por segundo basta, e economiza um putImageData por tick
        if (frame.fresh !== false) {
          previewSkipRef.current = (previewSkipRef.current + 1) % 3;
          if (previewSkipRef.current === 0) drawPreviewFrame(frame.rgba, frame.width, frame.height);
        }

        let action: AIAction;
        if (aiEngine === 'local-vision') {
          action = agentRef.current.decide(frame, aiProfile, targetDiff, wram);
        } else {
          const ctrl = new AbortController();
          aiLoopStopRef.current.controller = ctrl;
          if (aiEngine === 'ollama') {
            action = await askOllama(frame.base64Jpeg, aiProfile, targetDiff, cautionAlreadyApproved, ctrl.signal);
          } else {
            action = await askGemini(
              geminiKey,
              frame.base64Jpeg,
              aiProfile,
              targetDiff,
              cautionAlreadyApproved,
              ctrl.signal,
            );
          }
          aiLoopStopRef.current.controller = null;
        }

        // Cutscene em 2,5x (RetroArch fast-forward); jogo/menu ficam em 1x. Só a IA local
        // devolve snapshot.mode, então engines externos simplesmente não usam turbo.
        applyFastForward(action.snapshot?.mode === 'CUTSCENE' ? 2.5 : null);

        if (!aiLoopStopRef.current.active) return { delayMs: 0, stop: true };

        const keysToHold: AIKey[] = action.keys && action.keys.length > 0 ? action.keys : [action.key];
        const elapsed = Math.round(performance.now() - startedAt);
        setAiLatencyMs(`${elapsed} ms`);
        setAiLastKeys(keysToHold.join('+') || 'NONE');
        setAiSceneLabel(action.sceneLabel || (action.phase === 'menu' ? 'Menu' : 'Jogando'));
        setAiReason(action.reason || `Executando ${keysToHold.join('+')}`);
        setAiStatusText(aiEngine === 'local-vision' ? 'Jogando (Local Sem API)' : `Ativa (${aiEngine})`);
        if (action.snapshot) {
          setSnapshot(action.snapshot);
          // grava o caderno quando o número de correções muda (barato, sem escrever a 60 Hz)
          const n = action.snapshot.mapExploration?.corrections?.length ?? 0;
          if (aiEngine === 'local-vision' && n !== selfFixCountRef.current) {
            selfFixCountRef.current = n;
            try {
              localStorage.setItem(selfFixKey(game.file), JSON.stringify(agentRef.current.exportSelfCorrections()));
            } catch {
              /* cota cheia/modo privado: a sessão continua, só não atravessa o reload */
            }
          }
        }
        if (action.learnedKnowledge && action.learnedKnowledge.length > 0) {
          for (const entry of action.learnedKnowledge) {
            try {
              const updated = await upsertAIKnowledge(game.file, entry);
              setKnowledgeLog(updated);
            } catch {
              // Ignora erro pontual de gravação
            }
          }
        }

        if (action.phase === 'unsure' || action.phase === 'missing') {
          stopAI();
          setAiPromptQuestion(action.question || 'A IA pediu confirmação para continuar nesta tela.');
          return { delayMs: 0, stop: true };
        }

        // Cadência = `time` da ação, com piso de um frame e teto de 160 ms. A decisão que
        // estourar o orçamento atrasa o próximo tick em vez de encavalar: o FPS do emulador é
        // a prioridade; a IA é a passageira.
        consecutiveAiErrors.current = 0;
        setHeldGameInputs(keysToHold);
        if (aiEngine === 'local-vision') {
          return {
            delayMs: Math.min(AI_TICK_MAX_MS, Math.max(AI_TICK_MIN_MS, action.time)),
            costMs: elapsed,
          };
        }
        return { delayMs: Math.max(AI_TICK_MIN_MS, action.time), release: true, costMs: elapsed };
      } catch (err) {
        const error = err as Error;
        // abort do fetch externo: o pump já foi cancelado, não há o que esperar
        if (error.name === 'AbortError') return { delayMs: 0, stop: true };
        if (aiEngine === 'gemini' && !navigator.onLine) {
          setAiEngine('local-vision');
          onNotify('Sem internet: alternado para IA Local sem API.');
          return { delayMs: 120 };
        }
        // Não deixa a IA morrer no primeiro erro: tenta recuperar até 3 vezes com backoff.
        consecutiveAiErrors.current = (consecutiveAiErrors.current ?? 0) + 1;
        if (consecutiveAiErrors.current <= 3) {
          const backoff = Math.min(1000, consecutiveAiErrors.current * 600);
          setAiStatusText(`Erro IA (tentativa ${consecutiveAiErrors.current}/3) — recuperando em ${backoff}ms`);
          setAiReason(error.message);
          releaseAllGameInputs();
          return { delayMs: backoff };
        }
        setAiStatusText(`Erro: ${error.message.slice(0, 48)}`);
        setAiReason(error.message);
        releaseAllGameInputs();
        applyFastForward(null);
        aiLoopStopRef.current.active = false;
        setAiActive(false);
        onNotify(`IA parou após ${consecutiveAiErrors.current} falhas seguidas. Clique para reiniciar.`);
        return { delayMs: 0, stop: true };
      }
  };

  const pumpAi = () => {
    const pp = aiPumpRef.current;
    if (!aiLoopStopRef.current.active) return;
    pp.raf = requestAnimationFrame(async () => {
      if (!aiLoopStopRef.current.active) return;
      const now = performance.now();
      if (pp.running || now < pp.nextAt) {
        pumpAi();
        return;
      }
      pp.running = true;
      const t0 = performance.now();
      let res: AiTickResult;
      try {
        res = await runAiTick(aiCautionApproved);
      } catch (err) {
        onNotify(`Tick da IA falhou: ${(err as Error).message.slice(0, 40)}`);
        res = { delayMs: 600 };
      }
      pp.running = false;
      if (res.stop) {
        releaseAllGameInputs();
        return;
      }
      if (res.release) {
        // engines externos apertam e largam: o "largar" também é um tick do pump, não um sleep
        releaseAllGameInputs();
        pp.nextAt = performance.now() + Math.max(res.delayMs, 160);
        pumpAi();
        return;
      }
      const over = (res.costMs ?? performance.now() - t0) > AI_TICK_BUDGET_MS ? 40 : -8;
      pp.intervalMs = Math.min(AI_TICK_MAX_MS, Math.max(AI_TICK_MIN_MS, pp.intervalMs + over));
      pp.nextAt = performance.now() + Math.max(res.delayMs, pp.intervalMs);
      pumpAi();
    });
  };

  const clearPendingVideo = () => {
    if (recPendingUrlRef.current) URL.revokeObjectURL(recPendingUrlRef.current);
    recPendingUrlRef.current = null;
    setPendingVideo(null);
  };

  const stopRecording = async (autoStopped = false) => {
    const session = recSessionRef.current;
    recSessionRef.current = null;
    setRecording(false);
    if (!session) return;
    const rec = await session.stop(autoStopped);
    if (rec.blob.size === 0) {
      // aconteceu no teste manual: parar antes do primeiro `timeslice` entrega 0 bytes, e um
      // arquivo de 0 B salvo na área de trabalho parece "o gravador está quebrado"
      setRecError('A gravação terminou sem nenhum quadro. O núcleo precisa estar rodando (jogo iniciado).');
      return;
    }
    const url = URL.createObjectURL(rec.blob);
    recPendingUrlRef.current = url;
    setPendingVideo({
      blob: rec.blob,
      url,
      ms: rec.ms,
      bytes: rec.bytes,
      mime: rec.mime,
      autoStopped: rec.autoStopped,
      name: buildRecordingFileName({ gameTitle: game.title, engineLabel: aiEngine, at: new Date(), mime: rec.mime }),
    });
  };

  /** descarta sem perguntar (reiniciar jogo, fechar o player, desmontar) */
  const abortRecording = () => {
    const session = recSessionRef.current;
    recSessionRef.current = null;
    setRecording(false);
    session?.cancel();
  };

  const startRecording = () => {
    if (!ready) {
      onNotify('Aguarde o jogo iniciar antes de gravar a tela.');
      return;
    }
    setRecError(null);
    clearPendingVideo();
    try {
      const session = startScreenRecording(findGameCanvas(), { fps: RECORD_FPS });
      recSessionRef.current = session;
      setRecClockMs(0);
      setRecBytes(0);
      setRecording(true);
    } catch (err) {
      const message = (err as Error).message;
      setRecError(message);
      onNotify(`Gravação indisponível: ${message}`);
    }
  };

  // relógio da gravação + o teto de 15 min (o blob vive na memória da aba)
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => {
      const session = recSessionRef.current;
      if (!session) return;
      const elapsed = performance.now() - session.startedAt;
      setRecClockMs(elapsed);
      setRecBytes(session.bytesSoFar());
      if (shouldAutoStop(elapsed)) void stopRecording(true);
    }, 250);
    return () => window.clearInterval(t);
    // dependências de propósito: só `recording`. O relógio lê a sessão pelo ref, então o intervalo
    // não precisa ser recriado a cada render (e recriar custaria um `setInterval` por tick de IA).
  }, [recording]);

  // desmontar (fechar o player / trocar de jogo) nunca pode deixar um recorder nem um objectURL
  // pendurados: o recorder prende o stream do canvas e o blob fica na memória até o refresh
  useEffect(
    () => () => {
      recSessionRef.current?.cancel();
      recSessionRef.current = null;
      if (recPendingUrlRef.current) URL.revokeObjectURL(recPendingUrlRef.current);
      recPendingUrlRef.current = null;
    },
    [],
  );

  const savePendingVideo = () => {
    const video = pendingVideo;
    if (!video) return;
    downloadRecordedVideo(video.blob, video.name);
    onNotify(`Vídeo salvo como ${video.name}`);
    clearPendingVideo();
  };

  /** o botão único: grava a tomada e liga a IA no mesmo clique; o próximo clique para o vídeo */
  const toggleRecordingAndAi = () => {
    const decision = decideCaptureToggle({ ready, recording, aiActive });
    if (decision.action === 'blocked') {
      onNotify(decision.reason);
      return;
    }
    if (decision.action === 'stop') {
      void stopRecording();
      return;
    }
    startRecording();
    // a IA só entra se a gravação de fato começou: sem stream não há tomada, e deixar a IA jogar
    // "para nada" é pior do que não começar
    if (decision.startAi && recSessionRef.current) {
      void startAILoop(aiCautionApproved, false);
    } else {
      onNotify(decision.reason);
    }
  };

  const startAILoop = async (cautionAlreadyApproved = aiCautionApproved, openFullscreen = true) => {
    if (!ready) {
      onNotify('Aguarde o jogo iniciar antes de ativar a IA.');
      return;
    }
    setShowTouchPad(false);
    if (openFullscreen) {
      void enterFullscreen();
    }
    setAiPromptQuestion(null);
    agentRef.current.reset();
    aiLoopStopRef.current.active = true;
    setAiActive(true);
    consecutiveAiErrors.current = 0;
    const pp = aiPumpRef.current;
    pp.intervalMs = 125;
    pp.nextAt = 0;
    pp.running = false;
    previewSkipRef.current = 0;
    invalidateRamCache();
    pumpAi();
  };

  const handleEngineChange = (next: AIEngine) => {
    stopAI();
    setAiEngine(next);
    localStorage.setItem(ENGINE_STORAGE, next);
    setAiStatusText(next === 'local-vision' ? 'Pronta (Sem API)' : 'Pronta');
  };

  const handleProfileChange = (next: AIProfile) => {
    setAiProfile(next);
    localStorage.setItem(PROFILE_STORAGE, next);
    agentRef.current.reset();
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
    // reiniciar no meio de uma tomada não tem sentido: o frame some e o restante do blob seria
    // só lixo. Descarta em vez de perguntar (a pessoa pediu o reinício, não o vídeo).
    abortRecording();
    stopAI();
    agentRef.current.reset();
    setSnapshot(null);
    const restarted = restartEmulatorGame();
    if (restarted) {
      onNotify('Jogo e energia reiniciados para o estado inicial.');
    } else {
      onNotify('Núcleo sem reinício rápido; recarregue o jogo para zerar a energia.');
    }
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
          {/* O botão de gravação mora AQUI, no cabeçalho, e não na fileira dos slots: é o único
              controle que precisa estar ao alcance de um clique no meio de uma partida — rolar até
              embaixo para parar a gravação custaria o resto da tomada. */}
          <button
            type="button"
            disabled={!ready && !recording}
            title={
              recording
                ? 'Para a gravação e pergunta se deseja salvar o vídeo (a IA continua jogando)'
                : 'Começa a gravar o canvas do jogo e liga a IA no mesmo clique — na janela, sem seletor de tela. Trocar de aba no meio deixa o vídeo picotado.'
            }
            onClick={toggleRecordingAndAi}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3 text-xs font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              recording
                ? 'border-[#fca5a5]/60 bg-[#ef4444]/20 text-[#fecaca] hover:border-[#fca5a5]'
                : 'border-[#24314a] bg-[#172033] text-[#eef3fb] hover:border-[#3c5078]'
            }`}
          >
            {recording ? <Square className="h-4 w-4" /> : <Video className="h-4 w-4" />}
            {recording ? `Parar gravação · ${formatRecordingClock(recClockMs)} · ${formatRecordingSize(recBytes)}` : 'Gravar IA jogando'}
          </button>

          {recording ? (
            <span
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#fca5a5]/40 bg-[#1c1424] px-2.5 font-mono-data text-[11px] whitespace-nowrap text-[#fecaca]"
              title="Enquanto isto estiver aceso, o canvas do jogo está sendo gravado"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#ef4444]" />
              REC {formatRecordingClock(recClockMs)}
            </span>
          ) : null}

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

      {/* Barra de controles */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-4 py-2.5 text-xs text-[#94a3bf] sm:px-5">
        <span>{footMessage}</span>
        <span className="font-mono-data text-[11px]">{isGba ? 'GBA' : 'SNES'}</span>
      </div>

      {/* Save States + Botão Ativar IA em Tela Cheia */}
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
            onClick={() => (aiActive ? stopAI() : startAILoop(aiCautionApproved, !recording))}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-4 text-xs font-bold whitespace-nowrap transition-all disabled:cursor-not-allowed disabled:opacity-45 ${
              aiActive
                ? 'bg-[#f59e0b] text-[#111827]'
                : 'bg-[#6ee7b7] text-[#07151a] hover:brightness-105'
            }`}
          >
            <Cpu className="h-4 w-4" />
            {aiActive ? 'Pausar IA' : recording ? 'Jogar com IA (na janela)' : 'Jogar com IA (Tela cheia)'}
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

      {/* A gravação PARA e pergunta. Não salvar sozinho porque o usuário pode querer ver antes, e
          o blob já está na memória da aba — salvar é só um download, descartar libera a RAM. */}
      {pendingVideo && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#24314a] bg-[#172033] px-4 py-3 text-xs sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <video
              src={pendingVideo.url}
              controls
              muted
              playsInline
              className="h-16 w-auto shrink-0 rounded-md border border-[#24314a] bg-black"
            />
            <span className="text-[#eef3fb]">
              Gravação parada: {describeRecordingLength(pendingVideo.ms)} · {formatRecordingSize(pendingVideo.bytes)}
              {' · '}{pendingVideo.mime?.includes('mp4') ? 'MP4' : 'WebM'}
              {pendingVideo.autoStopped ? ' · cortada no limite de 15 min' : ''}. Deseja salvar o vídeo?
            </span>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={savePendingVideo}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#6ee7b7] px-3 font-bold whitespace-nowrap text-[#07151a]"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar vídeo
            </button>
            <button
              type="button"
              onClick={clearPendingVideo}
              className="min-h-[36px] rounded-lg border border-[#24314a] bg-[#111827] px-3 font-semibold whitespace-nowrap text-[#eef3fb]"
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {recError && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#24314a] bg-[#1c1424] px-4 py-3 text-xs sm:px-5">
          <span className="text-[#fecaca]">{recError}</span>
          <button
            type="button"
            onClick={() => setRecError(null)}
            className="min-h-[36px] rounded-lg border border-[#24314a] bg-[#111827] px-3 font-semibold text-[#eef3fb]"
          >
            Entendi
          </button>
        </div>
      )}

      {aiPromptQuestion && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#24314a] bg-[#172033] px-4 py-3 text-xs sm:px-5">
          <span className="text-[#eef3fb]">{aiPromptQuestion}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setAiCautionApproved(true);
                startAILoop(true, true);
              }}
              className="min-h-[36px] rounded-lg bg-[#6ee7b7] px-3 font-bold text-[#07151a]"
            >
              Continuar mesmo assim
            </button>
            <button
              type="button"
              onClick={() => setAiPromptQuestion(null)}
              className="min-h-[36px] rounded-lg border border-[#24314a] bg-[#111827] px-3 font-semibold text-[#eef3fb]"
            >
              Manter pausada
            </button>
          </div>
        </div>
      )}

      {/* Painel de Telemetria Real & Habilidades da IA */}
      <div className="border-t border-[#24314a] bg-[#0c1322] px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5">
            <canvas
              ref={previewCanvasRef}
              width={96}
              height={64}
              aria-label="Quadro real analisado pela IA"
              className="h-16 w-24 shrink-0 rounded-lg border border-[#24314a] bg-black [image-rendering:pixelated]"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span className="font-semibold text-[#eef3fb]">{aiStatusText}</span>
                <span className="text-[#94a3bf]">·</span>
                <span className="text-[#94a3bf]">
                  Estado: <strong className="text-[#eef3fb]">{aiSceneLabel}</strong>
                </span>
                <span className="text-[#94a3bf]">·</span>
                <span className="font-mono-data text-[#94a3bf]">
                  Ação: <strong className="text-[#6ee7b7]">{aiLastKeys}</strong>
                </span>
                <span className="text-[#94a3bf]">·</span>
                <span className="font-mono-data text-[#94a3bf]">{aiLatencyMs}</span>
              </div>
              <p className="text-xs text-[#94a3bf]">{aiReason}</p>

              {snapshot && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-[#94a3bf]">
                  <span>
                    Comportamento:{' '}
                    <strong className="text-[#6ee7b7]">{snapshot.behaviorLabel}</strong>
                  </span>
                  {snapshot.maxHealth ? (
                    <span className="font-mono-data text-[#eef3fb]">
                      Energia {snapshot.health}/{snapshot.maxHealth}
                      {snapshot.reserveMax ? ` · Reserva ${snapshot.reserveEnergy ?? 0}/${snapshot.reserveMax}` : ''}
                      {' · '}Mísseis {snapshot.missiles ?? 0} · Super {snapshot.supers ?? 0}
                    </span>
                  ) : null}
                  {snapshot.detectedEntityLabel && (
                    <span className="font-semibold text-[#fbbf24]">
                      · Alvo ativo: {snapshot.detectedEntityLabel}
                    </span>
                  )}
                  {snapshot.countdownActive && (
                    <span className="inline-flex items-center gap-1 font-mono-data font-semibold text-[#f87171]">
                      · <Timer className="h-3 w-3" />
                      {String(Math.floor((snapshot.countdownSeconds ?? 0) / 60)).padStart(2, '0')}:
                      {String((snapshot.countdownSeconds ?? 0) % 60).padStart(2, '0')}
                    </span>
                  )}
                  {typeof snapshot.ignoredBackgroundCount === 'number' && snapshot.ignoredBackgroundCount > 0 && (
                    <span className="font-mono-data text-[#94a3bf]">
                      · Cenário estático filtrado: {snapshot.ignoredBackgroundCount}
                    </span>
                  )}
                  {snapshot.pendingBacktracks > 0 && (
                    <span className="text-[#fbbf24]">
                      · {snapshot.pendingBacktracks} rota(s) aguardando habilidade
                    </span>
                  )}
                </div>
              )}

              {/* ── observabilidade da guarda espacial (RNF03) ──────────────────────────
                  O que responde "por que a IA fez isso?": o estado do ciclo, a sala, o modo
                  (normal × recuperação), as direções penalizadas e o motivo da última troca
                  de estratégia. Sem isto, um loop de 40 s na tela é indistinguível de uma
                  exploração legítima. */}
              {snapshot && (snapshot.spatialRecovery || snapshot.spatial || snapshot.navTrace?.length) && (
                <div className="mt-2 rounded-lg border border-[#24314a] bg-[#0d1322]/70 px-2.5 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="font-semibold text-[#eef3fb]">Guarda espacial</span>
                    {snapshot.spatialRecovery ? (
                      <span className="rounded-md bg-[#f87171]/20 px-1.5 py-0.5 font-semibold text-[#f87171]">
                        RECUPERAÇÃO · {snapshot.spatialRecovery.phase} para {snapshot.spatialRecovery.dir} ·{' '}
                        {snapshot.spatialRecovery.region}
                      </span>
                    ) : (
                      <span className="rounded-md bg-[#3c5078]/40 px-1.5 py-0.5 text-[#94a3bf]">NORMAL</span>
                    )}
                    {snapshot.spatial && (
                      <span className="font-mono-data text-[#94a3bf]">
                        severidade {snapshot.spatial.severity} · revisitas {snapshot.spatial.revisits} · linhas{' '}
                        {snapshot.spatial.rows} · Δx {Math.round(snapshot.spatial.netDx)}px · ciclo{' '}
                        {snapshot.spatial.cycleTicks}t · região {snapshot.spatial.region}
                      </span>
                    )}
                  </div>
                  {snapshot.spatialRecovery && (
                    <p className="mt-1 leading-relaxed text-[#c7d3e6]">{snapshot.spatialRecovery.reason}</p>
                  )}
                  {snapshot.spatialPenalties && snapshot.spatialPenalties.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-[#94a3bf]">Direções penalizadas:</span>
                      {snapshot.spatialPenalties.map((p) => (
                        <span key={p.key} className="rounded-md bg-[#172033] px-1.5 py-0.5 font-mono-data text-[#fbbf24]">
                          {p.key} (até {p.untilTick})
                        </span>
                      ))}
                    </div>
                  )}
                  {snapshot.navTrace && snapshot.navTrace.length > 0 && (
                    <div className="mt-1.5 space-y-0.5">
                      <span className="text-[#94a3bf]">Últimas trocas de estratégia:</span>
                      {[...snapshot.navTrace].slice(-4).map((t, i) => (
                        <div key={`${t.tick}-${i}`} className="font-mono-data text-[#c7d3e6]">
                          <span className="text-[#6ee7b7]">
                            [{t.tick}] {t.room} · {t.phase}
                          </span>{' '}
                          → {t.event}: {t.detail}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <label className="flex flex-col gap-1 text-[#94a3bf]">
              <span>Motor de IA</span>
              <select
                value={aiEngine}
                onChange={(e) => handleEngineChange(e.target.value as AIEngine)}
                className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#111827] px-2.5 text-xs font-medium text-[#eef3fb]"
              >
                <option value="local-vision">IA Local Integrada (Sem API · Celular e PC)</option>
                <option value="ollama">Ollama qwen2.5vl:3b (PC local)</option>
                <option value="gemini">Gemini 2.5 Flash (API opcional)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[#94a3bf]">
              <span>Perfil do jogo</span>
              <select
                value={aiProfile}
                onChange={(e) => handleProfileChange(e.target.value as AIProfile)}
                className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#111827] px-2.5 text-xs font-medium text-[#eef3fb]"
              >
                <option value="action">Ação / Metroid</option>
                <option value="rpg">RPG / Pokémon</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[#94a3bf]">
              <span>Dificuldade alvo</span>
              <select
                value={targetDiff}
                onChange={(e) => {
                  setTargetDiff(e.target.value);
                  localStorage.setItem(DIFFICULTY_STORAGE, e.target.value);
                }}
                className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#111827] px-2.5 text-xs font-medium text-[#eef3fb]"
              >
                {DIFFICULTY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => {
                setAiEngine('local-vision');
                localStorage.setItem(ENGINE_STORAGE, 'local-vision');
                setAiStatusText('Pronta (Sem API)');
                handleProfileChange('action');
                setTargetDiff('Easy / Fácil');
                localStorage.setItem(DIFFICULTY_STORAGE, 'Easy / Fácil');
                onNotify(
                  'Modo Fácil + IA Pro: sem API, escolhe Português e Fácil no menu e passa as cutscenes em 2,5x.',
                );
              }}
              className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#6ee7b7]/40 bg-[#6ee7b7]/10 px-3 font-semibold text-[#6ee7b7] whitespace-nowrap hover:border-[#6ee7b7]/70"
            >
              Modo Fácil · IA Pro
            </button>

            <button
              type="button"
              onClick={() => {
                agentRef.current.reset();
                setSnapshot(null);
                onNotify('Memória de rotas, filtros de cenário e IA reiniciados.');
              }}
              className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 font-semibold text-[#eef3fb] whitespace-nowrap hover:border-[#3c5078]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Resetar IA
            </button>

            <button
              type="button"
              disabled={!ready}
              onClick={handleRestartGame}
              className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 font-semibold text-[#eef3fb] whitespace-nowrap hover:border-[#3c5078] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Power className="h-3.5 w-3.5" />
              Resetar Energia / Jogo
            </button>
          </div>
        </div>

        {snapshot?.bossFight && (
          <div className="mt-3.5 rounded-xl border border-[#24314a] bg-[#0d1322]/80 p-3">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#eef3fb]">
                <Swords className="h-3.5 w-3.5 text-[#f87171]" />
                {snapshot.bossFight.bossName}
              </span>
              <span className="text-[11px] text-[#94a3bf]">{snapshot.bossFight.encounter}</span>
              <span
                className={`ml-auto rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                  snapshot.bossFight.role === 'ATTACK'
                    ? 'bg-[#6ee7b7]/15 text-[#6ee7b7]'
                    : snapshot.bossFight.role === 'FINISHER'
                      ? 'bg-[#fbbf24]/20 text-[#fbbf24]'
                      : 'bg-[#3c5078]/40 text-[#94a3bf]'
                }`}
              >
                {snapshot.bossFight.role === 'ATTACK'
                  ? 'ATACANDO'
                  : snapshot.bossFight.role === 'SETUP'
                    ? 'PREPARANDO'
                    : snapshot.bossFight.role === 'FINISHER'
                      ? 'GOLPE FINAL'
                      : 'SEM ATACAR'}
              </span>
            </div>

            <div className="mt-1.5 text-xs font-semibold text-[#6ee7b7]">{snapshot.bossFight.phaseLabel}</div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#94a3bf]">
              <span>
                Arma: <strong className="text-[#eef3fb]">{snapshot.bossFight.ammoLabel}</strong>
              </span>
              <span>·</span>
              <span>
                Ponto fraco:{' '}
                <strong className="text-[#eef3fb]">
                  {snapshot.bossFight.weakPoint === 'ANY' ? 'qualquer parte' : snapshot.bossFight.weakPoint.replace(/_/g, ' ').toLowerCase()}
                </strong>
              </span>
              <span>·</span>
              <span className={snapshot.bossFight.windowOpen ? 'text-[#6ee7b7]' : 'text-[#fbbf24]'}>
                {snapshot.bossFight.windowOpen ? 'janela aberta' : 'esperando janela'}
              </span>
              <span>·</span>
              <span className="font-mono-data">
                Distância {snapshot.bossFight.distance}px · {snapshot.bossFight.rangeState === 'TOO_CLOSE' ? 'MUITO PERTO' : snapshot.bossFight.rangeState === 'TOO_FAR' ? 'MUITO LONGE' : 'ALCANCE OK'}
              </span>
              <span>·</span>
              <span className={`text-${snapshot.bossFight.hpPct > 0.5 ? '#6ee7b7' : snapshot.bossFight.hpPct > 0.25 ? '#fbbf24' : '#f87171'}`}>
                HP {Math.round(snapshot.bossFight.hpPct * 100)}%
              </span>
              <span>·</span>
              <span className="font-mono-data">
                Dano {snapshot.bossFight.damageDealt} em {snapshot.bossFight.hits} acerto(s)
              </span>
            </div>

            <p className="mt-1.5 text-[11px] leading-relaxed text-[#c7d3e6]">{snapshot.bossFight.note}</p>

            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
              <span className="rounded-md bg-[#172033] px-1.5 py-0.5 text-[#94a3bf]">
                fonte: {snapshot.bossFight.source}
              </span>
              {snapshot.bossFight.windowLabel && (
                <span className="rounded-md bg-[#172033] px-1.5 py-0.5 text-[#94a3bf]">
                  sensor: {snapshot.bossFight.windowLabel}
                </span>
              )}
              {snapshot.bossFight.rotationNote && (
                <span className="rounded-md bg-[#fbbf24]/15 px-1.5 py-0.5 text-[#fbbf24]">
                  {snapshot.bossFight.rotationNote}
                </span>
              )}
              {snapshot.bossFight.probeMode && (
                <span className="rounded-md bg-[#f87171]/15 px-1.5 py-0.5 text-[#f87171]">
                  plano do guia não feriu · caçando munição que funciona
                </span>
              )}
              {snapshot.bossFight.doNotKill && (
                <span className="rounded-md bg-[#f87171]/15 px-1.5 py-0.5 text-[#f87171]">
                  NÃO MATAR — evento roteirizado
                </span>
              )}
              {snapshot.bossFight.letDrain && (
                <span className="rounded-md bg-[#fbbf24]/15 px-1.5 py-0.5 text-[#fbbf24]">
                  deixe drenar (evento Metroid Grande)
                </span>
              )}
              {snapshot.bossFight.collectWhenExposed && (
                <span className="rounded-md bg-[#6ee7b7]/15 px-1.5 py-0.5 text-[#6ee7b7]">
                  poder exposto — perseguir e coletar
                </span>
              )}
            </div>
          </div>
        )}

        {snapshot?.mapExploration && (
          <div className="mt-3.5 rounded-xl border border-[#24314a] bg-[#0d1322]/80 p-3">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#eef3fb]">
                <MapIcon className="h-3.5 w-3.5 text-[#60a5fa]" />
                Mapa &amp; Objetivos
              </span>
              <span className="text-[11px] text-[#94a3bf]">
                {snapshot.mapExploration.roomsExplored} sala(s) · {snapshot.mapExploration.mapFullyExplored ? 'mapa quase todo mapeado' : 'mapeando'}
              </span>
              {snapshot.mapExploration.lost && (
                <span className="ml-auto rounded-md bg-[#fbbf24]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#fbbf24]">
                  perdido · {snapshot.mapExploration.lostCause?.toLowerCase() ?? 'sem progresso'} (nível {snapshot.mapExploration.lostSeverity})
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#94a3bf]">
              <span>
                Alvo:{' '}
                <strong className="text-[#eef3fb]">
                  {snapshot.mapExploration.target
                    ? `${snapshot.mapExploration.target.kind} · ${snapshot.mapExploration.target.label}`
                    : 'nenhum no grafo'}
                </strong>
              </span>
              {snapshot.mapExploration.target && snapshot.mapExploration.target.route.length > 0 && (
                <span className="flex flex-wrap items-center gap-1">
                  rota:{' '}
                  {snapshot.mapExploration.target.route.map((d, i) => (
                    <span key={`${d}-${i}`} className="rounded-md bg-[#172033] px-1.5 py-0.5 font-mono-data text-[10px] text-[#c7d3e6]">
                      {d.split('@')[0]}
                    </span>
                  ))}
                </span>
              )}
            </div>

            {snapshot.mapExploration.target?.reason && (
              <p className="mt-1 text-[11px] leading-relaxed text-[#c7d3e6]">{snapshot.mapExploration.target.reason}</p>
            )}

            {snapshot.mapExploration.mapRead && (
              <div className="mt-2">
                <div className="flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#172033]">
                    <div
                      className="h-full rounded-full bg-[#60a5fa]"
                      style={{ width: `${Math.max(2, Math.min(100, snapshot.mapExploration.mapRead.coveragePct))}%` }}
                    />
                  </div>
                  <span className="font-mono-data text-[10px] text-[#94a3bf]">{snapshot.mapExploration.mapRead.coveragePct}% coberto</span>
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-[#94a3bf]">
                  {snapshot.mapExploration.mapRead.hint ?? snapshot.mapExploration.mapRead.note}
                </p>
              </div>
            )}

            {snapshot.mapExploration.currentRoomDoors.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="text-[#94a3bf]">portas desta sala:</span>
                {snapshot.mapExploration.currentRoomDoors.map((d) => (
                  <span
                    key={d.key}
                    className={`rounded-md px-1.5 py-0.5 font-mono-data ${
                      d.color === 'RED'
                        ? 'bg-[#f87171]/15 text-[#f87171]'
                        : d.color === 'GREEN'
                          ? 'bg-[#6ee7b7]/15 text-[#6ee7b7]'
                          : d.color === 'YELLOW'
                            ? 'bg-[#fbbf24]/15 text-[#fbbf24]'
                            : d.color === 'BLUE'
                              ? 'bg-[#60a5fa]/15 text-[#60a5fa]'
                              : 'bg-[#172033] text-[#94a3bf]'
                    }`}
                  >
                    {d.key.split('@')[0]}
                    {d.closed ? ' · fechada' : ''} · {d.color.toLowerCase()}
                  </span>
                ))}
              </div>
            )}

            {snapshot.mapExploration.backlog.length > 0 && (
              <div className="mt-2 border-t border-[#24314a] pt-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#fbbf24]">
                  voltar quando tiver o item ({snapshot.mapExploration.backlog.length})
                </div>
                <ul className="mt-1 space-y-0.5">
                  {snapshot.mapExploration.backlog.slice(0, 3).map((b) => (
                    <li key={`${b.roomId}-${b.doorKey}`} className="text-[10px] leading-relaxed text-[#c7d3e6]">
                      sala 0x{b.roomId.toString(16)} · porta {b.doorKey.split('@')[0]} · {b.missing}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-2 border-t border-[#24314a] pt-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#94a3bf]">
                <ListChecks className="h-3 w-3" />
                {snapshot.mapExploration.checklistSummary}
                {snapshot.mapExploration.completionProfile === 'xfusion' && (
                  <span className="rounded border border-[#5b4a1f] bg-[#2a230f] px-1 py-px text-[9px] font-bold text-[#e8c96a]">
                    X-FUSION · 7 SETORES
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {snapshot.mapExploration.checklist
                  .filter((c) => !c.done && c.total > 0)
                  .slice(0, 8)
                  .map((c) => (
                    <span
                      key={c.id}
                      title={c.note}
                      className="rounded-md bg-[#172033] px-1.5 py-0.5 text-[10px] text-[#c7d3e6]"
                    >
                      {c.label} <span className="font-mono-data">{c.total > 1 ? `${c.have}/${c.total}` : '—'}</span>
                    </span>
                  ))}
                {snapshot.mapExploration.checklist.every((c) => c.done || c.total === 0) && (
                  <span className="rounded-md bg-[#6ee7b7]/15 px-1.5 py-0.5 text-[10px] text-[#6ee7b7]">
                    tudo coletado · hora de voltar e fechar o jogo
                  </span>
                )}
              </div>
            </div>

            {/* autocorreção: o que a IA descobriu sozinha, com os números medidos no frame */}
            {(snapshot.mapExploration.corrections?.length ?? 0) > 0 && (
              <div className="mt-2 border-t border-[#24314a] pt-2">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#e8c96a]">
                  <Wrench className="h-3 w-3" />
                  autocorreções · {snapshot.mapExploration.corrections.length}
                  <span className="font-mono-data text-[#94a3bf] normal-case">
                    lava r&gt;{snapshot.mapExploration.lavaCalib?.minRed ?? 185}
                  </span>
                </div>
                <ul className="mt-1 space-y-1">
                  {snapshot.mapExploration.corrections.map((c) => (
                    <li
                      key={`${c.id}-${c.status}`}
                      title={`${c.diagnosis}
→ ${c.action}`}
                      className="rounded-md bg-[#172033] px-1.5 py-1 text-[10px] leading-snug text-[#c7d3e6]"
                    >
                      <span
                        className={
                          c.status === 'HELPED'
                            ? 'mr-1 rounded bg-[#6ee7b7]/15 px-1 text-[9px] font-bold text-[#6ee7b7]'
                            : c.status === 'REVERTED'
                              ? 'mr-1 rounded bg-[#f87171]/15 px-1 text-[9px] font-bold text-[#f87171]'
                              : 'mr-1 rounded bg-[#e8c96a]/15 px-1 text-[9px] font-bold text-[#e8c96a]'
                        }
                      >
                        {c.status === 'HELPED' ? 'colou' : c.status === 'REVERTED' ? 'revertida' : 'ativa'}
                      </span>
                      <span className="text-[#94a3bf]">{c.scope}</span> · {c.diagnosis}
                      <span className="block text-[#94a3bf]">→ {c.action}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {snapshot?.armorAnalysis && (
          <>
            {/* Painel de Status do Jogador — habilidades, energia, munição, armadura */}
            <div className="mt-3 rounded-xl border border-[#24314a] bg-[#0d1322]/80 p-3">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#eef3fb]">
                  <Cpu className="h-3.5 w-3.5 text-[#6ee7b7]" />
                  Status do Jogador
                </span>
                <span className="text-[11px] text-[#94a3bf]">
                  Nível: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.suitTier}</strong>
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="font-mono-data">
                  Energia:{' '}
                  <strong className={`text-${snapshot.armorAnalysis.damageReductionPct > 0 ? '#6ee7b7' : '#f87171'}`}>
                    {snapshot.health}/{snapshot.maxHealth}
                  </strong>
                </span>
                <span className="font-mono-data">
                  Reserva:{' '}
                  <strong className="text-[#eef3fb]">
                    {snapshot.reserveEnergy ?? 0}/{snapshot.reserveMax ?? 0}
                  </strong>
                </span>
                <span className="font-mono-data">
                  Mísseis:{' '}
                  <strong className="text-[#eef3fb]">{snapshot.missiles ?? 0}/{snapshot.maxMissiles ?? 0}</strong>
                </span>
                <span className="font-mono-data">
                  Super:{' '}
                  <strong className="text-[#eef3fb]">{snapshot.supers ?? 0}/{snapshot.maxSupers ?? 0}</strong>
                </span>
                <span className="font-mono-data">
                  Bombas:{' '}
                  <strong className="text-[#eef3fb]">{snapshot.powerBombs ?? 0}/{snapshot.maxPowerBombs ?? 0}</strong>
                </span>
                <span className="font-mono-data">
                  Habilidades:{' '}
                  <strong className="text-[#eef3fb]">{snapshot.agentLoadout?.totalAbilities ?? 0}/16</strong>
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
                {snapshot.agentLoadout?.hasVaria && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Varia Suit</span>
                )}
                {snapshot.agentLoadout?.hasGravity && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Gravity Suit</span>
                )}
                {snapshot.agentLoadout?.hasMorphBall && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Morph Ball</span>
                )}
                {snapshot.agentLoadout?.hasBombs && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Bombas</span>
                )}
                {snapshot.agentLoadout?.hasSpaceJump && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Space Jump</span>
                )}
                {snapshot.agentLoadout?.hasScrewAttack && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Screw Attack</span>
                )}
                {snapshot.agentLoadout?.hasChargeBeam && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Charge Beam</span>
                )}
                {snapshot.agentLoadout?.hasIceBeam && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Ice Beam</span>
                )}
                {snapshot.agentLoadout?.hasWaveBeam && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Wave Beam</span>
                )}
                {snapshot.agentLoadout?.hasSpazer && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Spazer</span>
                )}
                {snapshot.agentLoadout?.hasPlasmaBeam && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Plasma Beam</span>
                )}
                {snapshot.agentLoadout?.hasGrapple && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Grapple</span>
                )}
                {snapshot.agentLoadout?.hasXRay && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">X-Ray</span>
                )}
                {snapshot.agentLoadout?.hasHiJump && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Hi-Jump</span>
                )}
                {snapshot.agentLoadout?.hasSpringBall && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Spring Ball</span>
                )}
                {snapshot.agentLoadout?.hasSpeedBooster && (
                  <span className="rounded-md bg-[#6ee7b7]/20 px-1.5 py-0.5 text-[#6ee7b7]">Speed Booster</span>
                )}
              </div>
            </div>

            {/* Guarda de ação (`src/lib/actionGuardian.ts`): sem este bloco a tela mostrava
                "Explorando" enquanto a IA pulava no mesmo tijolo havia 22 minutos. É o painel
                que torna o travamento visível — e, portanto, corrigível. */}
            {snapshot.guardian && (
              <div className="mt-3 rounded-lg border border-[#24314a] bg-[#0c1322] px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-[#94a3bf]">
                  <span className="font-semibold text-[#eef3fb]">Guarda de ação</span>
                  <span>·</span>
                  <span className="font-mono-data">
                    sem progresso:{' '}
                    <strong className={snapshot.guardian.stallTicks >= 120 ? 'text-[#fca5a5]' : snapshot.guardian.stallTicks >= 48 ? 'text-[#fbbf24]' : 'text-[#6ee7b7]'}>
                      {snapshot.guardian.stallTicks} ticks
                    </strong>
                  </span>
                  <span className="font-mono-data">sala: {snapshot.guardian.roomTicks} ticks</span>
                  <span className="font-mono-data">
                    empurrão: {snapshot.guardian.pushDir ?? '—'}
                    {snapshot.guardian.pinnedEdge ? ` · presa na borda ${snapshot.guardian.pinnedEdge}` : ''}
                  </span>
                  {snapshot.guardian.escapeRung !== 'NONE' && (
                    <span className="font-mono-data rounded-md bg-[#fbbf24]/15 px-1.5 py-0.5 text-[#fbbf24]">
                      escape: {snapshot.guardian.escapeRung} ({snapshot.guardian.escapeStep + 1}/5)
                    </span>
                  )}
                  <span className="font-mono-data">
                    pulo: {snapshot.guardian.jump.holdFrames} frames · vão {snapshot.guardian.jump.gapPx}px
                  </span>
                  <span className="font-mono-data">
                    SELECT: {snapshot.guardian.slot.taps} toques
                    {snapshot.guardian.slot.gaveUp ? ' · casa inexistente no HUD' : ''} ·{' '}
                    {snapshot.guardian.slot.ownedSlots} casas
                  </span>
                  {snapshot.guardian.lockedTarget !== null && (
                    <span className="font-mono-data">alvo travado #{snapshot.guardian.lockedTarget}</span>
                  )}
                  {snapshot.guardian.doorAttempt.ticks > 0 && (
                    <span className="font-mono-data">
                      porta: {snapshot.guardian.doorAttempt.ticks}/{snapshot.guardian.doorAttempt.budget} ticks na soleira
                    </span>
                  )}
                  {snapshot.escapeHoldTicks ? (
                    <span className="font-mono-data rounded-md bg-[#6ee7b7]/15 px-1.5 py-0.5 text-[#6ee7b7]">
                      fuga cumprida: {snapshot.escapeHoldTicks} ticks em segurança
                    </span>
                  ) : null}
                  <span className="font-mono-data">
                    apostas mortas: <strong className="text-[#eef3fb]">{snapshot.guardian.deadHypotheses}</strong>
                  </span>
                  {!snapshot.guardian.inventoryTrusted && (
                    <span className="rounded-md bg-[#fca5a5]/15 px-1.5 py-0.5 font-semibold text-[#fca5a5]">
                      inventário ilegível · {snapshot.guardian.inventoryIssue ?? 'leitura descartada'}
                    </span>
                  )}
                </div>
                {snapshot.guardian.hypotheses.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-[#94a3bf]">
                    {snapshot.guardian.hypotheses.map((h) => (
                      <span key={h.key} className="font-mono-data">
                        {h.note || h.kind}: {h.attempts} tentativa{h.attempts === 1 ? '' : 's'}
                        {h.status === 'DEAD' ? ' · morta' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 border-t border-[#24314a] pt-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#94a3bf]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#eef3fb]">
                    <Shield className="h-3.5 w-3.5 text-[#6ee7b7]" />
                    Análise de Armadura e Peças
                  </span>
                <span>·</span>
                <span>
                  Traje: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.suitTier}</strong>
                </span>
                <span>·</span>
                <span className="font-mono-data">
                  Redução: <strong className="text-[#6ee7b7]">{snapshot.armorAnalysis.damageReductionPct}%</strong>
                </span>
                <span>·</span>
                <span className="font-mono-data">
                  Energia efetiva: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.effectiveHp}</strong>
                </span>
                <span>·</span>
                <span className="font-mono-data">
                  Peças: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.collectedCount}/{snapshot.armorAnalysis.totalPieces}</strong>
                </span>
                <span>·</span>
                <span className="font-mono-data">
                  Prontidão SA-X: <strong className="text-[#6ee7b7]">{snapshot.armorAnalysis.saxReadinessPct}%</strong>
                </span>
              </div>

              <button
                type="button"
                onClick={() => setShowArmorDetails((v) => !v)}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#24314a] bg-[#111827] px-2.5 text-[11px] font-semibold text-[#eef3fb] whitespace-nowrap hover:border-[#3c5078]"
              >
                {showArmorDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {showArmorDetails ? 'Ocultar peças' : 'Analisar peças'}
              </button>
            </div>

            {showArmorDetails && (
              <div className="mt-3 space-y-2.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#94a3bf]">
                  <span>
                    Proteção térmica:{' '}
                    <strong className={snapshot.armorAnalysis.thermalProtected ? 'text-[#6ee7b7]' : 'text-[#eef3fb]'}>
                      {snapshot.armorAnalysis.thermalProtected ? 'Ativa' : 'Sem proteção'}
                    </strong>
                  </span>
                  <span>
                    Mobilidade em líquidos:{' '}
                    <strong className={snapshot.armorAnalysis.liquidMobility ? 'text-[#6ee7b7]' : 'text-[#eef3fb]'}>
                      {snapshot.armorAnalysis.liquidMobility ? 'Ativa' : 'Restrita'}
                    </strong>
                  </span>
                  <span className="font-mono-data">
                    Tanques de Energia: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.energyTanks}</strong>
                  </span>
                  <span className="font-mono-data">
                    Reserva: <strong className="text-[#eef3fb]">{snapshot.armorAnalysis.reserveEnergy}/{snapshot.armorAnalysis.reserveMax}</strong> ({snapshot.armorAnalysis.reserveMode})
                  </span>
                  {snapshot.armorAnalysis.unequippedCollected.length > 0 && (
                    <span className="text-[#fbbf24]">
                      Desativadas no menu: {snapshot.armorAnalysis.unequippedCollected.join(', ')}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4 lg:grid-cols-4">
                  {snapshot.armorAnalysis.pieces.map((piece) => {
                    const statusLabel = piece.equipped
                      ? 'Equipada'
                      : piece.collected
                        ? 'Desativada'
                        : 'Faltando';
                    return (
                      <div
                        key={piece.id}
                        title={piece.note}
                        className="flex items-center justify-between gap-2 border-b border-[#24314a]/60 py-1"
                      >
                        <span className={`truncate ${piece.collected ? 'font-semibold text-[#eef3fb]' : 'text-[#94a3bf]'}`}>
                          {piece.name}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 font-mono-data text-[10px] ${
                            piece.equipped
                              ? 'text-[#6ee7b7]'
                              : piece.collected
                                ? 'text-[#fbbf24]'
                                : 'text-[#94a3bf]/70'
                          }`}
                        >
                          {piece.equipped && <Check className="h-3 w-3" />}
                          {statusLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </>
        )}

        <div className="mt-4 border-t border-[#24314a] pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#eef3fb]">
              <Database className="h-3.5 w-3.5 text-[#6ee7b7]" />
              Banco de Conhecimento · Chefes e Poderes ({knowledgeLog.length})
            </span>
            {knowledgeLog.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await clearAIKnowledge(game.file);
                  setKnowledgeLog([]);
                  onNotify('Banco de conhecimento da IA limpo para este jogo.');
                }}
                className="min-h-[32px] rounded-lg border border-[#24314a] bg-[#111827] px-2.5 text-[11px] font-semibold text-[#94a3bf] whitespace-nowrap hover:border-[#3c5078] hover:text-[#eef3fb]"
              >
                Limpar banco
              </button>
            )}
          </div>
          {knowledgeLog.length === 0 ? (
            <p className="mt-1.5 text-[11px] text-[#94a3bf]">
              Cada Core-X, habilidade ou peça de armadura coletada é identificada e salva aqui automaticamente no navegador.
            </p>
          ) : (
            <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {knowledgeLog.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-[#24314a] bg-[#111827] px-3 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="truncate text-[#6ee7b7]">{item.powerName}</strong>
                    <span className="font-mono-data shrink-0 text-[10px] text-[#94a3bf]">
                      {item.defeatedCount}x · 0x{item.roomId.toString(16).toUpperCase()}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#eef3fb]">{item.powerEffect}</p>
                  <p className="mt-0.5 truncate text-[10px] text-[#94a3bf]">Origem: {item.entityLabel}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {aiEngine === 'gemini' && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#24314a] pt-3">
            <input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="Cole sua chave API Gemini (opcional)"
              className="min-h-[40px] w-full max-w-xs rounded-lg border border-[#24314a] bg-[#111827] px-3 text-xs text-[#eef3fb]"
            />
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(GEMINI_KEY_STORAGE, geminiKey.trim());
                onNotify('Chave salva neste navegador.');
              }}
              className="min-h-[40px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb]"
            >
              Salvar chave
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
