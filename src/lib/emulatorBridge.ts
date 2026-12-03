import type { GameKey } from '../types/emulator';
import { walkingInputs } from './walkingPolicy';
import { configuredJumpKey, ROUTE_ROOM } from './roomRoute';
import type { WramSnapshot } from './wramReader';
import { detectRomFormat, coreForFormat, type GameSystem } from './rom';

interface EJSGameManager {
  getState?: () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
  loadState?: (data: Uint8Array) => void | Promise<void>;
  simulateInput?: (player: number, index: number, value: number) => void;
  toggleMainLoop?: (running: number) => void;
  toggleFastForward?: (on: number) => void;
  setFastForwardRatio?: (ratio: number) => void;
  restart?: () => void;
  getFrameNum?: () => number;
}

interface EJSEmulatorInstance {
  gameManager?: EJSGameManager;
  started?: boolean;
  paused?: boolean;
  pause?: (silent?: boolean) => void;
}

declare global {
  interface Window {
    EJS_player?: string;
    EJS_core?: string;
    EJS_gameUrl?: string;
    EJS_gameName?: string;
    __retroplayLoadGeneration?: number;
    EJS_pathtodata?: string;
    EJS_startOnLoaded?: boolean;
    EJS_language?: string;
    EJS_threads?: boolean;
    EJS_color?: string;
    EJS_defaultOptions?: Record<string, unknown>;
    EJS_defaultControls?: Record<number, Record<number, { value: string; value2: string }>>;
    EJS_Buttons?: Record<string, boolean>;
    EJS_onGameStart?: () => void;
    EJS_emulator?: EJSEmulatorInstance;
    __retroplayGlPatched?: boolean;
  }
}

export const KEYBOARD_MAP: Record<Exclude<GameKey, 'NONE'>, { key: string; code: string; keyCode: number; ejsIndex: number }> = {
  B: { key: 'x', code: 'KeyX', keyCode: 88, ejsIndex: 0 },
  Y: { key: 's', code: 'KeyS', keyCode: 83, ejsIndex: 1 },
  SELECT: { key: 'v', code: 'KeyV', keyCode: 86, ejsIndex: 2 },
  START: { key: 'Enter', code: 'Enter', keyCode: 13, ejsIndex: 3 },
  UP: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, ejsIndex: 4 },
  DOWN: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, ejsIndex: 5 },
  LEFT: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, ejsIndex: 6 },
  RIGHT: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, ejsIndex: 7 },
  A: { key: 'z', code: 'KeyZ', keyCode: 90, ejsIndex: 8 },
  X: { key: 'a', code: 'KeyA', keyCode: 65, ejsIndex: 9 },
  L: { key: 'q', code: 'KeyQ', keyCode: 81, ejsIndex: 10 },
  R: { key: 'e', code: 'KeyE', keyCode: 69, ejsIndex: 11 },
};

// Teclas atualmente pressionadas (para entradas diferenciais contínuas).
const aiHeldKeys = new Set<Exclude<GameKey, 'NONE'>>();
const manualHeldKeys = new Set<Exclude<GameKey, 'NONE'>>();

/**
 * Proteção contra WakeLock em iframes restritos: envolve
 * `WakeLock.prototype.request` e `navigator.wakeLock.request` com fallback via
 * `Object.defineProperty`, retornando uma Promise resolvida com um sentinel
 * no-op quando o recurso está bloqueado. Evita erros de console/página.
 */
