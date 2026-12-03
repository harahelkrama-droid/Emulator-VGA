// Controlador da IA + Auto-Menu em 1× travado em PT-BR.
//
// Loop de controle com caminhada horizontal e saltos experimentais na fuga temporizada.
// Menu inicial isolado; tiro comum restrito a blocos alinhados durante a fuga.

import type { GameKey } from '../types/emulator';
import {
  getEmulatorGameManager,
  getEmulatorCanvas,
  getCoreVideoSize,
  syncGameInputs,
  syncEscapeRoomInputs,
  syncTimedEscapeJumpInputs,
  syncEscapeBlockShot,
  releaseAllGameInputs,
  releaseAiGameInputs,
  clearEmulatorInputs,
  createMenuInputSession,
  setFastForward,
  addFrameTask,
  ensureEmulatorRunning,
} from './emulatorBridge';
import { readWram, diffWramSnapshots, resetWramCache, type WramSnapshot, type WramEvent } from './wramReader';
import { analyzeScene, type SceneAnalysis } from './sceneAnalyzer';
import { VisionSensor, type VisionData } from './visionSensor';
import { NeuralAgent, saveBrain, loadBrain, type NavDir } from './neuralAgent';
import { chooseWalkDirection, walkingInputs, walkingActionId, shouldLockToWalking, type WalkDirection } from './walkingPolicy';
import { MenuOcr, directionToWord } from './menuOcr';
import { analyzeImagePositions, type SpatialObservation } from './spatialAnalyzer';
import { WalkRecovery } from './walkRecovery';
import { WalkIntent } from './walkIntent';
import { MovementReward } from './movementReward';
import { RoomRoute, configuredJumpKey } from './roomRoute';
import { VisualRoute } from './visualRoute';
import { EscapeJump } from './escapeJump';
import { EscapeBlockShot } from './escapeBlockShot';
import { DoorProgress } from './doorProgress';
import {
  observe,
  emptyProgress,
  type ScreenKind,
  type ScreenObservation,
  type MenuPhase,
  type MenuProgress,
} from './menuNavigator';

export type AiMode = 'train' | 'play';

export interface AiControllerStatus {
  running: boolean;
  mode: AiMode;
  turbo: boolean;
  autoMenu: boolean;
  gameState: number;
  roomId: number;
  /** Posição mundial lida da WRAM; ausente quando a leitura não está disponível. */
  samusX: number | null;
  samusY: number | null;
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
  /** Tela reconhecida pela orientação de menu. */
  screen: ScreenKind | 'inativo';
  /** Fase atual reconhecida no menu. */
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

export class AiController {
  private running = false;
  private loopGeneration = 0;
  private turbo = false;
  private autoMenu = true;
  private mode: AiMode = 'train';

  private vision = new VisionSensor();
  private menuOcr = new MenuOcr();
  private menuInput = createMenuInputSession();
  private menuAwaitCursor: { y: number; since: number } | null = null;
  private menuAwaitScreen: 'PORTUGUES' | null = null;
  private menuLastPress = 0;
  private agent = new NeuralAgent();

  private lastWram: WramSnapshot | null = null;
  private lastEvents: WramEvent[] = [];
  private lastVision: VisionData | null = null;
  private lastScene: SceneAnalysis | null = null;
  private lastSpatial: SpatialObservation | null = null;

