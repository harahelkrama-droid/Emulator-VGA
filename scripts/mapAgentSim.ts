/**
 * Simulação de NAVEGAÇÃO do agente em um mundo de várias salas (sem emulador).
 *
 *   npm run check:nav
 *
 * Diferente do bossAgentSim (uma sala só, foco na luta), aqui o que se verifica é o ciclo
 * "estou perdido → abrir o mapa do jogo (START) → ler a tela → fechar → seguir para onde o
 * mapa diz que há desconhecido", mais o reconhecimento de cor de porta e o "volta quando
 * tiver a munição". O mundo é pintado de verdade no frame sintético: o agente não recebe
 * nenhuma dica por fora — ele tem que ver o batente vermelho e a tela de mapa.
 */
import { chooseSideDoorMove, LocalVisionAgent, shouldDeferEscapeForDoorAttempt, shouldLockDoorAfterStall, shouldMorphAtSideDoorThreshold, shouldMorphToEnterSideDoor, shouldPrepareMorphForSideDoor } from '../src/lib/localVisionAI';
import type { MetroidWramSnapshot, DoorInfo, EnemyInfo } from '../src/lib/snesWram';
import type { AIAction, AIKey, ArmorAnalysis, CapturedFrame } from '../src/types/emulator';

const W = 256;
const H = 224;
const FLOOR_Y = 120;
const DOOR_X = { LEFT: 10, RIGHT: 246 } as const;
const VALID_KEYS: AIKey[] = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT', 'NONE'];

type DoorColor = 'RED' | 'GREEN' | 'BLUE' | 'YELLOW' | 'PINK' | 'UNKNOWN';

