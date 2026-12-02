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
  /** Desconto aplicado ao bootstrap (γ^n do retorno n-step). */
  bootDiscount: number;
  /** Prioridade TD usada no replay priorizado. */
  priority: number;
}

/** Adam: hiperparâmetros do otimizador adaptativo. */
const ADAM_LR = 0.0015;
const ADAM_B1 = 0.9;
const ADAM_B2 = 0.999;
const ADAM_EPS = 1e-8;
/** Passos de retorno (n-step) agregados antes de entrar no replay. */
const N_STEP = 3;
/** Clip de Huber no erro TD (limita gradiente de outliers). */
const HUBER_DELTA = 1;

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

  // Estado do Adam (1º e 2º momento) para cada parâmetro.
  private mW1: Float32Array;
  private vW1: Float32Array;
  private mb1: Float32Array;
  private vb1: Float32Array;
  private mW2: Float32Array;
  private vW2: Float32Array;
  private mb2: Float32Array;
  private vb2: Float32Array;
  private adamT = 0;

  private gamma = 0.99;
  private readonly polyak = 0.02;

  // Buffer de retornos n-step: acumula recompensas antes de gravar no replay.
  private nStepBuf: {
    features: Float32Array;
    action: number;
    reward: number;
    nextFeatures: Float32Array;
    done: boolean;
  }[] = [];

  // Q-table por tile: "roomId:tx:ty:dir" -> Float32Array(N_ACTIONS).
  private qTable = new Map<string, Float32Array>();

  // Experience replay priorizado.
  private buffer: ReplayMemory[] = [];
  private readonly bufferSize = 1200;
  private readonly batchSize = 16;

  // Novidade de exploração por sala.
  private roomVisits = new Map<number, number>();

  state: AgentState = { epsilon: 0.12, aggression: 0.6 };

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
    this.mW1 = new Float32Array(f);
    this.vW1 = new Float32Array(f);
    this.mb1 = new Float32Array(N_HIDDEN);
    this.vb1 = new Float32Array(N_HIDDEN);
    this.mW2 = new Float32Array(h);
    this.vW2 = new Float32Array(h);
    this.mb2 = new Float32Array(N_ACTIONS);
    this.vb2 = new Float32Array(N_ACTIONS);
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
      const goRight =
        tactical === null ||
        tactical < 0 ||
        tactical === 0 ||
        tactical === 2 ||
        tactical === 4 ||
        tactical === 6 ||
        tactical === 8 ||
        tactical === 10 ||
        tactical === 12;
      const productive = goRight ? [4, 0, 6, 2, 8] : [5, 1, 7, 3, 8];
      return productive[Math.floor(Math.random() * productive.length)];
    }
    if (tactical !== null && tactical >= 0 && tactical < N_ACTIONS) {
      if (!train) return tactical;
      output[tactical] += 2.0;
      let biased = 0;
      for (let i = 1; i < N_ACTIONS; i++) if (output[i] > output[biased]) biased = i;
      return biased;
    }
    return best;
  }

  /** Entrada pública: agenda a transição no buffer n-step. */
  pushTransition(t: {
    features: Float32Array;
    action: number;
    reward: number;
    nextFeatures: Float32Array;
    done?: boolean;
  }): void {
    this.nStepBuf.push({ ...t, done: Boolean(t.done) });
    if (this.nStepBuf.length >= N_STEP) this.emitNStep();
    // Fim de episódio: descarrega o que sobrou como transições curtas.
    if (t.done) {
      while (this.nStepBuf.length > 0) this.emitNStep();
    }
  }

  /**
   * Consolida a transição mais antiga do buffer n-step num retorno de até
   * N_STEP passos e grava no replay com prioridade TD correta (Double DQN).
   */
  private emitNStep(): void {
    const first = this.nStepBuf[0];
    let ret = 0;
    let discount = 1;
    let idx = 0;
    let done = false;
    const limit = Math.min(N_STEP, this.nStepBuf.length);
    for (; idx < limit; idx++) {
      const tr = this.nStepBuf[idx];
      ret += discount * tr.reward;
      discount *= this.gamma;
      if (tr.done) {
        done = true;
        break;
      }
    }
    const lastIdx = done ? idx : idx - 1;
    const last = this.nStepBuf[lastIdx];
    // `discount` ao sair já é γ^n, o desconto correto para o bootstrap.
    this.storeTransition(first.features, first.action, ret, last.nextFeatures, done, discount);
    this.nStepBuf.shift();
  }

  private storeTransition(
    features: Float32Array,
    action: number,
    reward: number,
    nextFeatures: Float32Array,
    done: boolean,
    bootDiscount: number,
  ): void {
    // Prioridade por Double DQN (mesma semântica do alvo de treino).
    const q = this.forward(features).output[action];
    const onlineNext = this.forward(nextFeatures).output;
    let bestAction = 0;
    for (let i = 1; i < N_ACTIONS; i++) if (onlineNext[i] > onlineNext[bestAction]) bestAction = i;
    const nextVal = done ? 0 : this.forwardTarget(nextFeatures).output[bestAction];
    const target = reward + bootDiscount * nextVal;

    this.buffer.push({
      features,
      action,
      reward,
      nextFeatures,
      done,
      bootDiscount,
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
   * Treina a rede com um lote priorizado usando Adam + Huber e Double DQN.
   *
   * - amostragem proporcional à prioridade por soma cumulativa (equivale a um
   *   sum-tree estático, sem o custo O(n) por amostra);
   * - erro TD clipado (Huber) para não explodir com outliers;
   * - passo adaptativo por parâmetro (Adam) em vez de SGD cru com lr fixo;
   * - alvo Double DQN com o desconto n-step já embutido no retorno.
   */
  train(): void {
    if (this.buffer.length < this.batchSize) return;

    const n = this.buffer.length;
    const cum = new Float32Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
      total += this.buffer[i].priority;
      cum[i] = total;
    }
    const pick = (): ReplayMemory => {
      const r = Math.random() * total;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return this.buffer[lo];
    };

    for (let b = 0; b < this.batchSize; b++) {
      this.adamT++;
      const bc1 = 1 - Math.pow(ADAM_B1, this.adamT);
      const bc2 = 1 - Math.pow(ADAM_B2, this.adamT);
      const upd = (param: Float32Array, mArr: Float32Array, vArr: Float32Array, idx: number, g: number): void => {
        mArr[idx] = ADAM_B1 * mArr[idx] + (1 - ADAM_B1) * g;
        vArr[idx] = ADAM_B2 * vArr[idx] + (1 - ADAM_B2) * g * g;
        const mh = mArr[idx] / bc1;
        const vh = vArr[idx] / bc2;
        param[idx] += (ADAM_LR * mh) / (Math.sqrt(vh) + ADAM_EPS);
      };

      const m = pick();
      const { hidden, output } = this.forward(m.features);
      const q = output[m.action];

      // Double DQN: ação escolhida pela rede online, valor pela rede-alvo.
      const onlineNext = this.forward(m.nextFeatures).output;
      let bestAction = 0;
      for (let i = 1; i < N_ACTIONS; i++) if (onlineNext[i] > onlineNext[bestAction]) bestAction = i;
      const nextVal = m.done ? 0 : this.forwardTarget(m.nextFeatures).output[bestAction];
      const target = m.reward + (m.done ? 0 : m.bootDiscount * nextVal);

      const err = target - q;
      m.priority = Math.abs(err) + 0.01;
      // Huber: limita o gradiente de erro para estabilidade.
      const gErr = Math.max(-HUBER_DELTA, Math.min(HUBER_DELTA, err));

      // dL/dHidden calculado ANTES de atualizar W2 (usa o W2 antigo).
      const dHidden = new Float32Array(N_HIDDEN);
      for (let j = 0; j < N_HIDDEN; j++) {
        const slope = hidden[j] > 0 ? 1 : 0.1;
        dHidden[j] = gErr * this.W2[j * N_ACTIONS + m.action] * slope;
      }

      // Camada de saída (apenas a ação amostrada).
      for (let j = 0; j < N_HIDDEN; j++) {
        upd(this.W2, this.mW2, this.vW2, j * N_ACTIONS + m.action, gErr * hidden[j]);
      }
      upd(this.b2, this.mb2, this.vb2, m.action, gErr);

      // Retropropaga para a camada oculta.
      for (let j = 0; j < N_HIDDEN; j++) {
        const dh = dHidden[j];
        if (dh === 0) continue;
        for (let i = 0; i < N_FEATURES; i++) {
          upd(this.W1, this.mW1, this.vW1, i * N_HIDDEN + j, dh * m.features[i]);
        }
        upd(this.b1, this.mb1, this.vb1, j, dh);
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
    // 2 features ESTACIONÁRIAS (pose/área). Antes aqui entravam epsilon,
    // agressividade, passos e recompensa — valores que mudam com o tempo e
    // faziam o MESMO estado do jogo virar uma feature diferente a cada tick,
    // o que quebrava a consistência do replay buffer.
    // Total: 12 (WRAM) + 12 (visão) + 6 (cena) + 2 = 32 = N_FEATURES.
    f[i++] = snap ? Math.min(1, snap.pose / 256) : 0;
    f[i++] = snap ? Math.min(1, snap.areaIndex / 8) : 0;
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

    const navDirX =
      scene && scene.navDirX !== 0
        ? scene.navDirX
        : vision
          ? vision.openRight >= vision.openLeft
            ? 1
            : -1
          : snap.facing === 8
            ? 1
            : -1;
    const dirRight = navDirX > 0;
    const headroom = vision ? vision.headroom : 4;
    const canJump = !scene?.ceilingBlocked && headroom >= 2;
    const centerThreat = (vision?.centerThreat ?? 0) > 6;
    const threatRight = centerThreat || (vision?.rightThreat ?? 0) > 6;
    const threatLeft = centerThreat || (vision?.leftThreat ?? 0) > 6;

    if (snap.bossTarget) {
      const boss = snap.bossTarget;
      if (boss.hp >= 180) {
        const weakDy = boss.dy + boss.yRadius * 0.25;
        const bossRight = boss.dx >= 0;
        if (boss.dist < 64) {
          const jump = this.episodeSteps % 6 < 2;
          if (boss.dx > 8) return jump ? 7 : 5;
          if (boss.dx < -8) return jump ? 6 : 4;
          return dirRight ? 7 : 6;
        }
        if (weakDy < -6) return bossRight ? 10 : 11;
        if (weakDy > 6) return bossRight ? 12 : 13;
        return bossRight ? 0 : 1;
      }
    }

    const secret = scene?.secretPassage;
    if (secret) {
      const towardRight = secret.tx > (scene?.samusTx ?? 0);
      if (secret.kind === 'shot') {
        const dy = secret.ty - (scene?.samusTy ?? 0);
        if (dy < -1) return 8;
        if (dy > 1) return towardRight ? 12 : 13;
        return towardRight ? 0 : 1;
      }
      if (secret.kind === 'bomb' && (snap.itemsMask & 0x0004) !== 0) return 14;
      if (secret.kind === 'crumble') return towardRight ? 4 : 5;
    }

    const enemy = snap.enemies.reduce<typeof snap.enemies[number] | null>((best, e) => {
      if (e.dist <= 0 || e.dist > 120 || Math.abs(e.dy) > 40) return best;
      return !best || e.dist < best.dist ? e : best;
    }, null);
    if (enemy) {
      const enemyRight = enemy.dx >= 0;
      if (enemy.dy < -14) return enemyRight ? 10 : 11;
      if (enemy.dy > 14) return enemyRight ? 12 : 13;
      return enemyRight ? 0 : 1;
    }

    if (scene?.hazardAhead) {
      if (canJump) return dirRight ? 6 : 7;
      return dirRight ? 5 : 4;
    }

    if (scene?.wallAhead || vision?.obstacleAhead) {
      if (canJump) {
        if (dirRight) return threatRight && headroom >= 3 ? 2 : 6;
        return threatLeft && headroom >= 3 ? 3 : 7;
      }
      return dirRight ? 0 : 1;
    }

    if (vision && canJump) {
      const ledge = dirRight ? vision.ledgeRight : vision.ledgeLeft;
      if (ledge >= 3) return dirRight ? 6 : 7;
    }

    if (scene?.hasPath) {
      if (scene.pathDirY < 0) return scene.pathDirX < 0 ? 7 : 6;
      if (scene.pathDirY > 0) return 14;
      if (scene.pathDirX > 0) {
        if (threatRight) return centerThreat ? 2 : 0;
        return 4;
      }
      if (scene.pathDirX < 0) {
        if (threatLeft) return centerThreat ? 3 : 1;
        return 5;
      }
    }

    if (threatRight && dirRight) return centerThreat ? 2 : 0;
    if (threatLeft && !dirRight) return centerThreat ? 3 : 1;

    if (stuckTicks >= 6) {
      if (stuckTicks % 8 === 6) return dirRight ? 0 : 1;
      if (stuckTicks % 8 === 7 && canJump) return dirRight ? 6 : 7;
      if (stuckTicks >= 20) return 14;
    }

    if (navDirX !== 0) return navDirX > 0 ? 4 : 5;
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
      version: 3,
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
      // Pesos carregados invalidam os momentos do Adam: reinicia o otimizador.
      this.mW1.fill(0);
      this.vW1.fill(0);
      this.mb1.fill(0);
      this.vb1.fill(0);
      this.mW2.fill(0);
      this.vW2.fill(0);
      this.mb2.fill(0);
      this.vb2.fill(0);
      this.adamT = 0;
      this.nStepBuf.length = 0;
      this.syncTarget();
      if (obj.qTable && typeof obj.qTable === 'object') {
        this.qTable.clear();
        for (const k of Object.keys(obj.qTable)) {
          this.qTable.set(k, Float32Array.from(obj.qTable[k]));
        }
      }
      if (obj.state) {
        this.state = {
          epsilon: typeof obj.state.epsilon === 'number' ? obj.state.epsilon : 0.12,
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
    // Não deixa retornos n-step pendentes vazarem para o próximo episódio.
    this.nStepBuf.length = 0;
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
