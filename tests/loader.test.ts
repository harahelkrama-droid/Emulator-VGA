import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const loader = await readFile(new URL('../public/data/loader.js', import.meta.url), 'utf8');

function setup() {
  const loaded: string[] = [];
  const instances: Array<{ system: string; gameUrl: string }> = [];
  const context: Record<string, any> = {
    console, URL, Intl, Promise,
    navigator: { language: 'en-US' },
    fetch: async () => ({ text: async () => '{}' }),
    EJS_player: '#emulator', EJS_pathtodata: 'data/', EJS_core: 'snes', EJS_gameUrl: 'one.sfc',
    EJS_language: 'pt-BR', __retroplayLoadGeneration: 1,
    EmulatorJS: class {
      constructor(_player: string, config: { system: string; gameUrl: string }) { instances.push(config); }
      on() {}
    },
  };
  context.window = context;
  context.document = {
    currentScript: { src: 'https://example.test/data/loader.js' },
    createElement: () => ({}),
    head: { appendChild: (element: { src?: string; href?: string; onload: () => void }) => {
      loaded.push(element.src ?? element.href ?? '');
      queueMicrotask(() => element.onload());
    } },
  };
  return { context: vm.createContext(context), loaded, instances };
}

test('reutiliza runtime mas inicializa novo emulador ao trocar de jogo', async () => {
  const { context, loaded, instances } = setup();
  await vm.runInContext(loader, context);
  context.__retroplayLoadGeneration++;
  context.EJS_core = 'gba';
  context.EJS_gameUrl = 'two.gba';
  await vm.runInContext(loader, context);
  assert.deepEqual(instances.map(({ system, gameUrl }) => [system, gameUrl]), [['snes', 'one.sfc'], ['gba', 'two.gba']]);
  assert.equal(loaded.filter((path) => path.endsWith('emulator.min.js')).length, 1);
});

test('uma inicialização cancelada não cria emulador antigo', async () => {
  const { context, instances } = setup();
  const first = vm.runInContext(loader, context);
  context.__retroplayLoadGeneration++;
  context.EJS_core = 'gba';
  context.EJS_gameUrl = 'two.gba';
  const second = vm.runInContext(loader, context);
  await Promise.all([first, second]);
  assert.deepEqual(instances.map(({ system, gameUrl }) => [system, gameUrl]), [['gba', 'two.gba']]);
});