let wakeLockSafeInstalled = false;
export function ensureSafeWakeLock(): void {
  if (typeof window === 'undefined' || wakeLockSafeInstalled) return;
  wakeLockSafeInstalled = true;

  const isAllowed = (): boolean => {
    try {
      const pp = (document as unknown as { permissionsPolicy?: { allowsFeature?: (f: string) => boolean } })
        .permissionsPolicy;
      if (pp && typeof pp.allowsFeature === 'function') {
        return pp.allowsFeature('screen-wake-lock');
      }
    } catch {
      // Ignore
    }
    return true; // assume permitido se não puder verificar
  };

  const noopSentinel = {
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onstatechange: null,
    state: 'released',
  };

  const safeRequest = (): Promise<unknown> => {
    if (!isAllowed()) return Promise.resolve(noopSentinel);
    try {
      const wl = navigator as unknown as { wakeLock?: { request: () => Promise<unknown> } };
      if (wl?.wakeLock?.request) return wl.wakeLock.request();
    } catch {
      return Promise.resolve(noopSentinel);
    }
    return Promise.resolve(noopSentinel);
  };

  try {
    const WakeLockCtor = (window as unknown as { WakeLock?: { prototype: { request: unknown } } }).WakeLock;
    if (WakeLockCtor && WakeLockCtor.prototype && 'request' in WakeLockCtor.prototype) {
      const proto = WakeLockCtor.prototype as { request: unknown };
      const orig = proto.request;
      proto.request = function (this: unknown): Promise<unknown> {
        if (!isAllowed()) return Promise.resolve(noopSentinel);
        try {
          return (orig as (this: unknown) => Promise<unknown>).call(this);
        } catch {
          return Promise.resolve(noopSentinel);
        }
      } as typeof proto.request;
    }
  } catch {
    // Ignore
  }

  try {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      get() {
        return { request: safeRequest };
      },
    });
  } catch {
    // Ignore se já definido ou não configurável
  }

  // Zera erros de console/página de rejected WakeLock.
  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    const reason = (e as unknown as { reason?: unknown }).reason;
    if (reason && typeof reason === 'object' && 'name' in reason) {
      const name = String((reason as { name?: unknown }).name ?? '');
      if (name.toLowerCase().includes('wakelock')) {
        e.preventDefault();
      }
    }
  });
}

/** Entrada da IA tem allowlist no limite do emulador, independente da tela. */
export function syncGameInputs(desired: readonly GameKey[]): void {
  syncAiKeySet(new Set<GameKey>(walkingInputs(desired)));
}

/** Exceção restrita: salto configurado somente na sala e na contagem confirmada. */
export function syncEscapeRoomInputs(snap: WramSnapshot, direction: 'LEFT' | 'RIGHT' | null,
  jump: boolean, countdownConfirmed: boolean): void {
  const desired = new Set<GameKey>(walkingInputs(direction ? [direction] : []));
  const status = snap.timerStatus & 0xff;
  const key = configuredJumpKey(snap);
  if (jump && countdownConfirmed && snap.roomId === ROUTE_ROOM && snap.gameState === 8 && status >= 4 && status <= 6 && key) desired.add(key);
  syncAiKeySet(desired);
}

/** Salto adicional apenas durante a fuga confirmada; nunca usa a tecla de tiro. */
export function syncTimedEscapeJumpInputs(snap: WramSnapshot, direction: 'LEFT' | 'RIGHT',
  countdownConfirmed: boolean): void {
  const desired = new Set<GameKey>(walkingInputs([direction]));
  const status = snap.timerStatus & 0xff;
  const key = configuredJumpKey(snap);
  if (countdownConfirmed && snap.roomId !== ROUTE_ROOM && snap.roomId !== 0 && snap.gameState === 8 &&
      status >= 4 && status <= 6 && key) desired.add(key);
  syncAiKeySet(desired);
}

/** Só libera o tiro comum configurado em A, durante a fuga e sem míssil selecionado. */
export function syncEscapeBlockShot(snap: WramSnapshot, confirmedTarget: boolean): void {
  const status = snap.timerStatus & 0xff;
  const shot = snap.ram.length > 0x09b3 ? snap.ram[0x09b2] | (snap.ram[0x09b3] << 8) : 0;
  const allowed = confirmedTarget && snap.gameState === 8 && snap.roomId !== 0 && snap.roomId !== ROUTE_ROOM &&
    status >= 4 && status <= 6 && snap.selectedHudItem === 0 && shot === 0x0080 && !!configuredJumpKey(snap);
  syncAiKeySet(new Set<GameKey>(allowed ? ['A'] : []));
}

