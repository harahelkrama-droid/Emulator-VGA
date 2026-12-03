import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import 'fake-indexeddb/auto';

test('controles aparecem na tela cheia do player e do próprio EmulatorJS', async () => {
  const win = new Window({ url: 'http://localhost/' });
  const keys = ['window', 'document', 'navigator', 'screen', 'HTMLElement', 'HTMLCanvasElement', 'Element', 'IS_REACT_ACT_ENVIRONMENT', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const old = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'requestAnimationFrame' ? win.requestAnimationFrame.bind(win) : key === 'cancelAnimationFrame' ? win.cancelAnimationFrame.bind(win) : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createElement, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { EmulatorPlayer } = await import('../src/components/EmulatorPlayer');
  const container = win.document.createElement('div');
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  let fullscreen: Element | null = null;
  Object.defineProperty(win.document, 'fullscreenElement', { configurable: true, get: () => fullscreen });
  try {
    await act(async () => {
      root.render(createElement(EmulatorPlayer, {
        game: { title: 'Teste', file: 'teste.sfc', isLocalBlob: true },
        onClose: () => {}, onNotify: () => {},
      }));
    });
    const mount = win.document.querySelector('#emulator-mount')!;
    const wrapper = mount.parentElement!.parentElement!;
    const change = async (el: Element | null) => {
      await act(async () => { fullscreen = el; win.document.dispatchEvent(new win.Event('fullscreenchange')); });
    };
    const controls = () => win.document.querySelector('.touch-pad-fullscreen');
    await change(wrapper as unknown as Element);
    assert.ok(controls());
    assert.equal(controls()!.querySelectorAll('button').length, 12);
    assert.ok(wrapper.contains(controls()!));
    const toggle = () => Array.from(win.document.querySelectorAll('button')).find((button) => button.textContent?.includes('controles'))!;
    await act(async () => toggle().click());
    assert.equal(controls(), null);
    await act(async () => toggle().click());
    assert.ok(controls());
    await change(null);
    assert.equal(controls(), null);

    // O EmulatorJS solicita fullscreen de seu próprio elemento, não do wrapper.
    const native = win.document.createElement('div');
    native.className = 'ejs_parent';
    mount.append(native);
    await change(native as unknown as Element);
    assert.ok(native.querySelector('.fullscreen-portal .touch-pad-fullscreen'));
    assert.equal(native.querySelectorAll('.touch-pad-fullscreen button').length, 12);
    assert.ok(native.querySelector('.fullscreen-toolbar'));
    await act(async () => toggle().click());
    assert.equal(native.querySelector('.touch-pad-fullscreen'), null);
    await act(async () => toggle().click());
    assert.ok(native.querySelector('.touch-pad-fullscreen'));
    await change(null);
    assert.equal(native.querySelector('.fullscreen-portal'), null);

    // O modo IA também entra com controles visíveis; o painel começa recolhido.
    Object.defineProperty(wrapper, 'requestFullscreen', { configurable: true, value: async () => {
      fullscreen = wrapper as unknown as Element;
      win.document.dispatchEvent(new win.Event('fullscreenchange'));
    } });
    await act(async () => { (win as unknown as { EJS_onGameStart: () => void }).EJS_onGameStart(); });
    const aiButton = Array.from(win.document.querySelectorAll('button')).find((button) => button.textContent?.includes('Jogar com IA'))!;
    assert.equal(aiButton.disabled, false);
    await act(async () => { aiButton.click(); await new Promise((resolve) => setTimeout(resolve, 50)); });
    assert.ok(controls());
    assert.ok(Array.from(win.document.querySelectorAll('button')).some((button) => button.textContent === 'Mostrar IA'));

    // Erros de gravação devem ficar visíveis também dentro da tela cheia.
    const canvas = win.document.createElement('canvas');
    mount.append(canvas);
    const fsRecord = () => Array.from(win.document.querySelectorAll('.fullscreen-toolbar button')).find((button) => button.textContent?.includes('grava') || button.textContent?.includes('Gravar')) as unknown as HTMLButtonElement;
    await act(async () => fsRecord().click());
    assert.match(win.document.querySelector('.fullscreen-toolbar [role="status"]')?.textContent ?? '', /não suporta/);

    // A gravação está acessível em tela cheia e o download permanece disponível na página normal.
    let stopped = 0;
    const fakeTrack = { stop: () => { stopped++; } };
    class Recorder {
      static isTypeSupported(type: string) { return type === 'video/webm'; }
      state = 'inactive'; mimeType = 'video/webm';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['vídeo']) });
        this.onstop?.();
      }
    }
    Object.defineProperty(win, 'MediaRecorder', { configurable: true, value: Recorder });
    Object.defineProperty(canvas, 'captureStream', { value: () => ({ getVideoTracks: () => [fakeTrack], getTracks: () => [fakeTrack] }) });
    await act(async () => fsRecord().click());
    assert.equal(fsRecord().textContent, 'Parar gravação');
    await act(async () => fsRecord().click());
    assert.equal(fsRecord().textContent, 'Gravar vídeo');
    assert.equal(stopped, 1);
    assert.ok(win.document.querySelector('.fullscreen-toolbar a[download$=".webm"]'));
    // Print do jogo: mesmo botão na tela cheia e download na página normal.
    Object.defineProperty(canvas, 'toBlob', { configurable: true, value: (done: (blob: Blob) => void) => done(new Blob(['png'], { type: 'image/png' })) });
    const printButton = () => Array.from(win.document.querySelectorAll('.fullscreen-toolbar button')).find((button) => button.textContent === 'Print') as unknown as HTMLButtonElement;
    await act(async () => { printButton().click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.ok(win.document.querySelector('.fullscreen-toolbar a[download$=".png"]'));
    assert.match(win.document.querySelector('.fullscreen-toolbar [role="status"]')?.textContent ?? '', /Print pronto/);
    await change(null);
    assert.ok(win.document.querySelector('a[download$=".png"]'));
    assert.ok(win.document.querySelector('a[download$=".webm"]'));
  } finally {
    await act(async () => root.unmount());
    for (const key of keys) {
      const descriptor = old.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.happyDOM.abort();
  }
});
