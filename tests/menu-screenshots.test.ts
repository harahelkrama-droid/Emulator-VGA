import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import Tesseract from 'tesseract.js';
import { detectMenuCursor, directionToWord, parseMenuContext, parseOcrWords } from '../src/lib/menuOcr';

// Simula o recorte/ampliação sem suavização e o limiar usados pela captura no navegador.
function prepare(path: string) {
  const src = PNG.sync.read(readFileSync(path));
  const width = 1024, height = Math.round(width * src.height / src.width);
  const image = new PNG({ width, height });
  const expanded = new Uint8Array(width * height * 4);
  const cursor = detectMenuCursor(src.data, src.width, src.height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (Math.floor(y * src.height / height) * src.width + Math.floor(x * src.width / width)) * 4;
    const out = (y * width + x) * 4;
    expanded.set(src.data.subarray(i, i + 4), out);
    const gray = src.data[i] * 0.299 + src.data[i + 1] * 0.587 + src.data[i + 2] * 0.114;
    const value = gray >= 155 ? 0 : 255;
    image.data[out] = image.data[out + 1] = image.data[out + 2] = value;
    image.data[out + 3] = 255;
  }
  return { image, cursor, scaledCursor: detectMenuCursor(expanded, width, height) };
}

test('OCR local e marcador identificam os dois menus das imagens fornecidas', async () => {
  const worker = await Tesseract.createWorker('por', 1, { langPath: `${process.cwd()}/public/ocr`, cacheMethod: 'none', gzip: true });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT });
    for (const [file, expected] of [['language', 'PORTUGUES'], ['difficulty', 'FACIL']] as const) {
      const { image, cursor, scaledCursor } = prepare(`tests/fixtures/${file}-menu.png`);
      const { data } = await worker.recognize(PNG.sync.write(image), {}, { text: true, tsv: true });
      const context = parseMenuContext(data.tsv ?? '', image.height);
      assert.equal(context, expected, `${file}: ${data.text}`);
      const target = parseOcrWords(data.tsv ?? '', image.height).find((item) => item.word === expected);
      assert.ok(target, `${file}: ${data.text}`);
      assert.notEqual(cursor, null);
      assert.notEqual(scaledCursor, null);
      assert.ok(Math.abs(cursor! - scaledCursor!) < 0.01);
      assert.equal(directionToWord(target, cursor), 'UP');
    }
  } finally {
    await worker.terminate();
  }
});

test('marcador ausente ou duplicado não é reconhecido como cursor seguro', () => {
  const { width, height, data } = PNG.sync.read(readFileSync('tests/fixtures/difficulty-menu.png'));
  const clear = Uint8Array.from(data);
  for (let y = 0; y < height; y++) for (let x = 0; x < Math.floor(width * 0.14); x++) {
    const p = (y * width + x) * 4;
    if (clear[p] > 150 && clear[p] > clear[p + 1] * 1.5 && clear[p] > clear[p + 2] * 1.5) clear[p] = 0;
  }
  assert.equal(detectMenuCursor(clear, width, height), null);
  for (let y = 40; y < 44; y++) for (let x = 15; x < 19; x++) {
    const p = (y * width + x) * 4; clear[p] = 255; clear[p + 1] = 0; clear[p + 2] = 0;
  }
  for (let y = 100; y < 104; y++) for (let x = 15; x < 19; x++) {
    const p = (y * width + x) * 4; clear[p] = 255; clear[p + 1] = 0; clear[p + 2] = 0;
  }
  assert.equal(detectMenuCursor(clear, width, height), null);
});
