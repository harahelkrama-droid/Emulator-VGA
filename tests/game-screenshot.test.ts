import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureGameScreenshot, screenshotFileName } from '../src/lib/gameScreenshot';

test('print copia o canvas do jogo e informa falha sem imagem', async () => {
  const previousDocument = globalThis.document;
  const png = new Blob(['png'], { type: 'image/png' });
  const direct = { width: 256, height: 224, toBlob: (done: (b: Blob | null) => void) => done(png) } as unknown as HTMLCanvasElement;
  const empty = { width: 256, height: 224, toBlob: (done: (b: Blob | null) => void) => done(null) } as unknown as HTMLCanvasElement;
  try {
    assert.equal(await captureGameScreenshot(direct), png);
    await assert.rejects(captureGameScreenshot(empty), /montar o print/);
    // WebGL: copia para um canvas 2D e tenta de novo.
    const copy = { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }),
      toBlob: (done: (b: Blob | null) => void) => done(png) };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => copy } });
    const webgl = { width: 256, height: 224, toBlob: () => { throw new Error('tainted'); } } as unknown as HTMLCanvasElement;
    assert.equal(await captureGameScreenshot(webgl), png);
    assert.equal(copy.width, 256);
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
    await assert.rejects(captureGameScreenshot(webgl), /não permitiu copiar/);
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
  assert.match(screenshotFileName(new Date('2026-12-03T15:30:00.000Z')), /^print-2026-12-03T15-30-00-000Z\.png$/);
});