interface SimDoor {
  side: 'LEFT' | 'RIGHT' | 'UP';
  to: number;
  color: DoorColor;
  closed: boolean;
  /** posição em px para portas verticais */
  x?: number;
  y?: number;
}
interface SimItem {
  x: number;
  y: number;
  kind: 'MISSILE' | 'TANK' | 'SUPER';
}
interface SimRoom {
  id: number;
  doors: SimDoor[];
  items: SimItem[];
  bossHp?: number;
  /** lava pintada mas INOFENSIVA: é assim que se prova o falso-positivo de paleta (a IA tem
   * que descobrir sozinha que aquele vermelho é cenário, não lago) */
  lavaHarmless?: boolean;
  /** Metroid que atravessa a sala — a IA tem que ESCOLTAR, não atirar nele */
  /** `big` = Metroid Grande (o do evento de dreno); sem ele é o ômega/larva que atravessa */
  metroid?: { x: number; y: number; vx: number; big?: boolean };
  /** linha (em blocos) onde a lava começa e a coluna onde ela existe à direita; `rgb`
   * permite pintar uma paleta que NENHUM tier do detector conhece — é assim que se testa a
   * autocorreção (a IA tem que descobrir o corte sozinha, depois de apanhar) */
  lava?: { topRow: number; fromBx: number; rgb?: RGB; bubble?: RGB };
  /** linha do "chão" em px (o bloco abaixo é sólido no mapa) */
  floorY?: number;
  /** metadados de sala alta; a captura continua sendo o viewport SNES de 256×224 */
  roomHeightPx?: number;
  roomHeightBlocks?: number;
  /** filtro uniforme vermelho do alarme de fuga; faíscas são desenhadas por cima do pulso */
  redAlarm?: boolean;
  sparks?: Array<{ x: number; y: number }>;
  /** drone aéreo comum da torre de fuga: deriva, está vivo, aiHandler animado e toma dano do
   * feixe básico (o vídeo da fuga mostrava dois verdes vivos até TIME 00"01) */
  drone?: { x: number; y: number; vx: number; hp: number; maxHp: number };
}

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function section(t: string): void {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

type RGB = [number, number, number];
const BG: RGB = [14, 16, 22];
const FLOOR: RGB = [96, 96, 104];
const ROSE: RGB = [210, 120, 190];
const MAP_BLUE: RGB = [40, 60, 170];
const WHITE: RGB = [255, 255, 255];
const DOOR_RGB: Record<DoorColor, RGB> = {
  RED: [205, 30, 30],
  GREEN: [40, 205, 60],
  BLUE: [50, 120, 220],
  YELLOW: [220, 200, 40],
  PINK: [220, 150, 200],
  UNKNOWN: [120, 120, 130],
};

function armor(): ArmorAnalysis {
  return {
    suitTier: 'Varia Suit',
    damageReductionPct: 0,
    thermalProtected: false,
    liquidMobility: false,
    effectiveHp: 199,
    energyTanks: 1,
    reserveEnergy: 0,
    reserveMax: 0,
    reserveMode: 'Desativado',
    collectedCount: 0,
    equippedCount: 0,
    totalPieces: 16,
    missingPieces: [],
    unequippedCollected: [],
    saxReadinessPct: 0,
    pieces: [],
  };
}

class World {
  rooms = new Map<number, SimRoom>();
  cur = 0x10;
  sx = 120;
  sy = FLOOR_Y;
  vy = 0;
  tick = 0;
  mapShown = false;
  startPresses = 0;
  missiles = 4;
  maxMissiles = 20;
  supers = 0;
  maxSupers = 0;
  bombs = 0;
  maxBombs = 0;
  health = 199;
  maxHealth = 199;
  /** contagem regressiva do evento (a IA tem que treating o tempo como recurso) */
  countdownActive = false;
  /** o que o HUD mostra: segundos (o jogo guarda MM'SS"FF em BCD em $7E:0947/$7E:0946) */
  countdownSeconds = 0;
  itemsMask = 0;
  beamsMask = 0;
  selectedHudItem = 0;
  hatchShots = 0;
  missileShotsAtHatch = 0;

  room(id: number): SimRoom {
    let r = this.rooms.get(id);
    if (!r) {
      r = { id, doors: [], items: [], floorY: FLOOR_Y };
      this.rooms.set(id, r);
    }
    return r;
  }
  link(a: number, b: number, color: DoorColor, closed = false): void {
    this.room(a).doors.push({ side: 'RIGHT', to: b, color, closed });
    this.room(b).doors.push({ side: 'LEFT', to: a, color: 'PINK', closed: false });
  }
  private doorAt(side: 'LEFT' | 'RIGHT'): SimDoor | undefined {
    return this.room(this.cur).doors.find((d) => d.side === side);
  }

  /** onde a porta está na tela (camera = 0) */
  doorX(d: SimDoor): number {
    return d.x ?? DOOR_X[d.side as 'LEFT' | 'RIGHT'];
  }
  doorY(d: SimDoor): number {
    return d.y ?? this.room(this.cur).floorY ?? FLOOR_Y;
  }
  inLava(sx: number, sy: number): boolean {
    const lava = this.room(this.cur).lava;
    if (!lava) return false;
    if (this.room(this.cur).lavaHarmless) return false;
    return sy >= (lava.topRow - 1) * 16 && Math.floor(sx / 16) >= lava.fromBx;
  }

  private baseGame: Uint8ClampedArray | null = null;
  private baseMap: Uint8ClampedArray | null = null;

  frame(): CapturedFrame {
    const rgba = new Uint8ClampedArray(W * H * 4);
    const put = (x: number, y: number, c: RGB) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const i = (y * W + x) * 4;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = 255;
    };
    const rect = (x0: number, y0: number, x1: number, y1: number, c: RGB) => {
      for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) put(x, y, c);
    };
    // fundo pronto: reaproveitar a base evita 57k chamadas de put() por tick
    if (!this.baseGame) {
      const b = new Uint8ClampedArray(W * H * 4);
      const bp = (x: number, y: number, c: RGB) => {
        const i = (y * W + x) * 4;
        b[i] = c[0]; b[i + 1] = c[1]; b[i + 2] = c[2]; b[i + 3] = 255;
      };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) bp(x, y, BG);
      for (let y = 128; y < H; y++) for (let x = 0; x < W; x++) bp(x, y, FLOOR);
      this.baseGame = b;
    }
    if (!this.baseMap) {
      const b = new Uint8ClampedArray(W * H * 4);
      const bp = (x: number, y: number, c: RGB) => {
        const i = (y * W + x) * 4;
        b[i] = c[0]; b[i + 1] = c[1]; b[i + 2] = c[2]; b[i + 3] = 255;
      };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) bp(x, y, [8, 10, 16]);
      // rosa = mapeado · azul = ainda desconhecido · ponto branco = Samus
      for (let y = 60; y <= 180; y++) for (let x = 10; x <= 110; x++) bp(x, y, ROSE);
      for (let y = 46; y <= 120; y++) for (let x = 150; x <= 248; x++) bp(x, y, MAP_BLUE);
      for (let y = 118; y <= 122; y++) for (let x = 88; x <= 92; x++) bp(x, y, WHITE);
      this.baseMap = b;
    }
    rgba.set(this.mapShown ? this.baseMap : this.baseGame);

    if (this.mapShown) {
      return { base64Jpeg: '', width: W, height: H, rgba: rgba as unknown as Uint8ClampedArray, signature: `map-${this.tick}`, source: 'canvas.drawImage', fresh: true };
    }
    // batentes pintados na cor real da comporta
    for (const d of this.room(this.cur).doors) {
      const x = this.doorX(d);
      const y = this.doorY(d);
      rect(x - 7, y - 6, x + 7, y + 6, d.closed ? DOOR_RGB[d.color] : DOOR_RGB.PINK);
    }
    // lago de lava: a partir da linha indicada, à direita da coluna indicada
    const lake = this.room(this.cur).lava;
    if (lake) {
      for (let y = lake.topRow * 16; y < H; y += 1) {
        for (let x = lake.fromBx * 16; x < W; x += 1) {
          const bubble = ((x * 7 + y * 13) % 41) < 6;
          put(x, y, bubble ? lake.bubble ?? [250, 168, 70] : lake.rgb ?? [240, 120, 40]);
        }
      }
    }
    // itens brilham em dourado
    for (const it of this.room(this.cur).items) rect(it.x - 6, it.y - 6, it.x + 6, it.y + 6, [220, 180, 60]);
    // chefe (corpo grande, só para o teste de "não interromper a luta")
    if ((this.room(this.cur).bossHp ?? 0) > 0) rect(170, 90, 214, 134, [200, 40, 60]);
    // Metroid atravessando a sala: anel verde-neon com núcleo vermelho (a assinatura que o
    // detector de entidade especial lê)
    const met = this.room(this.cur).metroid;
    if (met) {
      const ax = met.big ? 24 : 18;
      const ay = met.big ? 22 : 16;
      for (let y = -ay; y <= ay; y++) {
        for (let x = -ax; x <= ax; x++) {
          const d = Math.hypot(x / ax, y / ay);
          if (d > 1.05) continue;
          put(Math.round(met.x) + x, Math.round(met.y) + y, d > 0.55 ? [70, 225, 96] : [222, 42, 58]);
        }
      }
    }
    // drone aéreo da fuga (anel verde-neon pequeno, como os verdes da torre do vídeo)
    const drRoom = this.room(this.cur).drone;
    if (drRoom && drRoom.hp > 0) {
      for (let y = -7; y <= 7; y++) {
        for (let x = -9; x <= 9; x++) {
          if ((x * x) / 81 + (y * y) / 49 > 1) continue;
          put(Math.round(drRoom.x) + x, Math.round(drRoom.y) + y, [70, 225, 96]);
        }
      }
    }
    // Samus
    rect(this.sx - 6, this.sy - 14, this.sx + 6, this.sy + 2, [230, 90, 60]);
    const currentRoom = this.room(this.cur);
    if (currentRoom.redAlarm) {
      // Iluminação uniforme do prólogo: o piso e a porta cinza ficam vermelhos, mas isso não
      // transforma o chão em lava nem a saída em uma comporta de mísseis.
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = Math.min(255, Math.round((rgba[i] ?? 0) * 0.55 + 140));
        rgba[i + 1] = Math.round((rgba[i + 1] ?? 0) * 0.28);
        rgba[i + 2] = Math.round((rgba[i + 2] ?? 0) * 0.28);
      }
      for (const spark of currentRoom.sparks ?? []) put(spark.x, spark.y, [250, 168, 90]);
    }
    return { base64Jpeg: '', width: W, height: H, rgba: rgba as unknown as Uint8ClampedArray, signature: `w-${this.tick}`, source: 'canvas.drawImage', fresh: true };
  }

  wram(): MetroidWramSnapshot {
    const room = this.room(this.cur);
    const doors: DoorInfo[] = room.doors.map((d) => {
      const x = this.doorX(d);
      const y = this.doorY(d);
      return {
        key: `${d.side}@${Math.floor(x / 16)}:${Math.floor(y / 16)}`,
        side: d.side,
        bx: Math.floor(x / 16),
        by: Math.floor(y / 16),
        x,
        y,
        blockedByWall: d.closed,
        hasCapPlm: false,
        capCount: 0,
      };
    });
    const enemies: EnemyInfo[] = [];
    const met = this.room(this.cur).metroid;
    if (met) {
      const rad = met.big ? 22 : 20;
      enemies.push({ slot: 7, id: 0x2ae, x: Math.round(met.x), y: Math.round(met.y), xRadius: rad, yRadius: rad, hp: met.big ? 120 : 400, props: 0, extraProps: 0, aiHandler: 0x8000 });
    }
    const dr = room.drone;
    if (dr && dr.hp > 0) {
      enemies.push({
        slot: 5,
        id: 0x0d01,
        x: Math.round(dr.x),
        y: Math.round(dr.y),
        xRadius: 9,
        yRadius: 7,
        hp: dr.hp,
        props: 0,
        extraProps: 0,
        aiHandler: 0x0001,
      });
    }
    if ((room.bossHp ?? 0) > 0) {
      enemies.push({ slot: 0, id: 0x1234, x: 192, y: 112, xRadius: 22, yRadius: 22, hp: room.bossHp as number, props: 0, extraProps: 0, aiHandler: 0x8000 });
    }
    // o mapa de blocos acha que o lago é chão sólido: é exatamente assim que a lava se
    // comporta no Super Metroid, e é por isso que o detector precisa olhar o frame
    const roomHeightBlocks = Math.max(14, room.roomHeightBlocks ?? 14);
    const blockTypes = new Uint8Array(16 * roomHeightBlocks);
    const floorRow = Math.min(roomHeightBlocks - 1, Math.floor((room.floorY ?? FLOOR_Y) / 16) + 1);
    for (let by = floorRow; by < roomHeightBlocks; by += 1) {
      for (let bx = 0; bx < 16; bx += 1) blockTypes[by * 16 + bx] = 0x8;
    }
    return {
      valid: true,
      gameState: this.mapShown ? 9 : 8,
      roomId: this.cur,
      areaIndex: 1,
      roomWidthBlocks: 16,
      roomHeightBlocks,
      roomWidthPx: W,
      roomHeightPx: room.roomHeightPx ?? H,
      cameraX: 0,
      cameraY: 0,
      health: this.health,
      maxHealth: this.maxHealth,
      reserveEnergy: 0,
      reserveMax: 0,
      reserveMode: 0,
      missiles: this.missiles,
      maxMissiles: this.maxMissiles,
      supers: this.supers,
      maxSupers: this.maxSupers,
      powerBombs: this.bombs,
      maxPowerBombs: this.maxBombs,
      selectedHudItem: this.selectedHudItem,
      itemsMask: this.itemsMask,
      itemsEquipped: this.itemsMask,
      beamsMask: this.beamsMask,
      beamsEquipped: this.beamsMask,
      abilities: [],
      armorAnalysis: armor(),
      samusX: Math.round(this.sx),
      samusY: Math.round(this.sy),
      pose: 0,
      facingDir: 1,
      menuScreen: this.mapShown ? 1 : 0,
      menuCursor: 0,
      controls: { shoot: 'X', jump: 'A', run: 'B', cancel: 'Y', select: 'SELECT', aimDown: 'L', aimUp: 'R' },
      enemies,
      ignoredBackgroundEnemies: 0,
      timerStatus: 0,
      countdownActive: this.countdownActive,
      countdownSeconds: this.countdownSeconds,
      roomItems: room.items.map((it) => ({ plmId: it.kind === 'TANK' ? 0xeee2 : 0xeee0, x: it.x, y: it.y })),
      plms: [],
      doors,
      blockTypes,
      btsBytes: new Uint8Array(16 * 14),
      // fixtures de simulação descrevem mundos auto-consistentes: a leitura é confiável
      inventoryTrusted: true,
      inventoryIssue: null,
    };
  }

  apply(action: AIAction): void {
    const keys = new Set<AIKey>(action.keys && action.keys.length > 0 ? action.keys : [action.key]);
    for (const k of keys) if (!VALID_KEYS.includes(k)) throw new Error(`tecla inválida emitida: ${k}`);
    this.tick++;

    // START abre/fecha o mapa do jogo; com o mapa na tela o jogo está pausado — nada se move
    if (keys.has('START')) {
      this.startPresses++;
      this.mapShown = !this.mapShown;
      return;
    }
    if (this.mapShown) return;

    if (keys.has('SELECT')) this.selectedHudItem = (this.selectedHudItem + 1) % 4;
    if (keys.has('Y')) this.selectedHudItem = 0;
    if (keys.has('RIGHT')) this.sx = Math.min(W - 8, this.sx + 5);
    if (keys.has('LEFT')) this.sx = Math.max(8, this.sx - 5);
    const fy = this.room(this.cur).floorY ?? FLOOR_Y;
    const hasSpaceJump = (this.itemsMask & 0x0200) !== 0;
    if (keys.has('A') && (this.sy >= fy - 1 || (hasSpaceJump && this.vy >= 0))) {
      this.vy = this.room(this.cur).doors.some((d) => d.side === 'UP') ? -13 : -9;
    }
    const underOpenUp = this.room_.doors.some(
      (d) => d.side === 'UP' && !d.closed && Math.abs(this.doorX(d) - this.sx) < 22,
    );
    if (keys.has('UP') && underOpenUp) this.sy = Math.max(24, this.sy - 6);
    this.vy += 1.6;
    this.sy += this.vy;
    if (this.sy >= fy) {
      this.sy = fy;
      this.vy = 0;
    }
    // o Metroid segue o roteiro dele: atravessa a sala e sai pelo batente
    const metRoom = this.room(this.cur).metroid;
    if (metRoom) {
      metRoom.x += metRoom.vx;
      if (metRoom.x < -30 || metRoom.x > W + 30) this.room(this.cur).metroid = undefined;
    }

    // drone da fuga: deriva de um lado a outro; o feixe (X) perto dele abaixo/ao lado causa dano
    const drRoom = this.room(this.cur).drone;
    if (drRoom) {
      drRoom.x += drRoom.vx;
      if (drRoom.x < 24 || drRoom.x > W - 24) drRoom.vx = -drRoom.vx;
      if (
        keys.has('X') &&
        Math.abs(this.sx - drRoom.x) < 34 &&
        Math.abs(this.sy - drRoom.y) < 44
      ) {
        drRoom.hp = Math.max(0, drRoom.hp - 6);
      }
    }

    // pisar na lava dói (e é isto que o agente tem que evitar); com Gravity Suit é só um
    // esquentado — o mesmo contrato do jogo real
    if (this.inLava(this.sx, this.sy + 6)) {
      const grav = (this.itemsMask & 0x0020) !== 0;
      this.health = Math.max(1, this.health - (grav ? 1 : 25));
    }

    // atirar na comporta fechada: cada cor tem seu preço, exatamente como no manual
    if (keys.has('X')) {
      for (const d of this.room_.doors) {
        if (!d.closed) continue;
        if (Math.abs(this.sx - this.doorX(d)) > 26 || Math.abs(this.sy - this.doorY(d)) > 36) continue;
        this.hatchShots++;
        // míssil de verdade custa munição: conta e descontar (o feixe é grátis)
        if (this.selectedHudItem >= 1) {
          this.missileShotsAtHatch++;
          if (this.missiles > 0 && !((d.color === 'RED') && this.missiles < 5)) this.missiles = Math.max(0, this.missiles - 1);
        }
        if ((d.color === 'BLUE' || d.color === 'PINK' || d.color === 'UNKNOWN') && this.selectedHudItem === 0) d.closed = false;
        else if (d.color === 'RED' && this.selectedHudItem >= 1 && this.missiles >= 5) {
          d.closed = false;
          this.missiles -= 5;
        } else if (d.color === 'GREEN' && this.selectedHudItem >= 2 && this.supers >= 1) {
          d.closed = false;
          this.supers -= 1;
        } else if (d.color === 'YELLOW' && this.bombs >= 1) {
          d.closed = false;
          this.bombs -= 1;
        }
      }
    }

    // atravessar
    for (const d of this.room_.doors) {
      if (d.closed) continue;
      const x = this.doorX(d);
      if (d.side === 'UP') {
        // porta do teto: precisa estar embaixo, com UP pressionado e altura suficiente
        if (Math.abs(this.sx - x) < 18 && this.sy <= (d.y ?? 60) + 26 && keys.has('UP')) {
          this.cur = d.to;
          this.sx = x;
          this.sy = this.room(this.cur).floorY ?? FLOOR_Y;
          this.vy = 0;
          return;
        }
        continue;
      }
      if (
        ((d.side === 'RIGHT' && this.sx >= x - 6) || (d.side === 'LEFT' && this.sx <= x + 6)) &&
        Math.abs(this.sy - this.doorY(d)) <= 36
      ) {
        const from = this.cur;
        this.cur = d.to;
        this.sx = d.side === 'RIGHT' ? 24 : W - 24;
        this.sy = this.room(this.cur).floorY ?? FLOOR_Y;
        this.vy = 0;
        void from;
        break;
      }
    }

    // coletar
    const items = this.room(this.cur).items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (Math.abs(it.x - this.sx) > 14) continue;
      items.splice(i, 1);
      if (it.kind === 'MISSILE') {
        this.maxMissiles += 5;
        this.missiles += 5;
      } else if (it.kind === 'SUPER') {
        this.maxSupers += 5;
        this.supers += 5;
      } else {
        this.maxHealth += 100;
        this.health = this.maxHealth;
      }
    }
  }

  get room_(): SimRoom {
    return this.room(this.cur);
  }
}

