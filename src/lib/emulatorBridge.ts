import type { GameKey } from '../types/emulator';

interface EJSGameManager {
  getState?: () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
  loadState?: (data: Uint8Array) => void | Promise<void>;
  simulateInput?: (player: number, index: number, value: number) => void;
  toggleMainLoop?: (running: number) => void;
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
    EJS_pathtodata?: string;
    EJS_startOnLoaded?: boolean;
    EJS_language?: string;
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
const heldKeys = new Set<Exclude<GameKey, 'NONE'>>();

// Formatos de ROM aceitos.
export const ROM_FORMATS = ['gba', 'sfc', 'smc', 'fig', 'swc', 'bs', 'zip', '7z'] as const;

/** Detecta o formato de uma ROM a partir do nome do arquivo (não do URL blob:). */
export function detectRomFormat(fileName: string): string | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return (ROM_FORMATS as readonly string[]).includes(ext) ? ext : null;
}

/** Determina o núcleo do EmulatorJS para um formato: 'gba' para .gba, 'snes' para os demais. */
export function coreForFormat(format: string): 'gba' | 'snes' {
  return format === 'gba' ? 'gba' : 'snes';
}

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

/**
 * Entradas diferenciais contínuas: mantém um Set das teclas pressionadas e
 * envia via `gameManager.simulateInput` apenas o delta (soltar só o que saiu,
 * pressionar só o que entrou). Evita picotar corrida, pulo e direção.
 */
export function syncGameInputs(desired: readonly GameKey[]): void {
  const desiredSet = new Set(desired.filter((k) => k !== 'NONE'));

  // Solta teclas que não estão mais desejadas.
  for (const key of [...heldKeys]) {
    if (!desiredSet.has(key)) {
      sendGameInput(key, false);
      heldKeys.delete(key);
    }
  }
  // Pressiona teclas que são novas.
  for (const key of desiredSet) {
    if (!heldKeys.has(key)) {
      sendGameInput(key, true);
      heldKeys.add(key);
    }
  }
}

/** Libera todas as teclas pressionadas (limpa o estado de entrada diferencial). */
export function releaseAllGameInputs(): void {
  for (const key of [...heldKeys]) {
    sendGameInput(key, false);
  }
  heldKeys.clear();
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

/** Controla o avanço rápido do núcleo (se o gameManager suporta). */
export function setFastForward(on: boolean): void {
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.toggleMainLoop === 'function') {
    try {
      gm.toggleMainLoop(on ? 0 : 1);
    } catch {
      // Ignore
    }
  }
}

// O runtime do EmulatorJS (loader.js + emulator.min.js) declara const globais
// no escopo do script clássico; reinjetar o arquivo em um remount causa
// "SyntaxError: Identifier já declarado" e aborta o núcleo. Uma vez carregado,
// reaproveitamos o runtime em vez de injetar de novo.
let ejsRuntimeInjected = false;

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

export function isEmulatorReady(): boolean {
  const gm = getEmulatorGameManager();
  return Boolean(gm && typeof gm.getState === 'function' && window.EJS_emulator?.started);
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
  document.head
    .querySelectorAll('script[src*="/data/loader.js"], script[src*="/data/emulator.min.js"], script[src*="/data/src/"]')
    .forEach((s) => s.remove());
  const mount = document.getElementById('emulator-mount');
  if (mount) mount.innerHTML = '';
  delete window.EJS_emulator;
  delete window.EJS_onGameStart;
}

export function mountEmulator(options: {
  mountElement: HTMLElement;
  gameUrl: string;
  fileName: string;
  onReady: () => void;
  onError: (message: string) => void;
}): () => void {
  const format = detectRomFormat(options.fileName);
  if (!format) {
    options.onError('Formato não suportado. Use arquivos .gba, .sfc, .smc, .fig, .swc, .bs, .zip ou .7z.');
    return () => {};
  }

  let cancelled = false;
  ensureWebGLPreserveBuffer();
  ensureSafeWakeLock();
  destroyEmulator();

  options.mountElement.innerHTML = '<div id="emulator"></div>';
  window.EJS_player = '#emulator';
  window.EJS_core = coreForFormat(format);
  window.EJS_gameUrl = options.gameUrl;
  // Runtime e núcleos servidos localmente em /data (vendor do EmulatorJS),
  // com fallbacks de CDN apenas para o loader. Caminho relativo para funcionar
  // no dev server e no GitHub Pages (subpasta).
  window.EJS_pathtodata = 'data/';
  window.EJS_startOnLoaded = true;
  window.EJS_language = 'pt-BR';
  window.EJS_color = '#6ee7b7';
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

  const EJS_MIRRORS = [
    'data/loader.js',
    'https://cdn.emulatorjs.org/stable/data/loader.js',
    'https://cdnjs.cloudflare.com/ajax/libs/emulatorjs/3.1.0/loader.js',
    'https://cdn.jsdelivr.net/npm/emulatorjs@3.1.0/dist/loader.js',
  ];

  let mirrorIndex = 0;
  const tryLoadMirror = () => {
    if (cancelled) return;
    if (ejsRuntimeInjected) {
      // Runtime já carregado nesta página: não reinjetar scripts. Se houver
      // um núcleo vivo, reinicia o jogo e sinaliza pronto; senão o poll de
      // prontos acompanha a inicialização em andamento.
      const gm = getEmulatorGameManager();
      if (gm && typeof gm.restart === 'function') gm.restart();
      if (isEmulatorReady()) options.onReady();
      return;
    }
    const src = EJS_MIRRORS[mirrorIndex];
    const script = document.createElement('script');
    script.id = 'ejs-script';
    script.src = src;
    script.onerror = () => {
      window.clearInterval(pollId);
      if (cancelled) return;
      mirrorIndex++;
      if (mirrorIndex < EJS_MIRRORS.length) {
        // Tenta o próximo espelho automaticamente
        tryLoadMirror();
        return;
      }
      options.onError('Falha ao carregar o runtime do EmulatorJS em todos os espelhos. Verifique sua conexão.');
    };
    script.onload = () => {
      ejsRuntimeInjected = true;
      // script carregado com sucesso; o poll de isEmulatorReady já está rodando
    };
    document.body.appendChild(script);
  };

  tryLoadMirror();

  return () => {
    cancelled = true;
    window.clearInterval(pollId);
    destroyEmulator();
  };
}

export function sendGameInput(key: GameKey, pressed: boolean): void {
  if (key === 'NONE') return;
  const mapping = KEYBOARD_MAP[key];
  if (!mapping) return;

  // Rastreia o estado pressionado para entradas diferenciais / liberação.
  if (pressed) heldKeys.add(key);
  else heldKeys.delete(key);

  const gm = getEmulatorGameManager();
  if (gm && typeof gm.simulateInput === 'function') {
    gm.simulateInput(0, mapping.ejsIndex, pressed ? 1 : 0);
    return;
  }

  const event = new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
    key: mapping.key,
    code: mapping.code,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  Object.defineProperty(event, 'keyCode', { get: () => mapping.keyCode });
  Object.defineProperty(event, 'which', { get: () => mapping.keyCode });
  document.dispatchEvent(event);
}
