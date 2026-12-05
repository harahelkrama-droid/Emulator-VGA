import assert from 'node:assert/strict';
import {
  classifyAutonomousFrame,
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
  stage: 'choose-start',
  controlsExitPending: false,
  controlsExitSent: false,
  lastMainMenuCursor: null as number | null,
  mainMenuStableSamples: 0,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0, 1), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(1, 0), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 7), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 9), flow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, ['START']);
assert.equal(flow.stage, 'choose-difficulty');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 1), flow)?.keys, ['A']);
assert.equal(flow.stage, 'await-difficulty-result');
assert.equal(decideMetroidMenuInput({ ...metroidMenu(0, 0, 8), roomId: 123 }, flow), null);

const postDifficultyControlsFlow = {
  stage: 'await-difficulty-result',
  controlsExitPending: false,
  controlsExitSent: false,
  controlsReturnToStart: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 0), postDifficultyControlsFlow)?.keys, ['DOWN']);
assert.equal(postDifficultyControlsFlow.controlsReturnToStart, false);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), postDifficultyControlsFlow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), postDifficultyControlsFlow)?.keys, []);
assert.equal(postDifficultyControlsFlow.stage, 'await-manual-start');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), postDifficultyControlsFlow)?.keys, []);
assert.equal(postDifficultyControlsFlow.stage, 'await-manual-start');

const initialControlsFlow = {
  stage: 'choose-start',
  controlsExitPending: false,
  controlsExitSent: false,
  controlsReturnToStart: false,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), initialControlsFlow)?.keys, ['A']);
assert.equal(initialControlsFlow.controlsReturnToStart, true);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), initialControlsFlow)?.keys, []);
assert.equal(initialControlsFlow.stage, 'choose-start');

const languageFlow = { ...flow, stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 0), languageFlow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 6), languageFlow)?.keys, ['A']);
assert.equal(languageFlow.stage, 'language-confirmed');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), languageFlow)?.keys, ['UP']);
assert.equal(languageFlow.stage, 'choose-start');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), languageFlow)?.keys, ['START']);

const unexpectedDifficultyFlow = { ...flow, stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), unexpectedDifficultyFlow)?.keys, ['DOWN']);
assert.equal(unexpectedDifficultyFlow.stage, 'choose-difficulty');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 1), unexpectedDifficultyFlow)?.keys, ['A']);

const returnedToMainMenuFlow = { ...flow, stage: 'choose-difficulty' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), returnedToMainMenuFlow)?.keys, ['START']);
assert.equal(returnedToMainMenuFlow.stage, 'choose-difficulty');

const specialMenuFlow = { ...flow, stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), specialMenuFlow)?.keys, ['B']);
assert.match(
  decideMetroidMenuInput(metroidMenu(6, 1), { ...specialMenuFlow, stage: 'choose-start' })?.action ?? '',
  /sem alterar/,
);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), specialMenuFlow)?.keys, ['UP']);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(6, 1), '256×224, movimento 0%'),
  'Menu · menu secundário · cursor 1 · imagem 256×224, movimento 0%',
);
assert.equal(describeMetroidMenuObservation({ ...metroidMenu(0, 0, 8), roomId: 123 }), null);

const settlingFlow = {
  stage: 'choose-start',
  lastMainMenuCursor: null as number | null,
  mainMenuStableSamples: 0,
};
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 23 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 14 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 4 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), settlingFlow, { motion: 4 })?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), settlingFlow, { motion: 0 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), settlingFlow, { motion: 0 })?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 0 })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 0 })?.keys, ['START']);

const noRepeatFlow = { ...flow, stage: 'await-difficulty-result' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), noRepeatFlow)?.keys, []);
assert.equal(noRepeatFlow.stage, 'await-manual-start');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), noRepeatFlow)?.keys, []);

const startFlow = { stage: 'choose-start' };
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), startFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), startFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), startFlow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0), startFlow)?.keys, []);
assert.equal(decideMetroidMenuInput({ ...metroidMenu(5, 6, 8), roomId: 123 }, startFlow), null);

const sentMenuInputs = new Map<string, number>();
const navigationFlow = { stage: 'choose-start' };
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), navigationFlow, ['UP'], sentMenuInputs, 1000), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), navigationFlow, ['UP'], sentMenuInputs, 1500), false);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 1), navigationFlow, ['UP'], sentMenuInputs, 1600), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), navigationFlow, ['UP'], sentMenuInputs, 2800), true);

console.log('IA autônoma: telas, recuperação de menu e sequência Iniciar → Fácil OK');
