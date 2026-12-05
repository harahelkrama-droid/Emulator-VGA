import { findGameCanvas } from './lib/emulatorBridge';
import { readMetroidWram } from './lib/snesWram';
import { LocalVisionAgent } from './lib/localVisionAI';

const SAMPLE_SNES = { width: 256, height: 224 };
const SAMPLE_GBA = { width: 240, height: 160 };
const SAMPLE_INTERVAL_MS = 600;
const INPUT_PULSE_MS = 150;
const MENU_INPUT_INTERVAL_MS = SAMPLE_INTERVAL_MS;
const MENU_INPUT_RETRY_MS = 1800;
const MENU_SCREEN_OPTIONS = 16;
const MENU_SCREEN_DIFFICULTY = new Set([2, 3]);
const MENU_SCREEN_CONTROLS = 4;
const CONTROLS_EXIT_CURSOR = 8;
const MAIN_MENU_SPECIAL_CURSOR = 2;
const MAIN_MENU_START_CURSOR = 0;
const EASY_DIFFICULTY_CURSOR = 1;
const MAIN_MENU_STABLE_MOTION_MAX = 5;
const MAIN_MENU_STABLE_SAMPLES = 2;
const SPECIAL_GREEN_DELTA = 2;
const SPECIAL_VISUAL_WAIT_TICKS = 5;

function getSampleSize() {
  if (typeof window !== 'undefined' && window.EJS_core === 'gba') return SAMPLE_GBA;
  return SAMPLE_SNES;
}

function luminance(rgba, offset) {
  return rgba[offset] * 0.299 + rgba[offset + 1] * 0.587 + rgba[offset + 2] * 0.114;
}

export function countGreenIndicators(rgba) {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const red = rgba[i];
    const green = rgba[i + 1];
    const blue = rgba[i + 2];
    if (green >= 70 && green - red >= 20 && green >= red * 1.25 && green >= blue * 1.12) count++;
  }
  return count;
}

function createMetroidMenuFlow() {
  return {
    stage: 'choose-special',
    specialCursors: new Set(),
    specialPreviousCursor: null,
    specialWaitingForMove: false,
    specialPendingToggle: null,
    specialOnCount: 0,
    specialVerificationError: null,
    specialComplete: false,
    controlsExitPending: false,
    controlsExitSent: false,
    lastMainMenuCursor: null,
    mainMenuStableSamples: 0,
  };
}

function hasDialogueBox(rgba, width, height, bottomStart) {
  const boundaries = [];
  for (let y = bottomStart + 1; y < height - 1; y++) {
    let strongEdges = 0;
    for (let x = 1; x < width - 1; x++) {
      const current = luminance(rgba, (y * width + x) * 4);
      const above = luminance(rgba, ((y - 1) * width + x) * 4);
      if (Math.abs(current - above) > 48) strongEdges++;
    }
    const edgeRatio = strongEdges / Math.max(1, width - 2);
    if (edgeRatio >= 0.58) boundaries.push({ y, edgeRatio });
  }
  const candidateRows = boundaries
    .sort((a, b) => b.edgeRatio - a.edgeRatio)
    .slice(0, 12)
    .map(({ y }) => y)
    .sort((a, b) => a - b);

  for (let topIndex = 0; topIndex < candidateRows.length; topIndex++) {
    for (let bottomIndex = topIndex + 1; bottomIndex < candidateRows.length; bottomIndex++) {
      const top = candidateRows[topIndex];
      const bottom = candidateRows[bottomIndex];
      if (bottom - top < Math.max(5, Math.floor(height * 0.18))) continue;

      let interiorPixels = 0;
      let brightPixels = 0;
      let textEdges = 0;
      for (let y = top + 2; y < bottom - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const value = luminance(rgba, (y * width + x) * 4);
          const right = luminance(rgba, (y * width + x + 1) * 4);
          interiorPixels++;
          if (value > 150 && value < 250) brightPixels++;
          if (Math.abs(value - right) > 45) textEdges++;
        }
      }

      const brightRatio = brightPixels / Math.max(1, interiorPixels);
      const edgeRatio = textEdges / Math.max(1, interiorPixels);
      if (brightRatio >= 0.01 && brightRatio <= 0.38 && edgeRatio >= 0.012) return true;
    }
  }
  return false;
}

