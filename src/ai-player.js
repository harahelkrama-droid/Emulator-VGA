import { findGameCanvas } from './lib/emulatorBridge';
import { readMetroidWram, resolveMetroidMenuScreen } from './lib/snesWram';
import { LocalVisionAgent } from './lib/localVisionAI';

const SAMPLE_SNES = { width: 256, height: 224 };
const SAMPLE_GBA = { width: 240, height: 160 };
const SAMPLE_INTERVAL_MS = 600;
const INPUT_PULSE_MS = 150;
const MENU_INPUT_PULSE_MS = 50;
const MENU_NAVIGATION_PULSE_MS = 1000;
const MENU_INPUT_INTERVAL_MS = 1200;
const MENU_INPUT_RETRY_MS = 1800;
const MENU_SCREEN_OPTIONS = 16;
const MENU_SCREEN_DIFFICULTY = new Set([2, 3]);
const MENU_SCREEN_CONTROLS = 4;
const MENU_SCREEN_SPECIAL = 6;
const CONTROLS_EXIT_CURSOR = 8;
const SPECIAL_EXIT_CURSOR = 8;
const SPECIAL_TOGGLE_COUNT = 8;
const MAIN_MENU_START_CURSOR = 0;
const MAIN_MENU_SPECIAL_CURSOR = 2;
const EASY_DIFFICULTY_CURSOR = 1;
const SPECIAL_VISUAL_WAIT_TICKS = 5;
// Transição pós-Fácil: se o jogo nunca saiu do menu (roomId 0) depois de tantas amostras, a
// sequência inicial travou no menu; em vez de ficar ociosos ~2 min (Falha 1 do playtest),
// aceleramos com fast-forward e retomamos a confirmação pelo menu principal / arquivo.
const AWAIT_TRANSITION_MAX_TICKS = 28;

function getSampleSize() {
  if (typeof window !== 'undefined' && window.EJS_core === 'gba') return SAMPLE_GBA;
  return SAMPLE_SNES;
}

function luminance(rgba, offset) {
  return rgba[offset] * 0.299 + rgba[offset + 1] * 0.587 + rgba[offset + 2] * 0.114;
}

export function readSpecialToggleEnabled(rgba, width, height, cursor) {
  if (!rgba || width < 1 || height < 1 || cursor < 0 || cursor >= SPECIAL_TOGGLE_COUNT) return null;

  const left = Math.floor(width * 0.625);
  const right = Math.floor(width * 0.9);
  const centerY = Math.round((height * (54 + cursor * 16)) / 224);
  const radiusY = Math.max(2, Math.round(height * (5 / 224)));
  let whitePixels = 0;

  for (let y = Math.max(0, centerY - radiusY); y <= Math.min(height - 1, centerY + radiusY); y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * width + x) * 4;
      if (rgba[offset] > 160 && rgba[offset + 1] > 160 && rgba[offset + 2] > 160) whitePixels++;
    }
  }

  return whitePixels >= 18;
}

function createMetroidMenuFlow() {
  return {
    stage: 'choose-save',
    specialVisited: new Set(),
    specialStartPending: false,
    specialPendingToggle: null,
    specialVerificationError: null,
    controlsExitPending: false,
    controlsExitSent: false,
    controlsReturnStage: null,
    /** amostras (ticks) esperando roomId > 0 desde a confirmação de Fácil */
    awaitTransitionTicks: 0,
  };
}

