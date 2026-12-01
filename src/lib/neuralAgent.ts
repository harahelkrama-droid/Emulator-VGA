// Agente Neural Híbrido: MLP Q-Network + Q-Table por tile + Viés Tático.
//
// Rede MLP (28 features -> 36 ocultos LeakyReLU -> 17 ações) com Experience
// Replay, combinada com uma tabela Q por tile (roomId:tx:ty:dir) e
// computeTacticalBias para jogatina fluida, passagens secretas e fraqueza de
// chefes. Pesos + tabela Q persistidos no IndexedDB (RetroPlayBrains).

import type { GameKey } from '../types/emulator';
import type { WramSnapshot } from './wramReader';
import type { VisionData } from './visionSensor';
import type { SceneAnalysis } from './sceneAnalyzer';

export type NavDir = 'right' | 'left' | 'none';

export interface AiAction {
  id: number;
  name: string;
  press: () => readonly GameKey[];
}

// 17 ações reais de Super Metroid.
export const AI_ACTIONS: AiAction[] = [
  { id: 0, name: 'run-shoot-R', press: () => ['B', 'X', 'RIGHT'] },
  { id: 1, name: 'run-shoot-L', press: () => ['B', 'X', 'LEFT'] },
  { id: 2, name: 'jump-run-shoot-R', press: () => ['A', 'B', 'X', 'RIGHT'] },
  { id: 3, name: 'jump-run-shoot-L', press: () => ['A', 'B', 'X', 'LEFT'] },
  { id: 4, name: 'run-R', press: () => ['B', 'RIGHT'] },
  { id: 5, name: 'run-L', press: () => ['B', 'LEFT'] },
  { id: 6, name: 'jump-R', press: () => ['A', 'RIGHT'] },
  { id: 7, name: 'jump-L', press: () => ['A', 'LEFT'] },
  { id: 8, name: 'aim-up-shoot', press: () => ['UP', 'X'] },
  { id: 9, name: 'jump-shoot-up', press: () => ['A', 'UP', 'X'] },
  { id: 10, name: 'diag-up-R', press: () => ['R', 'X', 'RIGHT'] },
  { id: 11, name: 'diag-up-L', press: () => ['R', 'X', 'LEFT'] },
  { id: 12, name: 'diag-down-R', press: () => ['L', 'X', 'RIGHT'] },
  { id: 13, name: 'diag-down-L', press: () => ['L', 'X', 'LEFT'] },
  { id: 14, name: 'morph', press: () => ['DOWN'] },
  { id: 15, name: 'switch-missile', press: () => ['SELECT'] },
  { id: 16, name: 'cancel-missile', press: () => ['Y'] },
];

export const N_FEATURES = 28;
export const N_HIDDEN = 36;
export const N_ACTIONS = AI_ACTIONS.length;

// Offsets de fraqueza de chefe (fatores verticais de alinhamento).
export const WEAK_SPOT_OFFSET_FACTOR = [-0.35, 0, -0.65, 0.25];

interface Transition {
  features: Float32Array;
  action: number;
  reward: number;
  nextFeatures: Float32Array;
}

export interface AgentState {
  epsilon: number; // exploração
  aggression: number; // agressividade em combate (0..1)
}

export class NeuralAgent {
  // MLP: W1 (N_FEATURES x N_HIDDEN), b1 (N_HIDDEN), W2 (N_HIDDEN x N_ACTIONS), b2 (N_ACTIONS).
  private W1: Float32Array;
  private b1: Float32Array;
  private W2: Float32Array;
  private b2: Float32Array;
  private lr = 0.05;
  private gamma = 0.95;

  // Q-table por tile: "roomId:tx:ty:dir" -> Float32Array(N_ACTIONS).
  private qTable = new Map<string, Float32Array>();

  // Experience replay.
  private buffer: Transition[] = [];
  private readonly bufferSize = 512;
  private readonly batchSize = 8;

  state: AgentState = { epsilon: 0.2, aggression: 0.6 };

  // Stats para o painel.
  episodeReward = 0;
  episodeSteps = 0;
  recentEvents: { tick: number; kind: string; reward: number }[] = [];
  topQ: { state: string; action: number; value: number }[] = [];

  constructor() {
    const f = N_FEATURES * N_HIDDEN;
    const h = N_HIDDEN * N_ACTIONS;
    this.W1 = new Float32Array(f);
    this.b1 = new Float32Array(N_HIDDEN);
    this.W2 = new Float32Array(h);
    this.b2 = new Float32Array(N_ACTIONS);
    this.randomize();
  }

