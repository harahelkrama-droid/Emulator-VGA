// Controlador da IA + Auto-Menu em 1× travado em PT-BR.
//
// Loop de controle a ~30 Hz (34ms ao vivo / 24ms no Turbo 4×), pulso rápido do
// X, arcos de pulo/corrida, polling adaptativo da WRAM e correção determinística
// do idioma PT-BR e Modo 2/3 (Fácil/Normal, nunca Hard).

import type { GameKey } from '../types/emulator';
import {
  getEmulatorGameManager,
  getEmulatorCanvas,
  getCoreVideoSize,
  getEmulatorFrameNum,
  syncGameInputs,
  releaseAllGameInputs,
  setFastForward,
  addFrameTask,
  ensureEmulatorRunning,
} from './emulatorBridge';
import { readWram, diffWramSnapshots, resetWramCache, type WramSnapshot, type WramEvent } from './wramReader';
import { analyzeScene, type SceneAnalysis } from './sceneAnalyzer';
import { VisionSensor, type VisionData } from './visionSensor';
import { NeuralAgent, AI_ACTIONS, saveBrain, loadBrain, type NavDir } from './neuralAgent';
import {
  observe,
  decideMenuStep,
  emptyProgress,
  nextPhase,
  inferMenuPhase,
  targetIndexFor,
  LANGUAGE_PT_INDEX,
  LANGUAGE_ROWS,
  type ScreenKind,
  type ScreenObservation,
  type MenuIntent,
  type MenuKey,
  type MenuPhase,
  type MenuProgress,
} from './menuNavigator';

export type AiMode = 'train' | 'play';
export type AiDifficulty = 'easy' | 'normal';

export interface AiControllerStatus {
  running: boolean;
  mode: AiMode;
  turbo: boolean;
  autoMenu: boolean;
  difficulty: AiDifficulty;
  gameState: number;
  roomId: number;
  health: number;
  maxHealth: number;
  missiles: number;
  bossHp: number;
  fps: number;
  action: string;
  summary: string;
  epsilon: number;
  aggression: number;
  /** Progresso horizontal/vertical desde o último tick (px). */
  momentum: number;
  /** Ticks seguidos sem sair do lugar. */
  stuckTicks: number;
  /** Entradas no replay buffer da rede. */
  memory: number;
  /** Pares (tile,dir) conhecidos na Q-table. */
  learnedTiles: number;
  /** Salas diferentes já visitadas (bônus de novidade). */
  roomsSeen: number;
  trainSteps: number;
  bestReward: number;
  /** Está usando só visão (sem WRAM, ex.: GBA). */
  visionOnly: boolean;
  /** Tela reconhecida pelo auto-menu. */
  screen: ScreenKind | 'inativo';
  /** Fase atual do auto-menu (dificuldade → idioma → iniciar). */
  menuPhase: MenuPhase | 'inativo';
  /** Item destacado estimado na lista de menu (-1 = desconhecido). */
  menuSelected: number;
  /** Itens detectados na lista (0 = desconhecido). */
  menuItems: number;
  /** Idioma reconhecido na tela atual (null = fora da lista de idiomas). */
  menuLanguage: string | null;
  /** Modo de jogo reconhecido na tela atual (null = fora do OPTION MODE). */
  menuMode: string | null;
  /** Alvo que a IA está tentando confirmar agora. */
  menuTarget: string | null;
}

/** Folga entre teclas do auto-menu (ms). Menus do SNES ignoram auto-repeat. */
const MENU_STEP_GAP_MS = 220;
/** Espera após confirmar um item, para a tela de fato mudar antes do START. */
const MENU_CONFIRM_WAIT_MS = 650;


// Script determinístico do menu X-Fusion (PT-BR, Modo 2/3 — nunca Hard).
// ATENÇÃO: cada linha/coluna é um passo separado, com espera própria, para que
// o auto-repeat do controle não pule opções (era o que fazia o jogo iniciar em
// inglês/Hard). A dificuldade desce até o alvo escolhido: 2º Fácil ou 3º Normal.

export class AiController {
  private running = false;
  private turbo = false;
  private autoMenu = true;
  private mode: AiMode = 'train';

  private vision = new VisionSensor();
  private agent = new NeuralAgent();

  private lastWram: WramSnapshot | null = null;
  private lastEvents: WramEvent[] = [];
  private lastVision: VisionData | null = null;
  private lastScene: SceneAnalysis | null = null;

  // Arcos de pulo/corrida.
  private jumpArcTicks = 0;
  private runArcTicks = 0;
  private shootPulseTick = 0;
  private stuckTicks = 0;
  private lastMovedPos: { x: number; y: number } | null = null;
  private lastBossHp = 0;
  private noDamageTicks = 0;
  private momentum = 0;
  private releaseFrameTask: (() => void) | null = null;
  private lastGameState = 0;
  private episodeMaxRoom = 0;
  private exploreBonus = 0;
  private ticksSinceSave = 0;
  private visionDir = 1;
  private prevHadPath = false;
  private prevPathPotential = 0;
  private baselineState: Uint8Array | null = null;
  private capturingBaseline = false;
  private restoringBaseline = false;
  private lastDeathReset = 0;
  private entryAvoid: { tx: number; ty: number; radius: number } | null = null;
  private entryAvoidUntil = 0;
  private pendingTransition: {
    features: Float32Array;
    action: number;
    reward: number;
    snap: WramSnapshot;
    dir: string;
  } | null = null;

