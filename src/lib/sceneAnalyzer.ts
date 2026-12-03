// Análise de cenário e passagens secretas via WRAM.
//
// Lê o tilemap ao vivo da sala, resolve extensões horizontais/verticais,
// classifica os blocos e executa BFS a partir da Samus para encontrar portas,
// passagens secretas, direção de navegação e gerar um radar 15×11.

import type { WramSnapshot } from './wramReader';

export type DoorState = 'blue' | 'red' | 'green' | 'yellow' | 'gray' | 'open';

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
  nearestDoor: { tx: number; ty: number; state: DoorState } | null;
  blockedDoors: number;
  /** Impedimentos imediatos para caminhar, incluindo tampas cinzas próximas. */
  walkLeftBlocked: boolean;
  walkRightBlocked: boolean;
  grayDoorLeft: boolean;
  grayDoorRight: boolean;
  /** Direção de uma abertura para descer, inferida do tilemap; null se ambígua. */
  dropDirection: 'LEFT' | 'RIGHT' | null;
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

const TILE_BASE = 0x10002; // $7F:0002: início das palavras de level data
const BTS_BASE = 0x16402; // $7F:6402
const PLM_HEADERS = 0x1c37;
const PLM_LOCATIONS = 0x1c87;
const PLM_INSTRUCTIONS = 0x1d27;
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
    case 0x0e:
      return 'solid';
    case 0x09:
      return 'door';
    case 0x0a:
      return 'hazard';
    case 0x0b:
      return 'crumble';
    case 0x04:
    case 0x0c:
      return 'shot';
    case 0x0f:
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
    blockedDoors: 0,
    walkLeftBlocked: false,
    walkRightBlocked: false,
    grayDoorLeft: false,
    grayDoorRight: false,
    dropDirection: null,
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
  if (roomWidth * roomHeight > MAX_TILES || TILE_BASE + roomWidth * roomHeight * 2 > ram.length) return empty;

  const samusTx = Math.floor(snap.samusX / TILE_SIZE);
  const samusTy = Math.floor(snap.samusY / TILE_SIZE);

  // $7F:0002 contém os tiles; $7F:6402 contém BTS. Tipos 5 e D são
  // extensões com deslocamento assinado, não ar vazio. Um ciclo ou referência
  // inválida é tratado como sólido para não traçar caminho através de paredes.
  const totalTiles = roomWidth * roomHeight;
  const grid: BlockKind[] = new Array(totalTiles).fill('empty');
  const blueDoorTiles = new Uint8Array(totalTiles);
  const transitionTiles = new Uint8Array(totalTiles);
  for (let i = 0; i < totalTiles; i++) {
    let current = i;
    let seen: Set<number> | null = null;
    let kind: BlockKind = 'solid';
    for (let step = 0; step < 64; step++) {
      if (seen?.has(current)) break;
      const type = (u16(ram, TILE_BASE + current * 2) >> 12) & 0x0f;
      const bts = ram[BTS_BASE + current];
      if (type !== 0x05 && type !== 0x0d) {
        if (type === 0x09) transitionTiles[i] = 1;
        // Shootable air é atravessável, salvo a tampa azul BTS 40..43.
        kind = type === 0x04 && !(bts >= 0x40 && bts <= 0x43) ? 'empty' : classify(type);
        if (kind === 'shot' && bts >= 0x40 && bts <= 0x43) {
          kind = 'door';
          blueDoorTiles[i] = 1;
        }
        break;
      }
      if (!seen) seen = new Set<number>();
      seen.add(current);
      const delta = bts < 0x80 ? bts : bts - 0x100;
      const x = current % roomWidth;
      const y = Math.floor(current / roomWidth);
      const nx = x + (type === 0x05 ? delta : 0);
      const ny = y + (type === 0x0d ? delta : 0);
      if (nx < 0 || ny < 0 || nx >= roomWidth || ny >= roomHeight) break;
      current = ny * roomWidth + nx;
    }
    grid[i] = kind;
  }

  const at = (tx: number, ty: number): BlockKind => {
    if (tx < 0 || ty < 0 || tx >= roomWidth || ty >= roomHeight) return 'solid';
    return grid[ty * roomWidth + tx];
  };

  // PLMs são objetos da sala, independentes do tipo de colisão do tile.
  // Cabeçalhos clássicos do Super Metroid: cinza, amarelo, verde, vermelho e azul.
  // Hacks podem alterá-los; nesse caso não se inventa uma cor.
  const caps: { tx: number; ty: number; state: DoorState }[] = [];
  const collisionGrid = grid.slice();
  const grayCapIsOpen = (tx: number, ty: number): boolean => {
    // A cor/PLM, sozinha, não informa se a passagem está livre. Exige uma
    // transição real nas proximidades e os quatro blocos da tampa livres no
    // tilemap original, antes de sobrepor a marca da porta no grid.
    if (ty + 3 >= roomHeight) return false;
    for (let y = ty; y <= ty + 3; y++) {
      const idx = y * roomWidth + tx;
      if ((collisionGrid[idx] !== 'empty' && !transitionTiles[idx]) || blueDoorTiles[idx]) return false;
    }
    for (let y = Math.max(0, ty - 2); y <= Math.min(roomHeight - 1, ty + 5); y++) {
      for (let x = Math.max(0, tx - 2); x <= Math.min(roomWidth - 1, tx + 2); x++) {
        if (transitionTiles[y * roomWidth + x]) return true;
      }
    }
    return false;
  };
  for (let slot = 0; slot < 40; slot++) {
    const off = slot * 2;
    const id = u16(ram, PLM_HEADERS + off);
    let state: DoorState | null = null;
    if (id === 0xbaf4 || [0xc842, 0xc848, 0xc84e, 0xc854].includes(id)) {
      const instruction = u16(ram, PLM_INSTRUCTIONS + off);
      // Depois de liberar uma cinza, o PLM entra na lista da porta azul.
      state = instruction >= 0xc4b1 && instruction <= 0xc54c ? 'blue' : 'gray';
    } else if ([0xc85a, 0xc860, 0xc866, 0xc86c].includes(id)) state = 'yellow';
    else if ([0xc872, 0xc878, 0xc87e, 0xc884].includes(id)) state = 'green';
    else if ([0xc88a, 0xc890, 0xc896, 0xc89c].includes(id)) state = 'red';
    else if ([0xc8a2, 0xc8a8, 0xc8ae, 0xc8b4].includes(id)) state = 'blue';
    if (!state) continue;
    // Depois de desbloqueadas, tampas coloridas também executam a lista azul.
    const instruction = u16(ram, PLM_INSTRUCTIONS + off);
    if (instruction >= 0xc4b1 && instruction <= 0xc54c) state = 'blue';
    const location = u16(ram, PLM_LOCATIONS + off);
    if (location % 2 !== 0 || location / 2 >= totalTiles) continue;
    const tile = location / 2;
    const tx = tile % roomWidth, ty = Math.floor(tile / roomWidth);
    // Tampas horizontais (para cima/baixo) não usam uma coluna de quatro tiles.
    if (state === 'gray' && (id === 0xc842 || id === 0xc848) && grayCapIsOpen(tx, ty)) state = 'open';
    caps.push({ tx, ty, state });
    // A tampa é o alvo acessível antes do tile de transição atrás dela.
    grid[tile] = 'door';
  }
  const doorStates = new Map<number, DoorState>();
  const doorState = (idx: number): DoorState => {
    const cached = doorStates.get(idx);
    if (cached) return cached;
    const x = idx % roomWidth;
    const y = Math.floor(idx / roomWidth);
    // A tampa pode ficar um ou dois blocos ao lado da transição da porta.
    const nearby = caps.filter((c) => Math.abs(c.tx - x) <= 2 && Math.abs(c.ty - y) <= 3)
      .sort((a, b) => (Math.abs(a.tx - x) + Math.abs(a.ty - y)) - (Math.abs(b.tx - x) + Math.abs(b.ty - y)));
    const bts = ram[BTS_BASE + idx];
    const state: DoorState = nearby.length ? nearby[0].state : blueDoorTiles[idx] || (bts >= 0x40 && bts <= 0x43) ? 'blue' : 'open';
    doorStates.set(idx, state);
    return state;
  };
  // Nesta versão do jogo, toda porta colorida abre com o tiro comum.
  const canUseDoor = (state: DoorState): boolean => state !== 'gray';
  const blockedDoors = grid.reduce((count, kind, idx) =>
    count + (kind === 'door' && !canUseDoor(doorState(idx)) ? 1 : 0), 0);

  // Uma porta cinza em outra parte da sala não deve imobilizar Samus.
  // Só restringe o lado da tampa próxima, na altura do personagem.
  let grayDoorLeft = false;
  let grayDoorRight = false;
  for (let idx = 0; idx < totalTiles; idx++) {
    if (grid[idx] !== 'door' || doorState(idx) !== 'gray') continue;
    const dx = (idx % roomWidth) - samusTx;
    const dy = Math.floor(idx / roomWidth) - samusTy;
    if (Math.abs(dy) > 3 || Math.abs(dx) > 3 || dx === 0) continue;
    if (dx < 0) grayDoorLeft = true;
    else grayDoorRight = true;
  }
  const preventsWalking = (tx: number): boolean => {
    const kind = at(tx, samusTy);
    return kind === 'solid' || kind === 'bomb' || (kind === 'door' && doorState(samusTy * roomWidth + tx) === 'gray');
  };
  const walkLeftBlocked = grayDoorLeft || preventsWalking(samusTx - 1);
  const walkRightBlocked = grayDoorRight || preventsWalking(samusTx + 1);

  // Procura uma abertura de pelo menos dois tiles junto ao piso atual. Só usa
  // tiles vazios para o poço e rejeita paredes, portas e perigos; não pressupõe
  // que existe uma plataforma de chegada dentro da tela ou no tilemap.
  const floorY = [1, 2, 3].map((dy) => samusTy + dy)
    .find((y) => y < roomHeight && at(samusTx, y) === 'solid');
  const findDrop = (step: -1 | 1): number | null => {
    if (floorY === undefined || floorY + 3 >= roomHeight) return null;
    if (step < 0 ? walkLeftBlocked : walkRightBlocked) return null;
    for (let distance = 1; distance <= 6; distance++) {
      const x = samusTx + step * distance;
      const outer = x + step;
      if (x < 0 || outer < 0 || x >= roomWidth || outer >= roomWidth) return null;
      if (at(x, samusTy) !== 'empty' || at(x, samusTy - 1) !== 'empty') return null;
      if (at(x, floorY) === 'solid') continue;
      for (let y = floorY; y <= floorY + 3; y++) {
        if (at(x, y) !== 'empty' || at(outer, y) !== 'empty') return null;
      }
      return distance;
    }
    return null;
  };
  const leftDrop = findDrop(-1), rightDrop = findDrop(1);
  const dropDirection = leftDrop !== null && (rightDrop === null || leftDrop < rightDrop) ? 'LEFT'
    : rightDrop !== null && (leftDrop === null || rightDrop < leftDrop) ? 'RIGHT' : null;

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
  const isGoalTile = (idx: number): boolean => {
    const kind = grid[idx];
    return (kind === 'door' && canUseDoor(doorState(idx))) || kind === 'shot' || kind === 'crumble';
  };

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
    doorsOnly: boolean,
  ): { prev: Int32Array; dist: Int32Array; goal: number } | null => {
    if (!inBounds) return null;
    const dist = new Int32Array(totalTiles).fill(-1);
    const prev = new Int32Array(totalTiles).fill(-1);
    const queue: number[] = [startIdx];
    dist[startIdx] = 0;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur !== startIdx && isGoalTile(cur) && (!doorsOnly || grid[cur] === 'door') && (!useAvoid || !isAvoidedGoal(cur))) {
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
        if (kind === 'solid' || kind === 'bomb' || (kind === 'door' && !canUseDoor(doorState(ni)))) continue;
        if (kind === 'hazard' && !allowHazard) continue;
        dist[ni] = nd;
        prev[ni] = cur;
        queue.push(ni);
      }
    }
    return null;
  };

  const path = findPath(false, Boolean(avoid), true) ?? findPath(true, Boolean(avoid), true)
    ?? findPath(false, Boolean(avoid), false) ?? findPath(true, Boolean(avoid), false)
    ?? (avoid ? findPath(false, false, true) ?? findPath(true, false, true)
      ?? findPath(false, false, false) ?? findPath(true, false, false) : null);

  let nearestDoor: { tx: number; ty: number; state: DoorState } | null = null;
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
    if (goalKind === 'door') nearestDoor = { tx: gx, ty: gy, state: doorState(path.goal) };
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
  const navDirX = hasPath ? pathDirX : 0;
  const navDirY = hasPath ? pathDirY : 0;

  // Bloqueios à frente (baseado na direção de navegação).
  const frontTx = samusTx + (navDirX || (snap.facing === 8 ? 1 : 0));
  const frontTy = samusTy + navDirY;
  const wallAhead = at(frontTx, frontTy) === 'solid';
  const hazardAhead = at(frontTx, frontTy) === 'hazard';
  const ceilingBlocked = at(samusTx, samusTy - 1) === 'solid';

  // Rótulo de resumo.
  let summaryLabel = 'Explorando';
  if (dropDirection && (!hasPath || pathDirY > 0)) {
    summaryLabel = dropDirection === 'LEFT' ? 'Abertura abaixo à esquerda' : 'Abertura abaixo à direita';
  } else if (nearestDoor) {
    summaryLabel = pathDirX < 0 ? 'Porta à esquerda' : pathDirX > 0 ? 'Porta à direita' : pathDirY < 0 ? 'Porta acima' : pathDirY > 0 ? 'Porta abaixo' : 'Porta próxima';
  } else if (nearestSecret) {
    summaryLabel =
      nearestSecret.kind === 'shot'
        ? 'Passagem secreta (tiro)'
        : nearestSecret.kind === 'bomb'
          ? 'Passagem secreta (bomba)'
          : 'Passagem secreta (piso)';
  } else if (blockedDoors > 0) {
    summaryLabel = 'Porta cinza bloqueada — procurando outro caminho';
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
      } else if (kind === 'door') {
        const state = doorState(idx);
        letter = state === 'gray' ? 'G' : state === 'red' ? 'R' : state === 'green' ? 'V' : state === 'yellow' ? 'Y' : 'D';
      } else if (kind === 'shot' || kind === 'bomb' || kind === 'crumble') {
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
    blockedDoors,
    walkLeftBlocked,
    walkRightBlocked,
    grayDoorLeft,
    grayDoorRight,
    dropDirection,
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
