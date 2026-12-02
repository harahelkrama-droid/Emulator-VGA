// Análise de cenário e passagens secretas via WRAM.
//
// Lê o tilemap ao vivo da sala, resolve extensões horizontais/verticais,
// classifica os blocos e executa BFS a partir da Samus para encontrar portas,
// passagens secretas, direção de navegação e gerar um radar 15×11.

import type { WramSnapshot } from './wramReader';

export type BlockKind = 'solid' | 'door' | 'hazard' | 'crumble' | 'shot' | 'bomb' | 'empty';

export interface SecretPassage {
  tx: number;
  ty: number;
  kind: 'shot' | 'bomb' | 'crumble';
}

export interface SceneAnalysis {
  roomWidth: number;
  roomHeight: number;
  samusTx: number;
  samusTy: number;
  nearestDoor: { tx: number; ty: number } | null;
  secretPassage: SecretPassage | null;
  visitedTileKeys: string;
  navDirX: number;
  navDirY: number;
  /** Próximo passo (em tiles) do caminho até a porta/passagem. */
  pathDirX: number;
  pathDirY: number;
  /** Comprimento restante do caminho em tiles (0 = sem caminho). */
  pathLength: number;
  /** Há um caminho calculado até uma porta/passagem alcançável. */
  hasPath: boolean;
  wallAhead: boolean;
  hazardAhead: boolean;
  ceilingBlocked: boolean;
  summaryLabel: string;
  radarCells: string[]; // grade 15×11 (165 células) com letras de bloco
}

const TILE_BASE = 0x10000;
const ROOM_W_OFF = 0x07a5;
const ROOM_H_OFF = 0x07a7;
const TILE_SIZE = 16;
const MAX_TILES = 32768;

function u16(ram: Uint8Array, off: number): number {
  if (off + 1 >= ram.length) return 0;
  return (ram[off] | (ram[off + 1] << 8)) >>> 0;
}

function classify(block: number): BlockKind {
  switch (block) {
    case 0x08:
    case 0x0f:
      return 'solid';
    case 0x09:
      return 'door';
    case 0x0a:
      return 'hazard';
    case 0x0b:
      return 'crumble';
    case 0x0c:
      return 'shot';
    case 0x0e:
      return 'bomb';
    default:
      return 'empty';
  }
}

const BLOCK_LETTER: Record<BlockKind, string> = {
  solid: '#',
  door: 'D',
  hazard: '^',
  crumble: 'c',
  shot: 's',
  bomb: 'b',
  empty: '.',
};