  // Menu state machine (navegação por reconhecimento de tela).
  private menuActive = false;
  private menuPressed: GameKey | null = null;
  private menuIntent: MenuIntent = 'auto';
  /** Progresso do plano de menu (agenda da fase atual). */
  private menuProgress: MenuProgress = emptyProgress();
  /**
   * gameState em que o plano atual foi montado. Cada valor de estado abre um
   * conjunto diferente de telas (gs 2 = título, gs 3 = slots/idioma/opções),
   * então mudar de estado reinicia a agenda — sem isso a IA gastava a fase de
   * idioma no título e chegava desalinhada nos menus de verdade.
   */
  private menuPlanState = -1;
  /** Cronômetro do plano de boot (sobrevive a gs 2 → gs 3). */
  private menuPlanStart = 0;
  /** Última assinatura de tela vista (para saber se o menu mudou de página). */
  private menuSignature = 0;
  /** Atrasos: quando desistir da fase atual e ir para a varredura. */
  private menuPhaseStart = 0;
  private menuIntroToggle = false;
  private lastScreen: ScreenObservation | null = null;
  /** Alvo do idioma (ordem da lista de Metroid/X-Fusion: PT-BR = 6). */
  private languageTarget = LANGUAGE_PT_INDEX;
  /** Dificuldade escolhida: 2º Fácil (1) ou 3º Normal (2), nunca Hard. */
  private difficulty: AiDifficulty = 'normal';
  private difficultyTarget = 2;
  private pulseCurrent: GameKey | null = null;
  private pulseStartFrame = 0;
  private pulseStartTime = 0;
  private pulseCooldownTime = 0;
  private pulseCooldownFrame = 0;

  // Stats.
  private fpsWindowFrames = 0;
  private fpsWindowStart = performance.now();
  private fps = 0;
  private currentAction = '';
  private summary = 'Inativo';
  private lastStatus: AiControllerStatus = {
    running: false,
    mode: 'train',
    turbo: false,
    autoMenu: true,
    difficulty: 'normal',
    gameState: 0,
    roomId: 0,
    health: 0,
    maxHealth: 0,
    missiles: 0,
    bossHp: 0,
    fps: 0,
    action: '',
    summary: 'Inativo',
    epsilon: 0.12,
    aggression: 0.6,
    momentum: 0,
    stuckTicks: 0,
    memory: 0,
    learnedTiles: 0,
    roomsSeen: 0,
    trainSteps: 0,
    bestReward: 0,
    visionOnly: false,
    screen: 'inativo',
    menuPhase: 'inativo',
    menuSelected: -1,
    menuItems: 0,
    menuLanguage: null,
    menuMode: null,
    menuTarget: null,
  };

  onStatus: (s: AiControllerStatus) => void = () => {};
  onNotify: (m: string) => void = () => {};

  getAgent(): NeuralAgent {
    return this.agent;
  }

  setMode(mode: AiMode): void {
    this.mode = mode;
    if (mode === 'train') this.agent.state.epsilon = 0.12;
    else this.agent.state.epsilon = 0.02;
  }

  setTurbo(on: boolean): void {
    this.turbo = on;
  }

  setAutoMenu(on: boolean): void {
    this.autoMenu = on;
    if (!on) this.menuActive = false;
  }

  setDifficulty(difficulty: AiDifficulty): void {
    this.difficulty = difficulty;
    this.difficultyTarget = difficulty === 'easy' ? 1 : 2;
    this.menuProgress = emptyProgress(0x03);
    this.menuPlanState = -1;
    this.menuPlanStart = 0;
    this.menuPhaseStart = 0;
    this.menuSignature = 0;
    this.menuActive = false;
  }

  setEpsilon(v: number): void {
    this.agent.state.epsilon = v;
  }

  setAggression(v: number): void {
    this.agent.state.aggression = v;
  }

  async loadBrain(): Promise<boolean> {
    return loadBrain(this.agent);
  }

  async saveBrain(): Promise<void> {
    await saveBrain(this.agent);
  }

  exportJSON(): string {
    return this.agent.exportJSON();
  }

