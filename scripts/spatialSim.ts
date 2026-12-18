/**
 * Simulação espacial: a sala pós-túnel do vídeo do X-Fusion 1.3.
 *
 *   npm run check:spatial-sim
 *
 * O vídeo mostrou, entre 02:40 e 03:23, a agente presa 40 s no canto superior esquerdo da
 * sala pós-túnel: subia, batia na parede da esquerda, caía na escadaria, subia de novo — sem
 * nunca parar. Nenhuma suíte anterior pegaria isso, porque todas elas medem **travamento**
 * (quem para), e ela estava se movendo o tempo todo.
 *
 * Esta simulação reconstrói a sala em blocos (escadaria, plataforma superior, poço vertical
 * no canto inferior direito, porta de teto trancada) e roda o `LocalVisionAgent` de verdade
 * sobre ela, com física própria. O critério de aceitação é o do projeto:
 *
 *   - a Samus atravessa o piso inferior e **cai pelo poço** em menos de 10 s; se subir por
 *     engano na escadaria, o anti-loop força a descida e a queda em no máximo 15 s;
 *   - ela não fica presa em loop vertical (≤ 45 ticks na mesma célula);
 *   - o tiro contra parede validada é raro (o "disparo contínuo" do vídeo).
 *
 * Suíte pura: sem DOM, sem emulador, sem ROM. Roda em ~1 s.
 */
import { LocalVisionAgent } from '../src/lib/localVisionAI';
import type { MetroidWramSnapshot, DoorInfo } from '../src/lib/snesWram';
import type { AIAction, AIKey, CapturedFrame } from '../src/types/emulator';

