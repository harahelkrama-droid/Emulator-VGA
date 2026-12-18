import type { GameMemoryProfile } from '../../types/emulator';

/** Shared WRAM layout used by Super Metroid and the SNESFOREVER X-Fusion hack. */
export const SUPER_METROID_PROFILE: GameMemoryProfile = {
  gameState: 0x0998, roomId: 0x079b, areaIndex: 0x079f, roomWidth: 0x07a5, roomHeight: 0x07a7,
  health: 0x09c2, maxHealth: 0x09c4, reserveEnergy: 0x09d6, reserveMax: 0x09d4, reserveMode: 0x09d8,
  missiles: 0x09c6, maxMissiles: 0x09c8, supers: 0x09ca, maxSupers: 0x09cc, powerBombs: 0x09ce,
  maxPowerBombs: 0x09d0, selectedHudItem: 0x09d2, itemsEquipped: 0x09a2, itemsMask: 0x09a4,
  beamsEquipped: 0x09a6, beamsMask: 0x09a8, samusX: 0x0af6, samusY: 0x0afa, pose: 0x0a1c,
  facingDir: 0x0a1e, menuScreen: 0x00d1, menuSubscreen: 0x0747, menuCursor: 0x0745, cameraX: 0x0911, cameraY: 0x0915,
  timerStatus: 0x0943, timerSeconds: 0x0946, timerMinutes: 0x0947,
  controls: { shoot: 0x09b2, jump: 0x09b4, run: 0x09b6, cancel: 0x09b8, select: 0x09ba, aimDown: 0x09bc, aimUp: 0x09be },
  enemyTable: { base: 0x0f78, stride: 0x40, count: 32 },
  plmTable: { ids: 0x1c37, blocks: 0x1c87, args: 0x1dc7, count: 40 },
  blockTypes: 0x10002, btsBytes: 0x16402,
};

export type SupportedSnesRom = 'vanilla' | 'xfusion';

/**
 * Os offsets de cabeçalho cujo título é conhecido. `null` = tem que descobrir.
 *
 * O bug que isto resolve: o leitor só olhava `0x7FC0` e `0xFFC0`. Com um `.smc`/`.fig`
 * (ROM com 512 bytes de header de copier — o formato que o EmulatorJS aceita e que muita
 * gente tem em casa) o título está em `0x81C0` e a detecção devolvia `null`. Resultado:
 * `readMetroidWram()` sai fora na primeira linha e a IA inteira fica sem WRAM.
 */
export interface DetectedSnesRom {
  title: string;
  profile: SupportedSnesRom;
}

const HEADER_OFFSETS = [0x7fc0, 0x81c0, 0xffc0, 0x101c0];

/** Retorna os offsets do cabeçalho em ordem de tentativa, já descontando o copier header. */
export function snesHeaderOffsets(romBytes: Uint8Array): number[] {
  const copier = romBytes.length % 0x8000 === 512 ? 512 : 0;
  const primary = copier ? HEADER_OFFSETS.map((offset) => offset + copier) : HEADER_OFFSETS;
  // Sempre tentamos também sem o header: arquivo "já limpo" com nome .smc não é raro.
  return copier ? [...primary, ...HEADER_OFFSETS] : primary;
}

export function detectSnesRomHeader(
  romBytes: Uint8Array,
  offsets: number[] = snesHeaderOffsets(romBytes),
): DetectedSnesRom | null {
  const decoder = new TextDecoder('latin1');
  for (const offset of offsets) {
    if (romBytes.length < offset + 21) continue;
    const title = decoder
      .decode(romBytes.subarray(offset, offset + 21))
      .replace(/[\0\xff]+$/g, '')
      .trim()
      .toUpperCase();
    if (/SUPER\s*METROID/.test(title)) return { title, profile: 'vanilla' };
    if (/SNESFOREVER/.test(title)) return { title, profile: 'xfusion' };
  }
  return null;
}