  importJSON(json: string): boolean {
    return this.agent.importJSON(json);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.agent.resetEpisode();
    this.vision.reset();
    resetWramCache();
    this.menuActive = false;
    this.stuckTicks = 0;
    this.lastMovedPos = null;
    this.prevHadPath = false;
    this.prevPathPotential = 0;
    this.lastDeathReset = 0;
    this.entryAvoid = null;
    this.entryAvoidUntil = 0;
    // Mantém uma cadência de requestAnimationFrame ativa enquanto a IA joga:
    // o core desenha no canvas e o compositor só apresenta no próximo frame
    // do navegador. Com o loop da IA dormindo em setTimeout, alguns navegadores
    // seguram a apresentação e a tela "engasga".
    if (!this.releaseFrameTask) {
      this.releaseFrameTask = addFrameTask(() => {
        // Nada a fazer por frame além de manter o rAF vivo: o próprio core
        // desenha; o rAF só garante que o compositor apresente o quadro.
      });
    }
    ensureEmulatorRunning();
    this.onNotify('IA iniciada.');
    void this.loop();
  }

  stop(): void {
    this.running = false;
    if (this.releaseFrameTask) {
      this.releaseFrameTask();
      this.releaseFrameTask = null;
    }
    setFastForward(false);
    releaseAllGameInputs();
    // Persiste o que foi aprendido antes de parar (rede + Q-table no IndexedDB).
    void saveBrain(this.agent);
    this.onNotify('IA pausada. Aprendizado salvo neste navegador.');
  }

  reset(): void {
    this.stop();
    releaseAllGameInputs();
    this.vision.reset();
    resetWramCache();
    this.lastWram = null;
    this.lastEvents = [];
    this.jumpArcTicks = 0;
    this.runArcTicks = 0;
    this.menuActive = false;
    this.agent.resetEpisode();
    this.baselineState = null;
    this.prevHadPath = false;
    this.prevPathPotential = 0;
    this.lastDeathReset = 0;
    this.entryAvoid = null;
    this.entryAvoidUntil = 0;
    this.onNotify('IA reiniciada (Save State local preservado).');
  }

  /** Reset via Save State local (slot 1/2) do IndexedDB RetroPlaySaves. */
  async resetFromSaveState(slot: 1 | 2, bytes: Uint8Array): Promise<void> {
    this.stop();
    releaseAllGameInputs();
    const gm = getEmulatorGameManager();
    if (gm && typeof gm.loadState === 'function') {
      try {
        await gm.loadState(bytes);
      } catch {
        // Ignore
      }
    }
    this.vision.reset();
    resetWramCache();
    this.lastWram = null;
    this.agent.resetEpisode();
    this.baselineState = null;
    this.prevHadPath = false;
    this.prevPathPotential = 0;
    this.entryAvoid = null;
    this.entryAvoidUntil = 0;
    this.onNotify(`Save state ${slot} carregado.`);
    if (this.running === false) this.start();
  }

  private async captureBaseline(): Promise<void> {
    try {
      const gm = getEmulatorGameManager();
      if (!gm || typeof gm.getState !== 'function') return;
      const raw = await Promise.resolve(gm.getState());
      if (!raw) return;
      this.baselineState = raw instanceof Uint8Array ? raw.slice() : new Uint8Array(raw).slice();
    } catch {
    } finally {
      this.capturingBaseline = false;
    }
  }

  private async restoreBaseline(): Promise<void> {
    const gm = getEmulatorGameManager();
    if (!gm || typeof gm.loadState !== 'function' || !this.baselineState) return;
    this.restoringBaseline = true;
    try {
      await gm.loadState(this.baselineState);
      this.vision.reset();
      resetWramCache();
      this.lastWram = null;
      this.lastMovedPos = null;
      this.stuckTicks = 0;
      this.jumpArcTicks = 0;
      this.runArcTicks = 0;
      this.episodeMaxRoom = 0;
      this.exploreBonus = 0;
      this.lastBossHp = 0;
      this.noDamageTicks = 0;
      this.prevHadPath = false;
      this.prevPathPotential = 0;
      this.entryAvoid = null;
      this.entryAvoidUntil = 0;
      ensureEmulatorRunning();
    } catch {
    } finally {
      this.restoringBaseline = false;
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      const t0 = performance.now();
      try {
        await this.tick();
      } catch {
        // Ignore tick errors para o loop não cair.
      }
      const delay = this.turbo ? 24 : 34;
      const elapsed = performance.now() - t0;
      if (elapsed < delay) await new Promise((r) => setTimeout(r, delay - elapsed));
    }
  }