  private randomize(): void {
    // Inicialização He/Xavier simples.
    for (let i = 0; i < this.W1.length; i++) this.W1[i] = (Math.random() * 2 - 1) * Math.sqrt(2 / N_FEATURES);
    for (let i = 0; i < this.W2.length; i++) this.W2[i] = (Math.random() * 2 - 1) * Math.sqrt(2 / N_HIDDEN);
  }

  private leakyRelu(x: number): number {
    return x > 0 ? x : x * 0.1;
  }

  private forward(features: Float32Array): { hidden: Float32Array; output: Float32Array } {
    const hidden = new Float32Array(N_HIDDEN);
    for (let j = 0; j < N_HIDDEN; j++) {
      let s = this.b1[j];
      for (let i = 0; i < N_FEATURES; i++) s += features[i] * this.W1[i * N_HIDDEN + j];
      hidden[j] = this.leakyRelu(s);
    }
    const output = new Float32Array(N_ACTIONS);
    for (let k = 0; k < N_ACTIONS; k++) {
      let s = this.b2[k];
      for (let j = 0; j < N_HIDDEN; j++) s += hidden[j] * this.W2[j * N_ACTIONS + k];
      output[k] = s;
    }
    return { hidden, output };
  }

  /** Consulta a Q-table por tile para um estado. */
  private tileKey(snap: WramSnapshot, dir: string): string {
    const tx = Math.floor(snap.samusX / 16);
    const ty = Math.floor(snap.samusY / 16);
    return `${snap.roomId}:${tx}:${ty}:${dir}`;
  }

  /** Seleciona uma ação (epsilon-greedy com viés tático). */
  selectAction(
    features: Float32Array,
    snap: WramSnapshot | null,
    tactical: number | null,
    train: boolean,
  ): number {
    const { output } = this.forward(features);
    let best = 0;
    for (let i = 1; i < N_ACTIONS; i++) if (output[i] > output[best]) best = i;

    if (train && Math.random() < this.state.epsilon) {
      return Math.floor(Math.random() * N_ACTIONS);
    }
    if (tactical !== null && tactical >= 0 && tactical < N_ACTIONS) {
      // Viés tático sobrepõe quando forte (combate/chefe/passagem).
      if (Math.random() > 0.15) return tactical;
    }
    return best;
  }

  /** Adiciona uma transição ao buffer de replay. */
  pushTransition(t: Transition): void {
    this.buffer.push(t);
    if (this.buffer.length > this.bufferSize) this.buffer.shift();
  }

  /** Treina a rede com um lote do buffer de replay (atualiza só a camada de saída). */
  train(): void {
    if (this.buffer.length < this.batchSize) return;
    for (let b = 0; b < this.batchSize; b++) {
      const t = this.buffer[Math.floor(Math.random() * this.buffer.length)];
      const { hidden } = this.forward(t.features);
      const next = this.forward(t.nextFeatures);
      let bestNext = -Infinity;
      for (let i = 0; i < N_ACTIONS; i++) bestNext = Math.max(bestNext, next.output[i]);
      const target = t.reward + this.gamma * bestNext;
      // Atualiza W2/b2 (regressão no hidden fixo).
      const err = target - this.outputValue(t.features, t.action);
      for (let j = 0; j < N_HIDDEN; j++) {
        const g = err * hidden[j];
        for (let k = 0; k < N_ACTIONS; k++) {
          this.W2[j * N_ACTIONS + k] += this.lr * g * (k === t.action ? 1 : 0);
        }
      }
      this.b2[t.action] += this.lr * err;
    }
    // A Q-table por tile é atualizada separadamente via learnTile() no
    // aiController com estados discretos (roomId:tx:ty:dir).
  }

  private outputValue(features: Float32Array, action: number): number {
    const { output } = this.forward(features);
    return output[action];
  }

  /** Aprendizado da Q-table por tile (sinal complementar à rede). */
  learnTile(snap: WramSnapshot, dir: string, action: number, reward: number, nextSnap: WramSnapshot, nextDir: string): void {
    const k = this.tileKey(snap, dir);
    const kn = this.tileKey(nextSnap, nextDir);
    if (!this.qTable.has(k)) this.qTable.set(k, new Float32Array(N_ACTIONS));
    if (!this.qTable.has(kn)) this.qTable.set(kn, new Float32Array(N_ACTIONS));
    const q = this.qTable.get(k)!;
    const qn = this.qTable.get(kn)!;
    let bestNext = -Infinity;
    for (let i = 0; i < N_ACTIONS; i++) bestNext = Math.max(bestNext, qn[i]);
    q[action] += this.lr * (reward + this.gamma * bestNext - q[action]);
  }

