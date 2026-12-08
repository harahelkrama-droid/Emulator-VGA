import assert from 'node:assert/strict';
import { KEYBOARD_MAP } from '../src/lib/emulatorBridge';
import {
  classifyAutonomousFrame,
  decideAutonomousInput,
  decideMetroidMenuInput,
  describeMetroidMenuObservation,
  menuSelectionBlocksFastForward,
  readSpecialToggleEnabled,
  shouldSendMetroidMenuInput,
} from '../src/ai-player.js';

assert.equal(KEYBOARD_MAP.A.key, 'z');
assert.equal(KEYBOARD_MAP.B.key, 'x');
assert.equal(KEYBOARD_MAP.X.key, 'a');
assert.equal(KEYBOARD_MAP.Y.key, 's');
assert.equal(KEYBOARD_MAP.L.key, 'q');
assert.equal(KEYBOARD_MAP.R.key, 'e');

const WIDTH = 256;
const HEIGHT = 224;

function frame(pixelAt: (x: number, y: number) => [number, number, number] = () => [24, 24, 24]) {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const offset = (y * WIDTH + x) * 4;
      const [red, green, blue] = pixelAt(x, y);
      rgba[offset] = red;
      rgba[offset + 1] = green;
      rgba[offset + 2] = blue;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

function metroidMenu(menuScreen: number, menuCursor: number, gameState = 3, menuSubscreen?: number) {
  return {
    valid: true,
    gameState,
    roomId: 0,
    menuScreen,
    ...(menuSubscreen === undefined ? {} : { menuSubscreen }),
    menuCursor,
  };
}

function menuFlow() {
  return {
    stage: 'choose-save',
    specialVisited: new Set<number>(),
    specialStartPending: false,
    specialPendingToggle: null,
    specialVerificationError: null,
    controlsExitPending: false,
    controlsExitSent: false,
    controlsReturnStage: null,
    lastMainMenuCursor: null,
    mainMenuStableSamples: 0,
  };
}

const menuFrame = frame();
assert.equal(classifyAutonomousFrame(menuFrame, WIDTH, HEIGHT, menuFrame, 1200).state, 'Menu / tela estática');

const dialogFrame = (phase: number) =>
  frame((x, y) => {
    if (y === 130 || y === 205) return [225, 225, 225];
    if (y >= 131 && y <= 204) {
      const animatedText = y >= 145 && y <= 175 && (x + phase) % 7 < 2;
      return animatedText ? [220, 220, 220] : [18, 18, 18];
    }
    return (x + y) % 2 === 0 ? [20, 20, 20] : [80, 80, 80];
  });
const dialog1 = dialogFrame(0);
const dialog2 = dialogFrame(1);
assert.equal(classifyAutonomousFrame(dialog2, WIDTH, HEIGHT, dialog1, 0).state, 'Diálogo / caixa detectada');
const dialogDecision = decideAutonomousInput('Diálogo / caixa detectada', 5, 'RIGHT', 0);
assert.deepEqual(dialogDecision.keys, []);
assert.equal(dialogDecision.fastForward, true);

// Regra de velocidade: toda seleção de menu (tecla de cursor/confirmação) roda em 1×;
// o turbo (3×) fica reservado às cenas sem tecla (diálogo, cutscene, espera de transição).
assert.equal(
  menuSelectionBlocksFastForward(true, { state: 'Menu / tela estática' }, { keys: ['DOWN'] }),
  true,
);
assert.equal(
  menuSelectionBlocksFastForward(true, { state: 'Menu / tela estática' }, { keys: ['START'] }),
  true,
);
assert.equal(
  menuSelectionBlocksFastForward(true, { state: 'Menu / tela estática' }, { keys: [] }),
  false,
);
assert.equal(
  menuSelectionBlocksFastForward(false, { state: 'Menu / tela estática' }, { keys: ['A'] }),
  true,
);
assert.equal(
  menuSelectionBlocksFastForward(
    false,
    { state: 'Diálogo / caixa detectada' },
    { keys: [], fastForward: true },
  ),
  false,
);
assert.equal(
  menuSelectionBlocksFastForward(
    false,
    { state: 'Gameplay / em movimento' },
    { keys: ['RIGHT'] },
  ),
  false,
);
const menuConfirmDecision = decideMetroidMenuInput(metroidMenu(5, 6), menuFlow());
assert.ok(menuConfirmDecision && menuConfirmDecision.keys.length > 0);
assert.equal(
  menuSelectionBlocksFastForward(true, { state: 'Menu / tela estática' }, menuConfirmDecision),
  true,
);

const gameplay1 = frame((x, y) => ((x + y) % 2 ? [210, 210, 210] : [25, 25, 25]));
const gameplay2 = frame((x, y) => ((x + y + 1) % 2 ? [210, 210, 210] : [25, 25, 25]));
assert.equal(classifyAutonomousFrame(gameplay2, WIDTH, HEIGHT, gameplay1).state, 'Gameplay / em movimento');

const specialOffFrame = frame();
const specialOnFrame = frame((x, y) => {
  const onLeft = Math.floor(WIDTH * 0.625);
  const onRight = Math.floor(WIDTH * 0.9);
  const onCenter = Math.round((HEIGHT * (54 + 3 * 16)) / 224);
  const onRadius = Math.max(2, Math.round(HEIGHT * (5 / 224)));
  return x >= onLeft && x < onRight && Math.abs(y - onCenter) <= onRadius
    ? [220, 220, 220]
    : [24, 24, 24];
});
const specialGreenOffFrame = frame((x, y) => {
  const onLeft = Math.floor(WIDTH * 0.625);
  const onRight = Math.floor(WIDTH * 0.9);
  const onCenter = Math.round((HEIGHT * (54 + 3 * 16)) / 224);
  const onRadius = Math.max(2, Math.round(HEIGHT * (5 / 224)));
  return x >= onLeft && x < onRight && Math.abs(y - onCenter) <= onRadius
    ? [20, 200, 30]
    : [24, 24, 24];
});
assert.equal(readSpecialToggleEnabled(specialOffFrame, WIDTH, HEIGHT, 3), false);
assert.equal(readSpecialToggleEnabled(specialOnFrame, WIDTH, HEIGHT, 3), true);
assert.equal(readSpecialToggleEnabled(specialGreenOffFrame, WIDTH, HEIGHT, 3), false);
assert.equal(readSpecialToggleEnabled(specialOnFrame, WIDTH, HEIGHT, 2), false);
assert.equal(readSpecialToggleEnabled(specialOnFrame, WIDTH, HEIGHT, 4), false);
assert.equal(readSpecialToggleEnabled(specialOnFrame, WIDTH, HEIGHT, 8), null);

const startupTransitionFlow = menuFlow();
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), startupTransitionFlow)?.keys, []);
assert.equal(startupTransitionFlow.stage, 'choose-save');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(1, 0), startupTransitionFlow)?.keys, ['START']);
assert.equal(startupTransitionFlow.stage, 'choose-language');

