// Controlador da IA + Auto-Menu em 1× travado em PT-BR.
//
// Loop de controle a ~30 Hz (34ms ao vivo / 24ms no Turbo 4×), pulso rápido do
// X, arcos de pulo/corrida, polling adaptativo da WRAM e correção determinística
// do idioma PT-BR e Modo 1/2 (Super/Easy, nunca Hard).

import type { GameKey } from '../types/emulator';
import {
  getEmulatorGameManager,
  getEmulatorCanvas,
  getEmulatorFrameNum,
  syncGameInputs,
  releaseAllGameInputs,
  setFastForward,
} from './emulatorBridge';
import { readWram, diffWramSnapshots, resetWramCache, type WramSnapshot, type WramEvent } from './wramReader';
import { analyzeScene, type SceneAnalysis } from './sceneAnalyzer';
import { VisionSensor, type VisionData } from './visionSensor';
import { NeuralAgent, AI_ACTIONS, saveBrain, loadBrain, type NavDir } from './neuralAgent';

export type AiMode = 'train' | 'play';

export interface AiControllerStatus {
  running: boolean;
  mode: AiMode;
  turbo: boolean;
  autoMenu: boolean;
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
}

interface MenuStep {
  press: GameKey | null; // null = só esperar
  holdFrames: number;
  waitFrames: number;
}

// Script determinístico do menu X-Fusion (PT-BR, Modo 1/2 — nunca Hard).
const MENU_SCRIPT: MenuStep[] = [
  { press: 'A', holdFrames: 3, waitFrames: 20 }, // Slot 1
  { press: null, holdFrames: 0, waitFrames: 50 }, // fade
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 },
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 }, // Garante 1º/2º modo (não Hard)
  { press: 'RIGHT', holdFrames: 3, waitFrames: 12 }, // Coluna Idioma
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 },
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 },
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 },
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 },
  { press: 'DOWN', holdFrames: 3, waitFrames: 12 }, // 6x DOWN -> PT-BR
  { press: 'RIGHT', holdFrames: 3, waitFrames: 12 },
  { press: 'RIGHT', holdFrames: 3, waitFrames: 12 },
  { press: 'RIGHT', holdFrames: 3, waitFrames: 12 }, // Start Game
  { press: 'START', holdFrames: 3, waitFrames: 30 },
  { press: 'A', holdFrames: 3, waitFrames: 30 },
];

export class AiController {
  private running = false;
  private turbo = false;
  private autoMenu = true;
  private mode: AiMode = 'play';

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

  // Menu state machine.
  private menuActive = false;
  private menuStepIdx = 0;
  private menuHoldStart = -1;
  private menuWaitStart = -1;
  private menuPressed: GameKey | null = null;

  // Stats.
  private fpsWindowFrames = 0;
  private fpsWindowStart = performance.now();
  private fps = 0;
  private currentAction = '';
  private summary = 'Inativo';
  private lastStatus: AiControllerStatus = {
    running: false,
    mode: 'play',
    turbo: false,
    autoMenu: true,
    gameState: 0,
    roomId: 0,
    health: 0,
    maxHealth: 0,
    missiles: 0,
    bossHp: 0,
    fps: 0,
    action: '',
    summary: 'Inativo',
    epsilon: 0.2,
    aggression: 0.6,
  };

  onStatus: (s: AiControllerStatus) => void = () => {};
  onNotify: (m: string) => void = () => {};

  getAgent(): NeuralAgent {
    return this.agent;
  }

  setMode(mode: AiMode): void {
    this.mode = mode;
    if (mode === 'train') this.agent.state.epsilon = 0.3;
    else this.agent.state.epsilon = 0.1;
  }

  setTurbo(on: boolean): void {
    this.turbo = on;
  }

  setAutoMenu(on: boolean): void {
    this.autoMenu = on;
    if (!on) this.menuActive = false;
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
    this.onNotify('IA iniciada.');
    void this.loop();
  }