export function classifyAutonomousFrame(rgba, width, height, previousRgba, stillForMs = 0) {
  if (!rgba || width < 1 || height < 1) {
    return { state: 'Aguardando tela', motion: 0 };
  }

  const pixelCount = width * height;
  const sampleStep = Math.max(1, Math.floor(pixelCount / 384));
  let changed = 0;
  let sampled = 0;
  if (previousRgba?.length === rgba.length) {
    for (let pixel = 0; pixel < pixelCount; pixel += sampleStep) {
      const offset = pixel * 4;
      const delta =
        Math.abs(rgba[offset] - previousRgba[offset]) +
        Math.abs(rgba[offset + 1] - previousRgba[offset + 1]) +
        Math.abs(rgba[offset + 2] - previousRgba[offset + 2]);
      if (delta > 54) changed++;
      sampled++;
    }
  }

  const motion = sampled > 0 ? changed / sampled : 0;
  const rowLum = new Array(height).fill(0);
  for (let y = 0; y < height; y++) {
    let total = 0;
    for (let x = 0; x < width; x++) total += luminance(rgba, (y * width + x) * 4);
    rowLum[y] = total / width;
  }

  const averageLuminance = rowLum.reduce((sum, value) => sum + value, 0) / height;
  const bottomStart = Math.floor(height * 0.58);
  const dialogueVisible = hasDialogueBox(rgba, width, height, bottomStart);

  let state = 'Aguardando tela';
  if (averageLuminance < 7) {
    state = 'Carregando / transição';
  } else if (dialogueVisible) {
    state = 'Diálogo / caixa detectada';
  } else if (motion > 0.018) {
    state = 'Gameplay / em movimento';
  } else if (stillForMs >= 900) {
    state = 'Menu / tela estática';
  }

  return { state, motion: Math.round(motion * 100), dialogueVisible };
}

export function decideAutonomousInput(state, tick, direction, stalledTicks) {
  if (state === 'Menu / tela estática') {
    const key = Math.floor(tick / 4) % 2 === 0 ? 'START' : 'A';
    return { keys: [key], action: `Avançando menu com calma (${key})`, pulse: true };
  }

  if (state === 'Diálogo / caixa detectada' || state === 'Diálogo / cutscene') {
    return { keys: [], action: 'Diálogo: acelerando o emulador a 3× sem pressionar botões', fastForward: true };
  }

  if (state === 'Gameplay / em movimento' || state === 'Gameplay / sem movimento') {
    if (stalledTicks >= 4) {
      const nextDirection = direction === 'RIGHT' ? 'LEFT' : 'RIGHT';
      return {
        keys: [nextDirection, 'B', 'X', 'A'],
        direction: nextDirection,
        action: `Sem progresso: invertendo para ${nextDirection} e saltando`,
        pulse: true,
      };
    }
    if (tick % 5 === 0) {
      return { keys: [direction, 'B', 'X', 'A'], action: `Explorando e saltando para ${direction}`, pulse: true };
    }
    return { keys: [direction, 'B', 'X'], action: `Explorando e atacando para ${direction}` };
  }

  return { keys: [], action: 'Aguardando uma tela legível' };
}