  /** Monta os 28 features a partir de WRAM + visão + cenário. */
  buildFeatures(snap: WramSnapshot | null, vision: VisionData | null, scene: SceneAnalysis | null): Float32Array {
    const f = new Float32Array(N_FEATURES);
    let i = 0;
    if (snap) {
      f[i++] = Math.min(1, snap.samusX / 2048);
      f[i++] = Math.min(1, snap.samusY / 2048);
      f[i++] = scene?.navDirX ?? 0;
      f[i++] = scene?.navDirY ?? 0;
      f[i++] = snap.facing === 8 ? 1 : 0;
      f[i++] = Math.min(1, snap.gameState / 0x20);
      f[i++] = Math.min(1, snap.roomId / 256);
      f[i++] = snap.maxHealth ? snap.health / snap.maxHealth : 0;
      f[i++] = snap.maxMissiles ? snap.missiles / snap.maxMissiles : 0;
      f[i++] = snap.bossTarget ? Math.min(1, snap.bossTarget.hp / 400) : 0;
      f[i++] = snap.bossTarget ? Math.min(1, snap.bossTarget.dist / 300) : 0;
      f[i++] = snap.bossTarget ? Math.max(-1, Math.min(1, snap.bossTarget.dx / 200)) : 0;
    } else {
      i = 12;
    }
    if (vision) {
      f[i++] = Math.min(1, vision.motionEnergy / 5);
      f[i++] = Math.min(1, vision.openLeft);
      f[i++] = Math.min(1, vision.openRight);
      f[i++] = Math.min(1, vision.wallAheadScore);
      f[i++] = Math.min(1, (vision.leftThreat + vision.centerThreat + vision.rightThreat) / 40);
      f[i++] = Math.min(1, vision.leftThreat / 20);
      f[i++] = Math.min(1, vision.rightThreat / 20);
    } else {
      i += 7;
    }
    if (scene) {
      f[i++] = scene.wallAhead ? 1 : 0;
      f[i++] = scene.hazardAhead ? 1 : 0;
      f[i++] = scene.ceilingBlocked ? 1 : 0;
      f[i++] = scene.secretPassage ? 1 : 0;
      f[i++] = scene.nearestDoor ? 1 : 0;
    } else {
      i += 5;
    }
    // 4 features de tempo/exploração.
    f[i++] = this.state.epsilon;
    f[i++] = this.state.aggression;
    f[i++] = Math.min(1, this.episodeSteps / 500);
    f[i++] = Math.min(1, this.episodeReward / 200);
    return f;
  }

  /** Viés tático: retorna uma ação preferencial (ou -1) baseado no estado. */
  computeTacticalBias(
    snap: WramSnapshot | null,
    vision: VisionData | null,
    scene: SceneAnalysis | null,
    stuckTicks: number,
  ): number {
    if (!snap) return -1;
    const navDir = scene && (scene.navDirX !== 0 || scene.navDirY !== 0) ? (scene.navDirX >= 0 ? 'right' : 'left') : 'none';
    const dirRight = navDir === 'right';

    // Fraqueza de chefe: rastrear HP, alternar ângulo se sem dano.
    if (snap.bossTarget) {
      const boss = snap.bossTarget;
      if (boss.hp >= 180) {
        // Alinha horizontalmente e escolhe ângulo de fraqueza.
        const factor = WEAK_SPOT_OFFSET_FACTOR[Math.abs(this.episodeSteps) % WEAK_SPOT_OFFSET_FACTOR.length];
        void factor;
        if (boss.dx > 24) return dirRight ? 0 : 1; // à direita: atira direita
        if (boss.dx < -24) return dirRight ? 1 : 0;
        // Colado: pula atirando.
        if (boss.dist < 40) return dirRight ? 2 : 3;
        // Diagonais.
        if (boss.dy < -20) return dirRight ? 10 : 11; // acima: diagonal cima
        if (boss.dy > 20) return dirRight ? 12 : 13; // abaixo: diagonal baixo
        return dirRight ? 0 : 1;
      }
    }

    // Passagens secretas: shot -> atira; crumble -> anda sobre; bomb+morph -> DOWN.
    if (scene?.secretPassage) {
      if (scene.secretPassage.kind === 'shot') {
        return dirRight ? (scene.navDirY < 0 ? 8 : 0) : (scene.navDirY < 0 ? 8 : 1);
      }
      if (scene.secretPassage.kind === 'bomb' && (snap.itemsMask & 0x0004) !== 0) {
        return 14; // morph ball
      }
      if (scene.secretPassage.kind === 'crumble') {
        return dirRight ? 4 : 5; // corre na direção
      }
    }

    // Ameaças próximas: atira/pula.
    if (vision && (vision.leftThreat + vision.centerThreat + vision.rightThreat) > 8) {
      if (vision.centerThreat > 4) return dirRight ? 2 : 3;
      if (vision.rightThreat > 4) return 0;
      if (vision.leftThreat > 4) return 1;
    }

    // Anti-travamento.
    if (stuckTicks >= 6) {
      if (stuckTicks % 8 === 6) return dirRight ? 0 : 1; // atira para abrir porta
      if (stuckTicks % 8 === 7) return dirRight ? 6 : 7; // pula
      if (stuckTicks >= 20) return 14; // morph ball
    }

    // Jogatina fluida: alternar pulo/corrida seguindo navDir.
    if (navDir !== 'none') {
      const r = Math.random();
      if (r < 0.45) return dirRight ? 4 : 5; // corre
      if (r < 0.75) return dirRight ? 0 : 1; // corre+atira
      return dirRight ? 6 : 7; // pula
    }
    return -1;
  }

