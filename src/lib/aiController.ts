import { sendGameInput } from './emulatorBridge';
import type { GameKey } from '../types/emulator';

/**
 * Controlador de IA que joga o jogo no navegador.
 *
 * O EmulatorJS não expõe a RAM do jogo para o lado cliente, então a IA usa
 * visão por framebuffer: grade coarse de luminância para o Q-learning online
 * + leitura de pixel do HUD (barra de energia, flashes de dano, banners
 * claros de item) para aplicar as táticas observadas no jogador humano:
 *
 *  * HP baixo → modo defensivo: pula, atira e recua (kite como no chefe).
 *  * Banner/barra crescendo → item coletado; em seguida volta a explorar.
 *  * Travamento na mesma imagem → abre o mapa (START) e quebra o loop.
 *  * Usa Morfosfera (DOWN+B) e troca de slot (SELECT) periodicamente,
 *    como o humano faz nos dutos e no combate.
 *  * Recompensa extra por estados novos (exploração sempre em frente).
 */

type Action = { name: string; keys: Exclude<GameKey, 'NONE'>[] };

const ACTIONS: Action[] = [
  { name: 'up', keys: ['UP'] },
  { name: 'down', keys: ['DOWN'] },
  { name: 'left', keys: ['LEFT'] },
  { name: 'right', keys: ['RIGHT'] },
  { name: 'a', keys: ['A'] },
  { name: 'b', keys: ['B'] },
  { name: 'x', keys: ['X'] },
  { name: 'y', keys: ['Y'] },
  { name: 'run-jump', keys: ['RIGHT', 'B'] },
  { name: 'back-fire', keys: ['LEFT', 'A'] },
  { name: 'morph', keys: ['DOWN', 'B'] },
  { name: 'select', keys: ['SELECT'] },
  { name: 'up-jump', keys: ['UP', 'B'] },
  { name: 'idle', keys: [] },
  { name: 'start', keys: ['START'] },
];

const GRID_W = 12;
const GRID_H = 10;
const DECISION_MS = 300; // intervalo entre decisões (~18 frames)

interface HudReadout {
  green: number;
  red: number;
  brightTop: number;
  greenRatio: number;
}

export class AiController {
  private q = new Map<string, Float32Array>();
  private prevGrid: Uint8Array | null = null;
  private lastGridKey: string | null = null;
  private repeatGrid = 0;
  private timer: number | null = null;
  private currentKeys: Exclude<GameKey, 'NONE'>[] = [];
  private readonly eps = 0.35;
  private readonly alpha = 0.3;
  private readonly gamma = 0.9;
  private decisions = 0;
  private onStats?: (stats: AiStats) => void;

  // Telemetria humana
  private prevHud: HudReadout | null = null;
  private maxGreen = 24;
  private pickups = 0;
  private pickupPulse = 0;
  private lowHpTicks = 0;
  private morphTicks = 0;
  private selectTicks = 0;
  private mapOpens = 0;
  private stagnations = 0;
  private defensiveUntil = 0;
  private defensiveTick = 0;
  private mapPending = 0;

  constructor(onStats?: (stats: AiStats) => void) {
    this.onStats = onStats;
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => this.decide(), DECISION_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.releaseAll();
  }

  private releaseAll(): void {
    for (const key of this.currentKeys) sendGameInput(key, false);
    this.currentKeys = [];
  }

  private captureGrid(): Uint8Array | null {
    const canvas = document.querySelector<HTMLCanvasElement>('#emulator canvas');
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const off = document.createElement('canvas');
    off.width = GRID_W;
    off.height = GRID_H;
    const offCtx = off.getContext('2d');
    if (!offCtx) return null;
    offCtx.drawImage(canvas, 0, 0, GRID_W, GRID_H);
    const img = offCtx.getImageData(0, 0, GRID_W, GRID_H);
    const grid = new Uint8Array(GRID_W * GRID_H);
    for (let i = 0; i < grid.length; i++) {
      const r = img.data[i * 4];
      const g = img.data[i * 4 + 1];
      const b = img.data[i * 4 + 2];
      // luminância escalada para 0..15 (4 bits)
      grid[i] = Math.min(15, Math.round(((r + g + b) / 3 / 17)));
    }
    return grid;
  }