interface Run {
  agent: LocalVisionAgent;
  world: World;
  actions: AIAction[];
}

function run(
  world: World,
  ticks: number,
  log: (t: number, a: AIAction, agent: LocalVisionAgent) => void = () => {},
): Run {
  const agent = new LocalVisionAgent();
  agent.menuArmAfterTicks = 0; // nestes cenários o portão de 3 min não é o objeto do teste
  const actions: AIAction[] = [];
  for (let t = 0; t < ticks; t++) {
    const action = agent.decide(world.frame(), 'action', 'Difícil', world.wram());
    actions.push(action);
    log(t, action, agent);
    world.apply(action);
  }
  return { agent, world, actions };
}

const ks = (a: AIAction): AIKey[] => (a.keys && a.keys.length > 0 ? a.keys : [a.key]);
const snap = (a: AIAction) => a.snapshot;
const nav = (a: AIAction) => snap(a)?.mapExploration;

const DUMP = process.env.DUMP ?? '';

/* =========================================================== A. perdido → mapa */
section('A. Perdido → consultar o mapa do jogo (START) e seguir o desconhecido');
{
  const w = new World();
  w.link(0x10, 0x20, 'PINK');
  const seen: string[] = [];
  const { actions } = run(w, 2000, (t, a) => {
    if (DUMP === 'a' && t % 200 === 0) {
      const n = nav(a);
      seen.push(`[${t}] ${a.sceneLabel} lost=${n?.lost} sev=${n?.lostSeverity} dir=${n?.preferredDirection} cover=${n?.mapRead?.coveragePct ?? '-'}`);
    }
  });
  if (seen.length > 0) console.log(seen.join('\n'));
  const lostTick = actions.findIndex((a) => nav(a)?.lost === true);
  const startPresses = actions.filter((a) => ks(a).includes('START')).length;
  const readOk = actions.some((a) => nav(a)?.mapRead?.ok === true);
  const last = actions[actions.length - 1]!;
  let maxMenuRun = 0;
  let run0 = 0;
  for (const a of actions) {
    if ((a.sceneLabel ?? '').startsWith('Mapa')) {
      run0++;
      maxMenuRun = Math.max(maxMenuRun, run0);
    } else run0 = 0;
  }

  check('detecta que está perdido (oscilação entre 2 salas)', lostTick >= 0, `primeiro tick perdido: ${lostTick}`);
  check('aperta START para abrir o mapa', startPresses > 0, `START x${startPresses}`);
  check('não fica segurando o mapa aberto (abre e fecha em ≤ 24 ticks)', maxMenuRun <= 24, `máx ${maxMenuRun} ticks`);
  check('não spam: leitura com moderação em 2000 ticks', startPresses <= 12, `${startPresses} pressionamentos`);
  check('a tela de mapa foi lida de verdade (pixels)', readOk);
  check('cobertura do mapa registrada no snapshot', (nav(last)?.mapRead?.coveragePct ?? 0) > 0, `cov=${nav(last)?.mapRead?.coveragePct}`);
  check('hint do mapa vira preferência de direção (RIGHT: azul à direita)', nav(last)?.preferredDirection === 'RIGHT', `dir=${nav(last)?.preferredDirection}`);
  check('as duas salas ficaram no grafo', (nav(last)?.roomsExplored ?? 0) >= 2, `salas=${nav(last)?.roomsExplored}`);

  check('a consulta não travou a exploração (o agente anda de verdade)', actions.filter((a) => ks(a).includes('RIGHT') || ks(a).includes('LEFT')).length > 700, `${actions.filter((a) => ks(a).includes('RIGHT') || ks(a).includes('LEFT')).length} ticks andando`);
  check('o mapa não ficou na tela no fim da corrida', !w.mapShown);
}

/* ================================================== B. comporta vermelha → voltar */
section('B. Comporta vermelha: não gasta agora, volta quando tiver munição');
{
  const w = new World();
  const right = { side: 'RIGHT' as const, to: 0x30, color: 'RED' as const, closed: true };
  w.room(0x10).doors.push(right);
  w.room(0x30).doors.push({ side: 'LEFT', to: 0x10, color: 'PINK', closed: false });
  w.room(0x30).items.push({ x: 130, y: FLOOR_Y - 4, kind: 'MISSILE' });

  const first = run(w, 500);
  const colors = nav(first.actions[first.actions.length - 1]!)?.currentRoomDoors ?? [];
  check('reconheceu a cor vermelha da comporta olhando o frame', colors.some((d) => d.color === 'RED' && d.key.startsWith('RIGHT')), colors.map((c) => `${c.key}:${c.color}`).join(','));
  check('com porta vermelha sem 5 mísseis, a sala do outro lado fica por abrir', w.cur === 0x10 && right.closed, `sala=0x${w.cur.toString(16)} closed=${right.closed} tiros=${w.hatchShots}`);
  check('não queima munição em comporta que não pode abrir', w.missileShotsAtHatch <= 6 && w.missiles >= 0, `${w.missileShotsAtHatch} mísseis gastos, resta ${w.missiles}`);

  // "e depois volta quando tiver a habilidade necessária"
  w.missiles = 50;
  w.maxMissiles = 50;
  const after = run(w, 500);
  const lastSnap = nav(after.actions[after.actions.length - 1]!);
  check('com munição, a porta trancada volta a ser candidata', !right.closed, `closed=${right.closed} tiros=${w.hatchShots}`);
  check('atravessou e coletou a expansão do outro lado', w.cur === 0x30 || w.room(0x30).items.length === 0, `sala=0x${w.cur.toString(16)} itens=${w.room(0x30).items.length}`);
  check('capacidade subiu com a coleta (55 = 11 expansões)', w.maxMissiles === 55, `cap=${w.maxMissiles}`);
  const missileRow = lastSnap?.checklist.find((c) => c.id === 'missiles');
  check('checklist mostra 11/46 expansões de míssil', missileRow?.have === 11, `${missileRow?.have}/${missileRow?.total}`);
  check('resumo do checklist presente no snapshot', (lastSnap?.checklistSummary ?? '').length > 5, lastSnap?.checklistSummary ?? 'vazio');
}

/* ==================================================== C. item → objetivo real */
section('C. Item conhecido em sala vizinha vira objetivo com rota');
{
  const w = new World();
  w.link(0x10, 0x20, 'PINK');
  w.room(0x20).items.push({ x: 200, y: FLOOR_Y - 4, kind: 'TANK' });
  const { actions } = run(w, 200);
  const targetTicks = actions.filter((a) => nav(a)?.target?.kind === 'ITEM').length;
  check('o plano escolhe a sala com item como alvo', targetTicks > 0, `${targetTicks} ticks com alvo ITEM`);
  check(
    'na sala sem mapa, o alvo é a fronteira pela porta RIGHT',
    actions.some((a) => {
      const n = nav(a);
      return snap(a)?.roomId === 0x10 && n?.target?.kind === 'FRONTIER' && String(n.target.firstDoor ?? '').startsWith('RIGHT');
    }),
  );
  check('chegou e pegou o tanque de energia', w.maxHealth === 299, `vida máx ${w.maxHealth}`);
  check('tanque registrado no checklist (2 de 14)', (nav(actions[actions.length - 1]!)?.checklist.find((c) => c.id === 'energy-tanks')?.have ?? 0) === 2);
}

/* ================================================== D. chefe vivo não interrompe */
section('D. Com chefe na sala, nada de abrir o mapa no meio da luta');
{
  const w = new World();
  w.link(0x10, 0x20, 'PINK');
  w.room(0x10).bossHp = 900;
  w.room(0x20).bossHp = 900; // o mundo inteiro tem chefe: nenhuma sala é "limpa" para ler mapa
  const { actions } = run(w, 500);
  const starts = actions.filter((a) => ks(a).includes('START')).length;
  check('nenhum START com chefe vivo na tela', starts === 0, `${starts} pressionamentos`);
  check('luta priorizada (modo de combate/observação do chefe)', actions.some((a) => a.snapshot?.bossFight !== undefined) || actions.some((a) => (a.sceneLabel ?? '').includes('Chefe') || (a.sceneLabel ?? '').includes('Combate')));
}


