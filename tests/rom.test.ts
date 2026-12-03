import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { coreForFormat, detectRomFormat, extractZipRom, prepareLocalRom, systemForGame } from '../src/lib/rom';
import 'fake-indexeddb/auto';
import { getSaveSummary, readSaveSlot, writeSaveSlot } from '../src/lib/saveDb';

const rom = strToU8('conteúdo de uma ROM de teste');

test('identifica formatos sem atribuir SNES a arquivos compactados', () => {
  assert.equal(detectRomFormat('GAME.GBA'), 'gba');
  assert.equal(coreForFormat('gba'), 'gba');
  assert.equal(coreForFormat('smc'), 'snes');
  assert.equal(coreForFormat('zip'), null);
  assert.equal(systemForGame({ file: 'game.7z', system: 'gba' }), 'gba');
  assert.equal(systemForGame({ file: 'game.zip' }), null);
});

test('identifica e extrai a única ROM de um ZIP, mesmo em subpasta', () => {
  const zipped = zipSync({ 'jogos/GAME.GBA': rom, 'leia-me.txt': strToU8('texto') });
  const extracted = extractZipRom(zipped);
  assert.equal(extracted.system, 'gba');
  assert.equal(extracted.name, 'GAME.GBA');
  assert.deepEqual(extracted.data, rom);
  assert.throws(() => extractZipRom(zipSync({ 'a.gba': rom, 'b.sfc': rom })), /exatamente uma ROM/);
  assert.throws(() => extractZipRom(zipSync({ 'readme.txt': rom })), /exatamente uma ROM/);
  assert.throws(() => extractZipRom(strToU8('não é zip')));
});

test('saves locais sobrevivem a novo upload e não se misturam entre ROMs', async () => {
  const original = await prepareLocalRom(new File([rom], 'primeiro.gba'));
  const reopened = await prepareLocalRom(new File([rom], 'renomeado.GBA'));
  const zipped = await prepareLocalRom(new File([zipSync({ 'jogo.gba': rom })], 'jogo.zip'));
  const another = await prepareLocalRom(new File([strToU8('diferente')], 'primeiro.gba'));
  assert.equal(original.saveKey, reopened.saveKey);
  assert.equal(original.saveKey, zipped.saveKey);
  assert.notEqual(original.saveKey, another.saveKey);
  await writeSaveSlot(original.saveKey, 1, new Uint8Array([1, 2, 3]));
  assert.deepEqual((await readSaveSlot(reopened.saveKey, 1))?.state, new Uint8Array([1, 2, 3]));
  assert.equal((await getSaveSummary(zipped.saveKey))[0].byteLength, 3);
  assert.equal(await readSaveSlot(another.saveKey, 1), null);
  assert.equal(await readSaveSlot(reopened.saveKey, 2), null);
});

test('7z exige escolha explícita de sistema', async () => {
  const file = new File([rom], 'jogo.7z');
  await assert.rejects(prepareLocalRom(file), /Escolha o sistema/);
  assert.equal((await prepareLocalRom(file, 'gba')).system, 'gba');
});
