import { sendGameInput } from './emulatorBridge';
import type { GameKey } from '../types/emulator';

/**
 * Controlador de IA que joga o jogo no navegador de verdade.
 *
 * Como o EmulatorJS não expomos a RAM do jogo para o lado cliente, a IA usa
 * **visão por framebuffer**: captura o canvas do emulador e extrai duas coisas:
 *   1. HUD humano — faixa verde de energia, flash vermelho de dano e banner
 *      superior de item adquirido (detecta HP, dano e coleta).
 *   2. Cenário — grade fina de luminância da qual deriva bordas, abertura por
 *      direção e risco abaixo (vão/obstáculo).
 *
 * A decisão é feita por uma **camada de comportamento humano** (máquina de
 * fases boot/menu/play + táticas: defesa com HP baixo, uso de equipamento,
 * quebra de travamento) cujo explorador é guiado pela **análise de cenário**:
 * vai para o lado mais aberto, pula quando há risco abaixo, atira periodicamente
 * e corre em área aberta. A Q-learning online atua apenas como refinamento
 * (recompensa + exploração pequena), rodando em cadência rápida (120ms).
 *
 * Robustez:
 * - Captura tenta vários seletores e pega o canvas maior (o de jogo).
 * - Captura do HUD/cenário usa canvas offscreen (WebGL-safe: não se adquire
 *   contexto 2D no canvas WebGL, pinta-se via drawImage).
 * - Se a tela não muda por vários ciclos (travada), abre mapa/quebra rotina.
 * - Se a captura falha, ainda pressiona um botão (não-idle) para não travar.
 * - Expõe diagnósticos (captureOk, captureMiss, decisions, lastAction, fase...).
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
  // Combinações adicionadas para o explorador (pulo com direção, Morfosfera)
  { name: 'pular-direita', keys: ['A', 'RIGHT'] },
  { name: 'pular-esquerda', keys: ['A', 'LEFT'] },
  { name: 'morpho', keys: ['DOWN', 'B'] },
  { name: 'mover-baixo-atirar', keys: ['DOWN', 'X'] },
];

const GRID_W = 20;
const GRID_H = 14;
const DECISION_MS = 120; // cadência rápida de análise/ação (~7 frames)

// Limiares da análise de cenário (normalizados 0..1).
const OPEN_BIAS = 0.07; // diferença de abertura para trocar a direção preferida
const HAZARD_BELOW = 0.32; // densidade de borda abaixo do centro => risco de vão/obstáculo
const OPEN_RUN = 0.55; // abertura acima disso => área aberta (pode correr)
const SHOOT_EVERY = 7; // atirar a cada N decisões (~0.85s)
const RUN_EVERY = 9; // correr a cada N decisões em área aberta
const MAX_STATES = 4000; // limitador de memória da tabela Q

interface HudReadout {
  green: number;
  red: number;
  brightTop: number;
  greenRatio: number;
}

interface Features {
  openLeft: number;
  openRight: number;
  openness: number;
  hazardBelow: number;
}

export class AiController {
  private q = new Map<string, Float32Array>();
  private actionIndex = new Map<string, number>();
  private prevGrid: Uint8Array | null = null;
  private lastGridKey: string | null = null;
  private repeatGrid = 0;
  private timer: number | null = null;
  private currentKeys: Exclude<GameKey, 'NONE'>[] = [];
  private readonly eps = 0.1; // exploração pequena: o cérebro é o heurístico
  private readonly alpha = 0.25;
  private readonly gamma = 0.9;
  private decisions = 0;
  private captureOk = 0;
  private captureMiss = 0;
  private stuckCount = 0;
  private onStats?: (stats: AiStats) => void;

  // Caches de canvas offscreen (WebGL-safe) — evita alocação a cada decisão.
  private offGrid: HTMLCanvasElement | null = null;
  private offHud: HTMLCanvasElement | null = null;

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

  // Direção preferida do explorador (persiste para não oscilar).
  private preferredDir: 'LEFT' | 'RIGHT' = 'RIGHT';

  constructor(onStats?: (stats: AiStats) => void) {
    this.onStats = onStats;
    ACTIONS.forEach((a, i) => this.actionIndex.set(a.name, i));
  }

  /** Indice de uma ação pelo nome (elimina erros de ordem de índices). */
  private act(name: string): number {
    return this.actionIndex.get(name) ?? 0;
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

  /** Captura a grade fina de luminância (WebGL-safe via offscreen drawImage). */
  private captureGrid(): Uint8Array | null {
    const canvas = this.findGameCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;

    if (!this.offGrid) {
      this.offGrid = document.createElement('canvas');
      this.offGrid.width = GRID_W;
      this.offGrid.height = GRID_H;
    }
    const offCtx = this.offGrid.getContext('2d');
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

  /**
   * HUD pelo framebuffer: faixa verde de energia, flash vermelho de dano,
   * faixa superior clara (banner de item adquirido). WebGL-safe: copia a
   * região superior do canvas WebGL para um offscreen 2D via drawImage.
   */
  private captureHud(): HudReadout | null {
    const canvas = this.findGameCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const w = canvas.width;
    const h = canvas.height;
    const topRows = Math.max(4, Math.floor(h * 0.12));

    if (!this.offHud || this.offHud.width !== w || this.offHud.height !== topRows) {
      this.offHud = document.createElement('canvas');
      this.offHud.width = w;
      this.offHud.height = topRows;
    }
    const offCtx = this.offHud.getContext('2d');
    if (!offCtx) return null;
    try {
      // Copia apenas a faixa superior (região de fonte do HUD).
      offCtx.drawImage(canvas, 0, 0, w, topRows, 0, 0, w, topRows);
    } catch {
      return null;
    }
    const img = offCtx.getImageData(0, 0, w, topRows);
    let green = 0;
    let red = 0;
    let brightTop = 0;
    const totalTop = w * topRows;
    for (let i = 0; i < img.data.length; i += 4) {
      const r = img.data[i];
      const g = img.data[i + 1];
      const b = img.data[i + 2];
      if (g > 90 && g > r + 25 && g > b + 25) green++;
      if (r > 120 && r > g + 40 && r > b + 40) red++;
      if (r + g + b > 520) brightTop++;
    }
    return { green, red, brightTop, greenRatio: green / Math.max(1, totalTop) };
  }

  /**
   * Análise do cenário: densidade de bordas (obstáculos/complexidade) e
   * abertura por direção. Quanto maior a borda, mais "fechado/complexo".
   */
  private analyze(grid: Uint8Array): Features {
    const W = GRID_W;
    const H = GRID_H;
    const edge = new Float32Array(W * H);
    let total = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let e = 0;
        if (x < W - 1) e += Math.abs(grid[y * W + x] - grid[y * W + x + 1]);
        if (y < H - 1) e += Math.abs(grid[y * W + x] - grid[y * W + x + W]);
        edge[y * W + x] = e;
        total += e;
      }
    }
    // borda máxima = soma de duas diferenças, cada uma <=15
    const maxEdge = 30;
    const openness = Math.max(0, 1 - (total / (W * H)) / maxEdge);

    // Abertura por metade (esquerda/direita): 1 = totalmente aberto.
    const halfX = W >> 1;
    let leftSum = 0,
      rightSum = 0,
      nL = 0,
      nR = 0;
    for (let i = 0; i < W * H; i++) {
      const x = i % W;
      if (x < halfX) {
        leftSum += edge[i];
        nL++;
      } else {
        rightSum += edge[i];
        nR++;
      }
    }
    const openLeft = 1 - (leftSum / nL) / maxEdge;
    const openRight = 1 - (rightSum / nR) / maxEdge;

    // Risco abaixo: densidade de borda na faixa inferior central.
    const bandY0 = Math.floor(H * 0.7);
    const bx0 = Math.floor(W * 0.3);
    const bx1 = Math.floor(W * 0.7);
    let bSum = 0,
      bN = 0;
    for (let y = bandY0; y < H; y++) {
      for (let x = bx0; x < bx1; x++) {
        bSum += edge[y * W + x];
        bN++;
      }
    }
    const hazardBelow = bN > 0 ? (bSum / bN) / maxEdge : 0;

    return { openLeft, openRight, openness, hazardBelow };
  }

  private gridKey(grid: Uint8Array): string {
    let s = '';
    for (let i = 0; i < grid.length; i++) s += grid[i].toString(16);
    return s;
  }

  private qFor(state: string): Float32Array | null {
    if (this.q.size >= MAX_STATES && !this.q.has(state)) return null;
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
    const hud = this.captureHud();
    if (!grid) {
      // Captura falhou: NÃO retornar sem ação. A IA sempre pressiona um
      // botão (não-idle) para garantir que o emulador é de fato conduzido.
      this.captureMiss++;
      const actionIdx = this.randomNonIdle();
      this.applyAction(ACTIONS[actionIdx].keys);
      this.lastAction = actionIdx;
      this.emitStats();
      return;
    }
    this.captureOk++;
    const state = this.gridKey(grid);
    const features = this.analyze(grid);

    // Atualiza a máquina de fases (boot/menu/play) com o HUD.
    this.updatePhase(hud);
    if (this.phase === 'play') this.gameplayTicks++;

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

    // Q da decisão anterior (refinamento secundário)
    if (this.lastState !== null && this.lastAction !== null) {
      const row = this.qFor(this.lastState);
      const nextRow = this.qFor(state);
      if (row && nextRow) {
        let bestNext = -Infinity;
        for (let i = 0; i < nextRow.length; i++) bestNext = Math.max(bestNext, nextRow[i]);
        row[this.lastAction] += this.alpha * (reward + this.gamma * bestNext - row[this.lastAction]);
      }
    }

    // Cérebro: camada de comportamento humano guiada pela análise de cenário.
    let actionIdx = this.chooseHumanAction(hud, features);

    // Pequena exploração aleatória (10%) — o heurístico é a regra principal.
    if (Math.random() < this.eps) {
      actionIdx = this.randomNonIdle();
    }

    // Travado por vários ciclos: abre mapa/quebra rotina.
    if (this.stuckCount >= 3) {
      actionIdx = this.act('iniciar');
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

  /** Explorador guiado pela análise de cenário: lado mais aberto, pulo se
   *  risco abaixo, tiro periódico, corrida em área aberta. */
  private explorerAction(f: Features): number {
    if (f.openRight > f.openLeft + OPEN_BIAS) this.preferredDir = 'RIGHT';
    else if (f.openLeft > f.openRight + OPEN_BIAS) this.preferredDir = 'LEFT';
    const right = this.preferredDir === 'RIGHT';

    // Risco abaixo (vão/obstáculo) => pula na direção do movimento.
    if (f.hazardBelow > HAZARD_BELOW) {
      return right ? this.act('pular-direita') : this.act('pular-esquerda');
    }
    // Atirar periodicamente enquanto avança (limpa inimigos/portas).
    if (this.decisions % SHOOT_EVERY === 0) {
      return right ? this.act('mover-direita-atirar') : this.act('mover-esquerda-atirar');
    }
    // Área aberta => corre ocasionalmente.
    if (f.openness > OPEN_RUN && this.decisions % RUN_EVERY === 0) {
      return right ? this.act('correr-direita') : this.act('correr-esquerda');
    }
    // Movimento normal para o lado mais aberto.
    return right ? this.act('mover-direita') : this.act('mover-esquerda');
  }

  /** Camada de comportamento humano sobre a análise de cenário. */
  private chooseHumanAction(hud: HudReadout | null, f: Features): number {
    const hpRatio = hud ? Math.min(1, hud.green / this.maxGreen) : 1;

    // 1) Defensiva de chefe/hp baixo: kite em rotação
    if (this.defensiveUntil > 0) {
      const pool = ['pular', 'mover-esquerda', 'mira-cima', 'cancelar-item'];
      const idx = pool[this.defensiveTick % pool.length];
      this.defensiveTick++;
      this.defensiveUntil--;
      this.lowHpTicks++;
      return this.act(idx);
    }

    // 2) Consulta ao mapa após travamento (START abre o menu/mapa)
    if (this.mapPending > 0) {
      this.mapPending--;
      this.mapOpens++;
      return this.act('iniciar');
    }

    // 3) Boot/menu: confirma como o humano (START para abrir, A para
    //    confirmar/avançar cutscene), com toques de direção caso já jogável.
    if (this.phase === 'boot' || this.phase === 'menu') {
      const d = this.decisions;
      if (d % 4 === 0) {
        this.menuAdvances++;
        return this.act('iniciar');
      }
      if (d % 4 === 1) {
        this.menuAdvances++;
        return this.act('pular');
      }
      if (d % 4 === 2) return this.act('mover-direita');
      return this.act('mover-cima');
    }

    // 4) PLAY: HP baixo entra no modo defensivo na próxima decisão
    if (hud && hpRatio < 0.25 && hud.green > 0) {
      this.defensiveUntil = 6;
      this.lowHpTicks++;
      return this.act('pular');
    }

    // 5) Loop travado: mapa + quebra de rotina
    if (this.repeatGrid >= 6) {
      this.stagnations++;
      this.mapOpens++;
      this.repeatGrid = 0;
      this.mapPending = 2;
      return this.act('iniciar');
    }

    // 6) Uso de equipamento como o humano
    if (this.decisions > 0 && this.decisions % 38 === 0) {
      this.morphTicks++;
      return this.act('morpho'); // DOWN+B Morfosfera
    }
    if (this.decisions % 44 === 0) {
      this.selectTicks++;
      return this.act('selecionar-item'); // SELECT troca slot
    }

    // 7) Explorador com análise de cenário
    return this.explorerAction(f);
  }

  /** Escolhe uma ação aleatória que não seja 'pausa' (para sair travado). */
  private randomNonIdle(): number {
    const nonIdle: number[] = [];
    ACTIONS.forEach((a, i) => {
      if (a.keys.length > 0) nonIdle.push(i);
    });
    if (nonIdle.length === 0) return 0;
    return nonIdle[Math.floor(Math.random() * nonIdle.length)];
  }

  private emitStats(): void {
    if (this.onStats) {
      const hpRatio = this.prevHud ? Math.min(1, this.prevHud.green / this.maxGreen) : 1;
      this.onStats({
        active: true,
        decisions: this.decisions,
        states: this.q.size,
        captureOk: this.captureOk,
        captureMiss: this.captureMiss,
        lastAction: this.lastAction !== null ? ACTIONS[this.lastAction].name : '-',
        phase: this.phase,
        hpRatio,
        pickups: this.pickups,
        lowHpTicks: this.lowHpTicks,
        morphTicks: this.morphTicks,
        selectTicks: this.selectTicks,
        mapOpens: this.mapOpens,
        stagnations: this.stagnations,
        menuAdvances: this.menuAdvances,
        movementTicks: this.movementTicks,
        gameplayTicks: this.gameplayTicks,
      });
    }
  }

  private lastState: string | null = null;
  private lastAction: number | null = null;
}

export type Phase = 'boot' | 'menu' | 'play';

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
