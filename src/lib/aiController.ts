import { sendGameInput } from './emulatorBridge';
import { saveAiQTable } from './aiQDb';
import type { GameKey } from '../types/emulator';

// Reexporta os helpers de persistência para o bundle dos testes comportamentais
// (playtest/controllerCheck.mjs) exercitar a degradação sem IndexedDB.
export { loadAiQTable, saveAiQTable } from './aiQDb';

/**
 * Controlador de IA que joga o jogo no navegador de verdade.
 *
 * Como o EmulatorJS não expomos a RAM do jogo para o lado cliente, a IA usa
 * **visão por framebuffer** e extrai duas coisas do canvas:
 *   1. HUD humano — faixa verde de energia, flash vermelho de dano e banner
 *      superior de item adquirido (detecta HP, dano e coleta).
 *   2. Cenário — grade fina de luminância da qual deriva bordas, abertura por
 *      direção, **buracos/vãos** (regiões escuras) e **paredes** laterais.
 *
 * A decisão é feita por uma **camada de comportamento humano** (máquina de
 * fases boot/menu/play + táticas: defesa com HP baixo, uso de equipamento,
 * quebra de travamento) cujo explorador é um **planificador de rota**:
 *   - analisa o cenário e escolhe uma direção, comprometendo a rota por
 *     vários ciclos (evita o vai-e-vem sem propósito),
 *   - **anda atirando** como um profissional (limpa o caminho ao avançar),
 *   - **mira para cima e atira** ocasionalmente (inimigos/portas altas),
 *   - **pula** só quando há um buraco/vão profundo (com cooldown),
 *   - **corre e atira** em área aberta,
 *   - reavalia a rota periodicamente.
 *
 * Robustez:
 * - Captura tenta vários seletores e pega o canvas maior (o de jogo).
 * - Captura do HUD/cenário usa canvas offscreen (WebGL-safe: não se adquire
 *   contexto 2D no canvas WebGL, pinta-se via drawImage).
 * - Se a tela não muda por vários ciclos (travada), abre mapa/quebra rotina.
 * - Se a captura falha, ainda pressiona um botão (não-idle) para não travar.
 * - Expõe diagnósticos (captureOk, captureMiss, decisions, lastAction, fase...).
 */

type Action = { name: string; keys: Exclude<GameKey, 'NONE'>[] };

export const ACTIONS: Action[] = [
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
  // Combinações adicionadas para o explorador (pulo com direção, Morfosfera,
  // correr+atirar)
  { name: 'pular-direita', keys: ['A', 'RIGHT'] },
  { name: 'pular-esquerda', keys: ['A', 'LEFT'] },
  { name: 'morpho', keys: ['DOWN', 'B'] },
  { name: 'mover-baixo-atirar', keys: ['DOWN', 'X'] },
  { name: 'correr-direita-atirar', keys: ['RIGHT', 'B', 'X'] },
  { name: 'correr-esquerda-atirar', keys: ['LEFT', 'B', 'X'] },
];

// Teclas momentâneas: pressionar+liberar no mesmo ciclo (segurar não ajuda).
// Direção/B/X ficam seguradas; A/START/SELECT/Y são "toque".
const TAP_KEYS = new Set<GameKey>(['A', 'START', 'SELECT', 'Y']);

const GRID_W = 20;
const GRID_H = 14;
const DECISION_MS = 120; // cadência rápida de análise/ação (~7 frames)