function syncAiKeySet(desiredSet: Set<GameKey>): void {
  for (const key of [...aiHeldKeys]) {
    if (!desiredSet.has(key)) {
      aiHeldKeys.delete(key);
      if (!manualHeldKeys.has(key)) emitGameInput(key, false, false);
    }
  }
  for (const key of desiredSet) {
    if (key !== 'NONE' && !aiHeldKeys.has(key)) {
      if (manualHeldKeys.has(key) || emitGameInput(key, true, false)) aiHeldKeys.add(key);
    }
  }
}

/** Solta somente teclas da IA, preservando toques manuais ainda ativos. */
export function releaseAiGameInputs(): void { syncGameInputs([]); }

/** Solta as teclas rastreadas pelos controles da aplicação. */
export function releaseAllGameInputs(): void {
  for (const key of new Set([...aiHeldKeys, ...manualHeldKeys])) emitGameInput(key, false, true);
  aiHeldKeys.clear();
  manualHeldKeys.clear();
}

/** Limpa entradas no núcleo inclusive as que vieram de teclado/gamepad ou de outro estado. */
export function clearEmulatorInputs(): void {
  aiHeldKeys.clear();
  manualHeldKeys.clear();
  const gm = getEmulatorGameManager();
  if (!gm?.simulateInput) return;
  for (let index = 0; index < 24; index++) {
    try { gm.simulateInput(0, index, 0); } catch { /* núcleo ainda inicializando */ }
  }
}

/** Sessão exclusiva de menu: pode ser trancada, e nunca usa teclado sintético. */
export function createMenuInputSession() {
  let locked = false;
  let active: 'UP' | 'DOWN' | 'A' | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const release = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (active && !manualHeldKeys.has(active)) emitGameInput(active, false, false);
    active = null;
  };
  return {
    pulse(key: 'UP' | 'DOWN' | 'A', final = false): boolean {
      if (locked || active || manualHeldKeys.has(key)) return false;
      if (!emitGameInput(key, true, false)) return false;
      active = key;
      if (final) locked = true;
      timer = setTimeout(release, key === 'A' ? 40 : 80);
      return true;
    },
    lock(): void { locked = true; release(); },
    get busy(): boolean { return active !== null; },
    get locked(): boolean { return locked; },
  };
}

