// Sensor de WRAM do Super Metroid para a IA headless (referência humana).
//
// Espelha o que o jogador humano lê no HUD/cena: energia, mísseis, supers,
// power bombs, reserva, máscara de itens (Morfosfera etc.), slot selecionado,
// contador de fuga e inimigos da sala. Os offsets vêm do parser já validado
// do motor anterior (src/lib/snesWram.ts, ea11256) e são relativos à base do
// WRAM ($7E0000), que no core libretro aparece em system_ram offset 0.
//
// Este módulo é PURO: não importa o core, então pode ser testado com bytes
// sintéticos e reutilizado pelo treino, pela partida greedy e pela jogatina.

export const MORPH_BALL_BIT = 0x0004; // bit da Morfosfera em itemsMask (legado)

export const WRAM = {
  gameState: 0x0998,
  health: 0x09c2,
  maxHealth: 0x09c4,
  missiles: 0x09c6,
  maxMissiles: 0x09c8,
  supers: 0x09ca,
  maxSupers: 0x09cc,
  powerBombs: 0x09ce,
  maxPowerBombs: 0x09d0,
  selectedHudItem: 0x09d2,
  reserveMax: 0x09d4,
  reserveEnergy: 0x09d6,
  reserveMode: 0x09d8,
  itemsEquipped: 0x09a2,
  itemsMask: 0x09a4,
  beamsEquipped: 0x09a6,
  beamsMask: 0x09a8,
  roomId: 0x079b,
  areaIndex: 0x079f,
  samusX: 0x0af6,
  samusY: 0x0afa,
  pose: 0x0a1c,
  facing: 0x0a1e,
  timerStatus: 0x0943,
  timerSec: 0x0946,
  timerMin: 0x0947,
  enemyBase: 0x0f78,
  enemySlotSize: 0x40,
  enemySlots: 32,
};

function u16(ram, addr) {
  if (ram.length < addr + 2) return 0;
  return (ram[addr] | (ram[addr + 1] << 8)) >>> 0;
}

function bcdToInt(b) {
  return ((b >> 4) & 0x0f) * 10 + (b & 0x0f);
}

function bcdValid(b) {
  return ((b >> 4) & 0x0f) <= 9 && (b & 0x0f) <= 9;
}

/**
 * Lê o estado de recursos a partir de um bloco de WRAM.
 * `ram` pode ser um bloco parcial; campos ausentes viram 0.
 */
export function readResources(ram) {
  const health = u16(ram, WRAM.health);
  const maxHealth = u16(ram, WRAM.maxHealth);
  const timerStatus = u16(ram, WRAM.timerStatus);
  const sec = ram[WRAM.timerSec] ?? 0;
  const min = ram[WRAM.timerMin] ?? 0;
  const timerBcdValid = bcdValid(sec) && bcdValid(min) && bcdToInt(sec) <= 59;
  const countdownSeconds = timerBcdValid ? bcdToInt(min) * 60 + bcdToInt(sec) : 0;
  const countdownActive =
    timerStatus > 0 && timerStatus < 0x0100 && timerBcdValid && countdownSeconds > 0;

  return {
    gameState: u16(ram, WRAM.gameState),
    roomId: u16(ram, WRAM.roomId),
    areaIndex: u16(ram, WRAM.areaIndex),
    health,
    maxHealth,
    reserveEnergy: u16(ram, WRAM.reserveEnergy),
    reserveMax: u16(ram, WRAM.reserveMax),
    missiles: u16(ram, WRAM.missiles),
    maxMissiles: u16(ram, WRAM.maxMissiles),
    supers: u16(ram, WRAM.supers),
    maxSupers: u16(ram, WRAM.maxSupers),
    powerBombs: u16(ram, WRAM.powerBombs),
    maxPowerBombs: u16(ram, WRAM.maxPowerBombs),
    selectedHudItem: u16(ram, WRAM.selectedHudItem),
    itemsMask: u16(ram, WRAM.itemsMask),
    itemsEquipped: u16(ram, WRAM.itemsEquipped),
    beamsMask: u16(ram, WRAM.beamsMask),
    countdownActive,
    countdownSeconds,
    pose: u16(ram, WRAM.pose),
    facing: ram[WRAM.facing] ?? 0,
  };
}

export function hasMorphBall(res) {
  return (res.itemsMask & MORPH_BALL_BIT) !== 0;
}

export function healthRatio(res) {
  if (!res || !res.maxHealth) return 1;
  return Math.max(0, Math.min(1, res.health / res.maxHealth));
}

/**
 * Compara dois snapshots de recursos e devolve eventos de coleta/uso/dano.
 * Espelha o que o humano percebe: tanque de míssil no teto, tanque de
 * energia, super/bomba de poder, Morfosfera, dano sofrido e recuperação.
 */