// Limiares de análise de cenário (normalizados 0..1).
const OPEN_BIAS = 0.07; // diferença de abertura para trocar a direção
const WALL_AHEAD = 0.45; // densidade de borda à frente => obstáculo/parede
const PIT_BELOW = 0.5; // buraco/vão profundo abaixo do centro => pode pular
const OPEN_RUN = 0.55; // abertura acima disso => área aberta (pode correr)
const EXPLORE_EVERY = 10; // inverte a direção a cada N decisões (explora ambos lados)
const JUMP_COOLDOWN = 7; // ciclos entre um pulo e outro (evitar pulo repetido)
const COLOR_SAT = 0.35; // saturacao minima para considerar "colorido" (porta colorida)
const COLOR_FOCUS = 0.04; // densidade de cor para focar numa porta colorida
const BRIGHT_THRESH = 10; // luminance minima para "brilhante" (missile)
const MOTION_DELTA = 1.0; // deslocamento minimo do centro brilhante p/ direcao
const BOSS_MOTION = 0.12; // fracao de celulas alteradas = movimento forte (missile)
const BOSS_MOTION_STOP = 0.05; // abaixo disso o chefe saiu (sem movimento)
const BOSS_EXIT = 6; // ciclos sem movimento p/ sair do modo chefe
const MAX_STATES = 4000; // limitador de memoria da tabela Q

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
  pitBelow: number;
  pitLeft: number;
  pitRight: number;
  wallLeft: number;
  wallRight: number;
  colorScore: number;
  coloredLeft: number;
  coloredRight: number;
  motionScore: number;
  brightCentroidX: number;
}

export class AiController {
  private q = new Map<string, Float32Array>();
  private actionIndex = new Map<string, number>();
  private prevGrid: Uint8Array | null = null;
  private lastGridKey: string | null = null;
  private repeatGrid = 0;
  private stuckCount = 0;
  private timer: number | null = null;
  private currentKeys: Exclude<GameKey, 'NONE'>[] = [];
  private readonly eps = 0.1; // exploração pequena: o cérebro é o planificador
  private readonly alpha = 0.25;
  private readonly gamma = 0.9;
  private decisions = 0;
  private captureOk = 0;
  private captureMiss = 0;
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
  private lastHpRatio = 1;
  private lastState: string | null = null;
  protected lastAction: number | null = null;
  private qLoaded = false;

  // Planificador de rota (adaptável: reavalia a direção toda decisão, com
  // pressão de exploração para variar e não ficar repetindo uma rota fixa)
  private routeDir: 'LEFT' | 'RIGHT' | null = null;
  private sameDirTicks = 0;
  private jumpCooldown = 0;
  private escapeStep = 0;

  // Modo chefe: missile rapido detectado -> foge/segue na direcao do missile
  // ate o chefe sair (movimento para de).
  private bossMode = false;
  private bossDir: 'LEFT' | 'RIGHT' = 'RIGHT';
  private bossStillTicks = 0;
  private prevBrightCentroidX: number | null = null;
  private motionDir: 'LEFT' | 'RIGHT' | null = null;

  constructor(onStats?: (stats: AiStats) => void) {
    this.onStats = onStats;
    ACTIONS.forEach((a, i) => this.actionIndex.set(a.name, i));
  }

  /** Índice de uma ação pelo nome (elimina erros de ordem de índices). */
  private act(name: string): number {
    return this.actionIndex.get(name) ?? 0;
  }