let passed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `  ${detail}` : ''}`);
  }
}

function section(t: string): void {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

const BLOCK = 16;
const COLS = 16;
const ROWS = 14;
const VALID_KEYS: AIKey[] = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT', 'NONE'];

/** cor de bloco sólido: cinza-azulado (NUNCA na paleta de lava: laranja/carmim) */
const SOLID_RGB: [number, number, number] = [88, 104, 140];
const BG_RGB: [number, number, number] = [10, 14, 26];
const SAMUS_RGB: [number, number, number] = [230, 90, 60];

/**
 * A sala pós-túnel do vídeo, em blocos (16 × 14). Colunas 0-15, linhas 0-13.
 *
 * ```
 *  linha 0   ################      teto da sala · PORTA DE TETO trancada (coluna 8)
 *  linha 1   #..............#      vão superior
 *  linha 2   #..............#
 *  linha 3   #.....###......#      PLATÔ (colunas 6-8, superfície na linha 3)
 *  linha 4   #....####......#      escadaria de 1 bloco por coluna (colunas 1-5)
 *  linha 5   #...#####......#
 *  linha 6   #..######......#
 *  linha 7   #.#######......#
 *  linha 8   #.#########....#      4 BLOCOS QUADRADOS no piso (colunas 9-12)
 *  linha 9   #############...      PISO (colunas 0-12) · POÇO VERTICAL (colunas 13-15)
 *  linha 10  ................
 * ```
 *
 * A escadaria sobe um bloco por coluna até o platô, onde fica a porta de teto trancada
 * (é o tiro sem efeito do vídeo). O poço vertical fica no canto inferior direito: é para
 * lá que a Samus deve cair. Os 4 blocos quadrados estão no piso, entre o platô e o poço —
 * é por cima deles que a humana "corre para a direita" antes de cair.
 */
const BASE_GRID: string[] = [
  '################',
  '#..............#',
  '#..............#',
  '#.....###......#',
  '#....####......#',
  '#...#####......#',
  '#..######......#',
  '#.#######......#',
  '#.#########....#',
  '#############...',
  '................',
  '................',
  '................',
  '................',
];

/** os 4 blocos quadrados no piso, entre o platô e o poço (colunas 9-12, linha 8) */
const FLOOR_BLOCKS: Array<[number, number]> = [
  [9, 8],
  [10, 8],
  [11, 8],
  [12, 8],
];

/** porta de teto acima do platô (não abre nesta fase: o vídeo mostra o tiro sem efeito) */
const DOOR_BX = 8;
const DOOR_BY = 0;
const DOOR_X = DOOR_BX * BLOCK + 8;
const DOOR_Y = DOOR_BY * BLOCK;
/** colunas do poço vertical (onde cair = sair da sala pelo poço) */
const PIT_FROM_BX = 13;

function gridFrom(rows: string[]): Uint8Array {
  const g = new Uint8Array(COLS * ROWS);
  rows.forEach((row, by) => {
    for (let bx = 0; bx < COLS; bx++) g[by * COLS + bx] = row[bx] === '#' ? 1 : 0;
  });
  // os 4 blocos quadrados do piso (são sólidos de verdade: a Samus passa por cima)
  for (const [bx, by] of FLOOR_BLOCKS) g[by * COLS + bx] = 1;
  return g;
}

class PostTunnelWorld {
  private grid: Uint8Array;
  sx = 1 * BLOCK + 8;
  sy = 8 * BLOCK + 15;
  vy = 0;
  vx = 0;
  grounded = true;
  tick = 0;
  /** caiu para fora da sala pelo poço (o critério de aceitação) */
  fellInPit = false;
  fellAtTick = -1;
  /** a porta de teto foi aberta? (nesta fase ela está trancada: não abre) */
  doorOpened = false;
  /** o número de ticks em que ela ficou na MESMA célula (o loop vertical do vídeo) */
  maxSameCellTicks = 0;
  private cellTicks = new Map<string, number>();
  private lastCell = '';
  shots = 0;

  constructor(grid?: Uint8Array) {
    this.grid = grid ?? gridFrom(BASE_GRID);
  }

  private solid(bx: number, by: number): boolean {
    if (bx < 0 || bx >= COLS) return false;
    if (by < 0) return true;
    if (by >= ROWS) return false;
    return this.grid[by * COLS + bx] === 1;
  }

  private cellKey(): string {
    return `${Math.floor(this.sx / BLOCK)},${Math.floor(this.sy / BLOCK)}`;
  }

  apply(action: AIAction): void {
    const keys = new Set<AIKey>(action.keys && action.keys.length > 0 ? action.keys : [action.key]);
    for (const k of keys) if (!VALID_KEYS.includes(k)) throw new Error(`tecla inválida emitida: ${k}`);
    this.tick++;
    if (keys.has('X')) this.shots++;

    const dir = keys.has('RIGHT') ? 1 : keys.has('LEFT') ? -1 : 0;
    const speed = keys.has('B') ? 3 : 2;
    if (dir !== 0) {
      this.vx = dir * speed;
      this.sx += this.vx;
      const bx = Math.floor(this.sx / BLOCK);
      const by = Math.floor(this.sy / BLOCK);
      if (this.solid(bx, by) || this.solid(bx, by - 1)) {
        this.sx = dir > 0 ? bx * BLOCK - 1 : (bx + 1) * BLOCK;
        this.vx = 0;
      }
    } else {
      this.vx = 0;
    }

    if (keys.has('A') && this.grounded) {
      this.vy = -8;
      this.grounded = false;
    }

    this.vy += 1.2;
    // segurar o botão = subir mais (como no jogo): o pulo do agente é apertado por 2-3 ticks
    if (keys.has('A') && this.vy < 0) this.vy = Math.min(this.vy, -8);
    this.sy += this.vy;
    const bxNow = Math.floor(this.sx / BLOCK);
    const byNow = Math.floor(this.sy / BLOCK);
    // Convenção do agente: `samusY` é a linha onde ela está (o chão é a linha DE BAIXO).
    if (this.vy > 0) {
      if (this.solid(bxNow, byNow)) {
        // os pés entraram num bloco: ela fica em cima dele
        this.sy = byNow * BLOCK - 1;
        this.vy = 0;
        this.grounded = true;
      } else if (this.solid(bxNow, byNow + 1)) {
        // os pés chegaram à borda do bloco de baixo
        this.sy = (byNow + 1) * BLOCK - 1;
        this.vy = 0;
        this.grounded = true;
      } else {
        this.grounded = false;
      }
    } else if (this.vy < 0 && this.solid(bxNow, byNow - 1)) {
      // a cabeça bateu no teto
      this.sy = byNow * BLOCK + 15;
      this.vy = 0;
    }
    if (this.sy < 0) {
      this.sy = 0;
      this.vy = 0;
    }

    // caiu para fora da sala pelo poço vertical (colunas 12-15)
    if (this.sy >= ROWS * BLOCK && Math.floor(this.sx / BLOCK) >= PIT_FROM_BX) {
      this.fellInPit = true;
      if (this.fellAtTick < 0) this.fellAtTick = this.tick;
    }

    // contador de ticks na mesma célula (o loop vertical)
    const cell = this.cellKey();
    if (cell === this.lastCell) {
      this.cellTicks.set(cell, (this.cellTicks.get(cell) ?? 0) + 1);
      this.maxSameCellTicks = Math.max(this.maxSameCellTicks, this.cellTicks.get(cell) ?? 0);
    } else {
      this.cellTicks.set(cell, 1);
      this.lastCell = cell;
    }
  }

  frame(): CapturedFrame {
    const w = COLS * BLOCK;
    const h = ROWS * BLOCK;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const put = (x: number, y: number, c: [number, number, number]) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const i = (y * w + x) * 4;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = 255;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        put(x, y, this.solid(Math.floor(x / BLOCK), Math.floor(y / BLOCK)) ? SOLID_RGB : BG_RGB);
      }
    }
    // a porta de teto, na cor de comporta fechada
    for (let y = DOOR_Y - 6; y <= DOOR_Y + 6; y++) {
      for (let x = DOOR_X - 6; x <= DOOR_X + 6; x++) put(x, y, [200, 40, 40]);
    }
    // Samus
    for (let y = this.sy - 20; y <= this.sy; y++) {
      for (let x = this.sx - 5; x <= this.sx + 5; x++) put(x, y, SAMUS_RGB);
    }
    return { base64Jpeg: '', width: w, height: h, rgba: rgba as unknown as Uint8ClampedArray, signature: `sim-${this.tick}`, source: 'canvas.drawImage', fresh: true };
  }

  wram(): MetroidWramSnapshot {
    const doors: DoorInfo[] = [
      {
        key: `UP@${DOOR_BX}:${DOOR_BY}`,
        side: 'UP',
        bx: DOOR_BX,
        by: DOOR_BY,
        x: DOOR_X,
        y: DOOR_Y,
        // A porta EXISTE e é um alvo válido (o planejador sobe até ela) mas NÃO ABRE:
        // é exatamente o que o vídeo mostra — o tiro na porta superior não abriu nada.
        blockedByWall: false,
        hasCapPlm: false,
        capCount: 0,
      },
    ];
    const blockTypes = new Uint8Array(COLS * ROWS);
    for (let by = 0; by < ROWS; by++) {
      for (let bx = 0; bx < COLS; bx++) blockTypes[by * COLS + bx] = this.solid(bx, by) ? 0x8 : 0x0;
    }
    return {
      valid: true,
      gameState: 8,
      roomId: 0x8cb3,
      areaIndex: 1,
      roomWidthBlocks: COLS,
      roomHeightBlocks: ROWS,
      roomWidthPx: COLS * BLOCK,
      roomHeightPx: ROWS * BLOCK,
      cameraX: 0,
      cameraY: 0,
      health: 199,
      maxHealth: 199,
      reserveEnergy: 0,
      reserveMax: 0,
      reserveMode: 0,
      missiles: 10,
      maxMissiles: 10,
      supers: 0,
      maxSupers: 0,
      powerBombs: 0,
      maxPowerBombs: 0,
      selectedHudItem: 0,
      itemsMask: 0x0200, // Space Jump: é o "spin jump" do vídeo
      itemsEquipped: 0x0200,
      beamsMask: 0x0001,
      beamsEquipped: 0x0001,
      abilities: ['Space Jump'],
      armorAnalysis: {
        totalEnergy: 199,
        energyTanks: 0,
        missileTanks: 0,
        superTanks: 0,
        powerBombTanks: 0,
        reserveTanks: 0,
        beamEnergy: 0,
        suit: 'Varia',
      } as unknown as MetroidWramSnapshot['armorAnalysis'],
      samusX: this.sx,
      samusY: this.sy,
      pose: 0,
      facingDir: this.vx < 0 ? -1 : 1,
      menuScreen: 0,
      menuCursor: 0,
      controls: { jump: 'A', run: 'B', shoot: 'X', cancel: 'Y', select: 'SELECT', start: 'START' } as unknown as MetroidWramSnapshot['controls'],
      enemies: [],
      ignoredBackgroundEnemies: 0,
      timerStatus: 0,
      countdownActive: false,
      countdownSeconds: 0,
      roomItems: [],
      plms: [],
      doors,
      blockTypes,
      btsBytes: null,
      inventoryTrusted: true,
      inventoryIssue: null,
    };
  }
}

const DUMP = process.env.DUMP ?? '';

/* ═══════════════════════════════ A. a sala pós-túnel do vídeo ═══════════════════════ */
section('A. Sala pós-túnel: ela desce e cai pelo poço, em vez de ciclar 40 s no teto');
{
  const world = new PostTunnelWorld();
  const agent = new LocalVisionAgent();
  agent.menuArmAfterTicks = 0;
  const trace: string[] = [];
  let maxShotBurst = 0;
  let shotBurst = 0;
  let recoveryTicks = 0;
  let firstRecoveryTick = -1;

  const MAX_TICKS = 260; // ≈ 30 s a 115 ms/tick
  // "falta de progresso" medida como o tempo desde o último avanço horizontal real:
  // é isto que o RNF01 cobra (no máximo 5 s sem progresso na mesma sala).
  let progressAnchorX = world.sx;
  let progressAnchorTick = 0;
  let ticksWithoutProgress = 0;
  let recoveryAfterStall = -1;
  for (let t = 0; t < MAX_TICKS; t++) {
    const action = agent.decide(world.frame(), 'action', 'Difícil', world.wram());
    const keys = action.keys && action.keys.length > 0 ? action.keys : [action.key];
    if (action.snapshot?.spatialRecovery) {
      recoveryTicks++;
      if (firstRecoveryTick < 0) {
        firstRecoveryTick = t;
        recoveryAfterStall = ticksWithoutProgress;
      }
    }
    if (keys.includes('X')) {
      shotBurst++;
      maxShotBurst = Math.max(maxShotBurst, shotBurst);
    } else {
      shotBurst = 0;
    }
    if (DUMP && t % 5 === 0) {
      trace.push(
        `[${t}] ${action.sceneLabel} · x=${Math.round(world.sx)} y=${Math.round(world.sy)} · ${keys.join('+')} · ${(action.reason ?? '').slice(0, 80)}`,
      );
    }
    world.apply(action);
    if (Math.abs(world.sx - progressAnchorX) >= 20) {
      progressAnchorX = world.sx;
      progressAnchorTick = t;
      ticksWithoutProgress = 0;
    } else {
      ticksWithoutProgress = t - progressAnchorTick;
    }
    if (world.fellInPit) break;
  }
  if (trace.length > 0) console.log(trace.join('\n'));

  check('a Samus NÃO fica presa no canto superior esquerdo', world.fellInPit, `caiu=${world.fellInPit} x=${Math.round(world.sx)} y=${Math.round(world.sy)}`);
  check(
    'ela cai pelo poço em menos de 15 s (130 ticks)',
    world.fellInPit && world.fellAtTick > 0 && world.fellAtTick <= 130,
    `tick=${world.fellAtTick}`,
  );
  check('o anti-loop chegou a abrir a recuperação', firstRecoveryTick >= 0, `primeira recuperação no tick ${firstRecoveryTick}`);
  check(
    'e a recuperação abriu em no máximo 5 s (45 ticks) de falta de progresso',
    recoveryAfterStall >= 0 && recoveryAfterStall <= 45,
    `${recoveryAfterStall} ticks sem progresso`,
  );
  check('nenhum ciclo vertical longo (≤ 45 ticks na mesma célula)', world.maxSameCellTicks <= 45, `máx=${world.maxSameCellTicks}`);
  check('sem tiro contínuo (≤ 4 tiros seguidos)', maxShotBurst <= 4, `máx=${maxShotBurst}`);
  check('a porta de teto trancada não abriu (fase azul)', world.doorOpened === false);
  check('a recuperação foi usada (não é decoração)', recoveryTicks > 0, `ticks em recuperação=${recoveryTicks}`);
}

/* ══════════════════════════ B. degrau baixo no meio do caminho ══════════════════════ */
section('B. Degrau baixo: ela transpõe com pulo curto ou recua — não encosta por 7 s');
{
  // Sala mínima e CHATA: só o degrau interessa aqui (RF04). Sem escadaria, sem ponte,
  // sem poço — assim o teste mede o degrau e nada mais.
  const rows: string[] = [];
  for (let by = 0; by < ROWS; by++) rows.push('.'.repeat(COLS));
  rows[0] = '#'.repeat(COLS); // teto
  rows[9] = '#'.repeat(COLS); // piso inteiro
  const stepGrid = gridFrom(rows);
  stepGrid[8 * COLS + 6] = 1; // degrau de um tijolo em (6,8)

  const world = new PostTunnelWorld(stepGrid);
  const agent = new LocalVisionAgent();
  agent.menuArmAfterTicks = 0;
  let blockedTicks = 0;
  let maxBlocked = 0;
  let lastX = world.sx;
  for (let t = 0; t < 200; t++) {
    const action = agent.decide(world.frame(), 'action', 'Difícil', world.wram());
    world.apply(action);
    if (Math.abs(world.sx - lastX) < 0.5) {
      blockedTicks++;
      maxBlocked = Math.max(maxBlocked, blockedTicks);
    } else {
      blockedTicks = 0;
    }
    lastX = world.sx;
    if (world.sx > 7 * BLOCK) break; // passou do degrau
  }
  check('ela não fica mais de 2 s (≈18 ticks) encostada no degrau', maxBlocked <= 18, `máx=${maxBlocked} ticks`);
  check('e passa do degrau', world.sx > 7 * BLOCK, `x=${Math.round(world.sx)}`);
}

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mSIMULAÇÃO ESPACIAL OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
