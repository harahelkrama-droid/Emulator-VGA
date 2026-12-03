import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { referenceDistance, VisualRoute } from '../src/lib/visualRoute';
import references from '../src/data/visualRouteReferences.json';
import type { VisionData } from '../src/lib/visionSensor';
import type { WramSnapshot } from '../src/lib/wramReader';

const positions: Record<number, [number, number]> = { 12: [32, 35], 13: [40, 35], 14: [54, 24], 15: [32, 24], 16: [49, 24], 17: [33, 24], 18: [51, 30] };
function frame(step: number): Uint8Array {
  return PNG.sync.read(readFileSync(`tests/fixtures/visual-route/${step}.png`)).data;
}
function vision(step: number): VisionData {
  const [playerX, playerY] = positions[step];
  return { framePixels: new Uint8ClampedArray(frame(step)), playerX, playerY, playerPositionReliable: true, isBlackScreen: false } as unknown as VisionData;
}
function snap(x: number, y: number): WramSnapshot {
  return { gameState: 8, roomId: 1, samusX: x, samusY: y } as WramSnapshot;
}

test('quadros das referências são comparados sem as linhas, personagem e aviso desenhados', () => {
  for (let step = 12; step <= 18; step++) {
    assert.equal(referenceDistance(frame(step), step), 0);
    const altered = Uint8Array.from(frame(step));
    const mask = Buffer.from(references.find((ref) => ref.step === step)!.pixels, 'base64');
    // Anotações/avisos mascarados podem ser substituídos pelo cenário do jogo.
    for (let p = 0; p < altered.length; p += 4) if (!mask[p + 3]) altered[p] = altered[p + 1] = altered[p + 2] = 0;
    assert.equal(referenceDistance(altered, step), 0);
    assert.ok(referenceDistance(new Uint8Array(64 * 48 * 4), step) > 9.5);
    assert.equal(referenceDistance(new Uint8Array(1), step), Infinity);
  }
  // As duas plataformas centrais são parecidas, portanto a sequência importa.
  assert.ok(referenceDistance(frame(15), 17) < 9.5);
  assert.ok(referenceDistance(frame(12), 14) > 9.5);
});

test('rota exige confirmação visual, segue a ordem e libera direção ao cair', () => {
  const route = new VisualRoute(); let now = 0;
  const see = (step: number, x: number, y: number) => route.decide(snap(x, y), vision(step), now += 180);
  assert.equal(see(12, 256, 100), null);
  assert.deepEqual(see(12, 256, 100), { step: 12, direction: 'LEFT', reason: 'seguindo referência visual' });
  assert.equal(see(12, 190, 100)?.direction, 'RIGHT');
  assert.equal(see(14, 190, 100)?.step, 13);
  assert.equal(see(14, 190, 100)?.step, 14);
  assert.equal(see(14, 188, 103)?.direction, null);
  assert.equal(see(15, 188, 140)?.step, 14);
  assert.equal(see(15, 188, 140)?.direction, 'RIGHT');
  assert.equal(see(16, 188, 180)?.step, 15);
  assert.equal(see(16, 188, 180)?.direction, 'LEFT');
  assert.equal(see(17, 188, 220)?.step, 16);
  assert.equal(see(17, 188, 220)?.direction, 'RIGHT');
  assert.equal(see(18, 188, 260)?.step, 17);
  assert.equal(see(18, 188, 260)?.direction, 'RIGHT');
  assert.equal(see(18, 188, 260)?.step, 18);
  const nextVision = { ...vision(18), framePixels: new Uint8ClampedArray(frame(19)) };
  assert.equal(route.decide(snap(200, 260), nextVision, now += 180)?.step, 18);
  assert.equal(route.decide(snap(200, 260), nextVision, now += 180)?.step, 19);
});

test('imagem desconhecida, tela preta ou posição não confiável não disparam roteiro', () => {
  const route = new VisualRoute();
  assert.equal(route.decide(snap(0, 0), vision(17), 1), null);
  assert.equal(route.decide(snap(0, 0), { ...vision(12), isBlackScreen: true }, 2), null);
  assert.equal(route.decide(snap(0, 0), { ...vision(12), playerPositionReliable: false }, 3), null);
  route.decide(snap(256, 0), vision(12), 4);
  route.decide(snap(256, 0), vision(12), 5);
  const black = route.decide(snap(256, 0), { ...vision(12), isBlackScreen: true }, 6);
  assert.equal(black?.direction, null);
  const unrelated = { ...vision(12), framePixels: new Uint8ClampedArray(64 * 48 * 4) };
  assert.equal(route.decide(snap(256, 0), unrelated, 2000)?.direction, null);
  assert.equal(route.decide(snap(256, 0), unrelated, 11000), null);
});

test('referências 19–28 ignoram traços e são distinguíveis dos passos vizinhos', () => {
  for (let step = 19; step <= 28; step++) {
    assert.equal(referenceDistance(frame(step), step), 0);
    const altered = Uint8Array.from(frame(step));
    const mask = Buffer.from(references.find((ref) => ref.step === step)!.pixels, 'base64');
    for (let p = 0; p < altered.length; p += 4) if (!mask[p + 3]) altered[p] = altered[p + 1] = altered[p + 2] = 255;
    assert.equal(referenceDistance(altered, step), 0);
    assert.ok(referenceDistance(new Uint8Array(64 * 48 * 4), step) > 9.5);
    if (step < 28) assert.ok(referenceDistance(frame(step), step + 1) > 9.5);
  }
});

test('rota 19–28 exige confirmação, não pula imagens e segue o retorno à esquerda no passo 22', () => {
  const route = new VisualRoute(); let now = 0;
  const see = (step: number) => route.decide(snap(300, 200), {
    framePixels: new Uint8ClampedArray(frame(step)), playerX: -100, playerY: -100,
    playerPositionReliable: true, isBlackScreen: false,
  } as unknown as VisionData, now += 180);
  assert.equal(see(19), null);
  assert.equal(see(19)?.step, 19);
  assert.equal(see(19)?.direction, 'RIGHT');
  // A imagem 21 não pode fazer pular a 20.
  assert.equal(see(21)?.step, 19);
  for (let step = 20; step <= 28; step++) {
    assert.equal(see(step)?.step, step - 1);
    const result = see(step);
    assert.equal(result?.step, step);
    assert.equal(result?.direction, step === 22 ? 'LEFT' : 'RIGHT');
  }
});
