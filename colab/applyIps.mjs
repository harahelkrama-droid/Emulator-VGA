// Minimal IPS patch applier (classic IPS format, "PATCH"/"IPS" header).
// Usage: node applyIps.mjs <romPath> <patchPath> <outPath>
// X-Fusion v1.3 is distributed as an IPS patch applied to a clean JU Super Metroid ROM.

import { readFileSync, writeFileSync } from 'node:fs';

function applyIps(romBuf, patchBuf) {
  // Header: "IPS" (3) or "PATCH" (5). Accept both.
  const head3 = patchBuf.subarray(0, 3).toString('latin1');
  const head5 = patchBuf.subarray(0, 5).toString('latin1');
  let p;
  if (head5 === 'PATCH') p = 5;
  else if (head3 === 'IPS') p = 3;
  else throw new Error(`Not an IPS patch (header: ${JSON.stringify(head5)})`);

  const patched = Buffer.from(romBuf);
  let records = 0;

  while (p + 3 <= patchBuf.length) {
    // 24-bit big-endian offset (Node Buffer tem 24 bits nao nativo).
    const offset = (patchBuf[p] << 16) | (patchBuf[p + 1] << 8) | patchBuf[p + 2];
    p += 3;
    if (p + 2 > patchBuf.length) break;
    const size = patchBuf.readUInt16BE(p);
    p += 2;
    if (size === 0x0000) break; // end-of-patch sentinel

    if (size === 0xffff) {
      // RLE record: 1 byte value, 2-byte big-endian run length.
      if (p + 3 > patchBuf.length) break;
      const value = patchBuf[p];
      const runLen = patchBuf.readUInt16BE(p + 1);
      p += 3;
      if (offset + runLen > patched.length) throw new Error('RLE record exceeds ROM size');
      patched.fill(value, offset, offset + runLen);
      records++;
      continue;
    }

    if (p + size > patchBuf.length) throw new Error('Data record exceeds patch buffer');
    if (offset + size > patched.length) throw new Error('Data record exceeds ROM size');
    patchBuf.copy(patched, offset, p, p + size);
    p += size;
    records++;
  }

  return { patched, records };
}

const [, , romPath, patchPath, outPath] = process.argv;
if (!romPath || !patchPath || !outPath) {
  console.error('Usage: node applyIps.mjs <romPath> <patchPath> <outPath>');
  process.exit(1);
}

const rom = readFileSync(romPath);
const patch = readFileSync(patchPath);
const { patched, records } = applyIps(rom, patch);
writeFileSync(outPath, patched);
console.log(`IPS aplicado: ${records} registros; ROM ${rom.length} -> ${patched.length} bytes -> ${outPath}`);