/* =========================================== E. sala cercada por lava (screenshot) */
section('E. Lava no chão: não andar para dentro, procurar a saída vertical');
{
  // Reproduz a forma da sala do print: Samus numa saliência, o lago ocupando o resto do
  // "chão" (que o mapa de blocos jura que é sólido) e a saída sendo uma porta PARA CIMA.
  const w = new World();
  const ledge = w.room(0x10);
  ledge.floorY = 144;
  ledge.lava = { topRow: 10, fromBx: 8 };
  ledge.doors.push({ side: 'UP', to: 0x11, color: 'PINK', closed: false, x: 72, y: 74 });
  const above = w.room(0x11);
  above.floorY = FLOOR_Y;
  above.items.push({ x: 150, y: FLOOR_Y - 6, kind: 'TANK' });
  const { actions } = run(w, 480);
  const inLedgeRoom = actions.filter((a) => (a.reason ?? '').includes('0x10'));
  const n = nav(inLedgeRoom[0] ?? actions[actions.length - 1]!);
  const hpWhilePinned = actions.map((a) => a.snapshot?.health ?? 199);
  const sawLavaReason = actions.some((a) => (a.reason ?? '').includes('lava') || (a.sceneLabel ?? '').includes('lava'));
  check('o lago foi reconhecido do frame', n?.floorHazard === 'LAVA', `hazard=${n?.floorHazard} topRow=${n?.lavaTopRow}`);
  check('linha da surface registrada (>= 9)', (n?.lavaTopRow ?? -1) >= 9 && (n?.lavaTopRow ?? 99) <= 12, `row=${n?.lavaTopRow}`);
  check('a vida nunca caiu enquanto na sala de lava', Math.min(...hpWhilePinned.slice(0, 20)) >= 199, `min-vida=${Math.min(...hpWhilePinned)}`);
  check('o motivo das ações explica a beira de lava', sawLavaReason);
  check('subiu pela porta superior e saiu da sala', w.cur === 0x11, `sala=0x${w.cur.toString(16)}`);
  check('chegou ao tanque de energia da sala de cima', w.maxHealth === 299 || w.room(0x11).items.length === 0, `vida máx=${w.maxHealth} itens=${w.room(0x11).items.length}`);
}

/* ========================================= E2. HP crítico na borda do lago */
section('E2. Com 1 HP, recuar para uma coluna segura em vez de ficar preso na lava');
{
  const w = new World();
  const ledge = w.room(0x10);
  ledge.floorY = 144;
  ledge.lava = { topRow: 10, fromBx: 8 };
  ledge.doors.push({ side: 'RIGHT', to: 0x11, color: 'PINK', closed: false });
  w.room(0x11);
  w.sx = 7 * 16 + 8;
  w.health = 1;
  const { actions } = run(w, 40);
  const criticalEscape = actions.find((a) => (a.reason ?? '').includes('HP crítico'));
  check('a regra crítica de fuga foi ativada junto à lava', criticalEscape !== undefined);
  check('o primeiro movimento crítico recua da lava', Boolean(criticalEscape && ks(criticalEscape).includes('LEFT')), criticalEscape?.keys?.join('+'));
  check('a fuga não consome o último HP', w.health === 1, `vida=${w.health}`);
}

/* =============================================== F. lava sem saída: não se matar */
section('F. Lava cercada, sala sem saída vertical: parar em vez de morrer');
{
  const w = new World();
  const trap = w.room(0x10);
  trap.floorY = 144;
  trap.lava = { topRow: 10, fromBx: 9 };
  const { actions } = run(w, 1400);
  const n = nav(actions[actions.length - 1]!);
  check('não morreu andando na lava (vida >= 190)', w.health >= 190, `vida=${w.health}`);
  check('ficou na sala, preso na beirada (não teletransportou)', w.cur === 0x10, `sala=0x${w.cur.toString(16)}`);
  check('declarou-se perdido (o que libera a consulta de mapa)', (n?.lostSeverity ?? 0) >= 1, `sev=${n?.lostSeverity} causa=${n?.lostCause}`);
  check('tentou a leitura do mapa em vez de só andar de um lado para o outro', actions.some((a) => ks(a).includes('START')));
}

/* ============================== G. comporta no teto sobre a lava: atirar para cima */
section('G. Porta do teto FECHADA sobre o lago: atirar nela e pular');
{
  const w = new World();
  const ledge = w.room(0x10);
  ledge.floorY = 144;
  ledge.lava = { topRow: 10, fromBx: 8 };
  ledge.doors.push({ side: 'UP', to: 0x11, color: 'RED', closed: true, x: 72, y: 74 });
  w.missiles = 20;
  const above = w.room(0x11);
  above.items.push({ x: 150, y: FLOOR_Y - 6, kind: 'TANK' });
  const { actions } = run(w, 600);
  const opened = ledge.doors.every((d) => !d.closed);
  const hpMin = Math.min(...actions.map((a) => a.snapshot?.health ?? 199));
  check('selecionou míssil no HUD', actions.some((a) => ks(a).includes('SELECT')), 'SELECT nunca apareceu');
  check('atirou PARA CIMA na comporta', actions.some((a) => (a.reason ?? '').includes('atirando para cima')));
  // no simulador cada disparo também custa 1 míssil, além dos 5 da abertura: 20 → 14-15
  check('pagou o preço da porta vermelha', w.missiles >= 14 && w.missiles <= 15, `restam ${w.missiles}, tiros=${w.missileShotsAtHatch}`);
  check('a comporta abriu', opened);
  check('subiu por ela e saiu da sala', w.cur === 0x11, `sala=0x${w.cur.toString(16)}`);
  check('a vida nunca caiu (lava intacta)', hpMin >= 199, `min=${hpMin}`);
}

/* ==================== H. Gravity Suit: lava vira chão — atravessa com pulos em cadeia */
section('H. Gravity Suit + Space Jump: atravessa o lago em vez de evitar');
{
  const w = new World();
  w.itemsMask = 0x0020 | 0x0200; // Gravity Suit + Space Jump
  const lakeRoom = w.room(0x10);
  lakeRoom.floorY = 144;
  lakeRoom.lava = { topRow: 10, fromBx: 5 };
  lakeRoom.doors.push({ side: 'RIGHT', to: 0x21, color: 'PINK', closed: false });
  w.room(0x21).items.push({ x: 150, y: FLOOR_Y - 6, kind: 'MISSILE' });
  const { actions } = run(w, 400);
  const n = nav(actions[0]!);
  const jumps = actions.filter((a) => ks(a).includes('A')).length;
  check('com a suit, nenhuma célula de lava é vetada', n?.floorHazard === 'NONE', `hazard=${n?.floorHazard}`);
  check('atravessou o lago até a porta direita', w.cur === 0x21, `sala=0x${w.cur.toString(16)}`);
  check('pegou a expansão do outro lado', w.room(0x21).items.length === 0);
  check('usou pulo em cadeia sobre a lava (space jump)', jumps >= 3, `${jumps} pulos`);
  check('o custo foi o de raspão, não morte', w.health >= 140 && w.health <= 198, `vida=${w.health}`);
}

/* ============ I. menu só depois de 3 min do load (ou logo após carregar um Save) ============ */
section('I. Portão do menu: 3 minutos após o load, ou a permissão de um save');
{
  const buildTrapWorld = () => {
    const w = new World();
    const trap = w.room(0x10);
    trap.floorY = 144;
    trap.lava = { topRow: 10, fromBx: 9 };
    return w;
  };
  // (1) portão por tempo
  {
    const w = buildTrapWorld();
    const agent: any = new LocalVisionAgent();
    agent.menuArmAfterTicks = 300; // "3 minutos" encolhidos para caber no teste
    let firstStart = -1;
    let panRight = false;
    let panLeft = false;
    for (let t = 0; t < 700; t++) {
      const a = agent.decide(w.frame(), 'action', 'Difícil', w.wram());
      if (firstStart < 0 && ks(a).includes('START')) firstStart = t;
      if ((a.sceneLabel ?? '').includes('área à direita')) panRight = true;
      if ((a.sceneLabel ?? '').includes('área à esquerda')) panLeft = true;
      w.apply(a);
    }
    check('antes do tempo, o START nunca aparece', firstStart >= 300, `primeiro START no tick ${firstStart}`);
    check('abre o menu assim que o tempo fecha', firstStart >= 300 && firstStart < 420, `tick ${firstStart}`);
    check('varre direita e esquerda procurando a habilidade', panRight && panLeft, `→=${panRight} ←=${panLeft}`);
    check('fecha o mapa de novo', !w.mapShown);
  }
  // (2) carregar um save dá permissão imediata
  {
    const w = buildTrapWorld();
    const agent: any = new LocalVisionAgent();
    agent.menuArmAfterTicks = 1_000_000; // "nunca" por tempo
    let firstStart = -1;
    for (let t = 0; t < 560; t++) {
      if (t === 400) agent.noteSaveStateLoaded();
      const a = agent.decide(w.frame(), 'action', 'Difícil', w.wram());
      if (firstStart < 0 && ks(a).includes('START')) firstStart = t;
      w.apply(a);
    }
    check('save carregado libera o menu na hora', firstStart >= 400 && firstStart < 460, `tick ${firstStart}`);
  }
}