export function diffResources(prev, cur, tick = 0) {
  const events = [];
  const push = (kind, detail, prevValue, curValue) =>
    events.push({ tick, kind, detail, prev: prevValue, cur: curValue });

  if (!prev || !cur) return events;

  if (cur.missiles > prev.missiles) push('missile-pickup', 'mísseis coletados', prev.missiles, cur.missiles);
  if (prev.maxMissiles > 0 && cur.maxMissiles > prev.maxMissiles) push('missile-tank', 'tanque de mísseis', prev.maxMissiles, cur.maxMissiles);
  if (cur.supers > prev.supers) push('super-pickup', 'super mísseis coletados', prev.supers, cur.supers);
  if (prev.maxSupers > 0 && cur.maxSupers > prev.maxSupers) push('super-tank', 'tanque de super', prev.maxSupers, cur.maxSupers);
  if (cur.powerBombs > prev.powerBombs) push('pb-pickup', 'power bombs coletadas', prev.powerBombs, cur.powerBombs);
  if (prev.maxPowerBombs > 0 && cur.maxPowerBombs > prev.maxPowerBombs) push('pb-tank', 'tanque de power bomb', prev.maxPowerBombs, cur.maxPowerBombs);
  if (prev.maxHealth > 0 && cur.maxHealth > prev.maxHealth) push('energy-tank', 'tanque de energia (HP máx)', prev.maxHealth, cur.maxHealth);
  if (prev.reserveMax > 0 && cur.reserveMax > prev.reserveMax) push('reserve-tank', 'tanque de reserva', prev.reserveMax, cur.reserveMax);

  if (cur.health > prev.health && prev.maxHealth > 0) push('recover', 'energia recuperada', prev.health, cur.health);
  if (cur.health < prev.health) push('damage', 'dano sofrido', prev.health, cur.health);

  if (cur.itemsMask > prev.itemsMask) {
    const gained = cur.itemsMask & ~prev.itemsMask;
    if (gained & MORPH_BALL_BIT) push('morph', 'Morfosfera adquirida', prev.itemsMask, cur.itemsMask);
    else push('ability', 'habilidade adquirida', prev.itemsMask, cur.itemsMask);
  }
  if (cur.selectedHudItem !== prev.selectedHudItem) {
    push('slot', 'slot de arma trocado', prev.selectedHudItem, cur.selectedHudItem);
  }
  if (cur.missiles < prev.missiles) push('missile-used', 'míssil gasto em combate', prev.missiles, cur.missiles);
  if (cur.supers < prev.supers) push('super-used', 'super gasto em combate', prev.supers, cur.supers);
  if (cur.powerBombs < prev.powerBombs) push('pb-used', 'power bomb usada', prev.powerBombs, cur.powerBombs);
  if (cur.countdownActive && !prev.countdownActive) push('escape-start', 'fuga com contador iniciada', 0, cur.countdownSeconds);

  return events;
}

/**
 * Lê inimigos da sala (32 slots de entidade). Filtra cenário/intangíveis
 * como o parser antigo; usado para a tática de chefe (kite + tiro + salto).
 */
export function readEnemies(ram) {
  const enemies = [];
  if (ram.length < WRAM.enemyBase + WRAM.enemySlots * WRAM.enemySlotSize) return enemies;
  for (let slot = 0; slot < WRAM.enemySlots; slot++) {
    const base = WRAM.enemyBase + slot * WRAM.enemySlotSize;
    const id = u16(ram, base);
    if (id === 0) continue;
    const x = u16(ram, base + 0x02);
    const y = u16(ram, base + 0x06);
    const xRadius = u16(ram, base + 0x0a);
    const yRadius = u16(ram, base + 0x0c);
    const props = u16(ram, base + 0x0e);
    const hp = u16(ram, base + 0x14);
    if ((props & 0x0700) !== 0 || xRadius === 0 || yRadius === 0 || hp === 0 || hp === 0xffff) continue;
    enemies.push({ slot, id, x, y, xRadius, yRadius, hp, props });
  }
  return enemies;
}

export function nearestEnemy(enemies, samusX, samusY) {
  let best = null;
  let bestDist = Infinity;
  for (const e of enemies) {
    const dx = e.x - samusX;
    const dy = e.y - samusY;
    const d = Math.abs(dx) + Math.abs(dy);
    if (d < bestDist) {
      bestDist = d;
      best = { ...e, dx, dy, dist: d };
    }
  }
  return best;
}

/**
 * Telemetria de comportamento humano: coletas por tipo, HP mínimo, ticks de
 * HP baixo, Morfosfera (DOWN+B), trocas de slot (SELECT), tiros, fuga e
 * combate. É o equivalente headless das métricas que o relatório comparativo
 * usou para medir G2/G3/G4/G5/G7.
 */
export class ResourceTelemetry {
  constructor() {
    this.pickups = new Map();
    this.events = [];
    this.minHealth = Infinity;
    this.lowHpTicks = 0;
    this.morphTicks = 0;
    this.selectTicks = 0;
    this.fireTicks = 0;
    this.escapeTicks = 0;
    this.combatTicks = 0;
    this.bossKiteTicks = 0;
    this.damageEvents = 0;
    this.recoveredEvents = 0;
    this.missileShots = 0;
  }

  recordPickup(kind) {
    this.pickups.set(kind, (this.pickups.get(kind) ?? 0) + 1);
  }