  stop(): void {
    this.running = false;
    releaseAllGameInputs();
    this.onNotify('IA pausada.');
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
    this.menuStepIdx = 0;
    this.menuHoldStart = -1;
    this.menuWaitStart = -1;
    this.agent.resetEpisode();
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
    this.onNotify(`Save state ${slot} carregado.`);
    if (this.running === false) this.start();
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

    // Polling adaptativo da WRAM.
    const snap = await readWram(gm);
    const inMenu = snap && (snap.gameState < 0x08 || snap.gameState === 0x0f);
    const againstBoss = snap?.bossTarget && snap.bossTarget.hp >= 180;
    const pollMs = inMenu ? 300 : againstBoss ? 120 : 180;

    // Visão (sempre que possível).
    const vision = this.vision.capture(getEmulatorCanvas());
    const scene = analyzeScene(snap);
    this.lastVision = vision;
    this.lastScene = scene;

    if (this.autoMenu && snap && (snap.gameState < 0x03 || snap.gameState >= 0x1e)) {
      // Menu / título / cutscene: script determinístico.
      this.runMenu(snap, vision, scene);
    } else {
      this.menuActive = false;
      this.releaseMenuPress();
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

    this.summary = scene.summaryLabel;
    this.lastStatus = this.buildStatus(snap);
    this.onStatus(this.lastStatus);
  }

  // --- Menu determinístico ---
  private runMenu(snap: WramSnapshot, _vision: VisionData, _scene: SceneAnalysis): void {
    const frameNum = getEmulatorFrameNum();

    // Título/cutscene: fast-forward 10× pulsando START/A.
    if (snap.gameState < 0x03) {
      setFastForward(true);
      const act = frameNum % 2 === 0 ? 'START' : 'A';
      syncGameInputs([act]);
      return;
    }
    // Cutscene inicial: fast-forward com START/A até a primeira sala.
    if (snap.gameState >= 0x1e) {
      setFastForward(true);
      const act = frameNum % 2 === 0 ? 'START' : 'A';
      syncGameInputs([act]);
      return;
    }

    // gameState === 0x03: menu de slots/option. Velocidade NORMAL (1×) —
    // crítico para evitar auto-repeat que pule o idioma.
    setFastForward(false);
    this.menuActive = true;

    if (this.menuWaitStart >= 0) {
      if (frameNum - this.menuWaitStart >= 12) {
        this.menuWaitStart = -1;
        this.menuHoldStart = -1;
        this.menuStepIdx++;
      }
      return;
    }
    if (this.menuHoldStart >= 0) {
      if (frameNum - this.menuHoldStart >= 3) {
        // Libera o botão pressionado.
        if (this.menuPressed) {
          syncGameInputs([]);
          this.menuPressed = null;
        }
        this.menuHoldStart = -1;
        this.menuWaitStart = frameNum;
      }
      return;
    }

    if (this.menuStepIdx >= MENU_SCRIPT.length) {
      // Script concluído: espera o jogo iniciar.
      syncGameInputs([]);
      return;
    }
    const step = MENU_SCRIPT[this.menuStepIdx];
    if (step.press) {
      syncGameInputs([step.press]);
      this.menuPressed = step.press;
      this.menuHoldStart = frameNum;
    } else {
      this.menuWaitStart = frameNum;
    }
  }

  private releaseMenuPress(): void {
    if (this.menuPressed) {
      syncGameInputs([]);
      this.menuPressed = null;
    }
    this.menuHoldStart = -1;
    this.menuWaitStart = -1;
    this.menuStepIdx = 0;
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
      return;
    }

    // Detecção de troca de sala / chefe: reinicia arcos.
    const moved = Math.abs(snap.samusX - (this.lastMovedPos?.x ?? snap.samusX)) + Math.abs(snap.samusY - (this.lastMovedPos?.y ?? snap.samusY));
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

    // Eventos/recompensas.
    const events = diffWramSnapshots(this.lastWram, snap);
    this.lastEvents = events;
    let reward = moved * 0.5 - 0.05;
    if (moved === 0) reward -= 2;
    for (const ev of events) {
      reward += this.eventReward(ev);
      this.agent.noteEvent(ev.kind, this.eventReward(ev));
    }
    if (snap.roomId !== 0 && snap.roomId !== this.lastWram?.roomId) reward += 6;
    this.agent.episodeReward += reward;
    this.agent.episodeSteps++;

    // Features + viés tático + ação.
    const features = this.agent.buildFeatures(snap, vision, scene);
    const navDir = this.resolveNavDir(scene, vision);
    const tactical = this.agent.computeTacticalBias(snap, vision, scene, this.stuckTicks);
    const actionIdx = this.agent.selectAction(features, snap, tactical, this.mode === 'train');
    const action = AI_ACTIONS[actionIdx];

    // Monta o conjunto de teclas pressionadas.
    const held = [...action.press()];
    // Arcos: sustenta pulo/corrida.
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

    // Treino: replay + Q-table.
    if (this.mode === 'train') {
      const nextFeatures = this.agent.buildFeatures(snap, vision, scene);
      this.agent.pushTransition({ features, action: actionIdx, reward, nextFeatures });
      this.agent.train();
      const dir = navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N';
      const nextDir = navDir === 'right' ? 'E' : navDir === 'left' ? 'W' : 'N';
      this.agent.learnTile(snap, dir, actionIdx, reward, snap, nextDir);
      this.agent.computeTopQ(snap, features);
    }

    this.lastWram = snap;
    void gm;
  }

  private visionOnlyAction(vision: VisionData): readonly GameKey[] {
    if (vision.isBlackScreen) return [];
    const navDir: NavDir = vision.openRight >= vision.openLeft ? 'right' : 'left';
    if (vision.leftThreat + vision.centerThreat + vision.rightThreat > 8) {
      return navDir === 'right' ? ['B', 'X', 'RIGHT'] : ['B', 'X', 'LEFT'];
    }
    const r = Math.random();
    if (r < 0.4) return navDir === 'right' ? ['B', 'RIGHT'] : ['B', 'LEFT'];
    if (r < 0.7) return navDir === 'right' ? ['B', 'X', 'RIGHT'] : ['B', 'X', 'LEFT'];
    return navDir === 'right' ? ['A', 'RIGHT'] : ['A', 'LEFT'];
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

  private buildStatus(snap: WramSnapshot | null): AiControllerStatus {
    return {
      running: this.running,
      mode: this.mode,
      turbo: this.turbo,
      autoMenu: this.autoMenu,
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
    };
  }
}