  start(): void {
    if (this.timer !== null) return;
    this.phase = 'boot';
    this.greenStreak = 0;
    this.decisions = 0;
    this.routeDir = null;
    this.sameDirTicks = 0;
    this.escapeStep = 0;
    this.bossMode = false;
    this.bossDir = 'RIGHT';
    this.bossStillTicks = 0;
    this.prevBrightCentroidX = null;
    this.motionDir = null;
    this.timer = window.setInterval(() => this.decide(), DECISION_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.persistQ();
    this.releaseAll();
  }

  /** Grava a tabela Q atual no IndexedDB (fire-and-forget, nunca trava o loop). */
  private persistQ(): void {
    const rows = Array.from(this.q.entries());
    if (rows.length === 0) return;
    void saveAiQTable(rows).catch(() => {
      // Falha de armazenamento: a IA segue jogando sem persistir.
    });
  }

  /** Mantém as teclas seguradas entre decisões: só solta o que saiu e
   *  pressiona o que entrou — assim a direção caminha de verdade. Teclas
   *  momentâneas (A/START/SELECT/Y) são tocadas no mesmo ciclo. */
  protected applyAction(keys: Exclude<GameKey, 'NONE'>[]): void {
    const hold: Exclude<GameKey, 'NONE'>[] = [];
    const tap: Exclude<GameKey, 'NONE'>[] = [];
    for (const k of keys) {
      if (TAP_KEYS.has(k)) tap.push(k);
      else hold.push(k);
    }
    const next = new Set(hold);
    for (const key of this.currentKeys) {
      if (!next.has(key)) sendGameInput(key, false);
    }
    for (const key of hold) {
      if (!this.currentKeys.includes(key)) sendGameInput(key, true);
    }
    this.currentKeys = hold;
    // Toque: pressiona e libera no mesmo ciclo.
    for (const k of tap) {
      sendGameInput(k, true);
      sendGameInput(k, false);
    }
    if (keys.some((k) => k === 'UP' || k === 'DOWN' || k === 'LEFT' || k === 'RIGHT')) {
      this.movementTicks++;
    }
  }

  /** Hook de aplicação: o controlador base aplica a ação local; subclasses
   *  (ex.: IA de visão) podem sobrescrever para aplicar a ação da IA externa. */
  protected applyChosenAction(actionIdx: number): void {
    this.applyAction(ACTIONS[actionIdx].keys);
  }

  private releaseAll(): void {
    for (const key of this.currentKeys) sendGameInput(key, false);
    this.currentKeys = [];
  }

  /** Encontra o canvas de jogo: o maior canvas dentro de #emulator. */
  protected findGameCanvas(): HTMLCanvasElement | null {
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
      grid[i] = Math.min(15, Math.round((r + g + b) / 3 / 17));
    }
    return grid;
  }

  /** Mascara de cor: celulas saturadas (portas/objetos coloridos). Celulas
   *  cinzas tem baixa saturacao e sao ignoradas (1 = colorido, 0 = cinza). */
  private captureColorMask(): Uint8Array | null {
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
    const mask = new Uint8Array(GRID_W * GRID_H);
    for (let i = 0; i < mask.length; i++) {
      const r = img.data[i * 4];
      const g = img.data[i * 4 + 1];
      const b = img.data[i * 4 + 2];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      mask[i] = sat > COLOR_SAT && mx > 60 ? 1 : 0;
    }
    return mask;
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
   * Análise do cenário. Calcula:
   * - borda (obstáculos/complexidade) e abertura geral,
   * - abertura por metade (esquerda/direita),
   * - buracos/vãos (regiões escuras) abaixo do centro, à esquerda e à direita,
   * - paredes laterais (alta densidade de borda nas colunas das bordas).
   */
  private analyze(grid: Uint8Array, colorMask: Uint8Array | null): Features {
    const W = GRID_W;
    const H = GRID_H;
    const edge = new Float32Array(W * H);
    let edgeTotal = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let e = 0;
        if (x < W - 1) e += Math.abs(grid[y * W + x] - grid[y * W + x + 1]);
        if (y < H - 1) e += Math.abs(grid[y * W + x] - grid[y * W + x + W]);
        edge[y * W + x] = e;
        edgeTotal += e;
      }
    }
    const maxEdge = 30; // soma de duas diferenças, cada <=15
    const openness = Math.max(0, 1 - (edgeTotal / (W * H)) / maxEdge);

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

    // Paredes laterais: densidade de borda nas colunas das bordas.
    const wallLeft = this.meanEdge(edge, W, H, 0, 2, 0, H);
    const wallRight = this.meanEdge(edge, W, H, W - 2, W, 0, H);

