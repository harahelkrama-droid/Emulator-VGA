import type { GameButton } from '../types/emulator';

interface EJSGameManager {
  getState?: () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
  loadState?: (data: Uint8Array) => void | Promise<void>;
  screenshot?: () => Uint8Array | Promise<Uint8Array>;
  simulateInput?: (player: number, index: number, value: number) => void;
  toggleMainLoop?: (running: number) => void;
  restart?: () => void;
  toggleFastForward?: (active: number) => void;
  setFastForwardRatio?: (ratio: number) => void;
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

export type BootErrorKind = 'webgl' | 'cdn' | 'timeout' | 'format' | 'unknown';

export const KEYBOARD_MAP: Record<GameButton, { key: string; code: string; keyCode: number; ejsIndex: number }> = {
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

/**
 * Os núcleos do EmulatorJS rodam em WebGL. Quando o contexto não existe (navegador
 * headless, aceleração de hardware desligada, WebView antigo), o wasm aborta com
 * "RuntimeError: Aborted" e a tela fica presa em "Carregando núcleo". Detectamos antes
 * de baixar o core e damos uma mensagem clara em vez de um erro opaco.
 */
let currentHeldKeys = new Set<GameButton>();

export function webglSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const canvas = document.createElement('canvas');
  return Boolean(
    canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl'),
  );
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

let wakeLockGuardInstalled = false;

/**
 * Falha 5 do playtest headless: o núcleo do EmulatorJS chama `navigator.wakeLock.request('screen')`
 * e, onde a permissão é negada (sem gestor de usuário, navegador headless, iframe sem
 * permissão), a Promise rejeita sem `catch` e vira um `pageerror` "Wake Lock permission
 * request denied". Este guarda instala uma vez e consome apenas essas rejeições/erros de
 * Wake Lock; qualquer outra exceção continua propagando normal.
 */
export function installWakeLockGuard(): void {
  if (typeof window === 'undefined' || wakeLockGuardInstalled) return;
  wakeLockGuardInstalled = true;
  const matchesWakeLock = (value: unknown): boolean => {
    if (value instanceof Error) return /wake.?lock/i.test(value.message);
    if (typeof value === 'string') return /wake.?lock/i.test(value);
    return false;
  };
  window.addEventListener('unhandledrejection', (event) => {
    if (matchesWakeLock(event.reason)) event.preventDefault();
  });
  window.addEventListener(
    'error',
    (event) => {
      if (matchesWakeLock(event.message)) event.preventDefault();
    },
    true,
  );
}

/**
 * O `<canvas>` do jogo dentro do nosso palco. O EmulatorJS cria mais de um (barra de menu, preview
 * de slot), então o critério é a maior área visível — é o canvas do núcleo do emulador.
 */
export function getEmulatorGameManager(): EJSGameManager | null {
  return window.EJS_emulator?.gameManager ?? null;
}

export function isEmulatorReady(): boolean {
  const gm = getEmulatorGameManager();
  return Boolean(gm && typeof gm.getState === 'function' && window.EJS_emulator?.started);
}

/**
 * Turbo do núcleo (RetroArch/EmulatorJS). Usado só em cenas não interativas:
 * diálogos/briefings e esperas de transição sem tecla. Fora disso volta a 1x —
 * inclusive durante qualquer seleção de menu, para evitar avançar o cursor e
 * confirma a opção errada. `null` ou <=1 desliga.
 */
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

export function setHeldGameInputs(nextKeys: GameButton[]): void {
  const target = new Set<GameButton>();
  for (const k of nextKeys) {
    if (KEYBOARD_MAP[k]) {
      target.add(k);
    }
  }
  for (const active of currentHeldKeys) {
    if (!target.has(active)) {
      sendGameInput(active, false);
    }
  }
  for (const desired of target) {
    if (!currentHeldKeys.has(desired)) {
      sendGameInput(desired, true);
    }
  }
  currentHeldKeys = target;
}

export function destroyEmulator(): void {
  releaseAllGameInputs();
  // troca de ROM / desmontagem: o estado guardado não descreve mais nada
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
  onReady: () => void;
  onError: (message: string, kind?: BootErrorKind) => void;
}): () => void {
  const ext = options.fileName.split('.').pop()?.toLowerCase() ?? '';
  if (!['gba', 'sfc'].includes(ext)) {
    options.onError('Formato não suportado. Use arquivos .gba ou .sfc.', 'format');
    return () => {};
  }

  if (!webglSupported()) {
    options.onError(
      'Este navegador não suporta WebGL, exigido pelo núcleo do emulador. Ative a aceleração de hardware ou tente outro navegador (Chrome/Edge no celular ou no PC).',
      'webgl',
    );
    return () => {};
  }

  let cancelled = false;
  ensureWebGLPreserveBuffer();
  installWakeLockGuard();
  destroyEmulator();

  options.mountElement.innerHTML = '<div id="emulator"></div>';
  window.EJS_player = '#emulator';
  window.EJS_core = ext === 'gba' ? 'gba' : 'snes';
  window.EJS_gameUrl = options.gameUrl;
  window.EJS_pathtodata = 'https://cdn.emulatorjs.org/stable/data/';
  window.EJS_startOnLoaded = true;
  window.EJS_language = 'pt-BR';
  window.EJS_color = '#6ee7b7';
  window.EJS_defaultOptions = {
    'save-state-location': 'browser',
    'save-state-slot': 1,
  };
  window.EJS_defaultControls = {
    0: {
      0: { value: KEYBOARD_MAP.B.key, value2: 'BUTTON_2' },
      1: { value: KEYBOARD_MAP.Y.key, value2: 'BUTTON_4' },
      2: { value: 'v', value2: 'SELECT' },
      3: { value: 'enter', value2: 'START' },
      4: { value: 'up arrow', value2: 'DPAD_UP' },
      5: { value: 'down arrow', value2: 'DPAD_DOWN' },
      6: { value: 'left arrow', value2: 'DPAD_LEFT' },
      7: { value: 'right arrow', value2: 'DPAD_RIGHT' },
      8: { value: KEYBOARD_MAP.A.key, value2: 'BUTTON_1' },
      9: { value: KEYBOARD_MAP.X.key, value2: 'BUTTON_3' },
      10: { value: KEYBOARD_MAP.L.key, value2: 'LEFT_TOP_SHOULDER' },
      11: { value: KEYBOARD_MAP.R.key, value2: 'RIGHT_TOP_SHOULDER' },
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

  // `onReady` pode chegar por dois caminhos (evento do EmulatorJS e o polling do núcleo).
  // O flag garante um aviso só — antes o player recebia o mesmo "pronto" duas vezes.
  let settled = false;
  let failed = false;
  let bootWatchdog = 0;
  const failBoot = (message: string, kind: BootErrorKind = 'unknown') => {
    if (cancelled || failed || settled) return;
    failed = true;
    window.clearInterval(pollIdRef.current);
    window.clearTimeout(bootWatchdog);
    options.onError(message, kind);
  };
  const markReady = () => {
    if (cancelled || settled) return;
    window.clearTimeout(bootWatchdog);
    settled = true;
    options.onReady();
  };

  window.EJS_onGameStart = () => {
    markReady();
  };

  // Espelhos vivos: o primário serve o core; o segundo espelha o loader pelo GitHub
  // via jsDelivr. Os antigos cdnjs (emulatorjs/3.1.0) e jsDelivr npm
  // (emulatorjs@4.2.3/data/loader.js) respondiam 404 e foram removidos — falhar por
  // espelho morto atrasava o boot sem oferecer fallback real.
  const EJS_MIRRORS = [
    'https://cdn.emulatorjs.org/stable/data/loader.js',
    'https://cdn.jsdelivr.net/gh/EmulatorJS/EmulatorJS@main/data/loader.js',
  ];

  let mirrorIndex = 0;
  const pollIdRef = { current: 0 };
  /** Um contador só, religado a cada espelho: o `onerror` do espelho A não pode matar o poll do B. */
  const startPolling = () => {
    window.clearInterval(pollIdRef.current);
    pollIdRef.current = window.setInterval(() => {
      if (cancelled) {
        window.clearInterval(pollIdRef.current);
        return;
      }
      if (isEmulatorReady()) {
        window.clearInterval(pollIdRef.current);
        markReady();
      }
    }, 350);
  };

  const tryLoadMirror = () => {
    if (cancelled) return;
    const src = EJS_MIRRORS[mirrorIndex];
    const script = document.createElement('script');
    script.id = 'ejs-script';
    script.src = src;
    script.onerror = () => {
      // Só desiste quando o ÚLTIMO espelho falhou. Antes, a falha de um espelho parava o
      // polling e o núcleo que carregasse depois nunca avisava "pronto".
      script.remove();
      if (cancelled) return;
      mirrorIndex++;
      if (mirrorIndex < EJS_MIRRORS.length) {
        tryLoadMirror();
        return;
      }
      failBoot(
        'Falha ao carregar o runtime do EmulatorJS em todos os espelhos. Verifique sua conexão e tente novamente.',
        'cdn',
      );
    };
    document.body.appendChild(script);
    startPolling();
  };

  tryLoadMirror();

  // Se o núcleo abortar (WebGL indisponível, core corrompido, rede lenta demais), a tela
  // ficava presa no "Carregando núcleo" sem aviso. O watchdog converte a falha em mensagem
  // acionável; o polling do `onGameStart`/`isEmulatorReady` o cancela assim que o jogo liga.
  bootWatchdog = window.setTimeout(() => {
    failBoot(
      'O núcleo do emulador não respondeu em 45 segundos. Verifique a conexão e use "Tentar novamente".',
      'timeout',
    );
  }, 45_000);

  return () => {
    cancelled = true;
    window.clearInterval(pollIdRef.current);
    window.clearTimeout(bootWatchdog);
    destroyEmulator();
  };
}

export function sendGameInput(key: GameButton, pressed: boolean): void {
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