/** Retorna o número do frame atual do núcleo (se disponível). */
export function getEmulatorFrameNum(): number {
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.getFrameNum === 'function') {
    try {
      const n = gm.getFrameNum();
      return typeof n === 'number' ? n : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

/** Obtém o canvas de renderização do EmulatorJS (para visão computacional). */
export function getEmulatorCanvas(): HTMLCanvasElement | null {
  const mount = document.getElementById('emulator');
  if (!mount) return null;
  const canvas = mount.querySelector('canvas');
  return canvas instanceof HTMLCanvasElement ? canvas : null;
}

/**
 * Resolução real do jogo (ex.: 256×224 no SNES, 240×160 no GBA) informada pelo
 * núcleo. É diferente da resolução de apresentação do canvas (que muda com o
 * tamanho da tela), então a visão da IA precisa usar esta proporção para não
 * distorcer o quadro.
 */
export function getCoreVideoSize(): { width: number; height: number } | null {
  const gm = getEmulatorGameManager() as (EJSGameManager & {
    getVideoDimensions?: (what: string) => number;
  }) | null;
  if (!gm || typeof gm.getVideoDimensions !== 'function') return null;
  try {
    const width = Number(gm.getVideoDimensions('width'));
    const height = Number(gm.getVideoDimensions('height'));
    const aspect = Number(gm.getVideoDimensions('aspect'));
    if (width > 0 && height > 0) return { width, height };
    if (width > 0 && aspect > 0) return { width, height: Math.round(width / aspect) };
    return null;
  } catch {
    return null;
  }
}

/**
 * Controla o avanço rápido (Turbo) do núcleo.
 *
 * IMPORTANTE: `toggleMainLoop(0)` PAUSA o núcleo — era o que a versão anterior
 * chamava aqui, então o "Turbo" na verdade congelava o jogo. O caminho correto
 * é a opção `fastForward` do EmulatorJS (que ajusta o ratio e alterna o
 * fast-forward no core), com fallback direto no gameManager.
 */
export function setFastForward(on: boolean): void {
  const emu = window.EJS_emulator as (EJSEmulatorInstance & {
    settings?: Record<string, unknown>;
    changeSettingOption?: (k: string, v: string) => void;
    handleSpecialOptions?: (k: string, v: string) => void;
    isFastForward?: boolean;
    getSettingValue?: (k: string) => unknown;
  }) | undefined;
  if (emu && typeof emu.changeSettingOption === 'function') {
    try {
      const cur = emu.settings?.fastForward ?? 'disabled';
      if ((cur === 'enabled') === on) return;
      emu.changeSettingOption('fastForward', on ? 'enabled' : 'disabled');
      emu.handleSpecialOptions?.('fastForward', on ? 'enabled' : 'disabled');
      return;
    } catch {
      // Cai no fallback abaixo
    }
  }
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.toggleFastForward === 'function') {
    try {
      if (typeof gm.setFastForwardRatio === 'function') gm.setFastForwardRatio(4);
      gm.toggleFastForward(on ? 1 : 0);
    } catch {
      // Ignore
    }
  }
}

/* ------------------------------------------------------------------------- *
 * Agendador próprio (requestAnimationFrame)
 *
 * O core desenha o quadro no canvas a cada iteração, mas a apresentação do
 * canvas WebGL acontece no compositor. Como o loop da IA dorme com
 * setTimeout/setInterval, em vários navegadores a tela "engasga" ou fica
 * parada enquanto a IA joga. Este agendador mantém um rAF vivo e executa todos
 * os passos registrados, garantindo que o frame seja apresentado.
 * ------------------------------------------------------------------------- */
type FrameTask = () => void;
const frameTasks = new Set<FrameTask>();
let rafHandle = 0;

function runFrameTasks(): void {
  for (const task of frameTasks) {
    try {
      task();
    } catch {
      // Um passo com erro não pode derrubar o agendador.
    }
  }
  rafHandle = frameTasks.size > 0 ? window.requestAnimationFrame(runFrameTasks) : 0;
}

/** Registra um passo por frame. Retorna a função de cancelamento. */
export function addFrameTask(task: FrameTask): () => void {
  frameTasks.add(task);
  if (!rafHandle) rafHandle = window.requestAnimationFrame(runFrameTasks);
  return () => {
    frameTasks.delete(task);
    if (frameTasks.size === 0 && rafHandle) {
      window.cancelAnimationFrame(rafHandle);
      rafHandle = 0;
    }
  };
}

/**
 * "Empurrão" de layout para o runtime recalcular o tamanho do canvas.
 * Chamado ao entrar/sair de tela cheia, girar o aparelho e trocar de jogo.
 */
export function refreshEmulatorLayout(): void {
  try {
    window.dispatchEvent(new Event('resize'));
  } catch {
    // Ignore
  }
}

export function ensureWebGLPreserveBuffer(): void {
  if (typeof window === 'undefined' || window.__retroplayGlPatched) return;
  window.__retroplayGlPatched = true;
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    type: string,
    attrs?: Record<string, unknown>,
  ) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      return origGetContext.call(this, type, {
        ...(attrs || {}),
        preserveDrawingBuffer: true,
      } as WebGLContextAttributes) as ReturnType<typeof origGetContext>;
    }
    return origGetContext.call(this, type, attrs) as ReturnType<typeof origGetContext>;
  } as typeof HTMLCanvasElement.prototype.getContext;
}

export function getEmulatorGameManager(): EJSGameManager | null {
  return window.EJS_emulator?.gameManager ?? null;
}

/**
 * Garante que o núcleo está rodando.
 *
 * O EmulatorJS nasce com a opção "Pause on load" ativa (`paused = true`) e, com
 * ela, o core NÃO amostra o joypad: `simulateInput` é chamado, mas o jogo nunca
 * vê a tecla. Isso fazia o menu automático da IA "apertar START" para sempre
 * sem nada acontecer. Aqui retomamos o loop antes de a IA começar a jogar.
 */
