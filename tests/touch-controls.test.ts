import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { TouchControls } from '../src/components/TouchControls';
import { createTouchPress } from '../src/lib/touchPress';
import { releaseAllGameInputs, releaseAiGameInputs, sendGameInput, syncGameInputs } from '../src/lib/emulatorBridge';

test('controle manual expõe todos os botões também em tela cheia', () => {
  for (const fullscreen of [false, true]) {
    const html = renderToStaticMarkup(createElement(TouchControls, { fullscreen }));
    assert.match(html, fullscreen ? /touch-pad-fullscreen/ : /touch-pad-inline/);
    for (const key of ['UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT']) {
      assert.match(html, new RegExp(`aria-label="${key}"`));
    }
    assert.equal((html.match(/<button/g) ?? []).length, 12);
  }
});

test('dedos simultâneos não soltam tecla até o último ponteiro sair', () => {
  const events: boolean[] = [];
  const input = createTouchPress((down) => events.push(down));
  input.press(1); input.press(1); input.press(2);
  input.release(1); input.release(99);
  assert.deepEqual(events, [true]);
  input.release(2); input.release(2);
  assert.deepEqual(events, [true, false]);
  input.press(3); input.releaseAll(); input.releaseAll();
  assert.deepEqual(events, [true, false, true, false]);
});

test('controle de toque mantém botões manuais e IA independentes', () => {
  const previous = globalThis.window;
  const events: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: {
    simulateInput: (_p: number, index: number, value: number) => events.push({ index, value }),
  }, started: true } } });
  try {
    const direction = createTouchPress((pressed) => sendGameInput('RIGHT', pressed));
    const action = createTouchPress((pressed) => sendGameInput('A', pressed));
    direction.press(11); action.press(12);
    syncGameInputs(['RIGHT']);
    direction.releaseAll();
    assert.deepEqual(events, [{ index: 7, value: 1 }, { index: 8, value: 1 }]);
    releaseAiGameInputs();
    action.releaseAll();
    assert.deepEqual(events.slice(-2), [{ index: 7, value: 0 }, { index: 8, value: 0 }]);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previous });
  }
});