    // Buracos/vãos: região escura (luminância baixa). Quanto menor a
    // luminância, mais "buraco" (1 = escuro total, 0 = claro).
    const pitBelow = this.meanDarkness(grid, W, H, Math.floor(W * 0.3), Math.floor(W * 0.7), Math.floor(H * 0.7), H);
    const pitLeft = this.meanDarkness(grid, W, H, 0, halfX, Math.floor(H * 0.6), H);
    const pitRight = this.meanDarkness(grid, W, H, halfX, W, Math.floor(H * 0.6), H);

    // Portas/objetos COLORIDOS: densidade de celulas saturadas. Portas muito
    // cinzas tem baixa saturacao (colorScore baixo) e sao ignoradas.
    let colorScore = 0;
    let colorLeft = 0;
    let colorRight = 0;
    if (colorMask) {
      const halfX = W >> 1;
      for (let i = 0; i < W * H; i++) {
        if (colorMask[i]) {
          colorScore++;
          if (i % W < halfX) colorLeft++;
          else colorRight++;
        }
      }
    }
    const nAll = W * H;
    colorScore /= nAll;
    colorLeft /= Math.max(1, halfX * H);
    colorRight /= Math.max(1, (W - halfX) * H);

    // Centro do objeto brilhante (missile/projetil): media das posicoes X das
    // celulas brilhantes. -1 se nenhuma celula brilhante (sem missile visivel).
    let bxSum = 0;
    let bxN = 0;
    for (let i = 0; i < W * H; i++) {
      if (grid[i] > BRIGHT_THRESH) {
        bxSum += i % W;
        bxN++;
      }
    }
    const brightCentroidX = bxN > 0 ? bxSum / bxN : -1;

