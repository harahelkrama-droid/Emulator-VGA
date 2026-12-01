import type { GameKey } from '../types/emulator';

interface EJSGameManager {
  getState?: () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
  loadState?: (data: Uint8Array) => void | Promise<void>;
  simulateInput?: (player: number, index: number, value: number) => void;
  toggleMainLoop?: (running: number) => void;
  restart?: () => void;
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

let currentHeldKeys = new Set<Exclude<GameKey, 'NONE'>>();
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

export function releaseAllGameInputs(): void {
  for (const key of currentHeldKeys) {
    sendGameInput(key, false);
  }
  currentHeldKeys.clear();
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

/**
 * Pausa o loop principal do núcleo local (mantém o runtime EmulatorJS montado
 * e o estado do jogo, só interrompe a renderização). Usado para embargar o
 * emulador local enquanto a IA Colab roda, liberando CPU sem perder o jogo.
 */
export function pauseEmulatorLoop(): boolean {
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.toggleMainLoop === 'function') {
    try {
      gm.toggleMainLoop(0);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Retoma o loop principal do núcleo local após um pauseEmulatorLoop(). */
export function resumeEmulatorLoop(): boolean {
  const gm = getEmulatorGameManager();
  if (gm && typeof gm.toggleMainLoop === 'function') {
    try {
      gm.toggleMainLoop(1);
      return true;
    } catch {
      return false;
    }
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
  const ext = options.fileName.split('.').pop()?.toLowerCase() ?? '';
  if (!['gba', 'sfc', 'smc'].includes(ext)) {
    options.onError('Formato não suportado. Use arquivos .gba, .sfc ou .smc.');
    return () => {};
  }

  let cancelled = false;
  ensureWebGLPreserveBuffer();
  destroyEmulator();

  options.mountElement.innerHTML = '<div id="emulator"></div>';
  window.EJS_player = '#emulator';
  window.EJS_core = ext === 'gba' ? 'gba' : 'snes';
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