export function ensureEmulatorRunning(): void {
  const emu = window.EJS_emulator as (EJSEmulatorInstance & {
    play?: (dontUpdate?: boolean) => void;
    paused?: boolean;
  }) | undefined;
  if (!emu) return;
  try {
    if (typeof emu.play === 'function') {
      emu.play(true);
    }
    const gm = emu.gameManager;
    if (emu.paused && gm && typeof gm.toggleMainLoop === 'function') {
      gm.toggleMainLoop(1);
    }
  } catch {
    // Ignore: o core pode estar inicializando; a próxima chamada tenta de novo.
  }
}

export function isEmulatorReady(): boolean {
  const gm = getEmulatorGameManager();
  return Boolean(gm && typeof gm.getState === 'function' && window.EJS_emulator?.started);
}

/**
 * Mensagem legível do porquê o núcleo não subiu. O EmulatorJS pinta o motivo
 * em `#emulator` (classe `ejs_error_text`) e marca `failedToStart`; quando nem
 * isso acontece (ex.: 404 da ROM, rede bloqueada), devolvemos um texto guia.
 */
export function getEmulatorFailureMessage(fallback: string): string {
  const emu = window.EJS_emulator as (EJSEmulatorInstance & { failedToStart?: boolean }) | undefined;
  const mount = document.getElementById('emulator');
  const errorEl = mount?.querySelector('.ejs_error_text');
  const text = errorEl?.textContent?.trim();
  if (text) return `${fallback} (${text})`;
  if (emu?.failedToStart) return fallback;
  return fallback;
}

export function hasEmulatorFailed(): boolean {
  const emu = window.EJS_emulator as (EJSEmulatorInstance & { failedToStart?: boolean }) | undefined;
  const mount = document.getElementById('emulator');
  return Boolean(emu?.failedToStart || mount?.querySelector('.ejs_error_text'));
}

export function restartEmulatorGame(): boolean {
  releaseAllGameInputs();
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.restart === 'function') {
    gm.restart();
    return true;
  }
  return false;
}

export function destroyEmulator(): void {
  releaseAllGameInputs();
  window.__retroplayLoadGeneration = (window.__retroplayLoadGeneration ?? 0) + 1;
  try {
    const emu = window.EJS_emulator;
    if (emu) {
      if (typeof emu.pause === 'function') emu.pause(true);
      if (emu.gameManager && typeof emu.gameManager.toggleMainLoop === 'function') {
        emu.gameManager.toggleMainLoop(0);
      }
    }
  } catch {
    // Ignore teardown errors
  }
  const oldScript = document.getElementById('ejs-script');
  if (oldScript) oldScript.remove();
  const mount = document.getElementById('emulator-mount');
  if (mount) mount.innerHTML = '';
  delete window.EJS_emulator;
  delete window.EJS_onGameStart;
}