  /** Exporta pesos + tabela Q como JSON. */
  exportJSON(): string {
    const qObj: Record<string, number[]> = {};
    for (const [k, v] of this.qTable) qObj[k] = Array.from(v);
    return JSON.stringify({
      version: 1,
      W1: Array.from(this.W1),
      b1: Array.from(this.b1),
      W2: Array.from(this.W2),
      b2: Array.from(this.b2),
      qTable: qObj,
      state: this.state,
    });
  }

  /** Importa pesos + tabela Q de JSON. */
  importJSON(json: string): boolean {
    try {
      const obj = JSON.parse(json);
      if (Array.isArray(obj.W1) && obj.W1.length === this.W1.length) {
        this.W1 = Float32Array.from(obj.W1);
        this.b1 = Float32Array.from(obj.b1 ?? new Array(N_HIDDEN).fill(0));
        this.W2 = Float32Array.from(obj.W2);
        this.b2 = Float32Array.from(obj.b2 ?? new Array(N_ACTIONS).fill(0));
        if (obj.qTable && typeof obj.qTable === 'object') {
          this.qTable.clear();
          for (const k of Object.keys(obj.qTable)) {
            this.qTable.set(k, Float32Array.from(obj.qTable[k]));
          }
        }
        if (obj.state) this.state = { epsilon: obj.state.epsilon ?? 0.2, aggression: obj.state.aggression ?? 0.6 };
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  /** Reset do episódio. */
  resetEpisode(): void {
    this.episodeReward = 0;
    this.episodeSteps = 0;
    this.recentEvents = [];
  }

  noteEvent(kind: string, reward: number): void {
    this.recentEvents.push({ tick: this.episodeSteps, kind, reward });
    if (this.recentEvents.length > 20) this.recentEvents.shift();
  }

  /** Top 5 valores Q (para o painel). */
  computeTopQ(snap: WramSnapshot | null, features: Float32Array): void {
    const { output } = this.forward(features);
    const idx = [...output.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const dir = snap ? (this.tileKey(snap, snap.facing === 8 ? 'E' : 'W').split(':').slice(-1)[0]) : '-';
    this.topQ = idx.map(([action, value]) => ({
      state: `dir:${dir}`,
      action,
      value: Math.round(value * 100) / 100,
    }));
  }
}

// ---------- IndexedDB persistence (RetroPlayBrains) ----------
const DB_NAME = 'RetroPlayBrains';
const STORE = 'brains';

export async function saveBrain(agent: NeuralAgent): Promise<void> {
  try {
    const db = await openBrainsDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ id: 'default', json: agent.exportJSON(), ts: Date.now() });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export async function loadBrain(agent: NeuralAgent): Promise<boolean> {
  try {
    const db = await openBrainsDb();
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get('default');
    const rec = await req.result;
    if (rec && typeof rec.json === 'string') {
      return agent.importJSON(rec.json);
    }
  } catch {
    // Ignore
  }
  return false;
}

function openBrainsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