  get pickupTotal() {
    return [...this.pickups.values()].reduce((a, b) => a + b, 0);
  }

  /**
   * @param {object} prev snapshot anterior de recursos
   * @param {object} cur snapshot atual
   * @param {number} tick decisão atual
   * @param {object} [action] ação do controlador no formato ACTIONS
   * @param {object} [enemy] inimigo mais próximo (nearestEnemy)
   */
  observe(prev, cur, tick, action = null, enemy = null) {
    const events = diffResources(prev, cur, tick);
    for (const ev of events) {
      this.events.push(ev);
      if (ev.kind.endsWith('pickup') || ev.kind.endsWith('tank') || ev.kind === 'morph' || ev.kind === 'ability') {
        this.recordPickup(ev.kind);
      }
      if (ev.kind === 'damage') this.damageEvents++;
      if (ev.kind === 'recover') this.recoveredEvents++;
      if (ev.kind === 'missile-used' || ev.kind === 'super-used' || ev.kind === 'pb-used') this.missileShots++;
    }

    if (Number.isFinite(cur.health) && cur.health > 0) {
      this.minHealth = Math.min(this.minHealth, cur.health);
      if (cur.maxHealth > 0 && cur.health / cur.maxHealth < 0.25) this.lowHpTicks++;
    }
    if (cur.countdownActive) this.escapeTicks++;
    if (action) {
      if (action.down && action.b) this.morphTicks++;
      if (action.select) this.selectTicks++;
      if (action.a) this.fireTicks++;
    }
    if (enemy && enemy.hp > 0 && enemy.dist < 64) {
      this.combatTicks++;
      // Chefe/vida alta: humano mantém distância e usa salto-giro (kite)
      if (enemy.hp >= 200 && action && (action.b || action.a)) this.bossKiteTicks++;
    }
    return events;
  }

  toJSON() {
    return {
      pickupsByKind: Object.fromEntries(this.pickups),
      pickupTotal: [...this.pickups.values()].reduce((a, b) => a + b, 0),
      minHealth: this.minHealth === Infinity ? null : this.minHealth,
      lowHpTicks: this.lowHpTicks,
      morphTicks: this.morphTicks,
      selectTicks: this.selectTicks,
      fireTicks: this.fireTicks,
      escapeTicks: this.escapeTicks,
      combatTicks: this.combatTicks,
      bossKiteTicks: this.bossKiteTicks,
      damageEvents: this.damageEvents,
      recoveredEvents: this.recoveredEvents,
      missileShots: this.missileShots,
      eventLog: this.events.slice(-200),
    };
  }
}

/**
 * Memória de exploração: ladrilhos visitados com contagem, detecção de loop,
 * viés de fronteira (sempre avançar para onde foi menos explorado) e
 * waypoint de retorno após desvio para item (humano coleta e volta ao
 * fluxo principal — G8).
 */
export class ExplorationMemory {
  constructor(tileSize = 16) {
    this.tileSize = tileSize;
    this.visits = new Map();
    this.lastNewKey = null;
    this.lastNewDecision = 0;
    this.decision = 0;
    this.returnTile = null;
    this.stagnations = 0;
  }

  tileKey(pos) {
    return `${Math.floor(pos.x / this.tileSize)},${Math.floor(pos.y / this.tileSize)}`;
  }

  note(pos) {
    const key = this.tileKey(pos);
    const count = (this.visits.get(key) ?? 0) + 1;
    this.visits.set(key, count);
    const isNew = count === 1;
    if (isNew) {
      this.lastNewKey = key;
      this.lastNewDecision = this.decision;
      if (this.returnTile) this.returnTile = null; // voltou ao fluxo ao achar novo ladrilho
    }
    this.decision++;
    return { key, count, isNew };
  }

  stagnant(window = 24) {
    return this.decision - this.lastNewDecision > window;
  }

  /** Direção (l/r/u/d) para o vizinho menos visitado; preferência a 0 visitas. */
  frontierDir(pos) {
    const tx = Math.floor(pos.x / this.tileSize);
    const ty = Math.floor(pos.y / this.tileSize);
    const candidates = [
      { dir: 'r', key: `${tx + 1},${ty}` },
      { dir: 'l', key: `${tx - 1},${ty}` },
      { dir: 'd', key: `${tx},${ty + 1}` },
      { dir: 'u', key: `${tx},${ty - 1}` },
    ];
    let best = candidates[0];
    let bestCount = Infinity;
    for (const c of candidates) {
      const v = this.visits.get(c.key) ?? 0;
      if (v < bestCount) {
        bestCount = v;
        best = c;
      }
    }
    return best.dir;
  }

  /** Grava o waypoint principal antes do desvio para coleta. */
  recordPickup() {
    this.returnTile = this.lastNewKey;
  }

  returnDistance(pos) {
    if (!this.returnTile) return null;
    const [rx, ry] = this.returnTile.split(',').map(Number);
    const tx = Math.floor(pos.x / this.tileSize);
    const ty = Math.floor(pos.y / this.tileSize);
    return Math.abs(tx - rx) + Math.abs(ty - ry);
  }
}
