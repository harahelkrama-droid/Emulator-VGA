import assert from 'node:assert/strict';
import {
  classifyAutonomousFrame,
  countGreenIndicators,
  decideAutonomousInput,
  decideMetroidMenuInput,
  describeMetroidMenuObservation,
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
const greenPixelFrame = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
greenPixelFrame[0] = 20;
greenPixelFrame[1] = 180;
greenPixelFrame[2] = 30;
greenPixelFrame[3] = 255;
assert.equal(countGreenIndicators(greenPixelFrame), 1);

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
  specialWaitingForMove: false,
  specialPendingToggle: null,
  specialOnCount: 0,
  specialVerificationError: null,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0, 1), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(1, 0), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 7), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 9), flow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 0), flow)?.keys, ['DOWN']);
for (let cursor = 1; cursor < 6; cursor++) {
  assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, cursor), flow)?.keys, ['DOWN']);
}
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 6), flow)?.keys, ['A']);
assert.equal(flow.stage, 'language-confirmed');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), flow)?.keys, ['A']);
assert.equal(flow.stage, 'enter-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { greenCount: 100 })?.keys, []);
assert.equal(flow.stage, 'special-options');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { greenCount: 100 })?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { greenCount: 110 })?.keys, ['DOWN']);
assert.equal(flow.specialOnCount, 1);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { greenCount: 110 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow, { greenCount: 110 })?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow, { greenCount: 120 })?.keys, ['DOWN']);
assert.equal(flow.specialOnCount, 2);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), flow, { greenCount: 120 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { greenCount: 120 })?.keys, ['B']);
assert.equal(flow.stage, 'exit-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 5), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 4), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 3), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, ['START']);
assert.equal(flow.stage, 'choose-difficulty');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 1), flow)?.keys, ['A']);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(6, 1), '256×224, movimento 0%', flow),
  'Menu · opções especiais · cursor 1 · especiais ON 2 · imagem 256×224, movimento 0%',
);
assert.equal(describeMetroidMenuObservation({ ...metroidMenu(0, 0, 8), roomId: 123 }), null);

const controlsFlow = {
  stage: 'enter-special',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialWaitingForMove: false,
  specialPendingToggle: null,
  specialOnCount: 0,
  specialVerificationError: null,
  specialComplete: false,
  controlsExitPending: false,
  controlsExitSent: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 1), controlsFlow)?.keys, ['DOWN']);
assert.equal(controlsFlow.stage, 'choose-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), controlsFlow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), controlsFlow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), controlsFlow)?.keys, ['A']);

const recoveryFlow = {
  stage: 'choose-special',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialWaitingForMove: false,
  specialPendingToggle: null,
  specialOnCount: 0,
  specialVerificationError: null,
  specialComplete: false,
  controlsExitPending: false,
  controlsExitSent: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), recoveryFlow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), recoveryFlow)?.keys, []);
assert.equal(recoveryFlow.stage, 'choose-special');
for (let cursor = 0; cursor < 8; cursor++) {
  assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, cursor), recoveryFlow)?.keys, ['DOWN']);
}
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), recoveryFlow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), recoveryFlow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), recoveryFlow)?.keys, []);
assert.equal(recoveryFlow.stage, 'choose-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), recoveryFlow)?.keys, ['DOWN']);

const settlingFlow = {
  stage: 'choose-special',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialWaitingForMove: false,
  specialPendingToggle: null,
  specialOnCount: 0,
  specialVerificationError: null,
  lastMainMenuCursor: null as number | null,
  mainMenuStableSamples: 0,
};
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 23 })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 14 })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 4 })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 4 })?.keys,
  ['DOWN'],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 1), settlingFlow, { motion: 0 })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 1), settlingFlow, { motion: 0 })?.keys,
  ['DOWN'],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 0 })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 0 })?.keys,
  ['A'],
);
assert.equal(settlingFlow.stage, 'enter-special');

const noRepeatFlow = {
  ...recoveryFlow,
  stage: 'choose-difficulty',
  specialComplete: true,
  controlsExitPending: false,
  controlsExitSent: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 1), noRepeatFlow)?.keys, ['A']);
assert.equal(noRepeatFlow.stage, 'await-difficulty-result');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), noRepeatFlow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), noRepeatFlow)?.keys, []);
assert.equal(noRepeatFlow.stage, 'await-manual-start');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), noRepeatFlow)?.keys, []);

const startFlow = { stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), startFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), startFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), startFlow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0), startFlow)?.keys, []);
assert.equal(decideMetroidMenuInput({ ...metroidMenu(5, 6, 8), roomId: 123 }, startFlow), null);

const alreadyOnFlow = {
  stage: 'special-options',
  specialCursors: new Set<number>(),
  specialPreviousCursor: null as number | null,
  specialWaitingForMove: false,
  specialPendingToggle: null,
  specialOnCount: 0,
  specialVerificationError: null,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), alreadyOnFlow, { greenCount: 20 })?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), alreadyOnFlow, { greenCount: 10 })?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), alreadyOnFlow, { greenCount: 20 })?.keys, ['DOWN']);
assert.equal(alreadyOnFlow.specialOnCount, 1);
const exitFlow = {
 stage: 'special-options',
 specialCursors: new Set<number>([0]),
 specialPreviousCursor: 0,
 specialWaitingForMove: false,
 specialPendingToggle: { cursor: 1, beforeGreen: 20, restore: false, waitTicks: 0 },
 specialOnCount: 1,
 specialVerificationError: null,
};
assert.match(
 decideMetroidMenuInput(metroidMenu(16, 5), exitFlow)?.action ?? '',
  /opção Sair confirmada/,
);
assert.equal(exitFlow.stage, 'choose-start');

const sentMenuInputs = new Map<string, number>();
const navigationFlow = { stage: 'choose-special' };
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 1000), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 1500), false);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 1), navigationFlow, ['DOWN'], sentMenuInputs, 1600), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 0), navigationFlow, ['DOWN'], sentMenuInputs, 2800), true);

console.log('IA autônoma: diálogo animado, gameplay e sequência Especial → Iniciar → Fácil OK');
