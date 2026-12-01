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
export function analyzeScene(snap: WramSnapshot | null): SceneAnalysis {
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

  // BFS a partir da Samus (só atravessa não-sólidos).
  const visited = new Set<number>();
  const queue: { tx: number; ty: number }[] = [];
  if (samusTx >= 0 && samusTx < roomWidth && samusTy >= 0 && samusTy < roomHeight) {
    queue.push({ tx: samusTx, ty: samusTy });
    visited.add(samusTy * roomWidth + samusTx);
  }
  let nearestDoor: { tx: number; ty: number } | null = null;
  let nearestSecret: SecretPassage | null = null;
  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const kind = at(cur.tx, cur.ty);
    if (kind === 'door' && !nearestDoor) {
      nearestDoor = { tx: cur.tx, ty: cur.ty };
    }
    if (!nearestSecret && (kind === 'shot' || kind === 'bomb' || kind === 'crumble')) {
      nearestSecret = {
        tx: cur.tx,
        ty: cur.ty,
        kind: kind === 'shot' ? 'shot' : kind === 'bomb' ? 'bomb' : 'crumble',
      };
    }
    for (const d of dirs) {
      const nx = cur.tx + d.dx;
      const ny = cur.ty + d.dy;
      const key = ny * roomWidth + nx;
      if (visited.has(key)) continue;
      if (at(nx, ny) === 'solid') continue;
      visited.add(key);
      queue.push({ tx: nx, ty: ny });
    }
  }

  // Direção de navegação: para a porta mais próxima (ou passagem secreta).
  let navDirX = 0;
  let navDirY = 0;
  let target: { tx: number; ty: number } | null = nearestDoor ?? (nearestSecret ? nearestSecret : null);
  if (target) {
    navDirX = Math.sign(target.tx - samusTx);
    navDirY = Math.sign(target.ty - samusTy);
  } else {
    // Sem porta: usa a direção do facing (8 = direita).
    navDirX = snap.facing === 8 ? 1 : 0;
  }

  // Bloqueios à frente (baseado no facing/direção de navegação).
  const frontTx = samusTx + (navDirX || (snap.facing === 8 ? 1 : 0));
  const frontTy = samusTy + navDirY;
  const wallAhead = at(frontTx, frontTy) === 'solid';
  const hazardAhead = at(frontTx, frontTy) === 'hazard';
  const ceilingBlocked = at(samusTx, samusTy - 1) === 'solid';

  // Rótulo de resumo.
  let summaryLabel = 'Explorando';
  if (nearestDoor) {
    summaryLabel = navDirX < 0 ? 'Porta à esquerda' : navDirX > 0 ? 'Porta à direita' : navDirY < 0 ? 'Porta acima' : navDirY > 0 ? 'Porta abaixo' : 'Porta próxima';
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
  for (let y = 0; y < RADAR_H; y++) {
    for (let x = 0; x < RADAR_W; x++) {
      const gx = samusTx + (x - cx);
      const gy = samusTy + (y - cy);
      const k = at(gx, gy);
      radarCells.push(BLOCK_LETTER[k]);
    }
  }

  const visitedTileKeys = [...visited].join(',');

  return {
    roomWidth,
    roomHeight,
    samusTx,
    samusTy,
    nearestDoor,
    secretPassage: nearestSecret,
    visitedTileKeys,
    navDirX,
    navDirY,
    wallAhead,
    hazardAhead,
    ceilingBlocked,
    summaryLabel,
    radarCells,
  };
}