export function mountEmulator(options: {
  mountElement: HTMLElement;
  gameUrl: string;
  fileName: string;
  system?: GameSystem | null;
  gameName?: string;
  onReady: () => void;
  onError: (message: string) => void;
}): () => void {
  const format = detectRomFormat(options.fileName);
  if (!format) {
    options.onError('Formato não suportado. Use arquivos .gba, .sfc, .smc, .fig, .swc, .bs, .zip ou .7z.');
    return () => {};
  }

  const system = options.system ?? coreForFormat(format);
  if (!system) {
    options.onError('Sistema não identificado. Informe system: gba ou snes para ROMs compactadas no catálogo.');
    return () => {};
  }

  let cancelled = false;
  ensureWebGLPreserveBuffer();
  ensureSafeWakeLock();
  destroyEmulator();

  options.mountElement.innerHTML = '<div id="emulator"></div>';
  window.EJS_player = '#emulator';
  window.__retroplayLoadGeneration = (window.__retroplayLoadGeneration ?? 0) + 1;
  window.EJS_core = system;
  window.EJS_gameName = options.gameName;
  window.EJS_gameUrl = options.gameUrl;
  // Runtime e núcleos servidos localmente, com caminho relativo para
  // funcionar também no GitHub Pages em subpasta.
  window.EJS_pathtodata = 'data/';
  window.EJS_startOnLoaded = true;
  window.EJS_language = 'pt-BR';
  window.EJS_color = '#6ee7b7';
  // Sem threads: SharedArrayBuffer exige COOP/COEP (inviável no GitHub Pages) e
  // o núcleo -thread falharia. O snes9x/mgba "puro" roda em qualquer host.
  window.EJS_threads = false;
  window.EJS_defaultOptions = {
    'save-state-location': 'browser',
    'save-state-slot': 1,
  };
  window.EJS_defaultControls = {
    0: {
      0: { value: 'x', value2: 'BUTTON_2' },
      1: { value: 's', value2: 'BUTTON_4' },
      2: { value: 'v', value2: 'SELECT' },
      3: { value: 'enter', value2: 'START' },
      4: { value: 'up arrow', value2: 'DPAD_UP' },
      5: { value: 'down arrow', value2: 'DPAD_DOWN' },
      6: { value: 'left arrow', value2: 'DPAD_LEFT' },
      7: { value: 'right arrow', value2: 'DPAD_RIGHT' },
      8: { value: 'z', value2: 'BUTTON_1' },
      9: { value: 'a', value2: 'BUTTON_3' },
      10: { value: 'q', value2: 'LEFT_TOP_SHOULDER' },
      11: { value: 'e', value2: 'RIGHT_TOP_SHOULDER' },
    },
    1: {},
    2: {},
    3: {},
  };
  window.EJS_Buttons = {
    saveState: false,
    loadState: false,
    quickSave: false,
    quickLoad: false,
  };

  window.EJS_onGameStart = () => {
    if (!cancelled) options.onReady();
  };

  const pollId = window.setInterval(() => {
    if (cancelled) {
      window.clearInterval(pollId);
      return;
    }
    if (isEmulatorReady()) {
      window.clearInterval(pollId);
      options.onReady();
    }
  }, 350);

  // Runtime 100% local (public/data). Nada de CDN: redes com webfilter,
  // bloqueio de terceiros ou offline (GitHub Pages + service worker) continuam
  // funcionando, e o carregamento fica determinístico.
  const LOCAL_RUNTIME = 'data/loader.js';

  const loadLocalRuntime = () => {
    if (cancelled) return;
    const script = document.createElement('script');
    script.id = 'ejs-script';
    script.src = LOCAL_RUNTIME;
    script.onerror = () => {
      window.clearInterval(pollId);
      if (cancelled) return;
      options.onError(
        'Não foi possível carregar o runtime do emulador (data/loader.js). ' +
          'Verifique se a pasta public/data está publicada e recarregue a página.',
      );
    };
    document.body.appendChild(script);
  };

  loadLocalRuntime();

  return () => {
    cancelled = true;
    window.clearInterval(pollId);
    destroyEmulator();
  };
}

/** Controles manuais são independentes e continuam permitindo todos os botões. */
export function sendGameInput(key: GameKey, pressed: boolean): void {
  if (key === 'NONE' || !KEYBOARD_MAP[key]) return;
  const wasDown = manualHeldKeys.has(key) || aiHeldKeys.has(key);
  if (pressed) manualHeldKeys.add(key);
  else manualHeldKeys.delete(key);
  const isDown = manualHeldKeys.has(key) || aiHeldKeys.has(key);
  if (wasDown !== isDown) emitGameInput(key, isDown, true);
}

function emitGameInput(key: Exclude<GameKey, 'NONE'>, pressed: boolean, manual: boolean): boolean {
  const mapping = KEYBOARD_MAP[key];
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.simulateInput === 'function') {
    try { gm.simulateInput(0, mapping.ejsIndex, pressed ? 1 : 0); return true; } catch { /* não envia teclado sintético pela IA */ }
  }
  if (!manual || typeof KeyboardEvent === 'undefined') return false;
  const event = new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
    key: mapping.key, code: mapping.code, bubbles: true, cancelable: true, composed: true,
  });
  Object.defineProperty(event, 'keyCode', { get: () => mapping.keyCode });
  Object.defineProperty(event, 'which', { get: () => mapping.keyCode });
  document.dispatchEvent(event);
  return true;
}