const flow = menuFlow();
assert.deepEqual(decideMetroidMenuInput(metroidMenu(0, 0, 1), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(1, 0), flow)?.keys, ['START']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 6), flow)?.keys, ['A']);
assert.equal(flow.stage, 'language-confirmed');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 6), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), flow)?.keys, ['A']);
assert.equal(flow.stage, 'enter-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { specialEnabled: false })?.keys, []);
assert.equal(flow.stage, 'configure-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { specialEnabled: false })?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { specialEnabled: false })?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), flow, { specialEnabled: true })?.keys, ['DOWN']);
assert.equal(flow.specialVisited.size, 1);
const initiallyEnabled = [false, true, false, false, false, true, true, false];
for (let cursor = 1; cursor < 8; cursor++) {
  const wasEnabled = initiallyEnabled[cursor];
  assert.deepEqual(
    decideMetroidMenuInput(metroidMenu(6, cursor), flow, { specialEnabled: wasEnabled })?.keys,
    wasEnabled ? ['DOWN'] : ['A'],
  );
  if (!wasEnabled) {
    assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, cursor), flow, { specialEnabled: true })?.keys, ['DOWN']);
  }
}
assert.equal(flow.specialVisited.size, 8);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 8), flow)?.keys, ['A']);
assert.equal(flow.stage, 'exit-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 8), flow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 5), flow)?.keys, []);
assert.equal(flow.stage, 'choose-start');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 5), flow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, ['START']);
assert.equal(flow.stage, 'choose-difficulty');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), flow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(3, 1), flow)?.keys, ['A']);
assert.equal(flow.stage, 'await-game-transition');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), flow)?.keys, []);
assert.equal(decideMetroidMenuInput(metroidMenu(0, 0, 8), flow), null);