function getMetroidMenuScreen(wram) {
  return wram
    ? resolveMetroidMenuScreen(wram.gameState, wram.menuScreen, wram.menuSubscreen)
    : undefined;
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

/**
 * Turbo (3×) só existe para cenas não interativas: diálogos, cutscenes e esperas
 * de transição sem tecla. Toda seleção de menu (UP/DOWN/START/A em uma tela de
 * menu) roda em velocidade normal (1×): com turbo a IA atropela o cursor e
 * confirma a opção errada antes de ler a tela.
 */
export function menuSelectionBlocksFastForward(menuActive, observation, decision) {
  const keys = Array.isArray(decision?.keys) ? decision.keys : [];
  if (keys.length === 0) return false;
  if (menuActive) return true;
  return typeof observation?.state === 'string' && observation.state.startsWith('Menu');
}

export function decideMetroidMenuInput(wram, menuFlow, visual = {}) {
  if (!wram?.valid) return null;
  const menuScreen = getMetroidMenuScreen(wram);
  if (wram.gameState === 0x0c) {
    return { keys: ['START'], action: 'Menu · retomando a partida com Enter' };
  }
  if (wram.gameState === 8) return null;
  if (wram.roomId > 0) return null;
  if (menuFlow.controlsExitPending && menuScreen !== MENU_SCREEN_CONTROLS) {
    const returnStage = menuFlow.controlsReturnStage;
    menuFlow.controlsExitPending = false;
    menuFlow.controlsExitSent = false;
    menuFlow.controlsReturnStage = null;
    if (returnStage === 'await-game-transition') {
      menuFlow.stage = 'await-game-transition';
      menuFlow.awaitTransitionTicks = 0;
      return {
        keys: [],
        fastForward: true,
        action: 'Controles fechados após Fácil; acelerando a entrada do jogo sem reiniciar o menu',
      };
    }
    menuFlow.stage = returnStage ?? 'choose-special';
    return { keys: [], action: 'Controles fechados; retomando a etapa atual do menu' };
  }
  if (menuScreen === MENU_SCREEN_CONTROLS && wram.roomId === 0) {
    if (!menuFlow.controlsExitPending) {
      menuFlow.controlsReturnStage = menuFlow.stage;
    }
    menuFlow.controlsExitPending = true;
    if (menuFlow.controlsExitSent) {
      return { keys: ['A'], action: 'Controles · confirmando Sair e aguardando retorno' };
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
  if (menuScreen === 5) {
    if (!['choose-save', 'choose-language', 'language-confirmed'].includes(menuFlow.stage)) {
      return { keys: [], action: 'Menu · idioma detectado fora da etapa inicial; aguardando sem reiniciar a sequência' };
    }
    if (wram.menuCursor < 6) {
      return { keys: ['DOWN'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    if (wram.menuCursor > 6) {
      return { keys: ['UP'], action: `Selecionando Português (${wram.menuCursor}/6)` };
    }
    if (menuFlow.stage === 'language-confirmed') {
      return { keys: ['A'], action: 'Menu · Português selecionado; aguardando retorno ao menu principal' };
    }
    menuFlow.stage = 'language-confirmed';
    return { keys: ['A'], action: 'Menu · Português selecionado; confirmando idioma' };
  }
  if (menuScreen === 1 && wram.roomId === 0) {
    if (menuFlow.stage === 'await-game-transition') {
      menuFlow.awaitTransitionTicks += 1;
      // Seleção de arquivo durante a transição pós-Fácil: NÃO confirmar outro arquivo — isso
      // reinicia a partida nova e apaga o conjunto de opções Especial já ativado (o portão do
      // playtest exige 8/8). A tela avança sozinha; aqui só aceleramos com fast-forward.
      return {
        keys: [],
        fastForward: true,
        action: 'Menu · seleção de arquivo na transição; acelerando e aguardando roomId sem reiniciar',
      };
    }
    if (!['choose-save', 'choose-language', 'await-game-transition'].includes(menuFlow.stage)) {
      menuFlow.stage = 'choose-language';
      menuFlow.specialVisited.clear();
      menuFlow.specialStartPending = false;
      menuFlow.specialPendingToggle = null;
      menuFlow.specialVerificationError = null;
    }
    menuFlow.stage = 'choose-language';
    if (wram.menuCursor > 0) {
      return { keys: ['UP'], action: `Menu · selecionando arquivo (${wram.menuCursor} → 0)` };
    }
    return { keys: ['START'], action: 'Menu · Enter 2/2, confirmando o arquivo' };
  }
  if (wram.gameState <= 2 && wram.roomId === 0) {
    return { keys: ['START'], action: 'Menu · Enter 1/2, abrindo a seleção de arquivo' };
  }
  if (menuScreen === MENU_SCREEN_SPECIAL) {
    if (menuFlow.stage === 'enter-special') {
      menuFlow.stage = 'configure-special';
      menuFlow.specialVisited.clear();
      menuFlow.specialStartPending = true;
      menuFlow.specialPendingToggle = null;
      menuFlow.specialVerificationError = null;
      return { keys: [], action: 'Especial aberto; conferindo cada opção antes de ativá-la' };
    }
    if (menuFlow.stage !== 'configure-special' && menuFlow.stage !== 'exit-special') {
      menuFlow.stage = 'configure-special';
      menuFlow.specialVisited.clear();
      menuFlow.specialStartPending = true;
      menuFlow.specialPendingToggle = null;
      menuFlow.specialVerificationError = null;
    }
    if (menuFlow.specialVerificationError) {
      return { keys: [], action: menuFlow.specialVerificationError };
    }
    if (menuFlow.stage === 'exit-special') {
      if (wram.menuCursor === SPECIAL_EXIT_CURSOR) {
        return { keys: ['A'], action: 'Especial · confirmando Sair e aguardando retorno ao menu' };
      }
      return { keys: [], action: 'Aguardando o menu Especial fechar' };
    }
    if (menuFlow.specialStartPending) {
      if (!Number.isInteger(wram.menuCursor) || wram.menuCursor < 0 || wram.menuCursor > SPECIAL_EXIT_CURSOR) {
        return { keys: [], action: `Especial · cursor inválido (${wram.menuCursor}); aguardando leitura segura` };
      }
      if (wram.menuCursor !== 0) {
        return { keys: ['UP'], action: 'Especial · voltando à primeira opção para conferir a lista completa' };
      }
      menuFlow.specialStartPending = false;
      return { keys: [], action: 'Especial · primeira opção selecionada; iniciando a conferência' };
    }
    if (!Number.isInteger(wram.menuCursor) || wram.menuCursor < 0 || wram.menuCursor > SPECIAL_EXIT_CURSOR) {
      return { keys: [], action: `Especial · cursor inválido (${wram.menuCursor}); aguardando leitura segura` };
    }
    if (wram.menuCursor === SPECIAL_EXIT_CURSOR) {
      const nextMissing = Array.from({ length: SPECIAL_TOGGLE_COUNT }, (_, cursor) => cursor).find(
        (cursor) => !menuFlow.specialVisited.has(cursor),
      );
      if (nextMissing !== undefined) {
        const cycleLength = SPECIAL_EXIT_CURSOR + 1;
        const downDistance = (nextMissing - wram.menuCursor + cycleLength) % cycleLength;
        const upDistance = (wram.menuCursor - nextMissing + cycleLength) % cycleLength;
        return {
          keys: [downDistance <= upDistance ? 'DOWN' : 'UP'],
          action: `Especial · falta conferir a opção ${nextMissing + 1}; retornando antes de Sair`,
        };
      }
      menuFlow.stage = 'exit-special';
      return { keys: ['A'], action: 'Especial · opções ativadas; selecionando Sair' };
    }
    const enabled = visual.specialEnabled;
    if (typeof enabled !== 'boolean') {
      return { keys: [], action: `Especial · lendo indicador ON/OFF da opção ${wram.menuCursor + 1}` };
    }
    if (menuFlow.specialPendingToggle) {
      const pending = menuFlow.specialPendingToggle;
      if (pending.cursor !== wram.menuCursor) {
        return { keys: [], action: `Especial · aguardando confirmar a opção ${pending.cursor + 1}` };
      }
      if (enabled === true) {
        menuFlow.specialVisited.add(wram.menuCursor);
        menuFlow.specialPendingToggle = null;
        return {
          keys: ['DOWN'],
          action: `Especial · opção ${wram.menuCursor + 1} confirmada ON · ${menuFlow.specialVisited.size}/${SPECIAL_TOGGLE_COUNT}`,
        };
      }
      pending.waitTicks++;
      if (pending.waitTicks >= SPECIAL_VISUAL_WAIT_TICKS) {
        menuFlow.specialVerificationError =
          `A opção ${wram.menuCursor + 1} não mostrou ON; parei sem avançar para evitar alterar a opção errada.`;
        return { keys: [], action: menuFlow.specialVerificationError };
      }
      return { keys: [], action: `Especial · aguardando confirmação visual da opção ${wram.menuCursor + 1}` };
    }
    if (menuFlow.specialVisited.has(wram.menuCursor)) {
      return { keys: ['DOWN'], action: 'Especial · avançando para a próxima opção' };
    }
    if (enabled === true) {
      menuFlow.specialVisited.add(wram.menuCursor);
      return {
        keys: ['DOWN'],
        action: `Especial · opção ${wram.menuCursor + 1} já está ON · ${menuFlow.specialVisited.size}/${SPECIAL_TOGGLE_COUNT}`,
      };
    }
    menuFlow.specialPendingToggle = { cursor: wram.menuCursor, waitTicks: 0 };
    return { keys: ['A'], action: `Especial · ativando opção ${wram.menuCursor + 1} e verificando ON` };
  }
  if (menuFlow.stage === 'await-game-transition') {
    menuFlow.awaitTransitionTicks += 1;
    // Menu principal que reapareceu depois do teto: um START em Iniciar (cursor 0) destrava a
    // abertura sem trocar de etapa — mantemos `await-game-transition` para não apagar as
    // opções Especial já conferidas nem cair no fluxo de novo arquivo. Demais telas: só
    // acelera a abertura com fast-forward.
    if (
      menuFlow.awaitTransitionTicks >= AWAIT_TRANSITION_MAX_TICKS &&
      menuScreen === MENU_SCREEN_OPTIONS &&
      wram.menuCursor === MAIN_MENU_START_CURSOR
    ) {
      return {
        keys: ['START'],
        fastForward: true,
        action: 'Transição demorou sem roomId; retomando Iniciar pelo menu principal (etapa mantida)',
      };
    }
    return {
      keys: [],
      fastForward: true,
      action: 'Fácil confirmado; acelerando a abertura do jogo e aguardando roomId',
    };
  }
  if (menuScreen === MENU_SCREEN_OPTIONS) {
    if (menuFlow.stage === 'language-confirmed') menuFlow.stage = 'choose-special';
    if (menuFlow.stage === 'choose-save') {
      return { keys: [], action: 'Menu principal · aguardando a seleção de arquivo' };
    }
    if (menuFlow.stage === 'exit-special') {
      menuFlow.stage = 'choose-start';
      return { keys: [], action: 'Especial · menu fechado; seguindo para Iniciar' };
    }
    if (menuFlow.stage === 'configure-special' || menuFlow.stage === 'enter-special') {
      if (menuFlow.stage === 'enter-special') {
        return { keys: ['A'], action: 'Menu principal · aguardando a abertura de Especial' };
      }
      return { keys: [], action: 'Aguardando o menu Especial fechar' };
    }
    if (menuFlow.stage === 'choose-special') {
      if (wram.menuCursor !== MAIN_MENU_SPECIAL_CURSOR) {
        return {
          keys: [wram.menuCursor < MAIN_MENU_SPECIAL_CURSOR ? 'DOWN' : 'UP'],
          action: 'Menu principal · localizando Especial',
        };
      }
      menuFlow.stage = 'enter-special';
      return { keys: ['A'], action: 'Menu principal · abrindo Especial' };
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
    if (menuFlow.stage === 'choose-difficulty') {
      return { keys: ['START'], action: 'Menu principal · confirmando Iniciar e aguardando modo de jogo' };
    }

    return { keys: [], action: `Menu principal · aguardando transição segura (${menuFlow.stage})` };
  }
  if (MENU_SCREEN_DIFFICULTY.has(menuScreen)) {
    if (menuFlow.stage !== 'choose-difficulty') {
      return {
        keys: [],
        action: 'Modo de jogo apareceu antes de concluir Especial/Iniciar; aguardando sem reiniciar o arquivo',
      };
    }
    if (wram.menuCursor < EASY_DIFFICULTY_CURSOR) {
      menuFlow.stage = 'choose-difficulty';
      return { keys: ['DOWN'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    if (wram.menuCursor > EASY_DIFFICULTY_CURSOR) {
      menuFlow.stage = 'choose-difficulty';
      return { keys: ['UP'], action: `Selecionando dificuldade Fácil (${wram.menuCursor}/1)` };
    }
    menuFlow.stage = 'await-game-transition';
    menuFlow.awaitTransitionTicks = 0;
    return { keys: ['A'], action: 'Menu · Fácil selecionado; confirmando e aguardando o jogo' };
  }
  if (wram.gameState <= 4 && wram.roomId === 0) {
    return { keys: [], action: `Aguardando identificação da tela de menu (${menuScreen})` };
  }
  return null;
}

export function describeMetroidMenuObservation(wram, visualState = '') {
  if (!wram?.valid) return null;
  if (wram.roomId > 0 && wram.gameState !== 0x0c) return null;

  const menuScreen = getMetroidMenuScreen(wram);
  let screenLabel = `tela ${menuScreen}`;
  if (wram.gameState <= 2) screenLabel = 'título / carregamento';
  else if (wram.gameState === 0x0c) screenLabel = 'pausa';
  else if (menuScreen === 1) screenLabel = 'seleção de arquivo';
  else if (menuScreen === 5) screenLabel = 'idioma';
  else if (menuScreen === MENU_SCREEN_OPTIONS) screenLabel = 'menu principal';
  else if (menuScreen === MENU_SCREEN_CONTROLS) screenLabel = 'controles';
  else if (MENU_SCREEN_DIFFICULTY.has(menuScreen)) screenLabel = 'dificuldade';
  else if (menuScreen === MENU_SCREEN_SPECIAL) screenLabel = 'opções especiais';

  const cursor = menuScreen > 0 ? ` · cursor ${wram.menuCursor}` : '';
  const visual = visualState ? ` · imagem ${visualState}` : '';
  return `Menu · ${screenLabel}${cursor}${visual}`;
}

export function shouldSendMetroidMenuInput(wram, menuFlow, keys, sentInputs, now) {
  if (!wram?.valid || keys.length === 0) return false;
  const signature = `${menuFlow.stage}:${getMetroidMenuScreen(wram)}:${wram.menuCursor}:${keys.join('+')}`;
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

  reset() {
    this.localVisionAgent.reset();
    this.tick = 0;
    this.direction = 'RIGHT';
    this.stalledTicks = 0;
    this.previousPixels = null;
    this.lastSignature = null;
    this.stillSince = 0;
    this.lastObservationState = 'Aguardando tela';
    this.lastMenuActionAt = 0;
    this.sentMenuInputs.clear();
    this.menuFlow = createMetroidMenuFlow();
    window.clearTimeout(this.releaseTimer);
    this.setInputs([]);
    this.setDialogFastForward(false);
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

    let nextSampleInterval = SAMPLE_INTERVAL_MS;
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

      const wram = await readMetroidWram(0);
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
      } else if (wram?.valid && wram.gameState === 8 && wram.roomId > 0 && getMetroidMenuScreen(wram) === 0) {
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
        specialEnabled:
          wram?.valid && getMetroidMenuScreen(wram) === MENU_SCREEN_SPECIAL
            ? readSpecialToggleEnabled(pixels, sampleSize.width, sampleSize.height, wram.menuCursor)
            : null,
        motion: observation.motion,
      });
      const menuActive = Boolean(menuDecision);
      if (menuActive) nextSampleInterval = MENU_INPUT_INTERVAL_MS;
      const structuredMetroidState =
        Boolean(wram?.valid && wram.roomId > 0 && wram.gameState !== 8);
      const dialogActive =
        !menuActive && !structuredMetroidState && observation.state.startsWith('Diálogo');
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
        nextSampleInterval = localAction.time;
        return {
          keys: localAction.keys ?? (localAction.key && localAction.key !== 'NONE' ? [localAction.key] : []),
          action: localAction.reason || localAction.sceneLabel || 'Analisando tela e posição',
          pulse: localAction.phase === 'menu',
          pulseMs: MENU_INPUT_PULSE_MS,
          snapshot: localAction.snapshot,
          fastForward: localAction.phase === 'cutscene',
          learnedKnowledge: localAction.learnedKnowledge,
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
          const isNavigationInput = menuDecision.keys.some((key) => key === 'UP' || key === 'DOWN');
          decision = {
            ...menuDecision,
            pulse: true,
            pulseMs: isNavigationInput ? MENU_NAVIGATION_PULSE_MS : MENU_INPUT_PULSE_MS,
            action: isNavigationInput
              ? `${menuDecision.action} · mantendo ${menuDecision.keys.join('+')} por 1 s`
              : menuDecision.action,
          };
          this.lastMenuActionAt = now;
        } else {
          decision = { keys: [], action: `Aguardando o menu responder · ${menuDecision.action}` };
        }
      } else if (wram?.valid && wram.roomId > 0 && wram.gameState !== 0x0c) {
        decision = runLocalVision();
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
      // Seleções de menu (cursor/confirmação) ficam em 1×; o turbo só sobe quando
      // não há tecla de navegação sendo enviada.
      const turboWanted = dialogActive || decision.fastForward === true;
      const turboAllowed =
        turboWanted && !menuSelectionBlocksFastForward(menuActive, observation, decision);
      this.setDialogFastForward(turboAllowed);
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
        learnedKnowledge: decision.learnedKnowledge,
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

    if (this.running) this.timer = window.setTimeout(() => void this.sample(), nextSampleInterval);
  }
}