/* ============ J. autocorreção: paleta que nenhum tier conhece, descoberta apanhando ============ */
section('J. Lava de paleta DESCONHECIDA: a IA descobre o corte sozinha e para de andar nela');
{
  // #aa2222 (r=170) está abaixo do corte calibrado à mão (r>185) e fora do laranja clássico:
  // no primeiro passo o detector NÃO vê nada — é exatamente a situação do print do usuário,
  // com a diferença que aqui ninguém mexe no código. Bolhas #e8b060 existem (a estrutura do
  // poço continua sendo a de um lago), só o corpo é escuro demais para o threshold fixo.
  const w = new World();
  const room = w.room(0x10);
  room.floorY = 144;
  room.lava = { topRow: 10, fromBx: 8, rgb: [170, 34, 34], bubble: [232, 176, 96] };
  const { actions } = run(w, 700);
  const snap = (i: number) => actions[i]?.snapshot?.mapExploration;
  const firstHazard = actions.findIndex((a) => a.snapshot?.mapExploration?.floorHazard === 'LAVA');
  const firstDamage = actions.findIndex((a) => (a.snapshot?.health ?? 199) < 199);
  const corrected = actions.find((a) => (a.snapshot?.mapExploration?.corrections?.length ?? 0) > 0);
  const rec = corrected?.snapshot?.mapExploration?.corrections?.[0];
  const calib = actions[actions.length - 1]?.snapshot?.mapExploration?.lavaCalib;
  check('o detector cego no início (nenhum lago reconhecido antes do dano)', firstHazard < 0 || firstDamage < firstHazard, `dano=${firstDamage} lava=${firstHazard}`);
  check('o dano aconteceu (é o rótulo do erro)', firstDamage >= 0, `tick=${firstDamage}`);
  check('a IA registrou o próprio erro', !!rec && rec.kind === 'LAVA_UNSIGHTED', rec ? `${rec.kind}` : 'nenhuma correção');
  check('o diagnóstico cita as cores medidas do frame', /#[0-9a-f]{6}/i.test(rec?.diagnosis ?? ''), rec?.diagnosis ?? '');
  check('a calibração adotada é DERIVADA, não a fixa', !!calib && calib.minRed !== 185 && calib.minRed >= 150 && calib.minRed <= 214, `r>${calib?.minRed}`);
  check('depois da correção o lago passa a ser reconhecido', firstHazard >= 0 && firstDamage >= 0 && firstHazard > firstDamage && firstHazard - firstDamage <= 3, `Δ=${firstHazard - firstDamage}`);
  const tail = actions.slice(-120);
  const hpTail = tail.map((a) => a.snapshot?.health ?? 999);
  check('e a vida para de cair (saiu do lago)', Math.min(...hpTail) === Math.max(...hpTail), `${Math.min(...hpTail)}→${Math.max(...hpTail)}`);
  check('não ficou andando para dentro: terminou fora da lava', w.sx < 8 * 16, `x=${Math.round(w.sx)}`);
  check('a revisão classificou a correção', rec?.status === 'ACTIVE' || rec?.status === 'HELPED', rec?.status);
  console.log(`    \x1b[2m↳ ${rec?.diagnosis}\n      ↳ ${rec?.action}\x1b[0m`);
}

/* ========== K0. Metroid Grande: dreno só no prólogo; depois do resgate, seguir em frente */
section('K0. Evento do Metroid Grande: deixar drenar e NÃO ficar esperando depois');
{
  // (1) prólogo: o dreno é o roteiro — ela tem que IR para o contato, não fugir;
  // (2) passado o resgate, o bicho é boletim: o que vale é a próxima coisa da lista.
  const mk = () => {
    const w = new World();
    w.health = 60;
    w.maxHealth = 99;
    w.countdownActive = true;
    const room = w.room(0x10);
    room.floorY = 144;
    room.metroid = { x: 200, y: 128, vx: 0, big: true };
    w.sx = 110;
    w.sy = 144;
    return w;
  };

  const prologue = mk();
  prologue.room(0x10).items.push({ x: 240, y: 138, kind: 'MISSILE' });
  const r1 = run(prologue, 120);
  const closedIn = Math.abs((prologue.room(0x10).metroid?.x ?? 0) - prologue.sx);
  check('no prólogo ela NÃO foge do Metroid Grande', !r1.actions.some((a) => (a.reason ?? '').includes('fugir')), 'sem fuga');
  check('ela fecha para o contato (o dreno é por toque)', closedIn < 110, `distância=${Math.round(closedIn)}`);
  check(
    'o motivo diz que ela está SEGUINDO o bicho (e não atirando nele)',
    r1.actions.some((a) => /dreno|escolt|acompanh/i.test(`${a.reason ?? ''} ${a.sceneLabel ?? ''}`)),
    r1.actions[r1.actions.length - 1]?.sceneLabel,
  );
  check(
    'sem bala gasta no Metroid (ele não morre sem gelo)',
    !r1.actions.some((a) => (a.keys ?? []).some((k) => k === 'X') || a.key === 'X'),
    r1.actions.filter((a) => ks(a).includes('X')).map((a) => `${a.sceneLabel}:${a.reason}`).slice(0, 4).join(' | '),
  );

  const after = mk();
  // já saiu do estado "prólogo" (tem o lançador de mísseis): o bicho deixa de ser o ROTEIRO
  // e passa a ser só um dado do quadro — o que vale é o item parado na sala
  after.itemsMask = 0x0001;
  after.room(0x10).items.push({ x: 60, y: 138, kind: 'MISSILE' });
  // t=4: o resgate do prólogo aconteceu (o codex marca o heal); o que vem depois é o teste
  const r2 = run(after, 300, (t, _a, agent) => {
    if (t === 4) (agent as unknown as { bigMetroidHealedTick: number }).bigMetroidHealedTick = 4;
  });
  const idle = r2.actions.filter((a) => !ks(a).some((k) => k === 'LEFT' || k === 'RIGHT' || k === 'UP' || k === 'DOWN')).length;
  check('depois do resgate ela não fica parada ao lado do bicho', idle < r2.actions.length * 0.35, `${idle}/${r2.actions.length} ticks parado`);
  check('volta a buscar o item da sala (tempo é recurso)', after.room(0x10).items.length === 0, `itens=${after.room(0x10).items.length}`);
}

/* ============ K. falso-positivo de paleta: vermelho de cenário não é lago ============ */
section('K. "Lava" que não machuca: ela descobre pisando e para de vetar o chão');
{
  // A paleta do print do usuário enganou o detector numa sala SEM lava (estrutura carmim
  // idêntica à do poço). Se o veto não puder ser desmentido, a IA fica parada na beira para
  // sempre — é o "está confusa, não consegue avançar". Aqui o chão é pintado como lava mas
  // não causa dano: a prova negativa tem que derrubar o veto.
  const w = new World();
  const room = w.room(0x10);
  room.floorY = 144;
  room.lava = { topRow: 9, fromBx: 6 };
  room.lavaHarmless = true;
  room.items.push({ x: 214, y: 138, kind: 'MISSILE' });
  // ela COMEÇA em cima do "lago": é assim que o chão do print aparece — vermelhíssimo sob os
  // próprios pés, com o veto ligado
  w.sx = 140;
  w.sy = 144;
  const { actions } = run(w, 520);
  const first = nav(actions[0]!);
  const last = nav(actions[actions.length - 1]!);
  check('no começo o detector vê o "lago" (é o engano real)', first?.floorHazard === 'LAVA', `hazard=${first?.floorHazard}`);
  check('o veto chegou a travar o caminho (lava citada nas ações)', actions.some((a) => /lava/i.test(a.reason ?? '')));
  check('pisar sem dano derruba o veto da sala', last?.floorHazard === 'NONE', `hazard=${last?.floorHazard}`);
  check('e ela pega o item do outro lado', w.room(0x10).items.length === 0, `itens=${w.room(0x10).items.length}`);
  const rec = last?.corrections?.find((c) => c.kind === 'HAZARD_FALSE_POSITIVE');
  check('o caderno registra o falso-positivo como erro MEU', Boolean(rec), JSON.stringify(last?.corrections?.map((c) => c.kind) ?? []));
  const atVetoOff = actions.findIndex((a) => a.snapshot?.mapExploration?.floorHazard === 'NONE');
  check('e isso acontece cedo (segundos, não um minuto parado)', atVetoOff > 0 && atVetoOff < 300, `tick=${atVetoOff}`);
}

/* ============ L. Metroid atravessando a sala: escoltar, não atirar ============ */
section('L. Metroid na sala: seguir o bicho até a saída em vez de gastar a run');
{
  // O relato: "fica muito tempo ali acabando perdendo o tempo por bobagem em vez de seguir o
  // ômega metroid". O Metroid atravessa a sala para a direita, pela porta aberta; a IA tem que
  // IR ATRÁS dele, sem atirar (matar Metroid exige Ice Beam + míssil, e ela não tem aqui).
  const w = new World();
  const room = w.room(0x10);
  room.floorY = 144;
  room.metroid = { x: 150, y: 120, vx: 0.8 };
  room.doors.push({ side: 'RIGHT', to: 0x21, color: 'PINK', closed: false });
  const missilesBefore = w.missiles;
  const { actions } = run(w, 460);
  const escorting = actions.filter((a) => /scolt/i.test(a.reason ?? ''));
  check('reconheceu o Metroid e entrou em modo de escolta', escorting.length > 20, `${escorting.length} ticks`);
  check('o motivo diz para seguir, não para atirar', escorting.some((a) => /sa\u00edda|escolt/i.test(a.reason ?? '')));
  check('atravessou a porta atrás dele', w.cur === 0x21, `sala=0x${w.cur.toString(16)}`);
  check('sem gastar munição no bicho', w.missiles === missilesBefore, `${missilesBefore}→${w.missiles}`);
  check('e sem tiroteio de mob no caminho', !actions.some((a) => /atirando para cima/i.test(a.reason ?? '')));
  const leftAt = actions.findIndex((a) => a.snapshot?.sceneLabel?.includes('Escoltando'));
  check('não ficou parado esperando: começou a andar na hora', leftAt >= 0 && leftAt < 30, `tick=${leftAt}`);
}

/* ===== M. Contador de auto-destruição: o objetivo vira a porta por onde ela VEIO ===== */
section('M. Fuga com contador: voltar pela rota de entrada, sem abrir mapa e sem bloquear a sala');
{
  // O caso do print do usuário: a área está explodindo (TIME correndo no HUD), ela "buja" no
  // poço sem saber para onde ir e morre na explosão. O planificador de fronteira não serve para
  // fuga — durante o contador o destino é o caminho de volta, e as defesas anti-loop do agente
  // (ban de aresta, veto de chegada, leitura de mapa, BLOCK_ROOM) têm que SAIR do caminho, porque
  // atravessar a mesma porta de novo é exatamente o plano.
  const w = new World();
  w.link(0x10, 0x20, 'PINK');
  w.link(0x20, 0x30, 'PINK');
  w.room(0x30).items.push({ x: 210, y: 138, kind: 'MISSILE' });
  const agent = new LocalVisionAgent();
  (agent as unknown as { menuArmAfterTicks: number }).menuArmAfterTicks = 0;
  const acts: AIAction[] = [];
  const roomSeq: number[] = [];
  const tgtFromTick: string[] = [];
  let deepAt = -1;
  let outAt = -1;
  let ESCAPE_AT = -1;
  let startBefore = 0;
  for (let t = 0; t < 1400; t++) {
    // o contador liga no tick em que ela pisa na sala mais funda — é o caso do print: sem rota de
    // fuga, "voltar por onde veio" apontava para MAIS DENTRO da área explodindo
    if (ESCAPE_AT < 0 && w.cur === 0x30) {
      ESCAPE_AT = t;
      w.countdownActive = true;
      startBefore = w.startPresses;
    }
    const a = agent.decide(w.frame(), 'action', 'Difícil', w.wram());
    acts.push(a);
    roomSeq.push(w.cur);
    tgtFromTick.push(
      ((agent as unknown as { navTarget: { label?: string } | null }).navTarget?.label ?? '-'),
    );
    w.apply(a);
    if (deepAt < 0 && w.cur === 0x30) deepAt = t;
    if (deepAt >= 0 && t > ESCAPE_AT && outAt < 0 && w.cur !== 0x30) outAt = t;
  }
  const after = acts.slice(ESCAPE_AT);
  const navTarget = (agent as unknown as { navTarget: { label?: string; kind?: string } | null }).navTarget;

  check('antes do contador ela chegou na sala funda (o teste precisa dela lá dentro)', deepAt >= 0 && ESCAPE_AT > 0, `tick=${deepAt} · contador em ${ESCAPE_AT}`);
  check('o objetivo de fuga é a volta, não a fronteira', /fuga do contador/.test(navTarget?.label ?? ''), navTarget?.label ?? 'sem alvo');
  check('e ela sai da sala funda com o contador rodando', outAt > ESCAPE_AT, `tick de saída=${outAt}`);
  check('atravessa de volta até a sala de origem (a nave)', w.cur === 0x10, `sala=0x${w.cur.toString(16)}`);
  check('e NÃO reentra na sala funda depois de escapar (pingue-pongue no batente de saída mata)', !roomSeq.slice(ESCAPE_AT + 120).includes(0x30), `salas vistas=${[...new Set(roomSeq.slice(ESCAPE_AT + 120))].map((r) => '0x' + r.toString(16)).join(',')}`);
  check('não abre o mapa enquanto a área explode (cada tick é tempo de vida)', w.startPresses === startBefore, `${w.startPresses - startBefore} START no trecho`);
  check('nenhum degrau BLOCK_ROOM/MAP_READ durante a fuga', !after.some((a) => /BLOCK_ROOM|MAP_READ/.test(a.sceneLabel ?? '')), after.map((a) => a.sceneLabel ?? '').filter((l) => l.includes('Escape')).slice(0, 2).join(','));
  const pushed = after.slice(0, 40).some((a) => ks(a).includes('LEFT'));
  check('começa a andar para fora em <40 ticks (não fica bujando)', pushed);
  check('e sai da sala funda em <120 ticks de contador (≈15 s de jogo)', outAt - ESCAPE_AT < 120, `${outAt - ESCAPE_AT} ticks`);
  check('o alvo de fuga vale desde o primeiro tick do contador (não espera a cadência de 40)', tgtFromTick.slice(ESCAPE_AT, ESCAPE_AT + 8).every((l) => /fuga do contador/.test(l)), tgtFromTick.slice(ESCAPE_AT, ESCAPE_AT + 3).join(' | ') || 'sem alvo');
  check('o orçamento de porta não bloqueia a rota de saída', !after.some((a) => (a.sceneLabel ?? '').includes('Porta desistida')));

  // O SEGUNDO print do usuário: `TIME 00'07"59` — sete SEGUNDOS, não os 3 minutos da auto-destruição
  // de área. É a sala que explode, e aí "voltar para a sala de origem" é a direção errada se a
  // origem É a sala que explode. Medido com a regra antiga (alvo terminal só depois de recuar ≥1 sala
  // + estar em casa): em um mundo de duas salas ela cruzava para 0x20, o alvo ainda era "sala de
  // origem alcançada", `home` continuava false, a porta velha seguia viva no activeDoorKey e ela
  // pingava 0x10 ⇄ 0x20 os 400 ticks — com o timer morrendo.
  const w2 = new World();
  w2.link(0x10, 0x20, 'PINK');
  w2.room(0x10).floorY = 144;
  w2.countdownActive = true;
  w2.countdownSeconds = 8;
  w2.sx = 120; // no meio da sala que começou a explodir
  const agent2 = new LocalVisionAgent();
  (agent2 as unknown as { menuArmAfterTicks: number }).menuArmAfterTicks = 0;
  const acts2: AIAction[] = [];
  const rooms2: number[] = [];
  for (let t = 0; t < 400; t++) {
    const a = agent2.decide(w2.frame(), 'action', 'Difícil', w2.wram());
    acts2.push(a);
    rooms2.push(w2.cur);
    w2.apply(a);
  }
  const movedOut = acts2.slice(0, 120).some((a) => ks(a).includes('LEFT') || ks(a).includes('RIGHT'));
  check('com timer CURTO ela anda para fora da sala que explode em <120 ticks', movedOut);
  check('e sai da sala que está explodindo (0x10 → 0x20)', w2.cur === 0x20, `sala=0x${w2.cur.toString(16)}`);
  // a porta da sala que explode é a LEFT de 0x20: depois de escapar ela não pode mais segurá-la
  check(
    'fora da sala que explode ela solta a porta de volta (nada de LEFT no fim)',
    acts2.slice(120).every((a) => !ks(a).includes('LEFT')),
    `${acts2.slice(120).filter((a) => ks(a).includes('LEFT')).length} ticks com LEFT em 280`,
  );
  check(
    'e não pinga entre as duas salas',
    new Set(rooms2.slice(120)).size === 1,
    [...new Set(rooms2.slice(120))].map((r) => '0x' + r.toString(16)).join(','),
  );
  check(
    'o timer curto não habilita a leitura do mapa nem o alvo de área',
    (agent2 as unknown as { escapeTimerLong: boolean }).escapeTimerLong === false && w2.startPresses === 0,
  );

  // O caso que a regra antiga (parar assim que sai da sala que explode) REPROVA no ROM real: com 45 s
  // injetados em $7E:0943, `countdownSeconds < 120` ⇒ "timer curto" ⇒ ela recuou de 0x8B5A para
  // 0x8B7D, a fuga foi declarada cumprida no batente e ela apertou LEFT parada em x=37 por 228
  // ticks. O tempo restante NÃO diz se explode a sala ou a área, e parar nunca é plano enquanto o
  // relógio corre. Aqui: cadeia de 3 salas, timer de 20 s ligado na sala funda → ela tem de
  // ATRAVESSAR a sala do meio e chegar na de origem, não estacionar na primeira sala segura.
  const w3 = new World();
  w3.link(0x10, 0x20, 'PINK');
  w3.link(0x20, 0x30, 'PINK');
  w3.room(0x30).items.push({ x: 210, y: 138, kind: 'MISSILE' });
  const agent3 = new LocalVisionAgent();
  (agent3 as unknown as { menuArmAfterTicks: number }).menuArmAfterTicks = 0;
  let esc3 = -1;
  const rooms3: number[] = [];
  for (let t = 0; t < 1400; t++) {
    if (esc3 < 0 && w3.cur === 0x30) {
      esc3 = t;
      w3.countdownActive = true;
      w3.countdownSeconds = 20;
    }
    const a = agent3.decide(w3.frame(), 'action', 'Difícil', w3.wram());
    rooms3.push(w3.cur);
    w3.apply(a);
  }
  check(
    'com timer CURTO na sala FUNDA ela continua recuando até a sala de origem',
    w3.cur === 0x10,
    `sala=0x${w3.cur.toString(16)} · salas vistas=${[...new Set(rooms3.slice(esc3 + 1))].map((r) => '0x' + r.toString(16)).join(',')}`,
  );
  check('e não estaciona na primeira sala segura do caminho', !rooms3.slice(esc3 + 200, esc3 + 260).every((r) => r === 0x20));
  check('sem START e sem bloquear sala no trecho da fuga curta', w3.startPresses === 0);
}

/* ===== N. Alarme vermelho + sala alta + Space Jump: sair pela fronteira, não seguir o Omega ===== */
section('N. Fuga do Omega: sala vertical sob alarme, saída alta à esquerda ainda desconhecida');
{
  const w = new World();
  w.itemsMask = 0x0200; // Space Jump é necessário para alcançar a saída elevada
  w.sx = 240; // entra pela porta da sala inicial para registrar a sala de origem no grafo
  w.sy = FLOOR_Y;
  w.room(0x10).doors.push({ side: 'RIGHT', to: 0x20, color: 'PINK', closed: false });

  const verticalRoom = w.room(0x20);
  verticalRoom.floorY = 176;
  verticalRoom.roomHeightPx = 512;
  verticalRoom.roomHeightBlocks = 32;
  verticalRoom.redAlarm = true;
  verticalRoom.sparks = [{ x: 90, y: 188 }, { x: 164, y: 204 }];
  verticalRoom.metroid = { x: 220, y: 150, vx: 0 };
  const entryDoorKey = `LEFT@0:${Math.floor(verticalRoom.floorY / 16)}`;
  const highExitKey = 'LEFT@0:3';
  verticalRoom.doors.push(
    { side: 'LEFT', to: 0x10, color: 'PINK', closed: false, y: verticalRoom.floorY },
    { side: 'LEFT', to: 0x40, color: 'UNKNOWN', closed: false, y: 48 },
  );

  const agent = new LocalVisionAgent();
  agent.menuArmAfterTicks = 0;
  agent.decide(w.frame(), 'action', 'Difícil', w.wram());
  w.apply({ key: 'RIGHT', keys: ['RIGHT'], time: 125, phase: 'run' });
  check('a simulação entrou pela porta inferior e registrou a origem', w.cur === 0x20, `sala=0x${w.cur.toString(16)}`);

  w.countdownActive = true;
  w.countdownSeconds = 20;
  const actions: AIAction[] = [];
  const alignedActions: AIAction[] = [];
  let firstEscapeAction: AIAction | undefined;
  for (let t = 0; t < 240 && w.cur === 0x20; t++) {
    const action = agent.decide(w.frame(), 'action', 'Difícil', w.wram());
    firstEscapeAction ??= action;
    actions.push(action);
    if (Math.abs(w.sy - 48) <= 36 && Math.abs(w.sx - 10) <= 80) alignedActions.push(action);
    w.apply(action);
  }

  const firstNav = firstEscapeAction?.snapshot?.mapExploration;
  const target = firstNav?.target;
  const highExitColor = firstNav?.currentRoomDoors.find((d) => d.key === highExitKey)?.color;
  check('a sala do teste é vertical e o Space Jump está ativo', verticalRoom.roomHeightPx! > W && (w.itemsMask & 0x0200) !== 0);
  check('o planejador escolhe a saída alta não explorada, não a porta de entrada', target?.firstDoor === highExitKey && target.firstDoor !== entryDoorKey, `alvo=${target?.firstDoor ?? 'null'} · entrada=${entryDoorKey}`);
  check('o primeiro tick já é fuga, não pacing/combate do Omega', Boolean(firstEscapeAction && /Fuga/.test(firstEscapeAction.sceneLabel ?? '') && !/Omega Metroid · Temporizador/.test(firstEscapeAction.sceneLabel ?? '')), firstEscapeAction?.sceneLabel ?? 'sem ação');
  check('a luz de alarme não reclassifica a saída como porta vermelha', highExitColor !== 'RED', `cor=${highExitColor ?? 'UNKNOWN'}`);
  check('o piso vermelho do alarme não ativa veto de lava', actions.every((a) => nav(a)?.floorHazard !== 'LAVA'), `lava=${actions.filter((a) => nav(a)?.floorHazard === 'LAVA').length} ticks`);
  check('a Samus atravessa a saída alta à esquerda durante o contador', w.cur === 0x40, `sala final=0x${w.cur.toString(16)}`);
  check('não inverte para a direita nem desiste da porta na aproximação',
    !alignedActions.some((a) => ks(a).includes('RIGHT')) && !actions.some((a) => (a.sceneLabel ?? '').includes('Porta desistida')),
    `ações alinhadas=${alignedActions.length}`);
  check('alinhada em Y, mantém LEFT, atira e não salta até atravessar',
    alignedActions.length > 0 &&
      alignedActions.every((a) => ks(a).includes('LEFT') && !ks(a).includes('RIGHT') && !ks(a).includes('A')) &&
      alignedActions.some((a) => ks(a).includes('X')),
    alignedActions.map((a) => ks(a).join('+')).join(' | ') || 'sem tick alinhado');
  check('não dispara mísseis em portas por causa da iluminação do alarme', w.missileShotsAtHatch === 0, `${w.missileShotsAtHatch} tiros de míssil`);
}

/* ===== O. Desvio interno por plataformas antes de uma porta alta na mesma parede ===== */
section('O. Porta elevada na mesma parede: respeitar o waypoint interno das plataformas');
{
  // Baseado no mapa WRAM real da sala 0x8CB3. A Samus fica perto da parede esquerda, mas o
  // primeiro passo para sair pela porta LEFT no alto precisa ir para RIGHT, por dentro, antes
  // de contornar a saliência e subir. Antes da correção, o alinhamento lateral forçava LEFT/NONE.
  const roomRows = [
    '8888888888888888', '8888888888888888', '8888888888888888', '9000008888888888',
    '88bbbb8888888888', '88bbbb8000000888', '88000000000000c9', '88000000000000d9',
    '88000000000000d9', '88000000000000d9', '8800888888888888', '8800888888888888',
    '8800011188888888', '8800000000000888', '8800000000000088', '8811000000000088',
    '8881100000000088', '8888110000000088', '8888888000000088', '8888888000000088',
    '8800000000001188', '8800000000011888', '8800000000118888', '9000000008888888',
    '9000000008888888', '9000000000000088', '8880000000000088', '8880000000000088',
    '888888888888b588', '888888888888b588', '888888888888b588', '8888888888880088',
    '8888888888880088', '8888888888880088', '8888888888880088', '8888888888880088',
    '8888888888880088', '8888888888880088', '8888888888880088', '8888888888880088',
    '8888888888880088', '8888888888880088', '8888888888880088', '8888888888880088',
    '8888888888880088', '8888888888880088', '8888888888880088', '8888888888889988',
  ];
  const roomTiles = Uint8Array.from(roomRows.join(''), (tile) => Number.parseInt(tile, 16));
  const roomWram = {
    valid: true,
    gameState: 8,
    roomId: 0x8cb3,
    roomWidthBlocks: 16,
    roomHeightBlocks: 48,
    roomWidthPx: 256,
    roomHeightPx: 768,
    cameraX: 0,
    cameraY: 0,
    samusX: 37,
    samusY: 332,
    itemsMask: 0xfbbf, // Gravity, Hi-Jump, Space Jump e Morph Ball, como no playtest
    powerBombs: 0,
    enemies: [],
    blockTypes: roomTiles,
    btsBytes: new Uint8Array(roomTiles.length),
  } as unknown as MetroidWramSnapshot;
  const routeAgent = new LocalVisionAgent();
  const routeAgentInternals = routeAgent as unknown as {
    planPathInRoom: (
      wram: MetroidWramSnapshot,
      targets: Array<{ key: string; bx: number; by: number; priority: number }>,
    ) => { dir: 'LEFT' | 'RIGHT'; wpBx: number; wpBy: number; goalKey: string; jump: boolean; drop: boolean } | null;
  };
  const highDoorKey = 'LEFT@0:3-3';
  const pathStep = routeAgentInternals.planPathInRoom(roomWram, [
    { key: highDoorKey, bx: 1, by: 3, priority: 0 },
  ]);
  const currentBx = Math.floor(roomWram.samusX / 16);
  check(
    'o mapa de blocos real produz um primeiro waypoint para dentro rumo à porta alta',
    pathStep?.goalKey === highDoorKey && pathStep.dir === 'RIGHT' && pathStep.wpBx > currentBx,
    JSON.stringify(pathStep),
  );
  const move = chooseSideDoorMove(
    'LEFT', true, currentBx, pathStep?.wpBx ?? null, pathStep?.dir ?? null, 'LEFT', true,
  );
  check('a aproximação da porta respeita RIGHT mesmo junto à parede e sobre a porta de entrada', move === 'RIGHT', `movimento=${move}`);
  check(
    'sem desvio para dentro, ainda segura o movimento horizontal até ganhar altura',
    chooseSideDoorMove('LEFT', true, 2, 2, 'RIGHT', 'LEFT', true) === 'NONE',
  );
  check(
    'alinhada para entrar pela esquerda, retoma a aproximação da soleira',
    chooseSideDoorMove('LEFT', true, 3, 2, 'RIGHT', 'RIGHT', false) === 'LEFT',
  );
  check(
    'o mesmo desvio é respeitado simetricamente numa porta alta à direita',
    chooseSideDoorMove('RIGHT', true, 13, 12, 'LEFT', 'RIGHT', true) === 'LEFT',
  );
  check(
    'não tenta cruzar lateralmente uma coluna sólida abaixo do waypoint alto',
    chooseSideDoorMove('LEFT', false, 7, 6, 'LEFT', 'LEFT', false, true, true, 0) === 'NONE',
  );
  check(
    'se a coluna atual também está bloqueada, recua para a faixa interna livre',
    chooseSideDoorMove('LEFT', false, 6, 6, 'LEFT', 'LEFT', false, true, false, 0) === 'RIGHT',
  );
  check(
    'a trava da coluna respeita a lateral direita e freia a inércia',
    chooseSideDoorMove('RIGHT', false, 8, 9, 'RIGHT', 'RIGHT', false, true, true, -8) === 'RIGHT',
  );
}

/* ===== P. Space Jump em voo: pressionamentos com janela explícita de liberação ===== */
section('P. Space Jump: novo toque aéreo só depois de soltar o botão');
{
  const pulseAgent = new LocalVisionAgent();
  const pulseInternals = pulseAgent as unknown as {
    nextSpaceJumpPulse: (isGrounded: boolean, groundHoldTicks?: number) => boolean;
    samusVy: number;
    jumpCooldown: number;
    jumpHoldRemaining: number;
  };
  pulseInternals.samusVy = 1;
  check('um toque Space Jump é emitido durante a queda', pulseInternals.nextSpaceJumpPulse(false));
  pulseInternals.samusVy = -1;
  check('o próximo tick de decisão solta o botão', !pulseInternals.nextSpaceJumpPulse(false));
  check('não pulsa de novo enquanto Samus ainda sobe', !pulseInternals.nextSpaceJumpPulse(false));
  pulseInternals.samusVy = 1;
  check('um novo toque é possível quando volta a cair', pulseInternals.nextSpaceJumpPulse(false));
}

/* ===== Q. Stall longe da soleira não deve descartar uma saída elevada ===== */
section('Q. Porta alta: só declarar trancada na soleira com evidência');
{
  check(
    'um stall durante a escalada, longe da porta, não a marca trancada',
    !shouldLockDoorAfterStall(true, false, false, false, true),
  );
  check(
    'na soleira, falta de munição pode confirmar a porta inacessível agora',
    shouldLockDoorAfterStall(true, true, false, false, true),
  );
  check(
    'durante a fuga, não bloqueia uma porta sem tiro observado falhar',
    !shouldLockDoorAfterStall(true, true, true, false, true),
  );
  check(
    'durante a fuga, tiro confirmado sem efeito pode bloquear a soleira',
    shouldLockDoorAfterStall(true, true, true, true, false),
  );
}

/* ===== R. A escada de escape não pode reverter uma travessia já na soleira ===== */
section('R. Porta ativa na soleira: deixar o passo de navegação concluir a travessia');
{
  const highDoor = { side: 'LEFT' as const, x: 24, y: 56 };
  check(
    'deferir o escape quando a Samus está na soleira da saída alta',
    shouldDeferEscapeForDoorAttempt(highDoor, 43, 60),
  );
  check(
    'não deferir o escape no meio da sala, longe da soleira',
    !shouldDeferEscapeForDoorAttempt(highDoor, 138, 341),
  );
  check(
    'altura ainda desalinhada mantém os impulsos de subida disponíveis',
    !shouldDeferEscapeForDoorAttempt(highDoor, 43, 95),
  );
  check(
    'a escada não interrompe a tentativa quando a Samus está a 7 px do centro da porta',
    shouldDeferEscapeForDoorAttempt(highDoor, 43, 63),
  );
  check(
    'sem uma porta ativa, a escada de escape continua funcionando',
    !shouldDeferEscapeForDoorAttempt(null, 43, 63),
  );
  check(
    'porta vertical não bloqueia a escada de escape lateral',
    !shouldDeferEscapeForDoorAttempt({ side: 'UP', x: 128, y: 24 }, 128, 24),
  );
  // Falha 2 do playtest (5 min): 675 ticks parada em frente a uma porta JÁ ABERTA porque a
  // deferência resetava a escada todo tick. Porta aberta e stall longo não deferem mais.
  const openDoor = { side: 'RIGHT' as const, x: 192, y: 672, blockedByWall: false };
  check(
    'porta aberta na soleira não segura a escada, mesmo com stall baixo',
    !shouldDeferEscapeForDoorAttempt(openDoor, 182, 672, 56, 20, 6),
  );
  check(
    'porta fechada na soleira para de deferir depois de 36 ticks de stall',
    !shouldDeferEscapeForDoorAttempt(
      { side: 'RIGHT' as const, x: 192, y: 672, blockedByWall: true },
      182,
      672,
      56,
      20,
      40,
    ),
  );
  check(
    'porta fechada com stall jovem mantém a travessia protegida da escada',
    shouldDeferEscapeForDoorAttempt(
      { side: 'RIGHT' as const, x: 192, y: 672, blockedByWall: true },
      182,
      672,
      56,
      20,
      10,
    ),
  );
}

/* ===== S. Porta lateral de uma célula: usar Morph Ball, não empurrar Samus ereta ===== */
section('S. Passagem lateral baixa: entrar em Morph Ball quando o teto bloqueia a altura da Samus');
{
  const narrowLeftDoor = { key: 'LEFT@0:3-3', side: 'LEFT' as const, bx: 1, by: 3 };
  const narrowDoorAtThreshold = { ...narrowLeftDoor, x: 24, y: 56 };
  check(
    'porta lateral com bloco sólido acima exige Morph Ball quando disponível',
    shouldMorphToEnterSideDoor(narrowLeftDoor, true, 0x8),
  );
  check(
    'Morph Ball só é acionada quando a passagem também está alinhada em Y',
    shouldMorphAtSideDoorThreshold(narrowDoorAtThreshold, true, 0x8, 43, 60),
  );
  check(
    'não entra em Morph Ball 7 px abaixo enquanto ainda sobe rápido',
    !shouldMorphAtSideDoorThreshold(narrowDoorAtThreshold, true, 0x8, 43, 63, -34),
  );
  check(
    'aceita o pequeno deslocamento vertical ao estabilizar na soleira',
    shouldMorphAtSideDoorThreshold(narrowDoorAtThreshold, true, 0x8, 43, 65, 2),
  );
  check(
    'não morfa alinhada em Y enquanto ainda sobe rápido',
    !shouldMorphAtSideDoorThreshold(narrowDoorAtThreshold, true, 0x8, 43, 60, -17),
  );
  check(
    'prepara Morph Ball no piso estável alinhado com a porta',
    shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 40, 56, true, 0x8, 0, 0),
  );
  check(
    'aceita o bloco sólido comum observado como piso real (tipo 0x1)',
    shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 54, 56, true, 0x1, 0, 0),
  );
  check(
    'mantém Samus ereta no piso inferior até ganhar altura',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 54, 231, true, 0x1, 0, 0),
  );
  check(
    'não arma Morph Ball em bloco que vai desmoronar',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 54, 56, true, 0x0b, 0, 0),
  );
  check(
    'não arma Morph Ball no ar perto do corredor',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 40, 56, false, 0x8, 0, 0),
  );
  check(
    'não arma a bola longe da faixa horizontal da porta',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 120, 56, true, 0x8, 0, 0),
  );
  check(
    'não inicia a preparação enquanto ainda está descendo rápido',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 40, 56, true, 0x8, 0, 10),
  );
  check(
    'não arma a bola enquanto ainda desliza pela rampa',
    !shouldPrepareMorphForSideDoor(narrowDoorAtThreshold, true, 0x8, 40, 56, true, 0x8, -12, 1),
  );
  check(
    'não entra em Morph Ball cedo enquanto ainda falta altura para a soleira',
    !shouldMorphAtSideDoorThreshold(narrowDoorAtThreshold, true, 0x8, 43, 95),
  );
  check(
    'porta com vão alto não força a Morph Ball',
    !shouldMorphToEnterSideDoor(narrowLeftDoor, true, 0x0),
  );
  check(
    'sem Morph Ball, não emite comando DOWN como se a passagem fosse transponível',
    !shouldMorphToEnterSideDoor(narrowLeftDoor, false, 0x8),
  );
  check(
    'porta lateral padrão de quatro blocos não força Morph Ball pelo teto local',
    !shouldMorphToEnterSideDoor({ key: 'RIGHT@15:6-9', side: 'RIGHT', bx: 14, by: 9 }, true, 0x8),
  );
  check(
    'a regra de passagem baixa só vale para portas laterais',
    !shouldMorphToEnterSideDoor({ key: 'UP@8:0-0', side: 'UP', bx: 8, by: 3 }, true, 0x8),
  );
}

