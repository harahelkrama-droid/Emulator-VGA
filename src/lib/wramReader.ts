// Leitor de Memória WRAM SNES em tempo real via save-state do EmulatorJS.
//
// O save-state (`gameManager.getState()`) contém um bloco `RAM:131172:<dados>`.
// Localizamos esse bloco (cacheando o offset após o primeiro scan), decodificamos
// os bytes (base64 ou crus) e, se estiverem comprimidos (gzip/deflate), usamos
// `DecompressionStream`. As leituras subsequentes ficam rápidas (< 0.1ms) pelo
// cache do offset.

export interface Enemy {
  slot: number;
  id: number;
  x: number;
  y: number;
  xRadius: number;
  yRadius: number;
  props: number;
  hp: number;
  dx: number;
  dy: number;
  dist: number;
}

export interface WramSnapshot {
  gameState: number;
  roomId: number;
  areaIndex: number;
  samusX: number;
  samusY: number;
  pose: number;
  facing: number;
  health: number;
  maxHealth: number;
  missiles: number;
  maxMissiles: number;
  supers: number;
  maxSupers: number;
  powerBombs: number;
  maxPowerBombs: number;
  selectedHudItem: number;
  itemsMask: number;
  beamsMask: number;
  timerStatus: number;
  timerBcd: number;
  enemies: Enemy[];
  bossTarget: Enemy | null;
  ram: Uint8Array;
}

export type WramEventKind =
  | 'missile-pickup'
  | 'super-pickup'
  | 'pb-pickup'
  | 'energy-tank'
  | 'reserve-tank'
  | 'morph'
  | 'ability'
  | 'room-change'
  | 'area-change'
  | 'damage'
  | 'recover';

export interface WramEvent {
  kind: WramEventKind;
  prev: number;
  cur: number;
}

// Offsets do Super Metroid / X-Fusion (WRAM absolutos).
const OFF = {
  gameState: 0x0998,
  roomId: 0x079b,
  areaIndex: 0x079f,
  samusX: 0x0af6,
  samusY: 0x0afa,
  pose: 0x0a1c,
  facing: 0x0a1e,
  health: 0x09c2,
  maxHealth: 0x09c4,
  missiles: 0x09c6,
  maxMissiles: 0x09c8,
  supers: 0x09ca,
  maxSupers: 0x09cc,
  powerBombs: 0x09ce,
  maxPowerBombs: 0x09d0,
  selectedHudItem: 0x09d2,
  itemsMask: 0x09a4,
  beamsMask: 0x09a8,
  timerStatus: 0x0943,
  timerBcd: 0x0946,
  enemyBase: 0x0f78,
  enemySlotSize: 0x40,
  enemySlots: 32,
};

// IDs conhecidos de chefes no X-Fusion.
const BOSS_IDS = new Set([
  0xcebf, 0xddff, 0xde3f, 0xdf3f, 0xe13f, 0xe17f,
  0xe2bf, 0xe4bf, 0xec3f, 0xeeff, 0xef7f, 0xf293,
]);

function u16(ram: Uint8Array, off: number): number {
  if (off + 1 >= ram.length) return 0;
  return (ram[off] | (ram[off + 1] << 8)) >>> 0;
}

const RAM_MARKER = 'RAM:131072:';

// Cache do offset do bloco RAM no save-state (evitando re-scan a cada leitura).
let cachedRamOffset = -1;

function findRamOffset(state: Uint8Array): number {
  if (cachedRamOffset >= 0) return cachedRamOffset;
  // Busca o marcador ASCII no buffer.
  const marker = new TextEncoder().encode(RAM_MARKER);
  outer: for (let i = 0; i + marker.length <= state.length; i++) {
    for (let j = 0; j < marker.length; j++) {
      if (state[i + j] !== marker[j]) continue outer;
    }
    cachedRamOffset = i + marker.length;
    return cachedRamOffset;
  }
  return -1;
}