const xfusionOptionFlow = menuFlow();
xfusionOptionFlow.stage = 'choose-special';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(3, 2, 3, 4), xfusionOptionFlow)?.keys, ['A']);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(3, 2, 3, 4)),
  'Menu · menu principal · cursor 2',
);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(4, 3, 3, 8)),
  'Menu · controles · cursor 3',
);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(4, 3, 3, 10)),
  'Menu · opções especiais · cursor 3',
);
const xfusionDifficultyFlow = menuFlow();
xfusionDifficultyFlow.stage = 'choose-difficulty';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(3, 0, 3, 6), xfusionDifficultyFlow)?.keys, ['DOWN']);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(4, 3)),
  'Menu · controles · cursor 3',
);
assert.equal(
  describeMetroidMenuObservation(metroidMenu(2, 0, 3, 2)),
  'Menu · idioma · cursor 0',
);

assert.equal(
  describeMetroidMenuObservation(metroidMenu(6, 3), '256×224, movimento 0%'),
  'Menu · opções especiais · cursor 3 · imagem 256×224, movimento 0%',
);
assert.equal(describeMetroidMenuObservation({ ...metroidMenu(0, 0, 8), roomId: 123 }), null);

const controlsFlow = menuFlow();
controlsFlow.stage = 'await-game-transition';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 0), controlsFlow)?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), controlsFlow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(4, 8), controlsFlow)?.keys, ['A']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), controlsFlow)?.keys, []);
assert.equal(controlsFlow.stage, 'await-game-transition');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(3, 1), controlsFlow)?.keys, []);

const retryFlow = menuFlow();
retryFlow.stage = 'enter-special';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 2), retryFlow)?.keys, ['A']);
retryFlow.stage = 'choose-difficulty';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), retryFlow)?.keys, ['START']);

const unexpectedDifficultyFlow = menuFlow();
unexpectedDifficultyFlow.stage = 'choose-special';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(2, 0), unexpectedDifficultyFlow)?.keys, []);
assert.equal(unexpectedDifficultyFlow.stage, 'choose-special');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(1, 0), unexpectedDifficultyFlow)?.keys, ['START']);
assert.equal(unexpectedDifficultyFlow.stage, 'choose-language');
assert.deepEqual(decideMetroidMenuInput(metroidMenu(5, 6), unexpectedDifficultyFlow)?.keys, ['A']);

const normalizeSpecialFlow = menuFlow();
normalizeSpecialFlow.stage = 'enter-special';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 3), normalizeSpecialFlow)?.keys, []);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 3), normalizeSpecialFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 1), normalizeSpecialFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 0), normalizeSpecialFlow)?.keys, []);
assert.equal(normalizeSpecialFlow.specialStartPending, false);

const incompleteSpecialFlow = menuFlow();
incompleteSpecialFlow.stage = 'configure-special';
incompleteSpecialFlow.specialVisited = new Set([0, 1, 2, 3, 4, 5, 6]);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 8), incompleteSpecialFlow)?.keys, ['UP']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 7), incompleteSpecialFlow, { specialEnabled: true })?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(6, 8), incompleteSpecialFlow)?.keys, ['A']);

const specialVerificationFlow = menuFlow();
specialVerificationFlow.stage = 'configure-special';
specialVerificationFlow.specialStartPending = false;
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(6, 0), specialVerificationFlow, { specialEnabled: false })?.keys,
  ['A'],
);
for (let attempt = 0; attempt < 5; attempt++) {
  decideMetroidMenuInput(metroidMenu(6, 0), specialVerificationFlow, { specialEnabled: false });
}
assert.match(specialVerificationFlow.specialVerificationError ?? '', /não mostrou ON/);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(6, 0), specialVerificationFlow, { specialEnabled: false })?.keys,
  [],
);
assert.deepEqual(
  decideMetroidMenuInput(metroidMenu(6, 9), menuFlow())?.keys,
  [],
);

const settlingFlow = menuFlow();
settlingFlow.stage = 'choose-special';
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 0), settlingFlow, { motion: 23 })?.keys, ['DOWN']);
assert.deepEqual(decideMetroidMenuInput(metroidMenu(16, 1), settlingFlow, { motion: 0 })?.keys, ['DOWN']);

const sentMenuInputs = new Map<string, number>();
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), settlingFlow, ['DOWN'], sentMenuInputs, 1000), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), settlingFlow, ['DOWN'], sentMenuInputs, 1500), false);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 1), settlingFlow, ['DOWN'], sentMenuInputs, 1600), true);
assert.equal(shouldSendMetroidMenuInput(metroidMenu(16, 2), settlingFlow, ['DOWN'], sentMenuInputs, 2800), true);

console.log('IA autônoma: X → Português → Especial → opções ON → Iniciar → Fácil OK');