  private stuckTicks = 0;
  private walkRecovery = new WalkRecovery();
  private walkIntent = new WalkIntent();
  private movementReward = new MovementReward();
  private roomRoute = new RoomRoute();
  private visualRoute = new VisualRoute();
  private escapeJump = new EscapeJump();
  private escapeBlockShot = new EscapeBlockShot();
  private doorProgress = new DoorProgress();
  private lastWalkDirection: WalkDirection | null = null;
  private lastMovedPos: { x: number; y: number } | null = null;
  private lastBossHp = 0;
  private noDamageTicks = 0;
  private momentum = 0;
  private releaseFrameTask: (() => void) | null = null;
  private lastGameState = 0;
  private episodeMaxRoom = 0;
  private exploreBonus = 0;
  private ticksSinceSave = 0;
  private gameplayStarted = false;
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
  private menuProgress: MenuProgress = emptyProgress();
  private lastScreen: ScreenObservation | null = null;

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
    gameState: 0,
    roomId: 0,
    samusX: null,
    samusY: null,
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
    if (!on) {
      this.menuActive = false;
      this.menuInput.lock();
      this.menuAwaitCursor = null;
      this.menuAwaitScreen = null;
    } else if (this.running && !this.gameplayStarted) {
      this.menuInput = createMenuInputSession();
    }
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
    clearEmulatorInputs();
    if (!this.gameplayStarted) this.menuInput = createMenuInputSession();
    this.agent.resetEpisode();
    this.vision.reset();
    resetWramCache();
    this.menuActive = false;
    this.menuOcr.invalidate();
    this.stuckTicks = 0;
    this.walkRecovery.reset();
    this.walkIntent.reset();
    this.movementReward.reset();
    this.roomRoute.reset();
    this.visualRoute.reset();
    this.escapeJump.reset();
    this.escapeBlockShot.reset();
    this.doorProgress.reset();
    this.lastWalkDirection = null;
    this.lastMovedPos = null;
    this.pendingTransition = null;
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
    void this.loop(++this.loopGeneration);
  }

  stop(): void {
    this.running = false;
    this.menuInput.lock();
    this.menuAwaitCursor = null;
    this.menuAwaitScreen = null;
    this.loopGeneration++;
    this.pendingTransition = null;
    this.walkRecovery.reset();
    this.walkIntent.reset();
    this.movementReward.reset();
    this.roomRoute.reset();
    this.visualRoute.reset();
    this.escapeJump.reset();
    this.escapeBlockShot.reset();
    this.doorProgress.reset();
    this.lastWalkDirection = null;
    if (this.releaseFrameTask) {
      this.releaseFrameTask();
      this.releaseFrameTask = null;
    }
    setFastForward(false);
    releaseAiGameInputs();
    // Persiste o que foi aprendido antes de parar (rede + Q-table no IndexedDB).
    void saveBrain(this.agent);
    this.onNotify('IA pausada. Aprendizado salvo neste navegador.');
  }

  dispose(): void {
    this.stop();
    this.menuOcr.dispose();
  }

