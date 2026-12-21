/**
 * Botões do console e as teclas que o emulador escuta.
 *
 * Espelha `KEYBOARD_MAP` em `src/lib/emulatorBridge.ts`. O teste em `test/policy.test.mjs`
 * lê aquele arquivo e falha se as duas tabelas divergirem.
 */
export const KEY_FOR_BUTTON = Object.freeze({
  UP: 'ArrowUp',
  DOWN: 'ArrowDown',
  LEFT: 'ArrowLeft',
  RIGHT: 'ArrowRight',
  A: 'z',
  B: 'x',
  X: 'a',
  Y: 's',
  L: 'q',
  R: 'e',
  START: 'Enter',
  SELECT: 'v',
});

export const BUTTONS = Object.freeze(Object.keys(KEY_FOR_BUTTON));
