import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startGameRecording } from '../src/lib/gameRecording';

class FakeRecorder {
  static instance: FakeRecorder;
  static isTypeSupported(type: string) { return type === 'video/webm;codecs=vp8'; }
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_stream: unknown, options?: { mimeType: string }) {
    this.mimeType = options?.mimeType ?? '';
    FakeRecorder.instance = this;
  }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
  emit(data: string) { this.ondataavailable?.({ data: new Blob([data]) }); }
}

function setup() {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { MediaRecorder: FakeRecorder } });
  let stopped = 0;
  const track = { stop() { stopped++; } };
  const canvas = { captureStream: (fps: number) => {
    assert.equal(fps, 30);
    return { getVideoTracks: () => [track], getTracks: () => [track] };
  } } as unknown as HTMLCanvasElement;
  return { canvas, stopped: () => stopped, restore: () => old ? Object.defineProperty(globalThis, 'window', old) : Reflect.deleteProperty(globalThis, 'window') };
}

test('grava canvas local, junta blocos e libera o stream ao parar', async () => {
  const env = setup();
  try {
    let result: Blob | null = null;
    const messages: string[] = [];
    const session = startGameRecording(env.canvas, (blob) => { result = blob; }, (message) => messages.push(message));
    FakeRecorder.instance.emit('abc'); FakeRecorder.instance.emit('def');
    session.stop();
    assert.equal((result as Blob | null)?.type, 'video/webm;codecs=vp8');
    assert.equal(await (result as unknown as Blob).text(), 'abcdef');
    assert.equal(env.stopped(), 1);
    assert.deepEqual(messages, []);
  } finally { env.restore(); }
});

test('descarte e falha não entregam gravação vazia nem deixam o stream ativo', () => {
  const env = setup();
  try {
    let finished = 0;
    const messages: string[] = [];
    const session = startGameRecording(env.canvas, () => finished++, (message) => messages.push(message));
    FakeRecorder.instance.emit('parte');
    session.discard();
    assert.equal(finished, 0);
    assert.ok(env.stopped() >= 1);
    const empty = startGameRecording(env.canvas, () => finished++, (message) => messages.push(message));
    empty.stop();
    assert.equal(finished, 0);
    assert.match(messages[0], /vazia/);
  } finally { env.restore(); }
});

test('navegador sem gravação e stream sem vídeo são rejeitados', () => {
  const env = setup();
  try {
    assert.throws(() => startGameRecording({} as HTMLCanvasElement, () => {}, () => {}), /não suporta/);
    let stopped = 0;
    const canvas = { captureStream: () => ({ getVideoTracks: () => [], getTracks: () => [{ stop: () => stopped++ }] }) } as unknown as HTMLCanvasElement;
    assert.throws(() => startGameRecording(canvas, () => {}, () => {}), /não disponibilizou/);
    assert.equal(stopped, 1);
  } finally { env.restore(); }
});