  /**
   * Lê o HUD pelo framebuffer: faixa verde da barra de energia, flashes
   * vermelhos de dano e faixa superior clara (banner de item adquirido).
   */
  private captureHud(): HudReadout | null {
    const canvas = document.querySelector<HTMLCanvasElement>('#emulator canvas');
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.getImageData(0, 0, w, h);
    const topRows = Math.max(4, Math.floor(h * 0.1));
    let green = 0;
    let red = 0;
    let brightTop = 0;
    let totalTop = 0;
    for (let y = 0; y < topRows; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = img.data[i];
        const g = img.data[i + 1];
        const b = img.data[i + 2];
        if (g > 90 && g > r + 25 && g > b + 25) green++;
        if (r > 120 && r > g + 40 && r > b + 40) red++;
        if (r + g + b > 520) brightTop++;
        totalTop++;
      }
    }
    return { green, red, brightTop, greenRatio: green / Math.max(1, totalTop) };
  }

  private gridKey(grid: Uint8Array): string {
    let s = '';
    for (let i = 0; i < grid.length; i++) s += grid[i].toString(16);
    return s;
  }

  private qFor(state: string): Float32Array {
    let row = this.q.get(state);
    if (!row) {
      row = new Float32Array(ACTIONS.length);
      this.q.set(state, row);
    }
    return row;
  }

  private decide(): void {
    const grid = this.captureGrid();
    if (!grid) return;
    const hud = this.captureHud();
    const state = this.gridKey(grid);

    // Recompensa: movimento (diferença de frame) + bônus por estado novo
    let reward = 0;
    if (this.prevGrid) {
      let diff = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] !== this.prevGrid[i]) diff++;
      reward = (diff / grid.length) * 10;
      if (diff === 0) reward -= 1;
    }
    if (!this.q.has(state)) reward += 5; // explora estados novos

    // Recompensas ligadas ao HUD humano
    if (hud) {
      this.maxGreen = Math.max(this.maxGreen, hud.green);
      if (this.prevHud) {
        const dh = hud.greenRatio - this.prevHud.greenRatio;
        if (dh > 0.015) reward += 8; // energia recuperada / tanque
        if (hud.red > this.prevHud.red * 1.4 && hud.red > 12) reward -= 6; // dano
        if (hud.brightTop > this.prevHud.brightTop * 1.5 + 8 && this.prevHud.brightTop > 4) {
          reward += 12; // banner de item (Mísseis/Morfosfera/Energia)
          this.pickups++;
          this.pickupPulse = 3;
        }
      }
      this.prevHud = hud;
    }
    this.prevGrid = grid;

    // Contagem de repetição da imagem (loop travado)
    if (this.lastGridKey === state) this.repeatGrid++;
    else this.repeatGrid = 0;
    this.lastGridKey = state;

    // Atualiza Q da decisão anterior
    if (this.lastState !== null && this.lastAction !== null) {
      const row = this.qFor(this.lastState);
      const nextRow = this.qFor(state);
      let bestNext = -Infinity;
      for (let i = 0; i < nextRow.length; i++) bestNext = Math.max(bestNext, nextRow[i]);
      row[this.lastAction] += this.alpha * (reward + this.gamma * bestNext - row[this.lastAction]);
    }

    // Escolhe ação (epsilon-greedy) + sobreposição de tática humana
    this.lastState = state;
    this.lastAction = this.chooseHumanAction(hud);
    this.applyAction(ACTIONS[this.lastAction].keys);
    this.decisions++;

    if (this.onStats) {
      this.onStats({
        active: true,
        decisions: this.decisions,
        states: this.q.size,
        lastAction: ACTIONS[this.lastAction].name,
        hpRatio: hud ? Math.min(1, hud.green / this.maxGreen) : 1,
        pickups: this.pickups,
        lowHpTicks: this.lowHpTicks,
        morphTicks: this.morphTicks,
        selectTicks: this.selectTicks,
        mapOpens: this.mapOpens,
        stagnations: this.stagnations,
      });
    }
  }

  /**
   * Camada humana sobre o Q-learning: prioridade fuga/sobrevivência >
   * consulta de mapa no loop > uso de Morfosfera/SELECT > política Q.
   */
  private chooseHumanAction(hud: HudReadout | null): number {
    const hpRatio = hud ? Math.min(1, hud.green / this.maxGreen) : 1;

    if (this.defensiveUntil > 0) {
      // Kite de chefe: pulo, tiro, recuar atirando, corrida-pulo em rotação
      const pool = [5, 4, 9, 8];
      const idx = pool[this.defensiveTick % pool.length];
      this.defensiveTick++;
      this.defensiveUntil--;
      this.lowHpTicks++;
      return idx;
    }

    if (this.mapPending > 0) {
      this.mapPending--;
      this.mapOpens++;
      return 14; // START: mapa consultado, como no fim do vídeo humano
    }

    if (hud && hpRatio < 0.25 && hud.green > 0) {
      this.defensiveUntil = 6;
      this.lowHpTicks++;
      return 5;
    }

    if (this.repeatGrid >= 6) {
      this.stagnations++;
      this.repeatGrid = 0;
      this.mapPending = 2;
      return 14;
    }

    if (this.decisions > 0 && this.decisions % 38 === 0) {
      this.morphTicks++;
      return 10; // DOWN+B: Morfosfera nos dutos
    }
    if (this.decisions % 44 === 0) {
      this.selectTicks++;
      return 11; // SELECT: troca de slot de arma
    }

    let actionIdx = this.chooseAction(this.lastState ?? '');
    if (this.pickupPulse > 0) {
      this.pickupPulse--;
      if (actionIdx === 13) actionIdx = 3; // após coleta, voltar a explorar
    }
    return actionIdx;
  }

  private chooseAction(state: string): number {
    const row = this.qFor(state);
    if (Math.random() < this.eps) return Math.floor(Math.random() * row.length);
    let best = 0;
    for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
    return best;
  }

  private applyAction(keys: Exclude<GameKey, 'NONE'>[]): void {
    this.releaseAll();
    for (const key of keys) sendGameInput(key, true);
    this.currentKeys = keys;
  }

  private lastState: string | null = null;
  private lastAction: number | null = null;
}

export interface AiStats {
  active: boolean;
  decisions: number;
  states: number;
  lastAction: string;
  hpRatio: number;
  pickups: number;
  lowHpTicks: number;
  morphTicks: number;
  selectTicks: number;
  mapOpens: number;
  stagnations: number;
}