/* ===== T. Fuga com contador: drone aéreo acima da rota é mirado com feixe leve, sem míssil,
   e a rota da porta de saída continua pressionada (vídeo da torre: dois verdes vivos até
   TIME 00"01 enquanto a IA atirava para a parede) ===== */
section('T. Fuga com contador: engajar o drone aéreo sem abandonar a rota de saída');
{
  const w = new World();
  w.link(0x10, 0x20, 'PINK');
  w.countdownActive = true;
  w.countdownSeconds = 20;
  w.room(0x10).drone = { x: 84, y: 86, vx: 1, hp: 36, maxHp: 36 };
  w.sx = 70;
  w.sy = FLOOR_Y;
  const agent = new LocalVisionAgent();
  (agent as unknown as { menuArmAfterTicks: number }).menuArmAfterTicks = 0;
  const acts: AIAction[] = [];
  let deathTick = -1;
  for (let t = 0; t < 260; t++) {
    const a = agent.decide(w.frame(), 'action', 'Difícil', w.wram());
    acts.push(a);
    w.apply(a);
    if (deathTick < 0 && (w.room(0x10).drone?.hp ?? 1) <= 0) deathTick = t;
  }
  const drone = w.room(0x10).drone!;
  const combat = acts.filter(
    (a) => a.snapshot?.mode === 'COMBAT' || (a.sceneLabel ?? '').startsWith('Combate'),
  );
  const aimedBeam = combat.filter((a) => ks(a).includes('UP') && ks(a).includes('X'));
  const routeRight = acts.filter((a) => ks(a).includes('RIGHT')).length;
  const retreatLeft = acts.filter((a) => ks(a).includes('LEFT')).length;
  const selectTicks = acts.filter((a) => ks(a).includes('SELECT')).length;
  check('o drone aéreo acima da rota vira alvo de combate durante o contador', combat.length >= 6, `${combat.length} ticks COMBAT`);
  check('a mira sobe (UP) e o feixe (X) bate no drone acima', aimedBeam.length >= 3, `${aimedBeam.length} ticks mirando UP+X`);
  check('o drone perdeu HP com o feixe básico', drone.hp < drone.maxHp, `${drone.hp}/${drone.maxHp}`);
  check('o drone é eliminado em poucos ticks (não segura a decisão)', drone.hp === 0, `hp=${drone.hp}`);
  check('nenhum míssil/seleção gasta em mob comum de fuga', selectTicks === 0 && w.missiles === 4, `SELECT=${selectTicks} · mísseis=${w.missiles}`);
  check('a tecla da rota de saída (RIGHT) domina o recuo (LEFT)', routeRight > retreatLeft, `RIGHT=${routeRight} · LEFT=${retreatLeft}`);
  check(
    'depois que o drone cai, a decisão não fica presa em COMBAT vazio',
    deathTick < 0 ||
      acts
        .slice(deathTick + 12)
        .filter((a) => a.snapshot?.mode === 'COMBAT' || (a.sceneLabel ?? '').startsWith('Combate'))
        .length <= 4,
    `deathTick=${deathTick}`,
  );
}

