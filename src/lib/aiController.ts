import { sendGameInput } from './emulatorBridge';
import type { GameKey } from '../types/emulator';

/**
 * Controlador de IA que joga o jogo no navegador de verdade.
 *
 * Como o EmulatorJS não expomos a RAM do jogo para o lado cliente, a IA usa
 * a **visão por framebuffer**: captura o canvas do emulador, reduz a uma
 * grade coarse de luminância e usa como estado. A decisão é feita por
 * Q-learning online (exploração + recompensa por movimento e por estados
 * novos), rodando em loop com frame skipping.
 *
 * Robustez:
 * - Captura tenta vários seletores e pega o canvas maior (o de jogo).
 * - Se a tela não muda por vários ciclos (travada), força uma ação nova
 *   não-idle para sair do ponto morto.
 * - Expõe diagnósticos (captureOk, captureMiss, decisions, lastAction).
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
const DECISION_MS = 200; // intervalo entre decisões (~12 frames)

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
  private readonly eps = 0.4;
  private readonly alpha = 0.3;
  private readonly gamma = 0.9;
  private decisions = 0;
  private captureOk = 0;
  private captureMiss = 0;
  private stuckCount = 0;
  private onStats?: (stats: AiStats) => void;

  // Máquina de fases + telemetria humana
  private phase: Phase = 'boot';
  private greenStreak = 0;
  private prevHud: HudReadout | null = null;
  private maxGreen = 24;
  private pickups = 0;
  private pickupPulse = 0;
  private lowHpTicks = 0;
  private morphTicks = 0;
  private selectTicks = 0;
  private mapOpens = 0;
  private stagnations = 0;
  private menuAdvances = 0;
  private movementTicks = 0;
  private gameplayTicks = 0;
  private defensiveUntil = 0;
  private defensiveTick = 0;
  private mapPending = 0;

  constructor(onStats?: (stats: AiStats) => void) {
    this.onStats = onStats;
  }

  start(): void {
    if (this.timer !== null) return;
    this.phase = 'boot';
    this.greenStreak = 0;
    this.decisions = 0;
    this.timer = window.setInterval(() => this.decide(), DECISION_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.releaseAll();
  }

  /** Mantém as teclas seguradas entre decisões: só solta o que saiu e
   *  pressiona o que entrou — assim a direção caminha de verdade. */
  private applyAction(keys: Exclude<GameKey, 'NONE'>[]): void {
    const next = new Set(keys);
    for (const key of this.currentKeys) {
      if (!next.has(key)) sendGameInput(key, false);
    }
    for (const key of keys) {
      if (!this.currentKeys.includes(key)) sendGameInput(key, true);
    }
    this.currentKeys = [...keys];
    if (keys.some((k) => k === 'UP' || k === 'DOWN' || k === 'LEFT' || k === 'RIGHT')) {
      this.movementTicks++;
    }
  }

  private releaseAll(): void {
    for (const key of this.currentKeys) sendGameInput(key, false);
    this.currentKeys = [];
  }

  /** Encontra o canvas de jogo: o maior canvas dentro de #emulator. */
  private findGameCanvas(): HTMLCanvasElement | null {
    const candidates = document.querySelectorAll<HTMLCanvasElement>(
      '#emulator canvas, #emulator video, #emulator [data-canvas] canvas',
    );
    let best: HTMLCanvasElement | null = null;
    let bestArea = 0;
    candidates.forEach((c) => {
      const area = c.width * c.height;
      if (area > bestArea) {
        bestArea = area;
        best = c;
      }
    });
    // Fallback: qualquer canvas dentro do player
    if (!best) {
      const any = document.querySelector<HTMLCanvasElement>('#emulator canvas');
      if (any) best = any;
    }
    return best;
  }

  private captureGrid(): Uint8Array | null {
    const canvas = this.findGameCanvas();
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
      grid[i] = Math.min(15, Math.round(((r + g + b) / 3 / 17)));
    }
    return grid;
  }

  /** HUD pelo framebuffer: faixa verde de energia, flash vermelho de dano,
   *  faixa superior clara (banner de item adquirido). */
  private captureHud(): HudReadout | null {
    const canvas = document.querySelector<HTMLCanvasElement>('#emulator canvas');
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.getImageData(0, 0, w, h);
    const topRows = Math.max(4, Math.floor(h * 0.12));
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
    try {
      this.runDecision();
    } catch {
      // Qualquer erro na captura/decisão não deve parar o loop nem impedir
      // o diagnóstico de aparecer.
    }
    this.emitStats();
  }

  private runDecision(): void {
    const grid = this.captureGrid();
    if (!grid) {
      // Captura falhou: NÃO retornar sem ação. A IA sempre pressiona um
      // botão (não-idle) para garantir que o emulador é de fato conduzido
      // e não trava indefinidamente.
      this.captureMiss++;
      const actionIdx = this.randomNonIdle();
      this.applyAction(ACTIONS[actionIdx].keys);
      this.lastAction = actionIdx;
      this.emitStats();
      return;
    }
    this.captureOk++;
    const state = this.gridKey(grid);

    // Recompensa base: diferença de frame + bônus de estado novo
    let reward = 0;
    if (this.prevGrid) {
      let diff = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] !== this.prevGrid[i]) diff++;
      reward = (diff / grid.length) * 10;
      if (diff === 0) {
        reward -= 1;
        this.stuckCount++;
      } else {
        this.stuckCount = 0;
      }
    }
    if (!this.q.has(state)) reward += 5;

    // Recompensas do HUD humano
    if (hud) {
      this.maxGreen = Math.max(this.maxGreen, hud.green);
      if (this.prevHud) {
        const dh = hud.greenRatio - this.prevHud.greenRatio;
        if (dh > 0.015) reward += 8; // energia recuperada / tanque
        if (hud.red > this.prevHud.red * 1.4 && hud.red > 12) reward -= 6; // dano
        if (hud.brightTop > this.prevHud.brightTop * 1.5 + 8 && this.prevHud.brightTop > 4) {
          reward += 12; // banner de item
          this.pickups++;
          this.pickupPulse = 3;
        }
      }
      this.prevHud = hud;
    }
    this.prevGrid = grid;

    if (this.lastGridKey === state) this.repeatGrid++;
    else this.repeatGrid = 0;
    this.lastGridKey = state;

    // Q da decisão anterior
    if (this.lastState !== null && this.lastAction !== null) {
      const row = this.qFor(this.lastState);
      const nextRow = this.qFor(state);
      let bestNext = -Infinity;
      for (let i = 0; i < nextRow.length; i++) bestNext = Math.max(bestNext, nextRow[i]);
      row[this.lastAction] += this.alpha * (reward + this.gamma * bestNext - row[this.lastAction]);
    }

    // Escolhe ação (epsilon-greedy)
    let actionIdx = this.chooseAction(state);

    // Se a tela não muda há vários ciclos, força uma ação nova não-idle
    // para sair do ponto morto (evita a IA travada em 'pausa').
    if (this.stuckCount >= 3) {
      actionIdx = this.randomNonIdle();
      this.stuckCount = 0;
    }

    this.lastState = state;
    this.lastAction = actionIdx;
    this.applyAction(ACTIONS[actionIdx].keys);
    this.decisions++;
  }

  /** Boot = título/menu; PLAY = barra de energia sustentada; MENU = voltou
   *  a uma tela parada sem HUD durante o jogo. */
  private updatePhase(hud: HudReadout | null): void {
    const green = hud?.green ?? 0;
    if (this.phase !== 'menu' && green > 28) {
      this.greenStreak++;
      if (this.greenStreak >= 3) this.phase = 'play';
    } else {
      this.greenStreak = 0;
    }
    if (this.phase === 'play' && green < 8 && this.repeatGrid >= 12) this.phase = 'menu';
    if (this.phase === 'boot' && this.decisions > 48) this.phase = 'play'; // fallback: não travar no menu
  }

  /** Camada de comportamento humano sobre o Q-learning. */
  private chooseHumanAction(hud: HudReadout | null): number {
    const hpRatio = hud ? Math.min(1, hud.green / this.maxGreen) : 1;

    // 1) Defensiva de chefe/hp baixo: kite em rotação
    if (this.defensiveUntil > 0) {
      const pool = [5, 4, 9, 8];
      const idx = pool[this.defensiveTick % pool.length];
      this.defensiveTick++;
      this.defensiveUntil--;
      this.lowHpTicks++;
      return idx;
    }

    // 2) Consulta ao mapa após travamento
    if (this.mapPending > 0) {
      this.mapPending--;
      this.mapOpens++;
      return 14;
    }

    // 3) Boot/menu: confirma como o humano (START para abrir, A para
    //    confirmar/avançar cutscene), com toques de direção caso já jogável.
    if (this.phase === 'boot' || this.phase === 'menu') {
      const d = this.decisions;
      let idx: number;
      if (d % 4 === 0) idx = 14; // START
      else if (d % 4 === 1) idx = 4; // A confirma / avança texto
      else if (d % 4 === 2) idx = 3; // RIGHT: testou controle no cenário
      else idx = 0; // UP
      if (idx === 14 || idx === 4) this.menuAdvances++;
      return idx;
    }

    // 4) PLAY: HP baixo entra no modo defensivo na próxima decisão
    if (hud && hpRatio < 0.25 && hud.green > 0) {
      this.defensiveUntil = 6;
      this.lowHpTicks++;
      return 5;
    }

    // 5) Loop travado: mapa + quebra de rotina
    if (this.repeatGrid >= 6) {
      this.stagnations++;
      this.mapOpens++;
      this.repeatGrid = 0;
      this.mapPending = 2;
      return 14;
    }

    // 6) Uso de equipamento como o humano
    if (this.decisions > 0 && this.decisions % 38 === 0) {
      this.morphTicks++;
      return 10; // DOWN+B Morfosfera
    }
    if (this.decisions % 44 === 0) {
      this.selectTicks++;
      return 11; // SELECT troca slot
    }

    // 7) Explorador: sempre existe uma direção; ciclo que combina avanço,
    //    pulo, mira para cima e tiro, reproduzindo a progressão do vídeo.
    const cycle = this.decisions % 8;
    const explorer = [3, 15, 8, 0, 5, 12, 2, 15][cycle];

    // Pequena mistura com o Q-learning aprendido (15%) quando há sinal positivo
    if (Math.random() < 0.15 && this.lastState) {
      const row = this.qFor(this.lastState);
      let best = 0;
      for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
      if (row[best] > 0) return best;
    }

    if (this.pickupPulse > 0) {
      this.pickupPulse--;
      if (explorer === 13) return 3;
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

  /** Escolhe uma ação aleatória que não seja 'pausa' (para sair travado). */
  private randomNonIdle(): number {
    const nonIdle = ACTIONS.map((a, i) => (a.keys.length > 0 ? i : -1)).filter((i) => i >= 0);
    if (nonIdle.length === 0) return 0;
    return nonIdle[Math.floor(Math.random() * nonIdle.length)];
  }

  private applyAction(keys: Exclude<GameKey, 'NONE'>[]): void {
    this.releaseAll();
    for (const key of keys) sendGameInput(key, true);
    this.currentKeys = keys;
  }

  private emitStats(): void {
    if (this.onStats) {
      this.onStats({
        active: true,
        decisions: this.decisions,
        states: this.q.size,
        captureOk: this.captureOk,
        captureMiss: this.captureMiss,
        lastAction: this.lastAction !== null ? ACTIONS[this.lastAction].name : '-',
      });
    }
  }

  private lastState: string | null = null;
  private lastAction: number | null = null;
}

export interface AiStats {
  active: boolean;
  decisions: number;
  states: number;
  captureOk: number;
  captureMiss: number;
  lastAction: string;
  phase: Phase;
  hpRatio: number;
  pickups: number;
  lowHpTicks: number;
  morphTicks: number;
  selectTicks: number;
  mapOpens: number;
  stagnations: number;
  menuAdvances: number;
  movementTicks: number;
  gameplayTicks: number;
}