  private async tick(): Promise<void> {
    const gm = getEmulatorGameManager();
    if (!gm) return;

    // O core nunca deve ficar com o loop parado enquanto a IA joga.
    ensureEmulatorRunning();

    // Polling adaptativo da WRAM.
    const snap = await readWram(gm);
    const inMenu = snap && (snap.gameState < 0x08 || snap.gameState === 0x0f);
    const againstBoss = snap?.bossTarget && snap.bossTarget.hp >= 180;
    const pollMs = inMenu ? 300 : againstBoss ? 120 : 180;

    // Visão (sempre que possível), recortada na proporção real do núcleo.
    // A posição da Samus vem da WRAM (mundo − câmera) para ancorar piso/paredes
    // no personagem real, mesmo quando ele está parado (sem movimento na tela).
    const playerScreen = snap
      ? { x: snap.samusX - snap.cameraX, y: snap.samusY - snap.cameraY }
      : null;
    const vision = this.vision.capture(getEmulatorCanvas(), getCoreVideoSize(), playerScreen);
    const scene = analyzeScene(
      snap,
      performance.now() < this.entryAvoidUntil && this.entryAvoid ? this.entryAvoid : undefined,
    );
    this.lastVision = vision;
    this.lastScene = scene;

    if (snap) {
      // Bônus de novidade: entrar numa sala nova é o sinal mais forte de
      // progresso em Super Metroid.
      if (snap.roomId !== this.episodeMaxRoom) {
        this.episodeMaxRoom = snap.roomId;
        this.exploreBonus += this.agent.noteRoomVisit(snap.roomId);
      }
    }

    if (this.autoMenu && snap && this.isMenuState(snap.gameState)) {
      // Menu / título / cutscene: script determinístico.
      this.runMenu(snap, vision, scene);
    } else {
      this.menuActive = false;
      this.releaseMenuPress();
      setFastForward(this.turbo);
      if (snap && !this.isMenuState(snap.gameState) && this.menuProgress.presses > 0) this.finishMenu();
      await this.runGameplay(snap, vision, scene, gm, pollMs);
    }

    // FPS em janela.
    this.fpsWindowFrames++;
    const now = performance.now();
    if (now - this.fpsWindowStart >= 1000) {
      this.fps = (this.fpsWindowFrames * 1000) / (now - this.fpsWindowStart);
      this.fpsWindowFrames = 0;
      this.fpsWindowStart = now;
    }

    this.summary = scene.summaryLabel;
    // Autosave periódico do cérebro (a cada ~2 min de treino).
    this.ticksSinceSave++;
    if (this.mode === 'train' && this.ticksSinceSave >= 3600) {
      this.ticksSinceSave = 0;
      void saveBrain(this.agent);
    }
    this.lastStatus = this.buildStatus(snap);
    this.onStatus(this.lastStatus);

    // Depuração de campo (painel + console): o que a visão está vendo agora.
    if (typeof window !== 'undefined') {
      (window as unknown as { __aiDebug?: unknown }).__aiDebug = {
        gameState: snap?.gameState ?? -1,
        rows: vision.menuRows.length,
        highlights: vision.menuHighlights,
        selected: vision.menuSelectedIndex,
        items: vision.menuItemCount,
        textRows: vision.textRowCount,
        barTop: vision.menuBarTop,
        layout: vision.menuLayout,
        delta: +vision.frameDelta.toFixed(4),
        likely: vision.menuLikely,
        screen: this.lastScreen?.kind ?? '-',
        progress: { ...this.menuProgress },
        target: this.menuTargetLabel(),
        language: this.menuLanguageLabel(),
        mode: this.menuModeLabel(),
        // Posição da Samus na tela (mundo − câmera) para validar a projeção.
        camera: snap ? { x: snap.cameraX, y: snap.cameraY } : null,
        player: playerScreen,
        groundRow: vision.groundRow,
        playerRow: vision.playerRow,
      };
    }
  }

  /**
   * Estados de WRAM em que a IA não deve "jogar" (título, cutscene, menu de
   * arquivo). 0x00-0x02 = boot/título; >= 0x1e = telas especiais/cutscenes.
   */
  private isMenuState(gameState: number): boolean {
    // Estados do Super Metroid/X-Fusion que NÃO são jogatina:
    //  0x00-0x03 boot/título/menu de arquivo; 0x1a-0x24 intros, transições de
    //  sala, "name entry" e telas de mapa. Jogo normal = 0x05-0x19.
    // (Antes a faixa >= 0x1e era tratada como jogo, então a IA apertava botões
    // durante a cutscene e o personagem nunca se movia.)
    return gameState <= 0x04 || (gameState >= 0x1a && gameState <= 0x27);
  }

  // --- Auto-menu por reconhecimento de tela ---