/* ===== U. Fallback sem batente: sem tiro na parede e sem pulo ocioso para o teto ===== */
section('U. Sala sem saída alcançável: varrer lateral, não atirar no ar nem subir à toa');
{
  // Prólogo sem energia/munique: sala sem portas nem inimigos força o fallback de exploração.
  const w = new World();
  w.itemsMask = 0;
  w.missiles = 0;
  w.maxMissiles = 0;
  const { actions } = run(w, 320);
  const fallback = actions.filter((a) => (a.sceneLabel ?? '').includes('Exploração ativa'));
  const uSearch = actions.filter((a) => (a.sceneLabel ?? '').includes('Busca em U'));
  const fbX = fallback.filter((a) => ks(a).includes('X')).length;
  const fbA = fallback.filter((a) => ks(a).includes('A')).length;
  const usX = uSearch.filter((a) => ks(a).includes('X')).length;
  const selectTicks = actions.filter((a) => ks(a).includes('SELECT')).length;
  const horiz = actions.filter((a) => ks(a).includes('LEFT') || ks(a).includes('RIGHT')).length;
  check('fallback sem alvo não dispara feixe na parede', fbX === 0, `${fbX} tiros X no fallback`);
  check('fallback sem porta superior não pula periodicamente para o teto', fbA === 0, `${fbA} pulsos A no fallback`);
  check('a busca em U também não atira sem inimigo/porta', usX === 0, `${usX} tiros X na busca em U`);
  check('não gira SELECT sem munição', selectTicks === 0, `${selectTicks} SELECT`);
  check('a varredura horizontal continua procurando a saída', horiz > 120, `${horiz} ticks com direção`);
}