/** Analisa o cenário atual a partir do snapshot WRAM. */
export function analyzeScene(
  snap: WramSnapshot | null,
  avoid?: { tx: number; ty: number; radius: number },
): SceneAnalysis {
  const empty: SceneAnalysis = {
    roomWidth: 0,
    roomHeight: 0,
    samusTx: 0,
    samusTy: 0,
    nearestDoor: null,
    secretPassage: null,
    visitedTileKeys: '',
    navDirX: 0,
    navDirY: 0,
    pathDirX: 0,
    pathDirY: 0,
    pathLength: 0,
    hasPath: false,
    wallAhead: false,
    hazardAhead: false,
    ceilingBlocked: false,
    summaryLabel: 'Sem dados de cenário',
    radarCells: [],
  };
  if (!snap || !snap.ram) return empty;

  const ram = snap.ram;
  const roomWidth = u16(ram, ROOM_W_OFF);
  const roomHeight = u16(ram, ROOM_H_OFF);
  if (roomWidth <= 0 || roomHeight <= 0) return empty;
  // Proteção contra leitura corrompida: um tilemap absurdo travaria o tick.
  if (roomWidth * roomHeight > MAX_TILES) return empty;

  const samusTx = Math.floor(snap.samusX / TILE_SIZE);
  const samusTy = Math.floor(snap.samusY / TILE_SIZE);

  // Lê o tilemap: cada tile é uma palavra 16-bit; block = nibble superior.
  const totalTiles = roomWidth * roomHeight;
  const grid: BlockKind[] = new Array(totalTiles).fill('empty');
  for (let i = 0; i < totalTiles; i++) {
    const off = TILE_BASE + i * 2;
    if (off + 1 >= ram.length) break;
    const word = u16(ram, off);
    grid[i] = classify((word >> 12) & 0x0f);
  }

  const at = (tx: number, ty: number): BlockKind => {
    if (tx < 0 || ty < 0 || tx >= roomWidth || ty >= roomHeight) return 'solid';
    return grid[ty * roomWidth + tx];
  };

  // Caminho até o objetivo mais próximo (porta/passagem), com predecessores.
  // Isto dá à IA o PRÓXIMO passo real do trajeto — não só o sinal da direção —
  // então ela contorna paredes e sobe degraus em vez de empurrar a parede.
  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];
  const startIdx = samusTy * roomWidth + samusTx;
  const inBounds = samusTx >= 0 && samusTy >= 0 && samusTx < roomWidth && samusTy < roomHeight;
  const isGoalTile = (kind: BlockKind): boolean =>
    kind === 'door' || kind === 'shot' || kind === 'bomb' || kind === 'crumble';

  const isAvoidedGoal = (idx: number): boolean => {
    if (!avoid) return false;
    const gx = idx % roomWidth;
    const gy = (idx / roomWidth) | 0;
    const dx = gx - avoid.tx;
    const dy = gy - avoid.ty;
    return dx * dx + dy * dy <= avoid.radius * avoid.radius;
  };

  // BFS de custo unitário: a primeira meta encontrada é a mais próxima. Na
  // primeira passada evita hazards; se não houver caminho, permite cruzá-los.
  const findPath = (
    allowHazard: boolean,
    useAvoid: boolean,
  ): { prev: Int32Array; dist: Int32Array; goal: number } | null => {
    if (!inBounds) return null;
    const dist = new Int32Array(totalTiles).fill(-1);
    const prev = new Int32Array(totalTiles).fill(-1);
    const queue: number[] = [startIdx];
    dist[startIdx] = 0;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur !== startIdx && isGoalTile(grid[cur]) && (!useAvoid || !isAvoidedGoal(cur))) {
        return { prev, dist, goal: cur };
      }
      const cx = cur % roomWidth;
      const cy = (cur / roomWidth) | 0;
      const nd = dist[cur] + 1;
      for (const d of dirs) {
        const nx = cx + d.dx;
        const ny = cy + d.dy;
        if (nx < 0 || ny < 0 || nx >= roomWidth || ny >= roomHeight) continue;
        const ni = ny * roomWidth + nx;
        if (dist[ni] !== -1) continue;
        const kind = grid[ni];
        if (kind === 'solid') continue;
        if (kind === 'hazard' && !allowHazard) continue;
        dist[ni] = nd;
        prev[ni] = cur;
        queue.push(ni);
      }
    }
    return null;
  };

  const path = avoid
    ? findPath(false, true) ?? findPath(true, true) ?? findPath(false, false) ?? findPath(true, false)
    : findPath(false, false) ?? findPath(true, false);

  let nearestDoor: { tx: number; ty: number } | null = null;
  let nearestSecret: SecretPassage | null = null;
  let pathDirX = 0;
  let pathDirY = 0;
  let pathLength = 0;
  let hasPath = false;
  let pathTiles: Set<number> | null = null;

  if (path) {
    hasPath = true;
    pathLength = path.dist[path.goal];
    pathTiles = new Set<number>();
    let walk = path.goal;
    let walkGuard = 0;
    while (walk !== -1 && walkGuard++ <= totalTiles) {
      pathTiles.add(walk);
      walk = path.prev[walk];
    }
    const goalKind = grid[path.goal];
    const gx = path.goal % roomWidth;
    const gy = (path.goal / roomWidth) | 0;
    if (goalKind === 'door') nearestDoor = { tx: gx, ty: gy };
    else if (goalKind === 'shot' || goalKind === 'bomb' || goalKind === 'crumble') {
      nearestSecret = { tx: gx, ty: gy, kind: goalKind };
    }

    // Primeiro passo: sobe pelos predecessores até o tile cuja origem é a Samus.
    let cur = path.goal;
    let guard = 0;
    while (path.prev[cur] !== -1 && path.prev[cur] !== startIdx && guard++ < totalTiles) {
      cur = path.prev[cur];
    }
    pathDirX = Math.sign((cur % roomWidth) - samusTx);
    pathDirY = Math.sign(((cur / roomWidth) | 0) - samusTy);
  }

  // Direção de navegação: segue o caminho; sem caminho, usa o facing (8 = dir).
  const navDirX = hasPath ? pathDirX : snap.facing === 8 ? 1 : 0;
  const navDirY = hasPath ? pathDirY : 0;

  // Bloqueios à frente (baseado na direção de navegação).
  const frontTx = samusTx + (navDirX || (snap.facing === 8 ? 1 : 0));
  const frontTy = samusTy + navDirY;
  const wallAhead = at(frontTx, frontTy) === 'solid';
  const hazardAhead = at(frontTx, frontTy) === 'hazard';
  const ceilingBlocked = at(samusTx, samusTy - 1) === 'solid';

  // Rótulo de resumo.
  let summaryLabel = 'Explorando';
  if (nearestDoor) {
    summaryLabel = pathDirX < 0 ? 'Porta à esquerda' : pathDirX > 0 ? 'Porta à direita' : pathDirY < 0 ? 'Porta acima' : pathDirY > 0 ? 'Porta abaixo' : 'Porta próxima';
  } else if (nearestSecret) {
    summaryLabel =
      nearestSecret.kind === 'shot'
        ? 'Passagem secreta (tiro)'
        : nearestSecret.kind === 'bomb'
          ? 'Passagem secreta (bomba)'
          : 'Passagem secreta (piso)';
  } else if (wallAhead) {
    summaryLabel = 'Parede à frente';
  }

  // Radar 15×11 centrado na Samus.
  const RADAR_W = 15;
  const RADAR_H = 11;
  const radarCells: string[] = [];
  const cx = Math.floor(RADAR_W / 2);
  const cy = Math.floor(RADAR_H / 2);

  const enemyMarks = new Map<number, string>();
  for (const e of snap.enemies) {
    const tx = Math.floor(e.x / TILE_SIZE);
    const ty = Math.floor(e.y / TILE_SIZE);
    if (tx < 0 || ty < 0 || tx >= roomWidth || ty >= roomHeight) continue;
    const key = ty * roomWidth + tx;
    const isBoss = snap.bossTarget === e;
    if (isBoss || !enemyMarks.has(key)) enemyMarks.set(key, isBoss ? 'B' : 'E');
  }

  for (let y = 0; y < RADAR_H; y++) {
    for (let x = 0; x < RADAR_W; x++) {
      const gx = samusTx + (x - cx);
      const gy = samusTy + (y - cy);
      const inRoom = gx >= 0 && gy >= 0 && gx < roomWidth && gy < roomHeight;
      const idx = gy * roomWidth + gx;
      const kind = inRoom ? grid[idx] : 'empty';

      let letter: string;
      if (gx === samusTx && gy === samusTy) {
        letter = 'P';
      } else if (inRoom && enemyMarks.has(idx)) {
        letter = enemyMarks.get(idx) as string;
      } else if (!inRoom) {
        letter = '·';
      } else if (kind === 'door' || kind === 'shot' || kind === 'bomb' || kind === 'crumble') {
        letter = BLOCK_LETTER[kind];
      } else if (pathTiles?.has(idx)) {
        letter = 'o';
      } else {
        letter = BLOCK_LETTER[kind];
      }
      radarCells.push(letter);
    }
  }

  return {
    roomWidth,
    roomHeight,
    samusTx,
    samusTy,
    nearestDoor,
    secretPassage: nearestSecret,
    visitedTileKeys: '',
    navDirX,
    navDirY,
    pathDirX,
    pathDirY,
    pathLength,
    hasPath,
    wallAhead,
    hazardAhead,
    ceilingBlocked,
    summaryLabel,
    radarCells,
  };
}