  /**
   * Planeja a sequência de telas do boot e navega por feedback.
   *
   * O auto-menu NÃO usa mais um roteiro fixo de teclas (que só funcionava numa
   * ROM/ordem de itens). A cada tick:
   *   1. classifica a tela (título, lista de menu, cutscene) pela WRAM + layout;
   *   2. estima o item destacado pela faixa de seleção;
   *   3. escolhe o alvo conforme a fase (dificuldade → idioma → iniciar);
   *   4. confirma que a tecla mudou a tela; se nada mudou, insiste/troca de lado.
   *
   * Fases possíveis em Metroid/X-Fusion e em outros hacks; se uma fase não
   * existir, a máquina avança sozinha quando percebe a mudança de tela.
   */
  private runMenu(snap: WramSnapshot, vision: VisionData, _scene: SceneAnalysis): void {
    ensureEmulatorRunning();
    const now = performance.now();
    const obs = observe(vision, snap.gameState);
    this.lastScreen = obs;

    // --- Título / boot ---
    if (obs.kind === 'boot' || obs.kind === 'title') {
      setFastForward(true);
      this.menuActive = false;
      if (this.menuPulseActive(now)) return;
      if (now - this.pulseCooldownTime >= 700) {
        this.menuPress('START', 'start-game', vision);
      } else {
        syncGameInputs([]);
      }
      return;
    }

    // --- Cutscene / transição ---
    if (obs.kind === 'cutscene') {
      setFastForward(true);
      this.menuActive = false;
      if (this.menuPulseActive(now)) return;
      if (now - this.pulseCooldownTime >= 450) {
        this.menuPress(this.menuIntroToggle ? 'START' : 'A', 'advance', vision);
        this.menuIntroToggle = !this.menuIntroToggle;
      } else {
        syncGameInputs([]);
      }
      return;
    }

    // --- Lista de menu ---
    setFastForward(false);
    this.menuActive = true;
    if (this.menuPhaseStart === 0) this.menuPhaseStart = now;
    if (this.menuPlanStart === 0) this.menuPlanStart = now;

    // O plano de boot atravessa os estados de menu (gs 3 → gs 3): ele só é
    // reiniciado quando o jogo volta para um título/boot ou começa outro plano.
    if (this.menuPlanState !== snap.gameState && snap.gameState <= 0x02) {
      this.menuPlanState = snap.gameState;
      this.menuProgress = emptyProgress(snap.gameState);
      this.menuPlanStart = now;
      this.menuPhaseStart = now;
    }

    if (this.menuPulseActive(now)) return;

    const inferred = inferMenuPhase(obs, this.menuProgress.phase);
    if (inferred !== this.menuProgress.phase) {
      this.menuProgress = { phase: inferred, step: 0, presses: 0, confirmed: false };
      this.menuPhaseStart = now;
    }

    // A tela mudou de página (novo letreiro/lista): dá nova folga para o passo
    // seguinte, sem perder a fase em que estamos.
    if (obs.signature !== this.menuSignature) {
      this.menuSignature = obs.signature;
      this.menuPhaseStart = Math.min(this.menuPhaseStart, now - MENU_STEP_GAP_MS);
    }

    // Rede de segurança: se o plano inteiro não terminou no tempo previsto,
    // entra a varredura ampla (mais lenta, mas nunca travada).
    if (now - this.menuPlanStart > 18000 && this.menuProgress.phase !== 'sweep') {
      this.enterPhase('sweep', now);
      this.menuPlanStart = now;
    }

    const decision = decideMenuStep(
      obs,
      { languageTarget: this.languageTarget, difficultyTarget: this.difficultyTarget },
      this.menuProgress,
    );

    // Folga entre teclas: menus de SNES ignoram auto-repeat. Depois de um A,
    // espera mais para a tela trocar e a fase ser reconhecida antes do START.
    const gap = this.menuProgress.confirmed ? MENU_CONFIRM_WAIT_MS : MENU_STEP_GAP_MS;
    if (now - this.menuPhaseStart < gap) {
      syncGameInputs([]);
      return;
    }

    if (!decision.key) {
      syncGameInputs([]);
      return;
    }

    this.menuIntent = decision.intent;
    this.menuPress(decision.key, decision.intent, vision);

    if (decision.confirmed) {
      this.menuProgress = {
        ...this.menuProgress,
        step: 0,
        presses: this.menuProgress.presses + 1,
        confirmed: true,
      };
      this.menuPhaseStart = now;
    } else if (decision.advance) {
      this.enterPhase(nextPhase(this.menuProgress.phase), now);
    } else {
      const nextStep = this.menuProgress.step + 1;
      this.menuProgress = {
        ...this.menuProgress,
        step: nextStep,
        presses: nextStep,
        confirmed: false,
      };
    }
  }

  /** Troca de fase reiniciando agenda e cronômetro. */
  private enterPhase(phase: MenuPhase, now: number): void {
    this.menuProgress = {
      phase,
      step: 0,
      presses: 0,
      confirmed: false,
    };
    this.menuPhaseStart = now;
  }

  /** True enquanto um pulso de tecla do menu está em andamento. */
  private menuPulseActive(now: number): boolean {
    if (!this.pulseCurrent) return false;
    this.pulseKey(this.pulseCurrent, 5);
    if (this.pulseCurrent) return true;
    this.menuPhaseStart = Math.max(this.menuPhaseStart, now - MENU_STEP_GAP_MS);
    return false;
  }

  private menuPress(key: MenuKey, intent: MenuIntent, _vision: VisionData): void {
    this.menuPressed = key;
    this.menuIntent = intent;
    this.pulseKey(key, 5);
  }

  /**
   * Solta a tecla do menu. O progresso **não** é zerado aqui: uma cutscene no
   * meio do boot não deve mandar a IA de volta ao começo da navegação.
   */
  private releaseMenuPress(): void {
    if (this.menuPressed) {
      syncGameInputs([]);
      this.menuPressed = null;
    }
    this.menuPhaseStart = performance.now();
  }