    return {
      openLeft,
      openRight,
      openness,
      pitBelow,
      pitLeft,
      pitRight,
      wallLeft,
      wallRight,
      colorScore,
      coloredLeft: colorLeft,
      coloredRight: colorRight,
      motionScore: 0,
      brightCentroidX,
    };
  }

  private meanEdge(edge: Float32Array, W: number, H: number, x0: number, x1: number, y0: number, y1: number): number {
    let sum = 0,
      n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        sum += edge[y * W + x];
        n++;
      }
    }
    return n > 0 ? sum / n / 30 : 0;
  }

  private meanDarkness(grid: Uint8Array, W: number, H: number, x0: number, x1: number, y0: number, y1: number): number {
    let sum = 0,
      n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        sum += grid[y * W + x];
        n++;
      }
    }
    const mean = n > 0 ? sum / n : 0;
    return Math.max(0, Math.min(1, 1 - mean / 15));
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

  decide(): void {
    try {
      this.runDecision();
    } catch {
      // Qualquer erro de captura/decisão não deve parar o loop.
    }
    this.emitStats();
  }

  private runDecision(): void {
    const grid = this.captureGrid();
    const hud = this.captureHud();
    const colorMask = this.captureColorMask();
    if (!grid) {
      // Captura falhou: NÃO retornar sem ação. A IA sempre pressiona um
      // botão (não-idle) para garantir que o emulador é de fato conduzido.
      this.captureMiss++;
      const actionIdx = this.randomNonIdle();
      this.lastAction = actionIdx;
      this.applyChosenAction(actionIdx);
      this.decisions++;
      return;
    }
    this.captureOk++;
    const state = this.gridKey(grid);
    const features = this.analyze(grid, colorMask);

    // Atualiza a máquina de fases (boot/menu/play) com o HUD.
    this.updatePhase(hud);
    if (this.phase === 'play') this.gameplayTicks++;

    // Recompensa base: diferença de frame + bônus de estado novo
    let reward = 0;
    if (this.prevGrid) {
      let diff = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] !== this.prevGrid[i]) diff++;
      features.motionScore = diff / grid.length;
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

    // Direção do movimento (missile): deslocamento do centro brilhante
    // entre dois frames. Null se o objeto brilhante nao se moveu.
    if (this.prevBrightCentroidX !== null && features.brightCentroidX >= 0) {
      const delta = features.brightCentroidX - this.prevBrightCentroidX;
      if (Math.abs(delta) > MOTION_DELTA) {
        this.motionDir = delta > 0 ? 'RIGHT' : 'LEFT';
      }
    }
    this.prevBrightCentroidX = features.brightCentroidX >= 0 ? features.brightCentroidX : null;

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

    // Cérebro: camada de comportamento humano com planificador de rota.
    let actionIdx = this.chooseHumanAction(hud, features);

    // Pequena exploração aleatória (10%) — o planificador é a regra principal.
    if (Math.random() < this.eps) {
      actionIdx = this.randomNonIdle();
    }

    // Travado por vários ciclos: fuga variada (pulo/inverte/atira) em vez de
    // ficar repetindo a mesma ação ou abrindo o mapa o tempo todo.
    if (this.stuckCount >= 3) {
      actionIdx = this.doEscape();
      this.stuckCount = 0;
    }

    this.lastState = state;
    this.lastAction = actionIdx;
    this.applyChosenAction(actionIdx);
    this.decisions++;
    // Persistência periódica da tabela Q (a cada ~22 s de jogo).
    if (this.decisions % 75 === 0) this.persistQ();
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

  /** Atualiza a direção de forma adaptável: reavalia todo ciclo, troca se o
   *  lado oposto é claramente mais aberto, e inverte periodicamente
   *  (pressão de exploração) para varrer os dois lados como um humano —
   *  evita ficar repetindo a mesma rota fixa. */
  private updateDir(f: Features): void {
    const now = this.decisions;
    // Pressão de exploração: inverte a cada N decisões para explorar o outro lado.
    if (now % EXPLORE_EVERY === 0 && this.routeDir !== null) {
      this.routeDir = this.routeDir === 'RIGHT' ? 'LEFT' : 'RIGHT';
      this.sameDirTicks = 0;
      return;
    }
    // Lado oposto claramente mais aberto => troca.
    if (f.openRight > f.openLeft + OPEN_BIAS) {
      if (this.routeDir !== 'RIGHT') {
        this.routeDir = 'RIGHT';
        this.sameDirTicks = 0;
      }
    } else if (f.openLeft > f.openRight + OPEN_BIAS) {
      if (this.routeDir !== 'LEFT') {
        this.routeDir = 'LEFT';
        this.sameDirTicks = 0;
      }
    }
    // Parede à frente e o outro lado livre => inverte para não bater.
    if (this.routeDir === 'RIGHT' && f.wallRight > WALL_AHEAD && f.openLeft > f.openRight) {
      this.routeDir = 'LEFT';
      this.sameDirTicks = 0;
    } else if (this.routeDir === 'LEFT' && f.wallLeft > WALL_AHEAD && f.openRight > f.openLeft) {
      this.routeDir = 'RIGHT';
      this.sameDirTicks = 0;
    }
    if (this.routeDir === null) this.routeDir = 'RIGHT';
    this.sameDirTicks++;
  }

  /** Fuga variada quando travado: pulo, inverte, atira para cima... quebra o
   *  ciclo repetido sem ficar abrindo o mapa o tempo todo. */
  private doEscape(): number {
    const steps = ['pular', 'mover-esquerda', 'mira-cima-atirar', 'mover-direita', 'pular-atirar'];
    const a = steps[this.escapeStep % steps.length];
    this.escapeStep++;
    return this.act(a);
  }

  /** Explorador-planificador adaptável: direção reavaliada toda decisão,
   *  tiros variados (frente/cima/baixo), pulo só em buraco profundo, corre
   *  em área aberta. */
  private plannerAction(f: Features): number {
    this.updateDir(f);
    const right = this.routeDir === 'RIGHT';
    const now = this.decisions;

    // Pular para atravessar buraco/vão profundo (quando necessario).
    if (f.pitBelow > PIT_BELOW && this.jumpCooldown <= 0 && Math.random() < 0.65) {
      this.jumpCooldown = JUMP_COOLDOWN;
      return right ? this.act('pular-direita') : this.act('pular-esquerda');
    }
    if (this.jumpCooldown > 0) this.jumpCooldown--;

    // FOCO EM PORTA COLORIDA: se ha saturacao significativa (porta colorida),
    // anda até ela e atira para abrir. Porta muito cinza (colorScore baixo)
    // e ignorada, segue a logica normal de exploração.
    if (f.colorScore > COLOR_FOCUS) {
      const doorRight = f.coloredRight >= f.coloredLeft;
      return doorRight ? this.act('mover-direita-atirar') : this.act('mover-esquerda-atirar');
    }

    // Parede à frente na direção => atira para cima (inimigos/portas altas).
    if ((right && f.wallRight > WALL_AHEAD) || (!right && f.wallLeft > WALL_AHEAD)) {
      if (now % 3 === 0) return this.act('mira-cima-atirar');
    }

    // Variação de tiro — não é ciclo fixo: frente / cima / baixo.
    const r = Math.random();
    if (r < 0.30) {
      // Anda e atira (limpa o caminho ao avançar).
      return right ? this.act('mover-direita-atirar') : this.act('mover-esquerda-atirar');
    }
    if (r < 0.38) return this.act('mira-cima-atirar'); // mira para cima e atira
    if (r < 0.42) return this.act('mover-baixo-atirar'); // mira para baixo e atira (scan)

    // Área aberta => corre e atira ocasionalmente.
    if (f.openness > OPEN_RUN && now % 11 === 0) {
      return right ? this.act('correr-direita-atirar') : this.act('correr-esquerda-atirar');
    }

    // Movimento normal na direção escolhida.
    return right ? this.act('mover-direita') : this.act('mover-esquerda');
  }

  /** Camada de comportamento humano sobre o planificador de rota. */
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

    // 5) Loop travado: fuga variada para quebrar a rotina repetida.
    if (this.repeatGrid >= 6) {
      this.stagnations++;
      this.repeatGrid = 0;
      this.escapeStep = 0;
      return this.doEscape();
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

    // 7) Planificador de rota com análise de cenário
    // 6.5) Modo chefe: missile rapido detectado -> foge/segue na direcao
    // do missile ate o chefe sair (movimento para de).
    if (this.bossMode) {
      if (f.motionScore < BOSS_MOTION_STOP) {
        this.bossStillTicks++;
        if (this.bossStillTicks >= BOSS_EXIT) {
          this.bossMode = false;
          this.bossStillTicks = 0;
        }
      } else {
        this.bossStillTicks = 0;
      }
      const bRight = this.bossDir === 'RIGHT';
      // Foge/segue na direcao do missile e atira no chefe.
      return bRight ? this.act('mover-direita-atirar') : this.act('mover-esquerda-atirar');
    }
    // Entra modo chefe se ha missile rapido: movimento forte + centro
    // brilhante se movendo em uma direcao.
    if (f.motionScore > BOSS_MOTION && this.motionDir !== null) {
      this.bossMode = true;
      this.bossDir = this.motionDir;
      this.bossStillTicks = 0;
      return this.bossDir === 'RIGHT' ? this.act('mover-direita-atirar') : this.act('mover-esquerda-atirar');
    }

    // 7) Planificador de rota com análise de cenário
    return this.plannerAction(f);
  }

  /** Escolhe uma ação aleatória que não seja 'idle' (para sair travado). */
  private randomNonIdle(): number {
    const nonIdle: number[] = [];
    ACTIONS.forEach((a, i) => {
      if (a.keys.length > 0) nonIdle.push(i);
    });
    if (nonIdle.length === 0) return 0;
    return nonIdle[Math.floor(Math.random() * nonIdle.length)];
  }

  protected emitStats(): void {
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
