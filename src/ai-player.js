import { findGameCanvas } from './lib/emulatorBridge';
import { readMetroidWram } from './lib/snesWram';

const SAMPLE_WIDTH = 48;
const SAMPLE_HEIGHT = 32;
const SAMPLE_INTERVAL_MS = 600;
const INPUT_PULSE_MS = 150;
const MENU_INPUT_INTERVAL_MS = 1500;

function luminance(rgba, offset) {
  return rgba[offset] * 0.299 + rgba[offset + 1] * 0.587 + rgba[offset + 2] * 0.114;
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
  let horizontalEdges = 0;
  for (let y = bottomStart + 1; y < height - 1; y++) {
    if (Math.abs(rowLum[y] - rowLum[y - 1]) > 34) horizontalEdges++;
  }

  let state = 'Aguardando tela';
  if (averageLuminance < 7) {
    state = 'Carregando / transição';
  } else if (motion > 0.018) {
    state = 'Gameplay / em movimento';
  } else if (horizontalEdges >= 2 && stillForMs >= 300) {
    state = 'Diálogo / caixa provável';
  } else if (stillForMs >= 900) {
    state = 'Menu / tela estática';
  }

  return { state, motion: Math.round(motion * 100) };
}

export function decideAutonomousInput(state, tick, direction, stalledTicks) {
  if (state === 'Menu / tela estática') {
    const key = Math.floor(tick / 4) % 2 === 0 ? 'START' : 'A';
    return { keys: [key], action: `Avançando menu com calma (${key})`, pulse: true };
  }

  if (state === 'Diálogo / caixa provável') {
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

export function decideMetroidMenuInput(wram) {
  if (!wram?.valid) return null;
  if (wram.gameState === 0x0c || wram.gameState <= 2) {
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
  if (wram.menuScreen === 16) {
    return {
      keys: [wram.menuCursor > 0 ? 'UP' : 'A'],
      action: wram.menuCursor > 0 ? 'Selecionando iniciar jogo' : 'Confirmando início do jogo',
    };
  }
  if (wram.menuScreen === 2 || wram.menuScreen === 3) {
    if (wram.menuCursor < 1) {
      return { keys: ['DOWN'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    if (wram.menuCursor > 1) {
      return { keys: ['UP'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    return { keys: ['A'], action: 'Confirmando dificuldade Fácil' };
  }
  if (wram.gameState <= 4 && wram.roomId === 0) {
    return { keys: ['A'], action: 'Avançando para as opções do jogo' };
  }
  return null;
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
    this.fastForwardActive = false;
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

      const wram = await readMetroidWram(1100);
      if (!this.running) return;

      this.context.imageSmoothingEnabled = false;
      this.context.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      const pixels = this.context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
      let signature = 0;
      for (let i = 0; i < pixels.length; i += 64) signature = (signature * 31 + pixels[i]) | 0;

      const now = performance.now();
      if (this.lastSignature === null || signature !== this.lastSignature) this.stillSince = now;
      const observation = classifyAutonomousFrame(
        pixels,
        SAMPLE_WIDTH,
        SAMPLE_HEIGHT,
        this.previousPixels,
        now - this.stillSince,
      );
      this.lastSignature = signature;
      this.previousPixels = new Uint8ClampedArray(pixels);
      this.tick++;

      if (observation.state === 'Gameplay / em movimento') {
        this.stalledTicks = 0;
      } else if (observation.state === 'Menu / tela estática' || observation.state === 'Diálogo / caixa provável') {
        this.stalledTicks = 0;
      } else if (observation.state === this.lastObservationState && observation.state.startsWith('Gameplay')) {
        this.stalledTicks++;
      }
      this.lastObservationState = observation.state;

      const menuDecision = decideMetroidMenuInput(wram);
      const menuActive = Boolean(menuDecision);
      const dialogActive = !menuActive && observation.state === 'Diálogo / caixa provável';
      this.setDialogFastForward(dialogActive);

      let decision;
      if (menuActive && menuDecision) {
        if (now - this.lastMenuActionAt >= MENU_INPUT_INTERVAL_MS) {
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
          ? `Menu · ${wram.menuScreen === 5 ? 'Português' : wram.menuScreen === 2 || wram.menuScreen === 3 ? 'dificuldade Fácil' : 'inicial'}`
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