  /** Zera o plano de menu ao entrar em jogatina de verdade. */
  private finishMenu(): void {
    this.releaseMenuPress();
    this.menuProgress = emptyProgress();
    this.menuPlanState = -1;
    this.menuPlanStart = 0;
    this.menuPhaseStart = 0;
    this.lastScreen = null;
  }

  /**
   * Pressiona uma tecla por N FRAMES DO NÚCLEO (não ticks da IA).
   *
   * O loop da IA roda a ~30 Hz, mas o núcleo roda a ~60 Hz de vídeo e, em
   * máquina virtual, amostra o estado do joypad uma vez por frame. Mandar
   * "apertou e soltou" dentro do mesmo tick fazia o núcleo nunca ver a tecla —
   * era por isso que o START do menu automático não pegava. Aqui a tecla fica
   * segurada até o contador de frames do núcleo avançar.
   */
  private pulseKey(key: GameKey, frames = 3): boolean {
    // Usa tempo real além do contador de frames: em ambiente virtual o núcleo
    // pode engasgar (ou ficar com o loop pausado) e o contador não avança.
    const now = performance.now();
    if (this.pulseCurrent !== key) {
      this.pulseCurrent = key;
      this.pulseStartFrame = getEmulatorFrameNum();
      this.pulseStartTime = now;
      syncGameInputs([key]);
      return true;
    }
    const frameDone = getEmulatorFrameNum() - this.pulseStartFrame >= frames;
    const timeDone = now - this.pulseStartTime >= 90;
    if (!frameDone && !timeDone) {
      ensureEmulatorRunning();
      syncGameInputs([key]);
      return true;
    }
    syncGameInputs([]);
    this.pulseCurrent = null;
    this.pulseCooldownFrame = getEmulatorFrameNum();
    this.pulseCooldownTime = now;
    return false;
  }

