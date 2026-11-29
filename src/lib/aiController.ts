import { sendGameInput } from './emulatorBridge';
import type { GameKey } from '../types/emulator';

/**
 * Controlador de IA que joga o jogo no navegador.
 *
 * Como o EmulatorJS não expomos a RAM do jogo para o lado cliente, a IA usa
 * a **visão por framebuffer**: captura o canvas do emulador, reduz a uma
 * grade coarse de luminância e usa como estado. A decisão é feita por
 * Q-learning online (exploração + recompensa por movimento e por estados
 * novos), rodando em loop com frame skipping.
 */

// Esquema de controles definido pelo usuário (XFUSION - CONTROLLER SETTING):
//   Atirar: X | Pular: A | Correr: B | Selecionar Item: SELECT
//   Cancelar Item: Y | Mirar para Cima: R | Mirar para Baixo: L
// Direcional (UP/DOWN/LEFT/RIGHT) + START são os controles de navegação padrão.
type Action = { name: string; keys: Exclude<GameKey, 'NONE'>[] };

const ACTIONS: Action[] = [
  // Movimento
  { name: 'mover-cima', keys: ['UP'] },
  { name: 'mover-baixo', keys: ['DOWN'] },
  { name: 'mover-esquerda', keys: ['LEFT'] },
  { name: 'mover-direita', keys: ['RIGHT'] },
  // Ações do XFUSION
  { name: 'atirar', keys: ['X'] },
  { name: 'pular', keys: ['A'] },
  { name: 'correr', keys: ['B'] },
  { name: 'selecionar-item', keys: ['SELECT'] },
  { name: 'cancelar-item', keys: ['Y'] },
  { name: 'mira-cima', keys: ['R'] },
  { name: 'mira-baixo', keys: ['L'] },
  // Combinações úteis (movimento + ação)
  { name: 'mover-direita-atirar', keys: ['RIGHT', 'X'] },
  { name: 'mover-esquerda-atirar', keys: ['LEFT', 'X'] },
  { name: 'pular-atirar', keys: ['A', 'X'] },
  { name: 'correr-direita', keys: ['RIGHT', 'B'] },
  { name: 'correr-esquerda', keys: ['LEFT', 'B'] },
  // Controles auxiliares
  { name: 'iniciar', keys: ['START'] },
  { name: 'pausa', keys: [] },
];

const GRID_W = 12;
const GRID_H = 10;
const DECISION_MS = 300; // intervalo entre decisões (~18 frames)

export class AiController {
  private q = new Map<string, Float32Array>();
  private prevGrid: Uint8Array | null = null;
  private timer: number | null = null;
  private currentKeys: Exclude<GameKey, 'NONE'>[] = [];
  private readonly eps = 0.35;
  private readonly alpha = 0.3;
  private readonly gamma = 0.9;
  private decisions = 0;
  private onStats?: (stats: AiStats) => void;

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
    // O canvas do EmulatorJS é WebGL. Não se adquire contexto 2D nele (retorna
    // null). Pinta-se esse canvas WebGL num canvas offscreen 2D e lê-se os
    // pixels daí. Funciona porque o bridge define preserveDrawingBuffer: true.
    const off = document.createElement('canvas');
    off.width = GRID_W;
    off.height = GRID_H;
    const offCtx = off.getContext('2d');
    if (!offCtx) return null;
    try {
      offCtx.drawImage(canvas, 0, 0, GRID_W, GRID_H);
    } catch {
      return null;
    }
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
    const state = this.gridKey(grid);

    // Recompensa: movimento (diferença de frame) + bônus por estado novo
    let reward = 0;
    if (this.prevGrid) {
      let diff = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] !== this.prevGrid[i]) diff++;
      reward = (diff / grid.length) * 10;
      if (diff === 0) reward -= 1;
    }
    if (!this.q.has(state)) reward += 5; // incentiva explorar estados novos
    this.prevGrid = grid;

    // Atualiza Q da decisão anterior
    if (this.lastState !== null && this.lastAction !== null) {
      const row = this.qFor(this.lastState);
      const nextRow = this.qFor(state);
      let bestNext = -Infinity;
      for (let i = 0; i < nextRow.length; i++) bestNext = Math.max(bestNext, nextRow[i]);
      row[this.lastAction] += this.alpha * (reward + this.gamma * bestNext - row[this.lastAction]);
    }

    // Escolhe ação (epsilon-greedy)
    this.lastState = state;
    this.lastAction = this.chooseAction(state);
    this.applyAction(ACTIONS[this.lastAction].keys);
    this.decisions++;

    if (this.onStats) {
      this.onStats({
        active: true,
        decisions: this.decisions,
        states: this.q.size,
        lastAction: ACTIONS[this.lastAction].name,
      });
    }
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
}
