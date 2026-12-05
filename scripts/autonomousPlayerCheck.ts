import assert from 'node:assert/strict';
import {
  classifyAutonomousFrame,
  decideAutonomousInput,
  decideMetroidMenuInput,
  shouldSendMetroidMenuInput,
} from '../src/ai-player.js';

const WIDTH = 48;
const HEIGHT = 32;

function frame(pixelAt: (x: number, y: number) => number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const offset = (y * WIDTH + x) * 4;
      const value = pixelAt(x, y);
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

function metroidMenu(menuScreen: number, menuCursor: number, gameState = 3) {
  return { valid: true, gameState, roomId: 0, menuScreen, menuCursor };
}

const menuFrame = frame(() => 24);
assert.equal(classifyAutonomousFrame(menuFrame, WIDTH, HEIGHT, menuFrame, 1200).state, 'Menu / tela estática');

const dialogFrame = (phase: number) =>
  frame((x, y) => {
    if (y === 19 || y === 29) return 225;
    if (y >= 20 && y <= 28) {
      const animatedText = y >= 22 && y <= 25 && (x + phase) % 7 < 2;
      return animatedText ? 220 : 18;
    }
    return (x + y) % 2 === 0 ? 20 : 80;
  });
const dialog1 = dialogFrame(0);
const dialog2 = dialogFrame(1);
assert.equal(classifyAutonomousFrame(dialog2, WIDTH, HEIGHT, dialog1, 0).state, 'Diálogo / caixa detectada');
const dialogDecision = decideAutonomousInput('Diálogo / caixa detectada', 5, 'RIGHT', 0);
assert.deepEqual(dialogDecision.keys, []);
assert.equal(dialogDecision.fastForward, true);

const gameplay1 = frame((x, y) => ((x + y) % 2 ? 210 : 25));
const gameplay2 = frame((x, y) => ((x + y + 1) % 2 ? 210 : 25));
assert.equal(classifyAutonomousFrame(gameplay2, WIDTH, HEIGHT, gameplay1).state, 'Gameplay / em movimento');

const flow = {
  stage: 'choose-special',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialPendingToggle: false,
  specialWaitingForMove: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1, 1), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 3), flow)?.keys, ['A']);
assert.equal(flow.stage, 'enter-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow)?.keys, []);
assert.equal(flow.stage, 'special-options');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow)?.keys, ['B']);
assert.equal(flow.stage, 'exit-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 3), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['START']);
assert.equal(flow.stage, 'choose-difficulty');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 1), flow)?.keys, ['A']);

const controlsFlow = {
  stage: 'enter-special',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialPendingToggle: false,
  specialWaitingForMove: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 1), controlsFlow)?.keys, []);
assert.equal(controlsFlow.stage, 'choose-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), controlsFlow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 3), controlsFlow)?.keys, ['A']);

const startFlow = { stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), startFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), startFlow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0), startFlow)?.keys, []);

const sentMenuInputs = new Map<string, number>();
const navigationFlow = { stage: 'choose-special' };
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 1000), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 1500), false);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 1), navigationFlow, ['DOWN'], sentMenuInputs, 1600), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 2800), true);

console.log('IA autônoma: diálogo animado, gameplay e sequência Especial → Iniciar → Fácil OK');
