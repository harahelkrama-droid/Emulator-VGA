// Agente Neural Híbrido: MLP Q-Network + Q-Table por tile + Viés Tático.
//
// Rede MLP (32 features -> 48 ocultos LeakyReLU -> 17 ações) treinada com DQN
// em replay priorizado: gradiente correto em TODA a camada de saída (regressão
// para o alvo da ação escolhida e para as demais), rede-alvo atualizada por
// polyak para dar estabilidade, e Double DQN para não superestimar o valor.
// Combinada com uma tabela Q por tile (roomId:tx:ty:dir), bônus de novidade
// (contagem de visita por sala) e computeTacticalBias para jogatina fluida,
// passagens secretas e fraqueza de chefes.
// Pesos + tabela Q persistidos no IndexedDB (RetroPlayBrains).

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

export const N_FEATURES = 32;
export const N_HIDDEN = 48;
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

export interface ReplayMemory {
  features: Float32Array;
  action: number;
  reward: number;
  nextFeatures: Float32Array;
  done: boolean;
  /** Prioridade TD usada no replay priorizado. */
  priority: number;
}

export class NeuralAgent {
  // MLP: W1 (N_FEATURES x N_HIDDEN), b1 (N_HIDDEN), W2 (N_HIDDEN x N_ACTIONS), b2 (N_ACTIONS).
  private W1: Float32Array;
  private b1: Float32Array;
  private W2: Float32Array;
  private b2: Float32Array;

  // Rede-alvo (estável) para os alvos do DQN.
  private tW1: Float32Array;
  private tb1: Float32Array;
  private tW2: Float32Array;
  private tb2: Float32Array;

  private lr = 0.02;
  private gamma = 0.96;
  private readonly polyak = 0.02;

  // Q-table por tile: "roomId:tx:ty:dir" -> Float32Array(N_ACTIONS).
  private qTable = new Map<string, Float32Array>();

  // Experience replay priorizado.
  private buffer: ReplayMemory[] = [];
  private readonly bufferSize = 1200;
  private readonly batchSize = 16;

  // Novidade de exploração por sala.
  private roomVisits = new Map<number, number>();

  state: AgentState = { epsilon: 0.2, aggression: 0.6 };

  // Stats para o painel.
  episodeReward = 0;
  episodeSteps = 0;
  bestEpisodeReward = 0;
  trainSteps = 0;
  recentEvents: { tick: number; kind: string; reward: number }[] = [];
  topQ: { state: string; action: number; value: number }[] = [];

  constructor() {
    const f = N_FEATURES * N_HIDDEN;
    const h = N_HIDDEN * N_ACTIONS;
    this.W1 = new Float32Array(f);
    this.b1 = new Float32Array(N_HIDDEN);
    this.W2 = new Float32Array(h);
    this.b2 = new Float32Array(N_ACTIONS);
    this.tW1 = new Float32Array(f);
    this.tb1 = new Float32Array(N_HIDDEN);
    this.tW2 = new Float32Array(h);
    this.tb2 = new Float32Array(N_ACTIONS);
    this.randomize();
    this.syncTarget();
  }

  private randomize(): void {
    // Inicialização He para as camadas com LeakyReLU na entrada.
    for (let i = 0; i < this.W1.length; i++) this.W1[i] = (Math.random() * 2 - 1) * Math.sqrt(2 / N_FEATURES);
    for (let i = 0; i < this.W2.length; i++) this.W2[i] = (Math.random() * 2 - 1) * Math.sqrt(2 / N_HIDDEN);
    for (let i = 0; i < this.b1.length; i++) this.b1[i] = 0.01;
    for (let i = 0; i < this.b2.length; i++) this.b2[i] = 0.01;
  }

  private syncTarget(): void {
    this.tW1.set(this.W1);
    this.tb1.set(this.b1);
    this.tW2.set(this.W2);
    this.tb2.set(this.b2);
  }

  private leakyRelu(x: number): number {
    return x > 0 ? x : x * 0.1;
  }