  reset(): void {
    this.stop();
    releaseAllGameInputs();
    this.vision.reset();
    this.menuOcr.invalidate();
    resetWramCache();
    this.lastWram = null;
    this.lastEvents = [];
    this.gameplayStarted = false;
    this.menuActive = false;
    this.agent.resetEpisode();
    this.baselineState = null;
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
        clearEmulatorInputs();
      } catch {
        // Ignore
      }
    }
    this.vision.reset();
    resetWramCache();
    this.lastWram = null;
    this.agent.resetEpisode();
    this.baselineState = null;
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
      clearEmulatorInputs();
      this.vision.reset();
      resetWramCache();
      this.lastWram = null;
      this.lastMovedPos = null;
      this.stuckTicks = 0;
      this.walkRecovery.reset();
      this.walkIntent.reset();
      this.movementReward.reset();
      this.roomRoute.reset();
      this.visualRoute.reset();
      this.escapeJump.reset();
      this.escapeBlockShot.reset();
      this.doorProgress.reset();
      this.lastWalkDirection = null;
      this.episodeMaxRoom = 0;
      this.exploreBonus = 0;
      this.lastBossHp = 0;
      this.noDamageTicks = 0;
      this.entryAvoid = null;
      this.entryAvoidUntil = 0;
      ensureEmulatorRunning();
    } catch {
    } finally {
      this.restoringBaseline = false;
    }
  }

  private async loop(generation: number): Promise<void> {
    while (this.running && generation === this.loopGeneration) {
      const t0 = performance.now();
      try {
        await this.tick(generation);
      } catch {
        // Ignore tick errors para o loop não cair.
      }
      const delay = this.turbo ? 24 : 34;
      const elapsed = performance.now() - t0;
      if (elapsed < delay) await new Promise((r) => setTimeout(r, delay - elapsed));
    }
  }

  private async tick(generation: number): Promise<void> {
    const gm = getEmulatorGameManager();
    if (!gm) return;

    // O core nunca deve ficar com o loop parado enquanto a IA joga.
    ensureEmulatorRunning();

    // Polling adaptativo da WRAM.
    const snap = await readWram(gm);
    // Um tick iniciado antes de pausar/reiniciar não pode enviar comandos.
    if (!this.running || generation !== this.loopGeneration) return;
    const menuState = snap !== null && this.isMenuState(snap.gameState);
    if (!this.gameplayStarted && shouldLockToWalking(snap, menuState)) {
      this.gameplayStarted = true;
      this.menuInput.lock();
    }

    if (this.gameplayStarted && !menuState && this.menuInput.busy) this.menuInput.lock();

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
    this.lastSpatial = analyzeImagePositions(vision);

    if (snap) {
      // Bônus de novidade: entrar numa sala nova é o sinal mais forte de
      // progresso em Super Metroid.
      if (snap.roomId !== this.episodeMaxRoom) {
        this.episodeMaxRoom = snap.roomId;
        this.exploreBonus += this.agent.noteRoomVisit(snap.roomId);
      }
    }

    if (snap && menuState) {
      // Nenhuma ação de caminhada está sendo executada durante o menu.
      this.walkRecovery.reset();
      this.walkIntent.reset();
      this.movementReward.reset();
      this.roomRoute.reset();
      this.visualRoute.reset();
      this.escapeJump.reset();
      this.escapeBlockShot.reset();
      this.lastWalkDirection = null;
      this.stuckTicks = 0;
      this.lastMovedPos = null;
      this.pendingTransition = null;
      if (this.autoMenu && !this.gameplayStarted) {
        // Só age nos dois menus visualmente reconhecidos antes da jogatina.
        this.runMenu(snap, vision, scene);
      } else {
        this.menuActive = false;
        this.syncAiInputs([]);
        this.currentAction = 'aguardando transição';
      }
    } else {
      this.menuActive = false;
      this.lastScreen = observe(vision, snap?.gameState ?? 0);
      setFastForward(this.turbo);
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

    if (!this.menuActive && snap && !menuState) this.summary = scene.summaryLabel;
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
        imagePositions: this.lastSpatial,
        groundRow: vision.groundRow,
        playerRow: vision.playerRow,
      };
    }
  }

  /** Barreira final para os comandos da IA; controles manuais não passam aqui. */
  private syncAiInputs(keys: readonly GameKey[]): void {
    syncGameInputs(walkingInputs(keys));
  }

  /** Estados de WRAM possivelmente associados a menus ou transições. */
  private isMenuState(gameState: number): boolean {
    // Estados do Super Metroid/X-Fusion que NÃO são jogatina:
    //  0x00-0x03 boot/título/menu de arquivo; 0x1a-0x24 intros, transições de
    //  sala, "name entry" e telas de mapa. Jogo normal = 0x05-0x19.
    // (Antes a faixa >= 0x1e era tratada como jogo, então a IA apertava botões
    // durante a cutscene e o personagem nunca se movia.)
    return gameState <= 0x04 || (gameState >= 0x1a && gameState <= 0x27);
  }

  // --- Orientação por reconhecimento de tela ---

  /** Menu dedicado: sem OCR e cursor confirmados, não envia nenhum botão. */
  private runMenu(snap: WramSnapshot, vision: VisionData, _scene: SceneAnalysis): void {
    const now = performance.now();
    const obs = observe(vision, snap.gameState);
    this.lastScreen = obs;
    this.syncAiInputs([]);
    this.currentAction = 'aguardando menu';
    if (obs.kind !== 'menu-list' || this.menuInput.locked) {
      this.menuActive = false;
      this.summary = 'Tela não reconhecida. Avance manualmente.';
      return;
    }
    this.menuActive = true;
    if (this.menuInput.busy) return;
    const source = getEmulatorCanvas(), core = getCoreVideoSize();
    const reading = this.menuOcr.getReading(now, source, core);
    if (!reading) {
      this.menuOcr.request(source, core, now);
      this.summary = this.menuOcr.hasError ? 'OCR indisponível; selecione manualmente.' : 'Lendo o menu; aguardando identificação segura.';
      return;
    }
    const context = reading.context;
    if (this.menuAwaitScreen) {
      if (context === this.menuAwaitScreen) {
        this.summary = 'Idioma confirmado; aguardando a próxima tela.';
        return;
      }
      this.menuAwaitScreen = null;
    }
    if (this.menuAwaitCursor) {
      if (Math.abs(reading.cursorY - this.menuAwaitCursor.y) < 0.025) {
        this.summary = now - this.menuAwaitCursor.since > 1500 ? 'Cursor não respondeu. Selecione manualmente.' : 'Aguardando cursor.';
        return;
      }
      this.menuAwaitCursor = null;
    }
    const target = reading.words.find((word) => word.word === context);
    const direction = target ? directionToWord(target, reading.cursorY) : null;
    this.menuProgress = { ...emptyProgress(snap.gameState), phase: context === 'PORTUGUES' ? 'language' : 'option' };
    this.lastScreen = observe(vision, snap.gameState, reading.words);
    if (!direction || now - this.menuLastPress < 250) return;
    if (direction === 'SELECT') {
      const final = context === 'FACIL';
      if (!this.menuInput.pulse('A', final)) return;
      this.summary = `${context === 'FACIL' ? 'FÁCIL' : 'PORTUGUÊS'} identificado; confirmando.`;
      if (final) {
        // Após a última confirmação, a sessão não pode enviar mais botões.
        this.gameplayStarted = true;
      } else this.menuAwaitScreen = 'PORTUGUES';
    } else {
      if (!this.menuInput.pulse(direction)) return;
      this.menuAwaitCursor = { y: reading.cursorY, since: now };
      this.summary = `Selecionando ${context === 'FACIL' ? 'FÁCIL' : 'PORTUGUÊS'}.`;
    }
    this.menuLastPress = now;
    this.menuOcr.invalidate();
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
      // Fallback por visão também usa exclusivamente caminhada horizontal.
      // Não atribui movimento, eventos ou recompensa através de lacunas na memória.
      this.pendingTransition = null;
      this.lastWram = null;
      this.lastMovedPos = null;
      this.stuckTicks = 0;
      this.walkRecovery.reset();
      this.walkIntent.reset();
      this.movementReward.reset();
      this.roomRoute.reset();
      this.visualRoute.reset();
      this.escapeJump.reset();
      this.escapeBlockShot.reset();
      this.lastWalkDirection = null;
      const direction = chooseWalkDirection(null, vision, 'RIGHT', null, this.lastSpatial?.preferredDirection);
      this.syncAiInputs(walkingInputs(direction ? [direction] : []));
      this.currentAction = direction ? `andar ${direction === 'RIGHT' ? 'direita' : 'esquerda'}` : 'aguardando';
      this.summary = direction ? 'Somente caminhada (visão)' : 'Aguardando imagem';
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
      }
      if (this.lastBossHp > snap.bossTarget.hp) this.noDamageTicks = 0;
      else this.noDamageTicks++;
    } else {
      this.lastBossHp = 0;
      this.noDamageTicks = 0;
    }

    const avoided = this.walkRecovery.observe(snap, performance.now());
    const entryBlocked = vision && !vision.isBlackScreen && vision.playerPositionReliable
      ? this.doorProgress.observe(snap, performance.now()) : [];
    const generalAvoided: WalkDirection[] = [...new Set([...avoided, ...entryBlocked])];
    if (vision?.isBlackScreen) this.movementReward.reset();
    const movement = vision?.isBlackScreen ? { idle: false, loop: false, frontier: 0 }
      : this.movementReward.observe(snap);
    const events = diffWramSnapshots(this.lastWram, snap);
    this.lastEvents = events;
    // Parar e voltar sobre o mesmo caminho não soma nem desconta pontos de movimento.
    let reward = 0;
    if (this.pendingTransition && moved >= 4 &&
        ((dx > 0 && this.pendingTransition.action === 4) || (dx < 0 && this.pendingTransition.action === 5))) {
      reward += movement.frontier;
    }
    let terminated = false;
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

    // Primeiro atribui o resultado à ação ANTERIOR; só então decide o próximo passo.
    const features = this.agent.buildFeatures(snap, vision, scene);
    const navDir = this.resolveNavDir(scene, vision);
    if (this.mode === 'train' && this.pendingTransition) {
      const previous = this.pendingTransition;
      this.agent.pushTransition({ features: previous.features, action: previous.action,
        reward, nextFeatures: features, done: terminated });
      this.agent.learnTile(previous.snap, previous.dir, previous.action, reward, snap,
        navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N');
      // Uma tentativa sem progresso é observação neutra, não ponto negativo.
      if (Math.abs(reward) >= 0.1 || movement.idle || movement.loop) {
        this.agent.navigation.learn(previous.snap, previous.action === 4 ? 'RIGHT' : 'LEFT', reward);
      }
    }
    const learned = this.agent.navigation.preferred(snap);
    const route = this.roomRoute.decide(snap, scene, performance.now(), Boolean(vision?.isBlackScreen));
    const visualRoute = route ? null : this.visualRoute.decide(snap, vision, performance.now());
    const desired = terminated ? null : chooseWalkDirection(scene, vision,
      snap.facing === 8 ? 'RIGHT' : 'LEFT', learned, this.lastSpatial?.preferredDirection, generalAvoided);
    // A rota indicada tem prioridade sobre a proteção da porta de entrada.
    let direction = terminated ? null : route ? route.direction : visualRoute ? visualRoute.direction
      : this.walkIntent.choose(snap, scene, desired, generalAvoided, Boolean(vision?.isBlackScreen));
    if ((route || visualRoute) && direction && avoided.includes(direction)) direction = null;
    if (visualRoute && direction && (direction === 'LEFT' ? scene.walkLeftBlocked : scene.walkRightBlocked)) direction = null;
    // Tiro de bloco exige alvo alinhado e confirmado; a imagem 45 disponível
    // mostra o caminho já aberto, portanto esta heurística não a identifica.
    let blockShot: { direction: WalkDirection; shoot: boolean } | null = null;
    if (!terminated && !route && !visualRoute) {
      blockShot = this.escapeBlockShot.decide(snap, scene, vision, performance.now());
      if (blockShot && entryBlocked.includes(blockShot.direction)) blockShot = null;
    } else this.escapeBlockShot.reset();
    // Em outras salas da fuga, tenta superar apenas um degrau baixo comprovado.
    let escapeJump: { direction: WalkDirection; jump: boolean } | null = null;
    if (!terminated && !route && !visualRoute && !blockShot) {
      const intended = this.lastWalkDirection ?? (snap.facing === 8 ? 'RIGHT' : 'LEFT');
      escapeJump = this.escapeJump.decide(snap, scene, vision, intended, generalAvoided, performance.now());
      if (escapeJump) direction = escapeJump.direction;
    } else this.escapeJump.reset();
    if (blockShot) direction = null;
    const missingJump = route?.phase === 'escape' && route.jump && !configuredJumpKey(snap);
    if (missingJump) direction = null;
    this.walkRecovery.setDirection(direction);
    if (vision && !vision.isBlackScreen && vision.playerPositionReliable)
      this.doorProgress.remember(snap, direction, performance.now());
    if (direction !== this.lastWalkDirection) {
      this.stuckTicks = 0;
      this.lastWalkDirection = direction;
    }
    const actionIdx = direction ? walkingActionId(direction) : null;
    if (route?.phase === 'escape' && !terminated) {
      syncEscapeRoomInputs(snap, direction, Boolean(direction && route.jump), true);
      this.currentAction = missingJump ? 'salto não identificado — controle manual'
        : route.jump && direction ? 'rota vermelha: pular e andar'
        : direction ? `rota vermelha: andar ${direction === 'RIGHT' ? 'direita' : 'esquerda'}` : 'rota vermelha: aguardando caminho';
    } else if (blockShot) {
      syncEscapeBlockShot(snap, blockShot.shoot);
      this.currentAction = blockShot.shoot ? 'fuga: atirar no bloco alinhado' : 'fuga: confirmando bloco';
    } else if (escapeJump) {
      if (escapeJump.jump) syncTimedEscapeJumpInputs(snap, escapeJump.direction, true);
      else this.syncAiInputs([escapeJump.direction]);
      this.currentAction = `fuga: ${escapeJump.jump ? 'salto experimental' : 'preparando salto'} ${escapeJump.direction === 'RIGHT' ? 'direita' : 'esquerda'}`;
    } else {
      this.syncAiInputs(walkingInputs(direction ? [direction] : []));
      this.currentAction = route?.phase === 'verify' ? 'confirmando temporizador'
        : route?.phase === 'blue' ? (direction ? 'rota azul: andar direita' : 'rota azul: aguardando')
        : visualRoute ? `passo ${visualRoute.step}: ${direction ? `andar ${direction === 'RIGHT' ? 'direita' : 'esquerda'}` : visualRoute.direction ? 'caminho bloqueado — aguardando' : visualRoute.reason}`
        : direction ? `andar ${direction === 'RIGHT' ? 'direita' : 'esquerda'}`
        : this.walkIntent.cycling ? 'ciclo detectado — ajude a encontrar caminho' : 'aguardando caminho';
    }

    if (this.mode === 'train') {
      this.pendingTransition = actionIdx === null ? null : {
        features, action: actionIdx, reward: 0, snap,
        dir: navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N',
      };
      this.agent.train();
      this.agent.computeTopQ(snap, features);
    } else {
      this.pendingTransition = null;
    }

    if (terminated) {
      // Reinicia o episódio sem parar o loop.
      this.agent.resetEpisode();
      this.pendingTransition = null;
      this.episodeMaxRoom = 0;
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
    return idx >= 0 ? `${idx + 1}ª opção` : null;
  }

  private menuModeLabel(): string | null {
    if (this.menuProgress.phase !== 'option') return null;
    const idx = this.lastScreen?.selected ?? -1;
    if (idx < 0) return null;
    return `${idx + 1}ª opção`;
  }

  private menuTargetLabel(): string | null {
    if (this.menuProgress.phase === 'language') return 'PORTUGUÊS';
    if (this.menuProgress.phase === 'option') return 'FÁCIL';
    return null;
  }

  private buildStatus(snap: WramSnapshot | null): AiControllerStatus {
    const stats = this.agent.getStats();
    return {
      running: this.running,
      mode: this.mode,
      turbo: this.turbo,
      autoMenu: this.autoMenu,
      gameState: snap?.gameState ?? 0,
      roomId: snap?.roomId ?? 0,
      samusX: snap?.samusX ?? null,
      samusY: snap?.samusY ?? null,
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