/* ===== V. Causa da morte sobrevive à transição de sala após dano ===== */
section('V. A morte conserva sala, posição e origem do dano após a transição');
{
  const w = new World();
  w.cur = 36081;
  const agent = new LocalVisionAgent();
  (agent as unknown as { menuArmAfterTicks: number }).menuArmAfterTicks = 0;
  agent.decide(w.frame(), 'action', 'Difícil', w.wram());

  w.health = 80;
  w.sx = 144;
  w.sy = 120;
  agent.decide(w.frame(), 'action', 'Difícil', w.wram());

  w.cur = 36151;
  w.health = 0;
  const deathWram = w.wram();
  deathWram.gameState = 6;
  const deathAction = agent.decide(w.frame(), 'action', 'Difícil', deathWram);
  const death = deathAction.snapshot?.deathState;
  check('a morte aponta a sala onde o dano aconteceu', death?.roomId === 36081, `roomId=${death?.roomId}`);
  check('a transição de morte registra a nova sala', death?.deathRoomId === 36151, `deathRoomId=${death?.deathRoomId}`);
  check('a causa e as coordenadas do dano ficam persistidas', death?.cause === 'perigo ambiental' && death.damageX === 144 && death.damageY === 120, JSON.stringify(death));
}

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mSIMULAÇÃO DE NAVEGAÇÃO OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