  // --- Jogatina ---
  private async runGameplay(
    snap: WramSnapshot | null,
    vision: VisionData,
    scene: SceneAnalysis,
    gm: { getFrameNum?: () => number },
    _pollMs: number,
  ): Promise<void> {
    if (!snap) {
      // Sem WRAM (ex.: GBA): exploração baseada em visão.
      syncGameInputs(this.visionOnlyAction(vision));
      this.currentAction = 'visão';
      this.summary = vision.obstacleAhead ? 'Obstáculo à frente' : vision.pathClear ? 'Caminho livre' : 'Explorando (visão)';
      return;
    }

    if (
      this.mode === 'train' &&
      !this.baselineState &&
      !this.capturingBaseline &&
      snap.health > 0 &&
      !this.isMenuState(snap.gameState)
    ) {
      this.capturingBaseline = true;
      void this.captureBaseline();
    }

    // Progresso: distância percorrida desde o último tick.
    const dx = snap.samusX - (this.lastMovedPos?.x ?? snap.samusX);
    const dy = snap.samusY - (this.lastMovedPos?.y ?? snap.samusY);
    const moved = Math.abs(dx) + Math.abs(dy);
    this.momentum = moved;
    if (this.lastMovedPos && moved >= 4) {
      this.lastMovedPos = { x: snap.samusX, y: snap.samusY };
      this.stuckTicks = 0;
    } else {
      if (!this.lastMovedPos) this.lastMovedPos = { x: snap.samusX, y: snap.samusY };
      this.stuckTicks++;
    }

    if (snap.bossTarget) {
      if (this.lastBossHp === 0 || snap.bossTarget.hp !== this.lastBossHp) {
        this.lastBossHp = snap.bossTarget.hp;
        this.jumpArcTicks = 0;
        this.runArcTicks = 0;
      }
      if (this.lastBossHp > snap.bossTarget.hp) this.noDamageTicks = 0;
      else this.noDamageTicks++;
    } else {
      this.lastBossHp = 0;
      this.noDamageTicks = 0;
    }

    let shaping = 0;
    if (scene.hasPath && this.prevHadPath) {
      shaping = 0.99 * -scene.pathLength - this.prevPathPotential;
      shaping = Math.max(-3, Math.min(3, shaping));
    }
    this.prevHadPath = scene.hasPath;
    this.prevPathPotential = scene.hasPath ? -scene.pathLength : 0;

    const events = diffWramSnapshots(this.lastWram, snap);
    this.lastEvents = events;
    let reward = shaping - 0.02;
    let terminated = false;
    if (moved === 0) {
      // Punir travamento cresce com o tempo parado (senão a IA "vive" num canto).
      reward -= Math.min(4, 0.4 + this.stuckTicks * 0.15);
    } else if (moved < 2) {
      reward -= 0.2;
    }
    for (const ev of events) {
      const r = this.eventReward(ev);
      reward += r;
      this.agent.noteEvent(ev.kind, r);
    }
    if (snap.roomId !== 0 && snap.roomId !== this.lastWram?.roomId) {
      this.entryAvoid = { tx: scene.samusTx, ty: scene.samusTy, radius: 4 };
      this.entryAvoidUntil = performance.now() + 4000;
      reward += 6 + this.exploreBonus * 12;
      this.exploreBonus = 0;
    }
    if (this.lastWram && snap.health < this.lastWram.health) {
      reward -= Math.min(6, (this.lastWram.health - snap.health) * 0.08);
    }
    if (snap.maxHealth > 0 && snap.health <= 0) {
      // Morte: fecha o episódio (bootstrap do Q-learning encerra aqui).
      reward -= 25;
      terminated = true;
    }
    this.agent.episodeReward += reward;
    this.agent.episodeSteps++;

    // --- Decisão ---
    const features = this.agent.buildFeatures(snap, vision, scene);
    const navDir = this.resolveNavDir(scene, vision);
    const tactical = this.agent.computeTacticalBias(snap, vision, scene, this.stuckTicks);
    const actionIdx = this.agent.selectAction(features, snap, tactical, this.mode === 'train');
    const action = AI_ACTIONS[actionIdx];

    // Monta o conjunto de teclas pressionadas.
    const held = [...action.press()];
    // Anti-travamento: alterna pulo/tiro quando parado, para desencalhar de
    // paredes, rampas e cantos que o pipeline de decisão não entende.
    if (this.stuckTicks >= 8) {
      const dirKey = navDir === 'left' ? 'LEFT' : 'RIGHT';
      if (this.stuckTicks % 12 < 3) held.push('A'); // pulo
      else if (this.stuckTicks % 12 < 6) held.push('B', dirKey); // corrida
      else held.push('X'); // tiro (abre portas/blocos)
    }
    // Arcos: sustenta pulo/corrida por alguns ticks.
    if (held.includes('A')) this.jumpArcTicks = 9;
    if (held.includes('B')) this.runArcTicks = 5;
    if (this.jumpArcTicks > 0 && !held.includes('A')) held.push('A');
    if (this.runArcTicks > 0 && !held.includes('B')) held.push('B');
    if (this.jumpArcTicks > 0) this.jumpArcTicks--;
    if (this.runArcTicks > 0) this.runArcTicks--;
    // Pulso rápido do X (não solta corrida/pulo/direção).
    this.shootPulseTick++;
    const filtered = held.filter((k) => k !== 'X' || this.shootPulseTick % 3 !== 2);

    syncGameInputs(filtered);
    this.currentAction = action.name;

    // --- Aprendizado ---
    if (this.mode === 'train') {
      // A transição usa o estado ANTERIOR -> estado atual (não o mesmo estado
      // duas vezes, que fazia o alvo ser sempre reward + gamma*Q(s,a)).
      if (this.pendingTransition) {
        this.agent.pushTransition({
          features: this.pendingTransition.features,
          action: this.pendingTransition.action,
          reward: this.pendingTransition.reward + reward,
          nextFeatures: features,
          done: terminated,
        });
        this.agent.learnTile(
          this.pendingTransition.snap,
          this.pendingTransition.dir,
          this.pendingTransition.action,
          reward,
          snap,
          navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N',
        );
      }
      this.pendingTransition = {
        features,
        action: actionIdx,
        reward: 0,
        snap,
        dir: navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N',
      };
      this.agent.train();
      this.agent.computeTopQ(snap, features);
    }

    if (terminated) {
      // Reinicia o episódio sem parar o loop.
      this.agent.resetEpisode();
      this.pendingTransition = null;
      this.episodeMaxRoom = 0;
      this.prevHadPath = false;
      this.prevPathPotential = 0;
      if (this.mode === 'train' && this.baselineState && !this.restoringBaseline) {
        const now = performance.now();
        if (now - this.lastDeathReset > 1500) {
          this.lastDeathReset = now;
          void this.restoreBaseline();
        }
      }
    }

    this.lastWram = snap;
    void gm;
  }

  /**
   * Navegação guiada só por visão (sem WRAM — GBA e fallback do SNES).
   * Usa piso/obstáculo/espaço de pulo em vez de sorteio puro: mantém a direção
   * enquanto o caminho está livre, pula quando há parede/obstáculo e recua se
   * estiver sem chão à frente.
   */
  private visionOnlyAction(vision: VisionData): readonly GameKey[] {
    if (vision.isBlackScreen) return [];
    const threat = vision.leftThreat + vision.centerThreat + vision.rightThreat;
    // Direção preferida (histórico curto evita ficar oscilando).
    if (this.visionDir === 0 || Math.random() < 0.03) {
      this.visionDir = vision.openRight >= vision.openLeft ? 1 : -1;
    }
    // Sem chão à frente na direção atual: tenta o outro lado.
    const ledge = this.visionDir > 0 ? vision.ledgeRight : vision.ledgeLeft;
    if (ledge === 0 && Math.random() < 0.5) {
      this.visionDir *= -1;
      return this.visionDir > 0 ? ['B', 'RIGHT'] : ['B', 'LEFT'];
    }
    const dirKey: GameKey = this.visionDir > 0 ? 'RIGHT' : 'LEFT';
    const otherKey: GameKey = this.visionDir > 0 ? 'LEFT' : 'RIGHT';

    if (vision.obstacleAhead || vision.ledgeRight + vision.ledgeLeft > 10) {
      // Parede/step alto: pulo correndo na direção atual.
      return ['A', 'B', dirKey];
    }
    if (threat > 8) {
      return ['B', 'X', dirKey];
    }
    if (vision.headroom > 4 && Math.random() < 0.12) {
      return ['A', 'B', dirKey];
    }
    if (!vision.pathClear && Math.random() < 0.35) {
      return ['A', this.visionDir > 0 ? 'RIGHT' : 'LEFT'];
    }
    void otherKey;
    return Math.random() < 0.25 ? ['B', 'X', dirKey] : ['B', dirKey];
  }