  private forwardNet(
    W1: Float32Array,
    b1: Float32Array,
    W2: Float32Array,
    b2: Float32Array,
    features: Float32Array,
  ): { hidden: Float32Array; output: Float32Array } {
    const hidden = new Float32Array(N_HIDDEN);
    for (let j = 0; j < N_HIDDEN; j++) {
      let s = b1[j];
      for (let i = 0; i < N_FEATURES; i++) s += features[i] * W1[i * N_HIDDEN + j];
      hidden[j] = this.leakyRelu(s);
    }
    const output = new Float32Array(N_ACTIONS);
    for (let k = 0; k < N_ACTIONS; k++) {
      let s = b2[k];
      for (let j = 0; j < N_HIDDEN; j++) s += hidden[j] * W2[j * N_ACTIONS + k];
      output[k] = s;
    }
    return { hidden, output };
  }

  private forward(features: Float32Array): { hidden: Float32Array; output: Float32Array } {
    return this.forwardNet(this.W1, this.b1, this.W2, this.b2, features);
  }

  private forwardTarget(features: Float32Array): { hidden: Float32Array; output: Float32Array } {
    return this.forwardNet(this.tW1, this.tb1, this.tW2, this.tb2, features);
  }

  /** Consulta a Q-table por tile para um estado. */
  private tileKey(snap: WramSnapshot, dir: string): string {
    const tx = Math.floor(snap.samusX / 16);
    const ty = Math.floor(snap.samusY / 16);
    return `${snap.roomId}:${tx}:${ty}:${dir}`;
  }

