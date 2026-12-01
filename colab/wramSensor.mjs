// SNES WRAM sensor for Super Metroid. Reads game state from the emulator's
// system_ram. Addresses are absolute 2-byte little-endian offsets into the
// SNES WRAM/work RAM window.

export const MORPH_BALL_BIT = 0x0004;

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

export function readResources(ram) {
  const health = u16(ram, WRAM.health);
  const maxHealth = u16(ram, WRAM.maxHealth);
  const timerStatus = u16(ram, WRAM.timerStatus);
  const sec = ram[WRAM.timerSec] ?? 0;
  const min = ram[WRAM.timerMin] ?? 0;
  const timerBcdValid = bcdValid(sec) && bcdValid(min) && bcdToInt(sec) <= 59;
  const countdownSeconds = timerBcdValid ? bcdToInt(min) * 60 + bcdToInt(sec) : 0;
  const countdownActive = timerStatus > 0 && timerStatus < 0x0100 && timerBcdValid && countdownSeconds > 0;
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

export function diffResources(prev, cur, tick = 0) {
  const events = [];
  const push = (kind, detail, prevValue, curValue) =>
    events.push({ tick, kind, detail, prev: prevValue, cur: curValue });
  if (!prev || !cur) return events;
  if (cur.missiles > prev.missiles) push("missile-pickup", "mísseis", prev.missiles, cur.missiles);
  if (prev.maxMissiles > 0 && cur.maxMissiles > prev.maxMissiles)
    push("missile-tank", "tanque mísseis", prev.maxMissiles, cur.maxMissiles);
  if (cur.supers > prev.supers) push("super-pickup", "super", prev.supers, cur.supers);
  if (prev.maxSupers > 0 && cur.maxSupers > prev.maxSupers)
    push("super-tank", "tanque super", prev.maxSupers, cur.maxSupers);
  if (cur.powerBombs > prev.powerBombs) push("pb-pickup", "power bombs", prev.powerBombs, cur.powerBombs);
  if (prev.maxPowerBombs > 0 && cur.maxPowerBombs > prev.maxPowerBombs)
    push("pb-tank", "tanque PB", prev.maxPowerBombs, cur.maxPowerBombs);
  if (prev.maxHealth > 0 && cur.maxHealth > prev.maxHealth)
    push("energy-tank", "tanque energia", prev.maxHealth, cur.maxHealth);
  if (prev.reserveMax > 0 && cur.reserveMax > prev.reserveMax)
    push("reserve-tank", "tanque reserva", prev.reserveMax, cur.reserveMax);
  if (cur.health > prev.health && prev.maxHealth > 0) push("recover", "energia recuperada", prev.health, cur.health);
  if (cur.health < prev.health) push("damage", "dano", prev.health, cur.health);
  if (cur.itemsMask > prev.itemsMask) {
    const g = cur.itemsMask & ~prev.itemsMask;
    if (g & MORPH_BALL_BIT) push("morph", "Morfosfera", prev.itemsMask, cur.itemsMask);
    else push("ability", "habilidade", prev.itemsMask, cur.itemsMask);
  }
  if (cur.selectedHudItem !== prev.selectedHudItem)
    push("slot", "slot trocado", prev.selectedHudItem, cur.selectedHudItem);
  if (cur.missiles < prev.missiles) push("missile-used", "míssil gasto", prev.missiles, cur.missiles);
  if (cur.supers < prev.supers) push("super-used", "super gasto", prev.supers, cur.supers);
  if (cur.powerBombs < prev.powerBombs) push("pb-used", "power bomb usada", prev.powerBombs, cur.powerBombs);
  if (cur.countdownActive && !prev.countdownActive)
    push("escape-start", "fuga iniciada", 0, cur.countdownSeconds);
  return events;
}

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
  let best = null,
    bestDist = Infinity;
  for (const e of enemies) {
    const dx = e.x - samusX,
      dy = e.y - samusY;
    const d = Math.abs(dx) + Math.abs(dy);
    if (d < bestDist) {
      bestDist = d;
      best = { ...e, dx, dy, dist: d };
    }
  }
  return best;
}

// Lightweight telemetry helper for training.
export class ResourceTelemetry {
  constructor() {
    this.pickupTotal = 0;
  }
  observe(prev, cur, tick, action, enemy) {
    const events = diffResources(prev, cur, tick);
    for (const ev of events) {
      if (ev.kind.endsWith("-pickup") || ev.kind.endsWith("-tank") || ev.kind === "morph" || ev.kind === "ability" || ev.kind === "energy-tank" || ev.kind === "reserve-tank") {
        this.pickupTotal++;
      }
    }
    return events;
  }
}

export class ExplorationMemory {
  constructor(windowSize = 16) {
    this.window = windowSize;
    this.positions = [];
    this.returnTile = null;
    this.stagnantCount = 0;
    this.pickupCount = 0;
  }
  note(pos) {
    this.positions.push({ x: pos.x, y: pos.y, tick: this.positions.length });
    if (this.positions.length > this.window) this.positions.shift();
    return { isNew: false };
  }
  stagnant(threshold) {
    if (this.positions.length < 2) return false;
    const recent = this.positions.slice(-threshold);
    const dx = recent[recent.length - 1].x - recent[0].x;
    const dy = recent[recent.length - 1].y - recent[0].y;
    return Math.abs(dx) + Math.abs(dy) < 4;
  }
  recordPickup() {
    this.pickupCount++;
    this.stagnantCount = 0;
  }
  returnDistance(pos) {
    if (!this.returnTile) return null;
    return Math.abs(pos.x - this.returnTile.x) + Math.abs(pos.y - this.returnTile.y);
  }
}
