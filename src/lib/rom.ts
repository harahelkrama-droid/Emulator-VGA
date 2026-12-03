import { unzipSync } from 'fflate';

export type GameSystem = 'gba' | 'snes';
export const ROM_FORMATS = ['gba', 'sfc', 'smc', 'fig', 'swc', 'bs', 'zip', '7z'] as const;
const MAX_ROM_BYTES = 64 * 1024 * 1024;

export function detectRomFormat(fileName: string): string | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return (ROM_FORMATS as readonly string[]).includes(ext) ? ext : null;
}

/** Arquivos compactados não indicam o sistema pela extensão. */
export function coreForFormat(format: string): GameSystem | null {
  if (format === 'gba') return 'gba';
  if (['sfc', 'smc', 'fig', 'swc', 'bs'].includes(format)) return 'snes';
  return null;
}

export function systemForGame(game: { system?: GameSystem; file: string; fileName?: string }): GameSystem | null {
  return game.system ?? coreForFormat(detectRomFormat(game.fileName ?? game.file) ?? '');
}

export function systemLabel(system: GameSystem | null): string {
  return system === 'gba' ? 'Game Boy Advance' : system === 'snes' ? 'Super Nintendo' : 'Sistema não identificado';
}

/** Extrai apenas uma ROM reconhecida. Não carrega arquivos adicionais do ZIP. */
export function extractZipRom(data: Uint8Array): { name: string; data: Uint8Array; system: GameSystem } {
  const candidates: { name: string; size: number; system: GameSystem }[] = [];
  unzipSync(data, { filter: (entry) => {
    const system = coreForFormat(detectRomFormat(entry.name) ?? '');
    if (system && !entry.name.startsWith('__MACOSX/')) candidates.push({ name: entry.name, size: entry.originalSize, system });
    return false;
  } });
  if (candidates.length !== 1) throw new Error('O ZIP deve conter exatamente uma ROM SNES ou GBA.');
  const rom = candidates[0];
  if (!rom.size || rom.size > MAX_ROM_BYTES) throw new Error('A ROM dentro do ZIP deve ter no máximo 64 MB.');
  const files = unzipSync(data, { filter: (entry) => entry.name === rom.name });
  return { name: rom.name.split('/').pop() || rom.name, data: files[rom.name], system: rom.system };
}

export async function hashRom(data: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Para identificar a ROM e manter os saves, abra o site em HTTPS.');
  const bytes = new Uint8Array(data);
  const hash = await crypto.subtle.digest('SHA-256', bytes.buffer);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function prepareLocalRom(file: File, archiveSystem?: GameSystem): Promise<{
  blob: Blob; fileName: string; system: GameSystem; saveKey: string;
}> {
  const format = detectRomFormat(file.name);
  if (!format) throw new Error('Formato inválido. Use .gba, .sfc, .smc, .fig, .swc, .bs, .zip ou .7z.');
  if (!file.size || file.size > MAX_ROM_BYTES) throw new Error('O arquivo deve ter no máximo 64 MB.');
  let data = new Uint8Array(await file.arrayBuffer());
  let fileName = file.name;
  let system = coreForFormat(format);
  if (format === 'zip') {
    const rom = extractZipRom(data);
    data = new Uint8Array(rom.data);
    fileName = rom.name;
    system = rom.system;
  } else if (format === '7z') {
    system = archiveSystem ?? null;
    if (!system) throw new Error('Escolha o sistema da ROM dentro do arquivo 7z.');
  }
  if (!system) throw new Error('Sistema da ROM não identificado.');
  const hash = await hashRom(data);
  return { blob: new Blob([new Uint8Array(data)]), fileName, system, saveKey: `local-${system}-sha256-${hash}` };
}