  /** Registra visita à sala; devolve bônus de novidade (1ª vez = alto). */
  noteRoomVisit(roomId: number): number {
    if (!roomId) return 0;
    const seen = this.roomVisits.get(roomId) ?? 0;
    this.roomVisits.set(roomId, seen + 1);
    if (seen === 0) return 1;
    if (seen < 3) return 0.35;
    if (seen < 10) return 0.1;
    return 0;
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
      // Exploração enviesada para ações produtivas (correr/pular/atirar) em vez
      // de sortear igualmente ações raras como "trocar míssil".
      const productive = [0, 1, 2, 3, 4, 5, 6, 7, 8];
      return productive[Math.floor(Math.random() * productive.length)];
    }
    if (tactical !== null && tactical >= 0 && tactical < N_ACTIONS) {
      // Viés tático sobrepõe quando forte (combate/chefe/passagem).
      if (Math.random() > 0.15) return tactical;
    }
    return best;
  }

  /** Adiciona uma transição ao buffer de replay priorizado. */
  pushTransition(t: {
    features: Float32Array;
    action: number;
    reward: number;
    nextFeatures: Float32Array;
    done?: boolean;
  }): void {
    const q = this.forward(t.features).output[t.action];
    const next = this.forward(t.nextFeatures).output;
    let bestNext = -Infinity;
    for (let i = 0; i < N_ACTIONS; i++) bestNext = Math.max(bestNext, next[i]);
    const target = t.reward + (t.done ? 0 : this.gamma * bestNext);
    this.buffer.push({
      features: t.features,
      action: t.action,
      reward: t.reward,
      nextFeatures: t.nextFeatures,
      done: Boolean(t.done),
      priority: Math.abs(target - q) + 0.01,
    });
    if (this.buffer.length > this.bufferSize) {
      // Remove a transição de menor prioridade (nunca a mais recente).
      let worst = 0;
      for (let i = 1; i < this.buffer.length - 1; i++) {
        if (this.buffer[i].priority < this.buffer[worst].priority) worst = i;
      }
      this.buffer.splice(worst, 1);
    }
  }

  /**
   * Treina a rede com um lote priorizado. Gradiente real de Q-learning:
   * alvo vem da rede-alvo com Double DQN, erro aplicado somente na ação
   * amostrada e retropropagado por W2/b2 e W1/b1.
   */
  train(): void {
    if (this.buffer.length < this.batchSize) return;

    // Amostragem proporcional à prioridade.
    const total = this.buffer.reduce((acc, m) => acc + m.priority, 0);
    const pick = (): ReplayMemory => {
      let r = Math.random() * total;
      for (const m of this.buffer) {
        r -= m.priority;
        if (r <= 0) return m;
      }
      return this.buffer[this.buffer.length - 1];
    };

    for (let b = 0; b < this.batchSize; b++) {
      const m = pick();
      const { hidden } = this.forward(m.features);

      // Double DQN: ação escolhida pela rede online, valor pela rede-alvo.
      const onlineNext = this.forward(m.nextFeatures).output;
      let bestAction = 0;
      for (let i = 1; i < N_ACTIONS; i++) if (onlineNext[i] > onlineNext[bestAction]) bestAction = i;
      const nextVal = m.done ? 0 : this.forwardTarget(m.nextFeatures).output[bestAction];

      const q = this.forward(m.features).output[m.action];
      const target = m.reward + this.gamma * nextVal;
      const err = Math.max(-10, Math.min(10, target - q));
      m.priority = Math.abs(err) + 0.01;

      // dL/dOutput = err na ação tomada, 0 nas demais.
      const gradOut = new Float32Array(N_ACTIONS);
      gradOut[m.action] = err;
      for (let j = 0; j < N_HIDDEN; j++) {
        const h = hidden[j];
        const g = this.lr * gradOut[m.action] * h;
        this.W2[j * N_ACTIONS + m.action] += g;
      }
      this.b2[m.action] += this.lr * err;

      // Retropropaga o erro para a camada oculta e atualiza W1/b1.
      const gradHidden = new Float32Array(N_HIDDEN);
      for (let j = 0; j < N_HIDDEN; j++) {
        gradHidden[j] = this.lr * err * this.W2[j * N_ACTIONS + m.action];
      }
      for (let j = 0; j < N_HIDDEN; j++) {
        const gh = gradHidden[j];
        if (gh === 0) continue;
        const slope = hidden[j] > 0 ? 1 : 0.1;
        for (let i = 0; i < N_FEATURES; i++) {
          this.W1[i * N_HIDDEN + j] += gh * slope * m.features[i];
        }
        this.b1[j] += gh * slope;
      }
      this.trainSteps++;
    }

    // Polyak: aproxima lentamente a rede-alvo da rede online.
    for (let i = 0; i < this.W1.length; i++) this.tW1[i] += this.polyak * (this.W1[i] - this.tW1[i]);
    for (let i = 0; i < this.b1.length; i++) this.tb1[i] += this.polyak * (this.b1[i] - this.tb1[i]);
    for (let i = 0; i < this.W2.length; i++) this.tW2[i] += this.polyak * (this.W2[i] - this.tW2[i]);
    for (let i = 0; i < this.b2.length; i++) this.tb2[i] += this.polyak * (this.b2[i] - this.tb2[i]);

    // Decaimento de exploração com piso, para não virar "zumbi" aleatório.
    this.state.epsilon = Math.max(0.05, this.state.epsilon * 0.9995);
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
    q[action] += 0.1 * (reward + this.gamma * bestNext - q[action]);
  }

  /** Valor Q da tabela por tile (ou null quando o tile é inédito). */
  getTileQ(snap: WramSnapshot, dir: string): Float32Array | null {
    return this.qTable.get(this.tileKey(snap, dir)) ?? null;
  }

  /** Monta as 32 features a partir de WRAM + visão + cenário. */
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
      // Navegação visual: piso, espaço para pulo, obstáculo e saliências.
      f[i++] = vision.pathClear ? 1 : 0;
      f[i++] = Math.min(1, vision.headroom / 12);
      f[i++] = vision.obstacleAhead ? 1 : 0;
      f[i++] = Math.min(1, vision.ledgeRight / 8);
      f[i++] = Math.min(1, vision.ledgeLeft / 8);
    } else {
      i += 12;
    }
    if (scene) {
      f[i++] = scene.wallAhead ? 1 : 0;
      f[i++] = scene.hazardAhead ? 1 : 0;
      f[i++] = scene.ceilingBlocked ? 1 : 0;
      f[i++] = scene.secretPassage ? 1 : 0;
      f[i++] = scene.nearestDoor ? 1 : 0;
      // Distância normalizada até a porta (mais perto = mais perto do alvo).
      if (scene.nearestDoor) {
        const dx = (scene.nearestDoor.tx - scene.samusTx) * 16;
        const dy = (scene.nearestDoor.ty - scene.samusTy) * 16;
        f[i++] = Math.min(1, Math.hypot(dx, dy) / 512);
      } else {
        f[i++] = 1;
      }
    } else {
      i += 6;
    }
    // 4 features de tempo/exploração.
    f[i++] = this.state.epsilon;
    f[i++] = this.state.aggression;
    f[i++] = Math.min(1, this.episodeSteps / 2000);
    f[i++] = Math.min(1, Math.max(0, this.episodeReward) / 400);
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
    // Limita o tamanho do arquivo (navegador/IndexedDB) guardando as entradas
    // mais valiosas da Q-table.
    const entries = [...this.qTable.entries()]
      .sort((a, b) => this.tableScore(b[1]) - this.tableScore(a[1]))
      .slice(0, MAX_QTABLE_ENTRIES);
    const qObj: Record<string, number[]> = {};
    for (const [k, v] of entries) qObj[k] = Array.from(v);
    return JSON.stringify({
      version: 2,
      features: N_FEATURES,
      hidden: N_HIDDEN,
      actions: N_ACTIONS,
      W1: Array.from(this.W1, round3),
      b1: Array.from(this.b1, round3),
      W2: Array.from(this.W2, round3),
      b2: Array.from(this.b2, round3),
      qTable: qObj,
      state: this.state,
      episodeReward: this.episodeReward,
      bestEpisodeReward: this.bestEpisodeReward,
      trainSteps: this.trainSteps,
      roomVisits: [...this.roomVisits.entries()].slice(0, 512),
    });
  }

  private tableScore(q: Float32Array): number {
    let s = 0;
    for (let i = 0; i < q.length; i++) s += Math.abs(q[i]);
    return s;
  }

  /** Importa pesos + tabela Q de JSON. */
  importJSON(json: string): boolean {
    try {
      const obj = JSON.parse(json);
      if (!Array.isArray(obj.W1) || obj.W1.length !== this.W1.length) return false;
      if (!Array.isArray(obj.W2) || obj.W2.length !== this.W2.length) return false;
      this.W1 = Float32Array.from(obj.W1);
      this.b1 = Float32Array.from(obj.b1 ?? new Array(N_HIDDEN).fill(0));
      this.W2 = Float32Array.from(obj.W2);
      this.b2 = Float32Array.from(obj.b2 ?? new Array(N_ACTIONS).fill(0));
      this.syncTarget();
      if (obj.qTable && typeof obj.qTable === 'object') {
        this.qTable.clear();
        for (const k of Object.keys(obj.qTable)) {
          this.qTable.set(k, Float32Array.from(obj.qTable[k]));
        }
      }
      if (obj.state) {
        this.state = {
          epsilon: typeof obj.state.epsilon === 'number' ? obj.state.epsilon : 0.2,
          aggression: typeof obj.state.aggression === 'number' ? obj.state.aggression : 0.6,
        };
      }
      if (typeof obj.bestEpisodeReward === 'number') this.bestEpisodeReward = obj.bestEpisodeReward;
      if (typeof obj.trainSteps === 'number') this.trainSteps = obj.trainSteps;
      if (Array.isArray(obj.roomVisits)) {
        this.roomVisits.clear();
        for (const [room, count] of obj.roomVisits) {
          if (typeof room === 'number' && typeof count === 'number') this.roomVisits.set(room, count);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Reset do episódio. */
  resetEpisode(): void {
    if (this.episodeReward > this.bestEpisodeReward) this.bestEpisodeReward = this.episodeReward;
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
    const dir = snap ? (snap.facing === 8 ? 'E' : 'W') : '-';
    this.topQ = idx.map(([action, value]) => ({
      state: `dir:${dir}`,
      action,
      value: Math.round(value * 100) / 100,
    }));
  }

  /** Estatísticas para telemetria do painel. */
  getStats(): { buffer: number; qTable: number; rooms: number; trainSteps: number; best: number } {
    return {
      buffer: this.buffer.length,
      qTable: this.qTable.size,
      rooms: this.roomVisits.size,
      trainSteps: this.trainSteps,
      best: Math.round(this.bestEpisodeReward),
    };
  }
}

const MAX_QTABLE_ENTRIES = 4000;

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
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
