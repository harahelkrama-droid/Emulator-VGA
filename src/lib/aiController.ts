import { sendGameInput } from './emulatorBridge';
import { loadAiQTable, saveAiQTable } from './aiQDb';
import type { GameKey } from '../types/emulator';

// Reexporta os helpers de persistência para o bundle dos testes comportamentais
// (playtest/controllerCheck.mjs) exercitar a degradação sem IndexedDB.
export { loadAiQTable, saveAiQTable } from './aiQDb';

/**
 * Controlador de IA que joga o jogo no navegador de verdade.
 *
 * O EmulatorJS não expõe a RAM do cliente; a IA usa:
 *  * framebuffer em grade (Q-learning online) como estado;
 *  * leitura de pixel do HUD (barra verde de energia, flash vermelho de dano,
 *    faixa clara de banner de item);
 *  * máquina de fases que sai do título/menu (START/A como o humano confirma
 *    no vídeo) e só passa a explorar quando a barra de energia aparece.
 *
 * Táticas do jogador humano reproduzidas aqui:
 *  * avançar pelo menu e cortar cenas com A;
 *  * manter direção segurada entre decisões (caminha de verdade, não dá toques);
 *  * HP baixo vira kite defensivo (pulo, tiro, recuar atirando, corrida-pulo);
 *  * banner/barra crescendo = item coletado; em seguida volta a explorar;
 *  * travamento na mesma imagem → abre o mapa (START) e troca de direção;
 *  * Morfosfera (DOWN+B) e troca de slot (SELECT) em uso periódico;
 *  * sempre existe uma direção de movimento, nunca ociosa; se a captura falhar,
 *    a IA ainda pressiona uma ação não-idle para não ficar travada.
 *
 * Robustez de captura:
 *  * lê o maior canvas dentro de #emulator (o de jogo);
 *  * nunca chama getContext('2d') no canvas WebGL do EJS (isso invalida o
 *    contexto GL): pinta-se o framebuffer num canvas 2D offscreen;
 *  * qualquer erro de captura/decisão é engolido para o loop nunca travar e
 *    as estatísticas continuam aparecendo.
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
  { name: 'right-fire', keys: ['RIGHT', 'A'] },
];

const GRID_W = 12;
const GRID_H = 10;
const DECISION_MS = 300; // ~18 frames por decisão

type Phase = 'boot' | 'play' | 'menu';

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
  private stuckCount = 0;
  private timer: number | null = null;
  private currentKeys: Exclude<GameKey, 'NONE'>[] = [];
  private readonly eps = 0.35;
  private readonly alpha = 0.3;
  private readonly gamma = 0.9;
  private decisions = 0;
  private captureOk = 0;
  private captureMiss = 0;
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
  private lastHpRatio = 1;
  private lastState: string | null = null;
  private lastAction: number | null = null;
  private qLoaded = false;

  constructor(onStats?: (stats: AiStats) => void) {
    this.onStats = onStats;
  }

  start(): void {
    if (this.timer !== null) return;
    this.phase = 'boot';
    this.greenStreak = 0;
    this.decisions = 0;
    // Restaura a tabela Q de sessões anteriores (IndexedDB). A carga é
    // assíncrona e não bloqueia o primeiro ciclo; linhas já aprendidas nesta
    // aba têm precedência. Se não houver armazenamento, a tabela começa vazia.
    if (!this.qLoaded) {
      this.qLoaded = true;
      void loadAiQTable(ACTIONS.length).then((rows) => {
        for (const [key, values] of rows) {
          if (this.q.has(key)) continue;
          this.q.set(key, values);
        }
      }).catch(() => {
        // IndexedDB indisponível: seguir sem memória persistida.
      });
    }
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
    let candidates: NodeListOf<HTMLCanvasElement> | HTMLCanvasElement[] = [];
    try {
      candidates = document.querySelectorAll<HTMLCanvasElement>('#emulator canvas, #emulator video');
    } catch {
      candidates = [];
    }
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

  private captureGrid(): Uint8Array | null {
    const canvas = this.findGameCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    // O canvas do EJS é WebGL: nunca chamamos getContext('2d') nele próprio
    // (isso invalida o contexto GL). Desenhamos em um 2D offscreen.
    const off = document.createElement('canvas');
    off.width = GRID_W;
    off.height = GRID_H;
    const offCtx = off.getContext('2d', { willReadFrequently: true });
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

  /** HUD pelo framebuffer: faixa verde de energia, flash vermelho de dano,
   *  faixa superior clara (banner de item adquirido). */
  private captureHud(): HudReadout | null {
    const canvas = this.findGameCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const w = canvas.width;
    const h = canvas.height;
    // Leitura por 2D offscreen para não disputar o contexto WebGL do EJS.
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const offCtx = off.getContext('2d', { willReadFrequently: true });
    if (!offCtx) return null;
    try {
      offCtx.drawImage(canvas, 0, 0, w, h);
    } catch {
      return null;
    }
    const img = offCtx.getImageData(0, 0, w, h);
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
    if (!grid) {
      // Captura falhou: NÃO ficar sem ação. A IA sempre pressiona um botão
      // não-idle para manter o emulador conduzido.
      this.captureMiss++;
      const actionIdx = this.randomNonIdle();
      this.lastAction = actionIdx;
      this.applyAction(ACTIONS[actionIdx].keys);
      this.decisions++;
      return;
    }
    this.captureOk++;
    const hud = this.captureHud();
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

    this.updatePhase(hud);
    this.lastHpRatio = hud ? Math.min(1, hud.green / this.maxGreen) : 1;
    this.lastState = state;
    this.lastAction = this.chooseHumanAction(hud);
    this.applyAction(ACTIONS[this.lastAction].keys);
    this.decisions++;
    if (this.phase === 'play') this.gameplayTicks++;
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

  /** Camada de comportamento humano sobre o Q-learning. */
  private chooseHumanAction(hud: HudReadout | null): number {
    const hpRatio = hud ? Math.min(1, hud.green / this.maxGreen) : 1;

    // 1) Defensiva de chefe/hp baixo: kite em rotação
    if (this.defensiveUntil > 0) {
      const pool = [5, 4, 9, 8]; // b, a, back-fire, run-jump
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
      return 14; // start
    }

    // 3) Boot/menu: confirma como o humano (START para abrir, A para
    //    confirmar/avançar cutscene), com toques de direção caso já jogável.
    if (this.phase === 'boot' || this.phase === 'menu') {
      const d = this.decisions;
      let idx: number;
      if (d % 4 === 0) idx = 14; // START
      else if (d % 4 === 1) idx = 4; // A confirma / avança texto
      else if (d % 4 === 2) idx = 3; // RIGHT: testa o controle no cenário
      else idx = 0; // UP
      if (idx === 14 || idx === 4) this.menuAdvances++;
      return idx;
    }

    // 4) PLAY: HP baixo entra no modo defensivo na próxima decisão
    if (hud && hpRatio < 0.25 && hud.green > 0) {
      this.defensiveUntil = 6;
      this.lowHpTicks++;
      return 5; // b
    }

    // 5) Loop travado: mapa + quebra de rotina
    if (this.repeatGrid >= 6) {
      this.stagnations++;
      this.mapOpens++;
      this.repeatGrid = 0;
      this.mapPending = 2;
      return 14; // start (abre o mapa)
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
    const explorer = [3, 15, 8, 0, 5, 12, 2, 15]; // right, right-fire, run-jump, up, b, up-jump, left, right-fire
    let chosen: number;
    if (this.stuckCount >= 3) {
      // Tela parada há vários ciclos: quebra a rotina com uma ação de escape
      // do ciclo explorador (sempre tem direção), não um botão solto.
      chosen = explorer[Math.floor(Math.random() * explorer.length)];
      this.stuckCount = 0;
    } else {
      chosen = explorer[this.decisions % explorer.length];
    }

    // Pequena mistura com o Q-learning aprendido (15%) quando há sinal positivo
    if (Math.random() < 0.15 && this.lastState) {
      const row = this.qFor(this.lastState);
      let best = 0;
      for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
      if (row[best] > 0) return best;
    }

    if (this.pickupPulse > 0) {
      this.pickupPulse--;
      if (chosen === 13) return 3;
    }
    return chosen;
  }

  /** Escolhe uma ação aleatória que não seja 'idle' (para sair travado). */
  private randomNonIdle(): number {
    const nonIdle = ACTIONS.map((a, i) => (a.keys.length > 0 ? i : -1)).filter((i) => i >= 0);
    if (nonIdle.length === 0) return 3;
    return nonIdle[Math.floor(Math.random() * nonIdle.length)];
  }

  private emitStats(): void {
    if (!this.onStats) return;
    this.onStats({
      active: true,
      decisions: this.decisions,
      states: this.q.size,
      captureOk: this.captureOk,
      captureMiss: this.captureMiss,
      lastAction: this.lastAction !== null ? ACTIONS[this.lastAction].name : '-',
      phase: this.phase,
      hpRatio: this.lastHpRatio,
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
