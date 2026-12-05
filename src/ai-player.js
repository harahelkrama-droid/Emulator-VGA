import { findGameCanvas } from './lib/emulatorBridge';
import { readMetroidWram } from './lib/snesWram';

const SAMPLE_WIDTH = 48;
const SAMPLE_HEIGHT = 32;
const SAMPLE_INTERVAL_MS = 600;
const INPUT_PULSE_MS = 150;
const MENU_INPUT_INTERVAL_MS = SAMPLE_INTERVAL_MS;
const MENU_INPUT_RETRY_MS = 1800;
const MENU_SCREEN_OPTIONS = 16;
const MENU_SCREEN_DIFFICULTY = new Set([2, 3]);
const MENU_SCREEN_CONTROLS = 4;
const MAIN_MENU_SPECIAL_CURSOR = 3;
const MAIN_MENU_START_CURSOR = 1;
const EASY_DIFFICULTY_CURSOR = 1;

function luminance(rgba, offset) {
  return rgba[offset] * 0.299 + rgba[offset + 1] * 0.587 + rgba[offset + 2] * 0.114;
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
    if (strongEdges / Math.max(1, width - 2) >= 0.58) boundaries.push(y);
  }

  for (let topIndex = 0; topIndex < boundaries.length; topIndex++) {
    for (let bottomIndex = topIndex + 1; bottomIndex < boundaries.length; bottomIndex++) {
      const top = boundaries[topIndex];
      const bottom = boundaries[bottomIndex];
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

export function decideMetroidMenuInput(wram, menuFlow) {
  if (!wram?.valid) return null;
  if (wram.menuScreen === MENU_SCREEN_CONTROLS && wram.roomId === 0) {
    if (menuFlow.stage === 'enter-special' || menuFlow.stage === 'special-options') {
      menuFlow.stage = 'choose-special';
    }
    return { keys: [], action: 'Tela de Controles detectada; aguardando retorno ao menu principal' };
  }
  if (wram.gameState <= 2 && wram.roomId === 0) {
    return { keys: ['START'], action: 'Pressionando Start para abrir o menu principal' };
  }
  if (menuFlow.stage === 'enter-special') {
    if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
      return { keys: [], action: 'Aguardando a tela Especial abrir' };
    }
    if (wram.roomId === 0) {
      menuFlow.stage = 'special-options';
      menuFlow.specialCursors.clear();
      menuFlow.lastSpecialAction = null;
      return { keys: [], action: 'Menu Especial aberto; preparando as opções' };
    }
  }
  if (menuFlow.stage === 'special-options') {
    if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
      menuFlow.stage = 'choose-start';
    } else if (wram.roomId === 0) {
      if (menuFlow.specialWaitingForMove) {
        if (wram.menuCursor === menuFlow.specialPreviousCursor) {
          return { keys: [], action: 'Aguardando o menu Especial responder' };
        }
        menuFlow.specialWaitingForMove = false;
        if (menuFlow.specialCursors.has(wram.menuCursor)) {
          menuFlow.stage = 'exit-special';
          return { keys: ['B'], action: 'Saindo do menu Especial' };
        }
      }
      if (!menuFlow.specialCursors.has(wram.menuCursor)) {
        menuFlow.specialCursors.add(wram.menuCursor);
        menuFlow.specialPreviousCursor = wram.menuCursor;
        menuFlow.specialPendingToggle = true;
        return { keys: ['A'], action: `Ativando opção Especial ${wram.menuCursor + 1}` };
      }
      if (menuFlow.specialPendingToggle) {
        menuFlow.specialPendingToggle = false;
        menuFlow.specialPreviousCursor = wram.menuCursor;
        menuFlow.specialWaitingForMove = true;
        return { keys: ['DOWN'], action: 'Verificando a próxima opção Especial' };
      }
      return { keys: [], action: 'Aguardando o menu Especial responder' };
    }
  }
  if (menuFlow.stage === 'exit-special') {
    if (wram.menuScreen !== MENU_SCREEN_OPTIONS) {
      return { keys: [], action: 'Aguardando o menu Especial fechar' };
    }
    menuFlow.stage = 'choose-start';
  }
  if (wram.gameState === 0x0c) {
    return { keys: ['START'], action: 'Abrindo o menu do jogo' };
  }
  if (wram.menuScreen === 1) {
    return {
      keys: [wram.menuCursor > 0 ? 'UP' : 'A'],
      action: wram.menuCursor > 0 ? 'Selecionando o arquivo de jogo' : 'Confirmando o arquivo de jogo',
    };
  }
  if (wram.menuScreen === 5) {
    if (wram.menuCursor < 6) {
      return { keys: ['DOWN'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    if (wram.menuCursor > 6) {
      return { keys: ['UP'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    return { keys: ['A'], action: 'Confirmando idioma Português' };
  }
  if (wram.menuScreen === MENU_SCREEN_OPTIONS) {
    if (menuFlow.stage === 'choose-special') {
      if (wram.menuCursor !== MAIN_MENU_SPECIAL_CURSOR) {
        return {
          keys: [wram.menuCursor < MAIN_MENU_SPECIAL_CURSOR ? 'DOWN' : 'UP'],
          action: 'Localizando Especial no menu principal',
        };
      }
      menuFlow.stage = 'enter-special';
      menuFlow.lastSpecialAction = null;
      return { keys: ['A'], action: 'Abrindo o menu Especial' };
    }

    if (menuFlow.stage === 'enter-special') {
      return { keys: [], action: 'Aguardando a tela Especial abrir' };
    }

    if (wram.menuCursor !== MAIN_MENU_START_CURSOR) {
      return {
        keys: [wram.menuCursor < MAIN_MENU_START_CURSOR ? 'DOWN' : 'UP'],
        action: 'Localizando Iniciar no menu principal',
      };
    }
    menuFlow.stage = 'choose-difficulty';
    return { keys: ['START'], action: 'Pressionando Start para iniciar e selecionar a dificuldade' };
  }
  if (MENU_SCREEN_DIFFICULTY.has(wram.menuScreen)) {
    menuFlow.stage = 'choose-difficulty';
    if (wram.menuCursor < EASY_DIFFICULTY_CURSOR) {
      return { keys: ['DOWN'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    if (wram.menuCursor > EASY_DIFFICULTY_CURSOR) {
      return { keys: ['UP'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    menuFlow.stage = 'confirm-difficulty';
    return { keys: ['A'], action: 'Confirmando dificuldade Fácil' };
  }
  if (wram.gameState <= 4 && wram.roomId === 0) {
    return { keys: [], action: `Aguardando identificação da tela de menu (${wram.menuScreen})` };
  }
  return null;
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
    this.canvas.width = SAMPLE_WIDTH;
    this.canvas.height = SAMPLE_HEIGHT;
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
    this.menuFlow = {
      stage: 'choose-special',
      specialCursors: new Set(),
      specialPreviousCursor: null,
      specialPendingToggle: false,
      specialWaitingForMove: false,
    };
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

      this.context.imageSmoothingEnabled = false;
      this.context.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      const pixels = this.context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
      let signature = 0;
      for (let i = 0; i < pixels.length; i += 64) signature = (signature * 31 + pixels[i]) | 0;

      const now = performance.now();
      if (this.lastSignature === null || signature !== this.lastSignature) this.stillSince = now;
      let observation = classifyAutonomousFrame(
        pixels,
        SAMPLE_WIDTH,
        SAMPLE_HEIGHT,
        this.previousPixels,
        now - this.stillSince,
      );
      if (wram?.valid && wram.roomId > 0 && wram.gameState !== 8 && wram.gameState !== 0x0b) {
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

      const menuDecision = decideMetroidMenuInput(wram, this.menuFlow);
      const menuActive = Boolean(menuDecision);
      const dialogActive = !menuActive && observation.state.startsWith('Diálogo');
      this.setDialogFastForward(dialogActive);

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
      } else if (dialogActive) {
        decision = decideAutonomousInput(observation.state, this.tick, this.direction, this.stalledTicks);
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
        this.releaseTimer = window.setTimeout(() => this.setInputs([]), INPUT_PULSE_MS);
      }

      this.onStatus({
        ...observation,
        state: menuActive
          ? `Menu · ${wram.menuScreen === 16 ? 'inicial' : wram.menuScreen === 5 ? 'Português' : wram.menuScreen === 2 || wram.menuScreen === 3 ? 'dificuldade Fácil' : `tela ${wram.menuScreen}`}`
          : observation.state,
        action: decision.action,
        keys: decision.keys,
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