export function decideMetroidMenuInput(wram, menuFlow, visual = {}) {
  if (!wram?.valid) return null;
  if (wram.gameState === 0x0c) {
    return { keys: ['START'], action: 'Menu · retomando a partida com Enter' };
  }
  if (wram.roomId > 0) return null;
  let mainMenuSettled = true;
  if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
    if (menuFlow.lastMainMenuCursor !== wram.menuCursor) {
      menuFlow.lastMainMenuCursor = wram.menuCursor;
      menuFlow.mainMenuStableSamples = 0;
    }
    if (Number.isFinite(visual.motion)) {
      if (visual.motion <= MAIN_MENU_STABLE_MOTION_MAX) {
        menuFlow.mainMenuStableSamples++;
      } else {
        menuFlow.mainMenuStableSamples = 0;
      }
      mainMenuSettled = menuFlow.mainMenuStableSamples >= MAIN_MENU_STABLE_SAMPLES;
    }
  } else {
    menuFlow.lastMainMenuCursor = null;
    menuFlow.mainMenuStableSamples = 0;
  }
  if (menuFlow.controlsExitPending && wram.menuScreen !== MENU_SCREEN_CONTROLS) {
    menuFlow.controlsExitPending = false;
    menuFlow.controlsExitSent = false;
    if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
      menuFlow.stage = menuFlow.specialComplete ? 'await-manual-start' : 'choose-special';
      return {
        keys: [],
        action: menuFlow.specialComplete
          ? 'Controles fechados; parei no menu para não repetir a seleção de dificuldade'
          : 'Controles fechados; retomando a configuração Especial antes de iniciar',
      };
    }
  }
  if (wram.menuScreen === MENU_SCREEN_CONTROLS && wram.roomId === 0) {
    menuFlow.controlsExitPending = true;
    if (menuFlow.stage === 'enter-special' || menuFlow.stage === 'special-options') {
      menuFlow.stage = 'choose-special';
    }
    if (menuFlow.controlsExitSent) {
      return { keys: [], action: 'Controles · aguardando a tela Sair responder' };
    }
    if (wram.menuCursor < CONTROLS_EXIT_CURSOR) {
      return {
        keys: ['DOWN'],
        action: `Tela de Controles · indo para Sair (${wram.menuCursor}/${CONTROLS_EXIT_CURSOR})`,
      };
    }
    if (wram.menuCursor > CONTROLS_EXIT_CURSOR) {
      return {
        keys: ['UP'],
        action: `Tela de Controles · indo para Sair (${wram.menuCursor}/${CONTROLS_EXIT_CURSOR})`,
      };
    }
    menuFlow.controlsExitSent = true;
    return { keys: ['A'], action: 'Tela de Controles · selecionando Sair para voltar ao menu' };
  }
  if (wram.menuScreen === 5) {
    if (wram.menuCursor < 6) {
      return { keys: ['DOWN'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    if (wram.menuCursor > 6) {
      return { keys: ['UP'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    if (menuFlow.stage === 'language-confirmed') {
      return { keys: [], action: 'Menu · aguardando confirmar Português' };
    }
    menuFlow.stage = 'language-confirmed';
    return { keys: ['A'], action: 'Menu · Português selecionado; confirmando idioma' };
  }
  if (wram.menuScreen === 1 && wram.roomId === 0) {
    if (wram.menuCursor > 0) {
      return { keys: ['UP'], action: `Menu · selecionando arquivo (${wram.menuCursor} → 0)` };
    }
    return { keys: ['START'], action: 'Menu · Enter 2/2, confirmando o arquivo' };
  }
  if (wram.gameState <= 2 && wram.roomId === 0) {
    return { keys: ['START'], action: 'Menu · Enter 1/2, abrindo a seleção de arquivo' };
  }
  if (menuFlow.stage === 'enter-special') {
    if (wram.menuScreen !== 6) {
      return { keys: [], action: 'Aguardando a tela Especial abrir' };
    }
    menuFlow.stage = 'special-options';
    menuFlow.specialCursors.clear();
    menuFlow.specialPreviousCursor = null;
    menuFlow.specialWaitingForMove = false;
    menuFlow.specialPendingToggle = null;
    menuFlow.specialOnCount = 0;
    return { keys: [], action: 'Menu Especial aberto; verificando cada opção pela cor verde' };
  }
  if (menuFlow.stage === 'special-options') {
    if (menuFlow.specialVerificationError) {
      return { keys: [], action: menuFlow.specialVerificationError };
    }
    if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
      if (menuFlow.specialPendingToggle) {
        menuFlow.specialPendingToggle = null;
        menuFlow.stage = 'choose-start';
        return { keys: [], action: 'Menu Especial · opção Sair confirmada; indo para Iniciar' };
      }
      return { keys: [], action: 'Aguardando o menu Especial abrir' };
    }
    if (wram.menuScreen !== 6) {
      return { keys: [], action: `Aguardando o menu Especial · tela ${wram.menuScreen}` };
    }
    if (menuFlow.specialPendingToggle) {
      const pending = menuFlow.specialPendingToggle;
      if (!Number.isFinite(visual.greenCount)) {
        menuFlow.specialVerificationError =
          `Não foi possível verificar visualmente o ON verde da opção ${pending.cursor + 1}; aguardando revisão.`;
        return { keys: [], action: menuFlow.specialVerificationError };
      }
      const greenDelta = visual.greenCount - pending.beforeGreen;
      if (greenDelta >= SPECIAL_GREEN_DELTA) {
        menuFlow.specialCursors.add(pending.cursor);
        menuFlow.specialOnCount = menuFlow.specialCursors.size;
        menuFlow.specialPendingToggle = null;
        menuFlow.specialPreviousCursor = pending.cursor;
        menuFlow.specialWaitingForMove = true;
        return {
          keys: ['DOWN'],
          action: `Especial · opção ${pending.cursor + 1} confirmada ON (verde) · ${menuFlow.specialOnCount} verificadas`,
        };
      }
      if (greenDelta <= -SPECIAL_GREEN_DELTA && !pending.restore) {
        pending.restore = true;
        pending.beforeGreen = visual.greenCount;
        pending.waitTicks = 0;
        return {
          keys: ['A'],
          action: `Especial · opção ${pending.cursor + 1} já estava ON; religando e conferindo o verde`,
        };
      }
      pending.waitTicks++;
      if (pending.waitTicks >= SPECIAL_VISUAL_WAIT_TICKS) {
        menuFlow.specialVerificationError =
          `A tela não confirmou a cor verde da opção ${pending.cursor + 1}; parei sem avançar para não desligar outra função.`;
        return { keys: [], action: menuFlow.specialVerificationError };
      }
      return { keys: [], action: `Especial · aguardando confirmação visual da opção ${pending.cursor + 1}` };
    }
    if (menuFlow.specialWaitingForMove) {
      if (wram.menuCursor === menuFlow.specialPreviousCursor) {
        return { keys: [], action: 'Especial · aguardando o cursor avançar' };
      }
      menuFlow.specialWaitingForMove = false;
      if (menuFlow.specialCursors.has(wram.menuCursor)) {
        menuFlow.stage = 'exit-special';
        menuFlow.specialComplete = true;
        return { keys: ['B'], action: 'Especial · todas as opções verificadas; saindo do menu' };
      }
    }
    if (menuFlow.specialCursors.has(wram.menuCursor)) {
      menuFlow.specialPreviousCursor = wram.menuCursor;
      menuFlow.specialWaitingForMove = true;
      return { keys: ['DOWN'], action: 'Especial · avançando para verificar a próxima opção' };
    }
    if (!Number.isFinite(visual.greenCount)) {
      menuFlow.specialVerificationError =
        `Não foi possível ler a tela Especial na opção ${wram.menuCursor + 1}; aguardando revisão.`;
      return { keys: [], action: menuFlow.specialVerificationError };
    }
    menuFlow.specialPendingToggle = {
      cursor: wram.menuCursor,
      beforeGreen: visual.greenCount,
      restore: false,
      waitTicks: 0,
    };
    return { keys: ['A'], action: `Especial · alternando opção ${wram.menuCursor + 1} para ON e verificando verde` };
  }
  if (menuFlow.stage === 'exit-special') {
    if (wram.menuScreen !== MENU_SCREEN_OPTIONS) {
      return { keys: [], action: 'Aguardando o menu Especial fechar' };
    }
    menuFlow.stage = 'choose-start';
  }
  if (menuFlow.stage === 'await-manual-start') {
    return { keys: [], action: 'Menu · aguardando confirmação manual para evitar repetir a dificuldade' };
  }
  if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
    if (menuFlow.stage === 'language-confirmed') menuFlow.stage = 'choose-special';
    if (!mainMenuSettled) {
      return { keys: [], action: 'Menu principal · aguardando a animação/cursor estabilizar' };
    }
    if (menuFlow.stage === 'choose-special') {
      if (wram.menuCursor !== MAIN_MENU_SPECIAL_CURSOR) {
        return {
          keys: [wram.menuCursor < MAIN_MENU_SPECIAL_CURSOR ? 'DOWN' : 'UP'],
          action: 'Localizando Especial no menu principal',
        };
      }
      menuFlow.stage = 'enter-special';
      return { keys: ['A'], action: 'Abrindo o menu Especial' };
    }

    if (menuFlow.stage === 'enter-special') {
      return { keys: [], action: 'Aguardando a tela Especial abrir' };
    }

    if (menuFlow.stage === 'choose-start') {
      if (wram.menuCursor !== MAIN_MENU_START_CURSOR) {
        return {
          keys: [wram.menuCursor < MAIN_MENU_START_CURSOR ? 'DOWN' : 'UP'],
          action: 'Localizando Iniciar no menu principal',
        };
      }
      menuFlow.stage = 'choose-difficulty';
      return { keys: ['START'], action: 'Pressionando Start para iniciar e selecionar a dificuldade' };
    }

    if (menuFlow.stage === 'await-difficulty-result') {
      menuFlow.stage = 'await-manual-start';
      return { keys: [], action: 'A dificuldade não iniciou o jogo; parei para evitar repetir o ciclo' };
    }

    return { keys: [], action: `Menu principal · aguardando transição segura (${menuFlow.stage})` };
  }
  if (MENU_SCREEN_DIFFICULTY.has(wram.menuScreen)) {
    if (menuFlow.stage !== 'choose-difficulty') {
      return {
        keys: [],
        action: `Dificuldade inesperada durante ${menuFlow.stage}; aguardando retorno ao menu principal`,
      };
    }
    if (wram.menuCursor < EASY_DIFFICULTY_CURSOR) {
      return { keys: ['DOWN'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    if (wram.menuCursor > EASY_DIFFICULTY_CURSOR) {
      return { keys: ['UP'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    menuFlow.stage = 'await-difficulty-result';
    return { keys: ['A'], action: 'Menu · Fácil selecionado; confirmando início do jogo' };
  }
  if (wram.gameState <= 4 && wram.roomId === 0) {
    return { keys: [], action: `Aguardando identificação da tela de menu (${wram.menuScreen})` };
  }
  return null;
}

/**
 * @param {{ specialOnCount?: number } | null} [menuFlow]
 */
export function describeMetroidMenuObservation(wram, visualState = '', menuFlow = null) {
  if (!wram?.valid) return null;
  if (wram.roomId > 0 && wram.gameState !== 0x0c) return null;

  let screenLabel = `tela ${wram.menuScreen}`;
  if (wram.gameState <= 2) screenLabel = 'título / carregamento';
  else if (wram.gameState === 0x0c) screenLabel = 'pausa';
  else if (wram.menuScreen === 1) screenLabel = 'seleção de arquivo';
  else if (wram.menuScreen === 5) screenLabel = 'idioma';
  else if (wram.menuScreen === MENU_SCREEN_OPTIONS) screenLabel = 'menu principal';
  else if (wram.menuScreen === MENU_SCREEN_CONTROLS) screenLabel = 'controles';
  else if (MENU_SCREEN_DIFFICULTY.has(wram.menuScreen)) screenLabel = 'dificuldade';
  else if (wram.menuScreen === 6) screenLabel = 'opções especiais';

  const cursor = wram.menuScreen > 0 ? ` · cursor ${wram.menuCursor}` : '';
  const visual = visualState ? ` · imagem ${visualState}` : '';
  const verified = wram.menuScreen === 6 && menuFlow
    ? ` · especiais ON ${menuFlow.specialOnCount}`
    : '';
  return `Menu · ${screenLabel}${cursor}${verified}${visual}`;
}

export function shouldSendMetroidMenuInput(wram, menuFlow, keys, sentInputs, now) {
  if (!wram?.valid || keys.length === 0) return false;
  const signature = `${menuFlow.stage}:${wram.menuScreen}:${wram.menuCursor}:${keys.join('+')}`;
  const lastSentAt = sentInputs.get(signature);
  if (lastSentAt !== undefined && now - lastSentAt < MENU_INPUT_RETRY_MS) return false;
  sentInputs.set(signature, now);
  return true;
}

export class AutonomousGamePlayer {
  constructor({ onStatus, setInputs, onFastForward }) {
    this.onStatus = onStatus;
    this.setInputs = setInputs;
    this.onFastForward = onFastForward;
    this.canvas = document.createElement('canvas');
    const sampleSize = getSampleSize();
    this.canvas.width = sampleSize.width;
    this.canvas.height = sampleSize.height;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    this.timer = 0;
    this.releaseTimer = 0;
    this.running = false;
    this.tick = 0;
    this.direction = 'RIGHT';
    this.stalledTicks = 0;
    this.previousPixels = null;
    this.lastSignature = null;
    this.stillSince = 0;
    this.lastObservationState = 'Aguardando tela';
    this.lastMenuActionAt = 0;
    this.sentMenuInputs = new Map();
    this.fastForwardActive = false;
    this.menuFlow = createMetroidMenuFlow();
    this.localVisionAgent = new LocalVisionAgent();
  }

  setDialogFastForward(enabled) {
    if (enabled === this.fastForwardActive) return;
    this.fastForwardActive = enabled;
    this.onFastForward(enabled ? 3 : null);
  }

  start() {
    if (this.running) return;
    if (!this.context) {
      this.onStatus({
        state: 'Captura indisponível: contexto 2D do navegador não está disponível',
        motion: 0,
        action: 'Nenhuma tecla pressionada',
        keys: [],
      });
      return;
    }
    this.localVisionAgent = new LocalVisionAgent();
    this.tick = 0;
    this.stalledTicks = 0;
    this.previousPixels = null;
    this.lastSignature = null;
    this.stillSince = 0;
    this.direction = 'RIGHT';
    this.menuFlow = createMetroidMenuFlow();
    this.sentMenuInputs.clear();
    this.lastMenuActionAt = 0;
    this.running = true;
    this.sample();
  }

  stop() {
    this.running = false;
    window.clearTimeout(this.timer);
    window.clearTimeout(this.releaseTimer);
    this.setInputs([]);
    this.setDialogFastForward(false);
  }

  async sample() {
    if (!this.running) return;

    try {
      const source = findGameCanvas();
      if (!source || !this.context) {
        this.onStatus({
          state: 'Aguardando canvas do jogo',
          motion: 0,
          action: 'Nenhuma tecla pressionada',
          keys: [],
        });
        this.timer = window.setTimeout(() => this.sample(), SAMPLE_INTERVAL_MS);
        return;
      }

      const wram = await readMetroidWram(500);
      if (!this.running) return;

      const sampleSize = getSampleSize();
      if (this.canvas.width !== sampleSize.width || this.canvas.height !== sampleSize.height) {
        this.canvas.width = sampleSize.width;
        this.canvas.height = sampleSize.height;
      }
      this.context.imageSmoothingEnabled = false;
      this.context.drawImage(source, 0, 0, sampleSize.width, sampleSize.height);
      const pixels = this.context.getImageData(0, 0, sampleSize.width, sampleSize.height).data;
      let signature = 0;
      for (let i = 0; i < pixels.length; i += 64) signature = (signature * 31 + pixels[i]) | 0;

      const now = performance.now();
      if (this.lastSignature === null || signature !== this.lastSignature) this.stillSince = now;
      let observation = classifyAutonomousFrame(
        pixels,
        sampleSize.width,
        sampleSize.height,
        this.previousPixels,
        now - this.stillSince,
      );
      if (wram?.valid && wram.gameState === 0x0b && wram.roomId > 0) {
        observation = { ...observation, state: 'Transição / atravessando porta' };
      } else if (wram?.valid && wram.roomId > 0 && wram.gameState !== 8) {
        observation = { ...observation, state: 'Diálogo / cutscene', dialogueVisible: true };
      } else if (wram?.valid && wram.gameState === 8 && wram.roomId > 0 && wram.menuScreen === 0) {
        observation = { ...observation, state: 'Gameplay / em movimento', dialogueVisible: false };
      }
      this.lastSignature = signature;
      this.previousPixels = new Uint8ClampedArray(pixels);
      this.tick++;

      if (observation.state === 'Gameplay / em movimento') {
        this.stalledTicks = 0;
      } else if (observation.state === 'Menu / tela estática' || observation.state.startsWith('Diálogo')) {
        this.stalledTicks = 0;
      } else if (observation.state === this.lastObservationState && observation.state.startsWith('Gameplay')) {
        this.stalledTicks++;
      }
      this.lastObservationState = observation.state;

      const menuDecision = decideMetroidMenuInput(wram, this.menuFlow, {
        greenCount: countGreenIndicators(pixels),
        motion: observation.motion,
      });
      const menuActive = Boolean(menuDecision);
      const structuredMetroidState =
        Boolean(wram?.valid && wram.roomId > 0 && wram.gameState !== 8);
      const dialogActive =
        !menuActive && !structuredMetroidState && observation.state.startsWith('Diálogo');
      this.setDialogFastForward(dialogActive);
      const runLocalVision = () => {
        const localAction = this.localVisionAgent.decide(
          {
            base64Jpeg: '',
            width: sampleSize.width,
            height: sampleSize.height,
            rgba: new Uint8ClampedArray(pixels),
            signature: `canvas:${(signature >>> 0).toString(16)}`,
            source: 'canvas.drawImage',
            fresh: true,
          },
          'action',
          'Super / Super Fácil',
          wram,
        );
        return {
          keys: localAction.keys ?? (localAction.key && localAction.key !== 'NONE' ? [localAction.key] : []),
          action: localAction.reason || localAction.sceneLabel || 'Analisando tela e posição',
          pulse: true,
          pulseMs: Math.max(90, Math.min(160, localAction.time)),
          snapshot: localAction.snapshot,
        };
      };

      let decision;
      if (menuActive && menuDecision) {
        if (menuDecision.keys.length === 0) {
          decision = menuDecision;
        } else if (
          now - this.lastMenuActionAt >= MENU_INPUT_INTERVAL_MS &&
          shouldSendMetroidMenuInput(wram, this.menuFlow, menuDecision.keys, this.sentMenuInputs, now)
        ) {
          decision = { ...menuDecision, pulse: true };
          this.lastMenuActionAt = now;
        } else {
          decision = { keys: [], action: `Aguardando o menu responder · ${menuDecision.action}` };
        }
      } else if (wram?.valid && wram.roomId > 0 && wram.gameState !== 0x0c) {
        decision = runLocalVision();
      } else if (dialogActive) {
        decision = decideAutonomousInput(observation.state, this.tick, this.direction, this.stalledTicks);
      } else if (
        observation.state === 'Menu / tela estática' &&
        typeof window !== 'undefined' &&
        window.EJS_core === 'snes' &&
        !wram?.valid
      ) {
        decision = { keys: [], action: 'Menu visual detectado; aguardando leitura confiável da tela antes de pressionar teclas' };
      } else if (now - this.lastMenuActionAt < MENU_INPUT_INTERVAL_MS && observation.state === 'Menu / tela estática') {
        decision = { keys: [], action: 'Aguardando o menu responder' };
      } else {
        decision = decideAutonomousInput(observation.state, this.tick, this.direction, this.stalledTicks);
        if (observation.state === 'Menu / tela estática' && decision.keys.length > 0) {
          this.lastMenuActionAt = now;
        }
      }

      if (decision.direction) this.direction = decision.direction;
      this.setInputs(decision.keys);
      window.clearTimeout(this.releaseTimer);
      if (decision.pulse) {
        this.releaseTimer = window.setTimeout(
          () => this.setInputs([]),
          decision.pulseMs ?? INPUT_PULSE_MS,
        );
      }

      this.onStatus({
        ...observation,
        state: menuActive
          ? describeMetroidMenuObservation(
              wram,
              `${sampleSize.width}×${sampleSize.height}, movimento ${observation.motion}%`,
              this.menuFlow,
            ) ?? observation.state
          : structuredMetroidState
            ? wram?.gameState === 0x0b
              ? `Transição · ${decision.snapshot?.reason ?? decision.action}`
              : decision.snapshot?.behaviorLabel
                ? `${decision.snapshot.mode} · ${decision.snapshot.behaviorLabel}`
                : observation.state
          : decision.snapshot?.behaviorLabel
            ? `${decision.snapshot.mode} · ${decision.snapshot.behaviorLabel}`
            : observation.state,
        action: decision.action,
        keys: decision.keys,
        snapshot: decision.snapshot,
      });
    } catch (error) {
      this.stop();
      this.onStatus({
        state: `Erro na captura: ${error instanceof Error ? error.message : String(error)}`,
        motion: 0,
        action: 'IA pausada para segurança',
        keys: [],
      });
    }

    if (this.running) this.timer = window.setTimeout(() => void this.sample(), SAMPLE_INTERVAL_MS);
  }
}