function isBase64Chars(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ok =
      (c >= 48 && c <= 57) || // 0-9
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122) || // a-z
      c === 43 || c === 47 || c === 61; // + / =
    if (!ok) return false;
  }
  return true;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isGzip(b: Uint8Array): boolean {
  return b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
}

function isZlib(b: Uint8Array): boolean {
  return b.length >= 1 && b[0] === 0x78;
}

function toBlobPart(b: Uint8Array): BlobPart {
  // TypeScript infere Uint8Array<ArrayBufferLike>; BlobPart exige ArrayBuffer.
  return b as unknown as BlobPart;
}

async function maybeDecompress(b: Uint8Array): Promise<Uint8Array> {
  try {
    if (isGzip(b) && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([toBlobPart(b)]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    }
    if (isZlib(b) && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const stream = new Blob([toBlobPart(b)]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    }
  } catch {
    // Sem decompressão ou falha: usa os bytes crus.
  }
  return b;
}

function readEnemies(ram: Uint8Array): Enemy[] {
  const enemies: Enemy[] = [];
  const base = OFF.enemyBase;
  const needed = base + OFF.enemySlots * OFF.enemySlotSize;
  if (ram.length < needed) return enemies;
  for (let slot = 0; slot < OFF.enemySlots; slot++) {
    const off = base + slot * OFF.enemySlotSize;
    const id = u16(ram, off);
    if (id === 0) continue;
    const x = u16(ram, off + 0x02);
    const y = u16(ram, off + 0x06);
    const xRadius = u16(ram, off + 0x0a);
    const yRadius = u16(ram, off + 0x0c);
    const props = u16(ram, off + 0x0e);
    const hp = u16(ram, off + 0x14);
    if ((props & 0x0700) !== 0 || xRadius === 0 || yRadius === 0 || hp === 0 || hp === 0xffff) continue;
    enemies.push({ slot, id, x, y, xRadius, yRadius, props, hp, dx: 0, dy: 0, dist: 0 });
  }
  return enemies;
}

function detectBoss(e: Enemy): boolean {
  if (BOSS_IDS.has(e.id)) return true;
  if (e.hp >= 180) return true;
  if (e.xRadius >= 22 && e.yRadius >= 24) return true;
  return false;
}

function nearestEnemy(enemies: Enemy[], sx: number, sy: number): Enemy | null {
  let best: Enemy | null = null;
  let bestDist = Infinity;
  for (const e of enemies) {
    const dx = e.x - sx;
    const dy = e.y - sy;
    const d = Math.abs(dx) + Math.abs(dy);
    e.dx = dx;
    e.dy = dy;
    e.dist = d;
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return best;
}

/** Lê um snapshot completo da WRAM a partir do save-state do gameManager. */
export async function readWram(gm: {
  getState?: () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;
}): Promise<WramSnapshot | null> {
  if (!gm || typeof gm.getState !== 'function') return null;
  try {
    const stateRaw = await Promise.resolve(gm.getState());
    if (!stateRaw) return null;
    const state = stateRaw instanceof Uint8Array ? stateRaw : new Uint8Array(stateRaw);
    const off = findRamOffset(state);
    if (off < 0) return null;

    // Extrai os bytes do bloco RAM (até o fim ou nova linha/marcador).
    const latin = new TextDecoder('latin1').decode(state.subarray(off));
    // Corta na próxima linha ou no próximo marcador `XXXX:`.
    const lineEnd = latin.search(/[\r\n]|[A-Za-z0-9]{2,}:/);
    const dataStr = lineEnd >= 0 ? latin.slice(0, lineEnd) : latin;

    let ram: Uint8Array;
    if (isBase64Chars(dataStr)) {
      ram = base64ToBytes(dataStr);
    } else {
      // Bytes crus (latin1).
      ram = new Uint8Array(dataStr.length);
      for (let i = 0; i < dataStr.length; i++) ram[i] = dataStr.charCodeAt(i) & 0xff;
    }

    ram = await maybeDecompress(ram);
    if (ram.length < 0x0fff) return null;

    const enemies = readEnemies(ram);
    const samusX = u16(ram, OFF.samusX);
    const samusY = u16(ram, OFF.samusY);
    const nearest = nearestEnemy(enemies, samusX, samusY);
    const bossTarget = nearest && detectBoss(nearest) ? nearest : null;

    return {
      gameState: u16(ram, OFF.gameState),
      roomId: u16(ram, OFF.roomId),
      areaIndex: u16(ram, OFF.areaIndex),
      samusX,
      samusY,
      pose: u16(ram, OFF.pose),
      facing: u16(ram, OFF.facing),
      health: u16(ram, OFF.health),
      maxHealth: u16(ram, OFF.maxHealth),
      missiles: u16(ram, OFF.missiles),
      maxMissiles: u16(ram, OFF.maxMissiles),
      supers: u16(ram, OFF.supers),
      maxSupers: u16(ram, OFF.maxSupers),
      powerBombs: u16(ram, OFF.powerBombs),
      maxPowerBombs: u16(ram, OFF.maxPowerBombs),
      selectedHudItem: u16(ram, OFF.selectedHudItem),
      itemsMask: u16(ram, OFF.itemsMask),
      beamsMask: u16(ram, OFF.beamsMask),
      timerStatus: u16(ram, OFF.timerStatus),
      timerBcd: u16(ram, OFF.timerBcd),
      enemies,
      bossTarget,
      ram,
    };
  } catch {
    return null;
  }
}

/** Compara dois snapshots e gera eventos/recompensas. */
export function diffWramSnapshots(prev: WramSnapshot | null, cur: WramSnapshot | null): WramEvent[] {
  const events: WramEvent[] = [];
  if (!prev || !cur) return events;
  const push = (kind: WramEventKind, p: number, c: number) => events.push({ kind, prev: p, cur: c });

  if (cur.missiles > prev.missiles) push('missile-pickup', prev.missiles, cur.missiles);
  if (cur.supers > prev.supers) push('super-pickup', prev.supers, cur.supers);
  if (cur.powerBombs > prev.powerBombs) push('pb-pickup', prev.powerBombs, cur.powerBombs);
  if (cur.maxMissiles > prev.maxMissiles) push('missile-pickup', prev.maxMissiles, cur.maxMissiles);
  if (cur.maxSupers > prev.maxSupers) push('super-pickup', prev.maxSupers, cur.maxSupers);
  if (cur.maxPowerBombs > prev.maxPowerBombs) push('pb-pickup', prev.maxPowerBombs, cur.maxPowerBombs);
  if (cur.maxHealth > prev.maxHealth) push('energy-tank', prev.maxHealth, cur.maxHealth);
  if (cur.health > prev.health && prev.maxHealth > 0) push('recover', prev.health, cur.health);
  if (cur.health < prev.health) push('damage', prev.health, cur.health);

  // Morph Ball / habilidades: nova bit no itemsMask.
  const MORPH_BIT = 0x0004;
  if ((cur.itemsMask & MORPH_BIT) !== 0 && (prev.itemsMask & MORPH_BIT) === 0) push('morph', 0, 1);
  if (cur.beamsMask !== prev.beamsMask) push('ability', prev.beamsMask, cur.beamsMask);

  if (cur.roomId !== prev.roomId && cur.roomId !== 0) push('room-change', prev.roomId, cur.roomId);
  if (cur.areaIndex !== prev.areaIndex && cur.areaIndex !== 0) push('area-change', prev.areaIndex, cur.areaIndex);

  return events;
}

/** Reset do cache de offset (usar ao trocar de jogo/núcleo). */
export function resetWramCache(): void {
  cachedRamOffset = -1;
}