  private resolveNavDir(scene: SceneAnalysis, vision: VisionData): NavDir {
    if (scene.navDirX > 0) return 'right';
    if (scene.navDirX < 0) return 'left';
    if (scene.navDirY !== 0) return 'none';
    if (vision.openRight > vision.openLeft + 0.02) return 'right';
    if (vision.openLeft > vision.openRight + 0.02) return 'left';
    return 'none';
  }

  private eventReward(ev: WramEvent): number {
    switch (ev.kind) {
      case 'missile-pickup': return 25;
      case 'super-pickup': return 25;
      case 'pb-pickup': return 25;
      case 'energy-tank': return 30;
      case 'reserve-tank': return 30;
      case 'morph': return 35;
      case 'ability': return 20;
      case 'room-change': return 6;
      case 'area-change': return 25;
      case 'damage': return -1.5;
      case 'recover': return 0.5;
      case 'enemy-damage': {
        const dealt = Math.max(0, ev.prev - ev.cur);
        return Math.min(12, dealt * 0.05);
      }
      case 'ammo-waste':
        return Math.max(-6, -ev.prev * 0.5);
      default: return 0;
    }
  }

  getStatus(): AiControllerStatus {
    return this.lastStatus;
  }

  getRecentEvents(): { tick: number; kind: string; reward: number }[] {
    return this.agent.recentEvents;
  }

  getLastVision(): VisionData | null {
    return this.lastVision;
  }

  getLastScene(): SceneAnalysis | null {
    return this.lastScene;
  }

  getEpisodeStats() {
    return {
      reward: this.agent.episodeReward,
      steps: this.agent.episodeSteps,
      topQ: this.agent.topQ,
    };
  }

  getTopQ() {
    return this.agent.topQ;
  }

  private menuLanguageLabel(): string | null {
    if (this.menuProgress.phase !== 'language') return null;
    const idx = this.lastScreen?.selected ?? -1;
    return idx >= 0 && idx < LANGUAGE_ROWS.length ? LANGUAGE_ROWS[idx] : null;
  }

  private menuModeLabel(): string | null {
    if (this.menuProgress.phase !== 'option') return null;
    const idx = this.lastScreen?.selected ?? -1;
    if (idx < 0) return null;
    if (idx === 1) return 'Fácil';
    if (idx === 2) return 'Normal';
    return `Modo ${idx + 1}`;
  }

  private menuTargetLabel(): string | null {
    if (this.menuProgress.phase === 'language') return LANGUAGE_ROWS[this.languageTarget] ?? 'Português';
    if (this.menuProgress.phase === 'option') return this.difficulty === 'easy' ? 'Fácil' : 'Normal';
    return null;
  }

  private buildStatus(snap: WramSnapshot | null): AiControllerStatus {
    const stats = this.agent.getStats();
    return {
      running: this.running,
      mode: this.mode,
      turbo: this.turbo,
      autoMenu: this.autoMenu,
      difficulty: this.difficulty,
      gameState: snap?.gameState ?? 0,
      roomId: snap?.roomId ?? 0,
      health: snap?.health ?? 0,
      maxHealth: snap?.maxHealth ?? 0,
      missiles: snap?.missiles ?? 0,
      bossHp: snap?.bossTarget?.hp ?? 0,
      fps: Math.round(this.fps),
      action: this.currentAction,
      summary: this.summary,
      epsilon: this.agent.state.epsilon,
      aggression: this.agent.state.aggression,
      momentum: Math.round(this.momentum),
      stuckTicks: this.stuckTicks,
      memory: stats.buffer,
      learnedTiles: stats.qTable,
      roomsSeen: stats.rooms,
      trainSteps: stats.trainSteps,
      bestReward: stats.best,
      visionOnly: !snap,
      screen: this.lastScreen?.kind ?? 'inativo',
      menuPhase: this.running && this.menuActive ? this.menuProgress.phase : 'inativo',
      menuSelected: this.menuActive ? this.lastScreen?.selected ?? -1 : -1,
      menuItems: this.lastScreen?.itemCount ?? 0,
      menuLanguage: this.menuActive ? this.menuLanguageLabel() : null,
      menuMode: this.menuActive ? this.menuModeLabel() : null,
      menuTarget: this.menuActive ? this.menuTargetLabel() : null,
    };
  }
}
