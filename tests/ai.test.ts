import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { analyzeScene } from '../src/lib/sceneAnalyzer';
import { AI_ACTIONS, NeuralAgent, loadBrain, saveBrain } from '../src/lib/neuralAgent';
import { analyzeImagePositions } from '../src/lib/spatialAnalyzer';
import { NavigationMemory } from '../src/lib/navigationMemory';
import { WalkRecovery } from '../src/lib/walkRecovery';
import { WalkIntent } from '../src/lib/walkIntent';
import { MovementReward } from '../src/lib/movementReward';
import { RoomRoute, configuredJumpKey, ROUTE_ROOM } from '../src/lib/roomRoute';
import { EscapeJump } from '../src/lib/escapeJump';
import { EscapeBlockShot } from '../src/lib/escapeBlockShot';
import { DoorProgress } from '../src/lib/doorProgress';
import { normalizeMenuWord, parseOcrWords } from '../src/lib/menuOcr';
import { classifyScreen, decideMenuStep, emptyProgress, inferMenuPhase, menuMovementState, type ScreenObservation } from '../src/lib/menuNavigator';
import { resetWramCache, type Enemy, type WramSnapshot } from '../src/lib/wramReader';
import { chooseWalkDirection, walkingInputs, walkingActionId, shouldLockToWalking } from '../src/lib/walkingPolicy';
import { AiController } from '../src/lib/aiController';
import { releaseAllGameInputs, releaseAiGameInputs, clearEmulatorInputs, sendGameInput, syncGameInputs, syncEscapeRoomInputs, syncTimedEscapeJumpInputs, syncEscapeBlockShot } from '../src/lib/emulatorBridge';
import type { VisionData } from '../src/lib/visionSensor';

function word(ram: Uint8Array, offset: number, value: number) { ram[offset] = value & 255; ram[offset + 1] = value >>> 8; }
function snapshot(): WramSnapshot {
  const ram = new Uint8Array(0x20000);
  word(ram, 0x07a5, 12); word(ram, 0x07a7, 8);
  return { gameState: 8, roomId: 1, areaIndex: 0, samusX: 4 * 16, samusY: 3 * 16, cameraX: 0, cameraY: 0,
    pose: 0, facing: 8, health: 99, maxHealth: 99, missiles: 0, maxMissiles: 0, supers: 0, maxSupers: 0,
    powerBombs: 0, maxPowerBombs: 0, selectedHudItem: 0, itemsMask: 0, beamsMask: 0, timerStatus: 0,
    timerBcd: 0, enemies: [], bossTarget: null, ram };
}
function addCap(snap: WramSnapshot, id: number, x: number, y: number, instruction = 0) {
  word(snap.ram, 0x1c37, id); word(snap.ram, 0x1c87, (y * 12 + x) * 2); word(snap.ram, 0x1d27, instruction);
}
function enemy(x: number, y: number): Enemy {
  return { slot: 0, id: 1, x, y, xRadius: 8, yRadius: 8, props: 0, hp: 30, dx: x - 64, dy: y - 48, dist: Math.abs(x - 64) + Math.abs(y - 48) };
}
function menu(overrides: Partial<ScreenObservation> = {}): ScreenObservation {
  return { kind: 'menu-list', gameState: 3, selected: 0, itemCount: 10, textRows: 10, barTop: 5, layout: 'list-tall', signature: 1, words: [], cursorY: null, ...overrides };
}

test('radar resolve extensões de parede e trata ciclos como bloqueio', () => {
  const snap = snapshot();
  const root = 3 * 12 + 5, extension = 3 * 12 + 6, cycle = 4 * 12 + 6;
  word(snap.ram, 0x10002 + root * 2, 0x8000);
  word(snap.ram, 0x10002 + extension * 2, 0x5000);
  snap.ram[0x16402 + extension] = 0xff;
  word(snap.ram, 0x10002 + cycle * 2, 0x5000);
  snap.ram[0x16402 + cycle] = 0;
  const radar = analyzeScene(snap).radarCells;
  assert.equal(radar[5 * 15 + 8], '#');
  assert.equal(radar[5 * 15 + 9], '#');
  assert.equal(radar[6 * 15 + 9], '#');
});

test('porta cinza é bloqueada; quando seu PLM avança para lista azul, vira alvo', () => {
  const snap = snapshot(); addCap(snap, 0xc842, 6, 3);
  let scene = analyzeScene(snap);
  assert.equal(scene.hasPath, false); assert.ok(scene.blockedDoors > 0);
  assert.ok(scene.radarCells.includes('G'));
  word(snap.ram, 0x1d27, 0xc4b1);
  scene = analyzeScene(snap);
  assert.equal(scene.nearestDoor?.state, 'blue'); assert.equal(scene.hasPath, true);
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT'), 'RIGHT');
});

test('portas coloridas permanecem reconhecidas, sem comando de tiro', () => {
  for (const [id, state] of [[0xc8a2, 'blue'], [0xc88a, 'red'], [0xc872, 'green'], [0xc85a, 'yellow']] as const) {
    const snap = snapshot();
    addCap(snap, id, 6, 3);
    const scene = analyzeScene(snap);
    assert.equal(scene.nearestDoor?.state, state);
    assert.equal(scene.hasPath, true);
    assert.deepEqual(walkingInputs([chooseWalkDirection(scene, null, 'RIGHT')!]), ['RIGHT']);
  }
});

test('política de caminhada bloqueia todos os outros botões, mesmo ações antigas', () => {
  for (const action of AI_ACTIONS) {
    const actual = walkingInputs(action.press());
    assert.ok(actual.every((key) => key === 'LEFT' || key === 'RIGHT'));
    assert.ok(actual.length <= 1);
  }
  assert.deepEqual(walkingInputs(['A', 'B', 'X', 'Y', 'UP', 'DOWN', 'L', 'R', 'START', 'SELECT']), []);
  assert.deepEqual(walkingInputs(['LEFT', 'RIGHT', 'X']), []);
  assert.equal(walkingActionId('RIGHT'), 4);
  assert.equal(walkingActionId('LEFT'), 5);
  const snap = snapshot(); addCap(snap, 0xc842, 6, 3);
  const blocked = analyzeScene(snap);
  assert.equal(chooseWalkDirection(blocked, null, 'RIGHT'), 'LEFT');
  const foe = enemy(100, 48); snap.enemies = [foe]; snap.bossTarget = foe;
  assert.equal(chooseWalkDirection(blocked, null, 'RIGHT'), 'LEFT');
});

test('controlador envia apenas direções durante a jogatina com e sem WRAM', async () => {
  const sent: Array<{ index: number; value: number }> = [];
  const gm = { simulateInput: (_player: number, index: number, value: number) => sent.push({ index, value }) };
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: gm, started: true } } });
  try {
    const snap = snapshot(); addCap(snap, 0xc8a2, 6, 3);
    const foe = enemy(100, 48); snap.enemies = [foe]; snap.bossTarget = foe;
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1, obstacleAhead: true,
      headroom: 10, centerThreat: 99, leftThreat: 0, rightThreat: 99, motionEnergy: 0,
      wallAheadScore: 1, pathClear: 0, ledgeRight: 0, ledgeLeft: 0 } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { runGameplay: (s: WramSnapshot | null, v: VisionData, scene: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void>; capturingBaseline: boolean };
    internal.capturingBaseline = true;
    for (const mode of ['train', 'play'] as const) {
      controller.setMode(mode);
      await internal.runGameplay(snap, vision, analyzeScene(snap), gm, 0);
      await internal.runGameplay(null, vision, analyzeScene(null), gm, 0);
    }
    releaseAllGameInputs();
    assert.ok(sent.some((event) => event.value === 1));
    assert.ok(sent.every((event) => event.index === 6 || event.index === 7));
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('OCR reconhece palavras inteiras sem diferenciar caixa ou acentos e rejeita ambiguidades', () => {
  assert.equal(normalizeMenuWord('pOrTuGuÊs'), 'PORTUGUES');
  assert.equal(normalizeMenuWord('Fácil'), 'FACIL');
  const row = (word: string, top: number, confidence = 90) => `5\t1\t1\t1\t1\t1\t10\t${top}\t80\t20\t${confidence}\t${word}`;
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  assert.deepEqual(parseOcrWords([header, row('português', 100), row('fAcIl', 200)].join('\n'), 400).map((w) => w.word), ['PORTUGUES', 'FACIL']);
  assert.deepEqual(parseOcrWords([header, row('português', 100), row('PORTUGUES', 150), row('facilmente', 200), row('fácil', 250, 20)].join('\n'), 400), []);
});

test('idioma exige sétima opção e palavra reconhecida; dificuldade permanece por OCR', () => {
  const lang = { ...emptyProgress(), phase: 'language' as const };
  const pt = { word: 'PORTUGUES' as const, centerY: 0.5, height: 0.04, confidence: 90 };
  const easyWord = { ...pt, word: 'FACIL' as const, centerY: 0.7 };
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5, selected: 1 }), lang).key, 'DOWN'); // Não confirma a segunda.
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5, selected: 6 }), lang).key, 'A');
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.8, selected: 6 }), lang).key, null); // OCR discorda da sétima.
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5, selected: 6, itemCount: 3 }), lang).key, null);
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5, selected: -1 }), lang).key, null);
  assert.equal(decideMenuStep(menu({ words: [pt], selected: 6 }), lang).key, null);
  assert.equal(decideMenuStep(menu({ cursorY: 0.5, selected: 6 }), lang).key, null);
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5, selected: 6 }), { ...lang, confirmed: true }).key, null);
  const easy = { ...emptyProgress(), phase: 'option' as const };
  assert.equal(decideMenuStep(menu({ words: [easyWord], cursorY: 0.7, selected: 8 }), easy).key, 'A');
  assert.equal(decideMenuStep(menu({ words: [easyWord], cursorY: 0.2 }), easy).key, 'DOWN');
  assert.equal(decideMenuStep(menu({ words: [pt], cursorY: 0.5 }), easy).key, null);
  assert.equal(decideMenuStep(menu(), emptyProgress()).key, null);
  assert.equal(inferMenuPhase(menu({ layout: 'list-short', itemCount: 3 }), 'slot'), 'slot');
  assert.equal(menuMovementState(0, 0, 200), 'waiting');
  assert.equal(menuMovementState(0, -1, 1600), 'stalled');
  assert.equal(menuMovementState(0, 1, 1600), 'changed');
});

test('aprendizado da IA persiste no IndexedDB', async () => {
  const agent = new NeuralAgent(); agent.trainSteps = 42;
  await saveBrain(agent);
  const restored = new NeuralAgent();
  assert.equal(await loadBrain(restored), true);
  assert.equal(restored.trainSteps, 42);
});

test('auto-menu move pelo cursor e bloqueia botões após confirmar FÁCIL', async () => {
  const sent: Array<{ index: number; value: number }> = [];
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const previousCanvas = globalThis.HTMLCanvasElement, previousPerformance = globalThis.performance;
  let now = 1000;
  class CanvasStub {}
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { configurable: true, value: CanvasStub });
  const canvas = new CanvasStub();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }), getElementById: () => ({ querySelector: () => canvas }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  try {
    const snap = snapshot(); snap.gameState = 3;
    const vision = { menuSelectedIndex: 1, menuItemCount: 10, textRowCount: 10, menuBarTop: 10,
      menuCursorTop: 10, menuHighlights: [10], menuLayout: 'list-tall', menuLikely: 1, visualHash: 0 } as VisionData;
    let reading: null | { context: 'PORTUGUES' | 'FACIL'; cursorY: number; words: Array<{ word: 'PORTUGUES' | 'FACIL'; centerY: number; height: number; confidence: number }> } = null;
    const controller = new AiController() as unknown as { menuOcr: unknown; menuInput: { lock: () => void }; gameplayStarted: boolean; runMenu: (s: WramSnapshot, v: VisionData, scene: ReturnType<typeof analyzeScene>) => void };
    controller.menuOcr = { getReading: () => reading, request: () => {}, invalidate: () => {}, hasError: false };
    const tick = () => { now += 500; controller.runMenu(snap, vision, analyzeScene(snap)); };
    tick(); assert.equal(sent.some((e) => e.value === 1), false);
    reading = { context: 'PORTUGUES', cursorY: 0.84, words: [{ word: 'PORTUGUES', centerY: 0.70, height: 0.05, confidence: 90 }] };
    tick(); assert.equal(sent.filter((e) => e.index === 4 && e.value === 1).length, 1);
    await new Promise((r) => setTimeout(r, 100)); tick();
    assert.equal(sent.filter((e) => e.index === 4 && e.value === 1).length, 1); // cursor sem mudança
    reading.cursorY = 0.77; tick();
    assert.equal(sent.filter((e) => e.index === 4 && e.value === 1).length, 2);
    await new Promise((r) => setTimeout(r, 100)); reading.cursorY = 0.70; tick();
    assert.equal(sent.filter((e) => e.index === 8 && e.value === 1).length, 1);
    await new Promise((r) => setTimeout(r, 100)); tick();
    assert.equal(sent.filter((e) => e.index === 8 && e.value === 1).length, 1);
    reading = { context: 'FACIL', cursorY: 0.32, words: [{ word: 'FACIL', centerY: 0.32, height: 0.04, confidence: 90 }] };
    tick(); assert.equal(controller.gameplayStarted, true);
    assert.equal(sent.filter((e) => e.index === 8 && e.value === 1).length, 2);
    await new Promise((r) => setTimeout(r, 100)); tick();
    assert.equal(sent.filter((e) => e.index === 8 && e.value === 1).length, 2);
    controller.menuInput.lock();
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
    Object.defineProperty(globalThis, 'HTMLCanvasElement', { configurable: true, value: previousCanvas });
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
  }
});

test('falha de memória e sinais de jogo travam os comandos no modo de caminhada', () => {
  assert.equal(shouldLockToWalking(null, false), true);
  const snap = snapshot();
  assert.equal(shouldLockToWalking(snap, true), true); // Estado de menu, mas sala e energia ativas.
  snap.roomId = 0; snap.health = 0; snap.maxHealth = 0;
  assert.equal(shouldLockToWalking(snap, true), false);
  assert.equal(shouldLockToWalking(snap, false), true);
});

test('tick completo não envia A em estado ambíguo, falha de WRAM ou após pausar', async () => {
  const sent: Array<{ index: number; value: number }> = [];
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const header = new TextEncoder().encode('RAM:131072:');
  const state = new Uint8Array(header.length + 0x20000);
  state.set(header);
  const ram = state.subarray(header.length);
  const setState = (gs: number, room: number, health: number) => {
    word(ram, 0x0998, gs); word(ram, 0x079b, room);
    word(ram, 0x09c2, health); word(ram, 0x09c4, health);
  };
  let data: Uint8Array | Promise<Uint8Array> = state;
  const gm = { getState: () => data, simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }), getElementById: () => null } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: gm, started: true } } });
  type Internal = { running: boolean; loopGeneration: number; gameplayStarted: boolean; tick: (g: number) => Promise<void>; syncAiInputs: (keys: Array<'A' | 'B' | 'START' | 'LEFT' | 'RIGHT'>) => void; vision: { capture: () => VisionData } };
  const vision = { isBlackScreen: false, openLeft: 0, openRight: 1, motionEnergy: 0, frameDelta: 0,
    menuRows: [], menuHighlights: [], menuSelectedIndex: -1, menuItemCount: 0, textRowCount: 0,
    menuBarTop: -1, menuCursorTop: -1, menuLayout: 'none', menuLikely: 0,
    groundRow: 0, playerRow: 0 } as unknown as VisionData;
  try {
    resetWramCache();
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as Internal;
    internal.vision.capture = () => vision; internal.running = true; internal.loopGeneration = 1;
    setState(0x1a, 0x9000, 99); // Jogo pode ser interpretado como cutscene.
    await internal.tick(1);
    assert.equal(internal.gameplayStarted, true);
    assert.equal(sent.some((event) => event.value === 1 && event.index !== 6 && event.index !== 7), false);
    setState(8, 0x9000, 99);
    await internal.tick(1);
    internal.syncAiInputs(['A', 'B', 'START', 'RIGHT']);
    assert.equal(sent.some((event) => event.value === 1 && event.index !== 6 && event.index !== 7), false);
    assert.ok(sent.some((event) => event.value === 1 && event.index === 7));
    // O bloqueio afeta somente a IA; a pessoa ainda controla o próprio jogo.
    sendGameInput('A', true); sendGameInput('A', false);
    assert.ok(sent.some((event) => event.value === 1 && event.index === 8));
    releaseAllGameInputs(); sent.length = 0;
    setState(3, 0, 0);
    await internal.tick(1); // Não volta a pressionar A depois de entrar no jogo.
    assert.equal(sent.some((event) => event.value === 1 && event.index === 8), false);

    resetWramCache();
    const noWram = new AiController(); noWram.setMode('play');
    const fallback = noWram as unknown as Internal;
    fallback.vision.capture = () => vision; fallback.running = true; fallback.loopGeneration = 2;
    data = new Uint8Array(0);
    await fallback.tick(2);
    assert.equal(fallback.gameplayStarted, true);
    releaseAllGameInputs(); sent.length = 0;
    data = state; await fallback.tick(2);
    assert.equal(sent.some((event) => event.value === 1 && event.index !== 6 && event.index !== 7), false);

    resetWramCache();
    const pending = new AiController() as unknown as Internal;
    pending.vision.capture = () => vision; pending.running = true; pending.loopGeneration = 3;
    let resolve!: (value: Uint8Array) => void;
    data = new Promise<Uint8Array>((r) => { resolve = r; });
    releaseAllGameInputs(); sent.length = 0;
    const oldTick = pending.tick(3);
    pending.loopGeneration = 4; // stop/start enquanto a leitura está pendente
    resolve(state); await oldTick;
    assert.deepEqual(sent, []);
  } finally {
    releaseAllGameInputs(); resetWramCache();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('transições desconhecidas nunca recebem A ou START automaticamente', () => {
  const sent: Array<{ index: number; value: number }> = [];
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot(); snap.gameState = 0x1a;
    const controller = new AiController() as unknown as { runMenu: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>) => void };
    controller.runMenu(snap, { menuLikely: 0, visualHash: 0, textRowCount: 0, menuBarTop: -1 } as VisionData, analyzeScene(snap));
    assert.equal(sent.some((event) => event.value === 1), false);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});


test('barreira na ponte bloqueia botões da IA sem bloquear toque manual', () => {
  const sent: Array<{ index: number; value: number }> = [];
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    syncGameInputs(['A', 'B', 'X', 'UP', 'DOWN', 'START', 'LEFT']);
    assert.deepEqual(sent, [{ index: 6, value: 1 }]);
    sendGameInput('A', true);
    syncGameInputs(['RIGHT', 'A']);
    assert.ok(sent.some((event) => event.index === 8 && event.value === 1)); // entrada humana
    assert.equal(sent.filter((event) => event.index === 8 && event.value === 0).length, 0);
    releaseAiGameInputs();
    assert.equal(sent.filter((event) => event.index === 8 && event.value === 0).length, 0);
    sendGameInput('A', false);
    assert.equal(sent.filter((event) => event.index === 8 && event.value === 0).length, 1);
    sent.length = 0;
    clearEmulatorInputs();
    assert.deepEqual(sent.map((event) => event.index), Array.from({ length: 24 }, (_, i) => i));
    assert.ok(sent.every((event) => event.value === 0));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
  }
});

test('analisador de imagem extrai posições e fornece preferência espacial ao controle', () => {
  const pixels = new Uint8Array(64 * 48);
  for (let y = 21; y <= 25; y++) pixels[y * 64 + 39] = 1;
  const image = { width: 64, height: 48, isBlackScreen: false, playerX: 32, playerY: 24,
    solidPixels: pixels, playerPositionReliable: true } as VisionData;
  const positions = analyzeImagePositions(image);
  assert.equal(positions?.rightObstacle?.x, 39);
  assert.equal(positions?.leftObstacle, null);
  assert.equal(positions?.preferredDirection, 'LEFT');
  assert.equal(chooseWalkDirection(null, image, 'RIGHT', null, positions?.preferredDirection), 'LEFT');
  image.playerPositionReliable = false;
  image.playerPositionSource = 'center';
  assert.equal(analyzeImagePositions(image)?.preferredDirection, null);
  image.playerPositionSource = 'motion';
  assert.equal(analyzeImagePositions(image)?.preferredDirection, 'LEFT');
  image.isBlackScreen = true;
  assert.equal(analyzeImagePositions(image), null);
});

test('recompensas aprendidas mudam direção por região e persistem no cérebro', async () => {
  const snap = snapshot(); const memory = new NavigationMemory();
  assert.equal(memory.preferred(snap), null);
  memory.learn(snap, 'RIGHT', -2);
  assert.equal(memory.preferred(snap), 'LEFT'); // Explora a outra direção.
  memory.learn(snap, 'LEFT', 3);
  assert.equal(memory.preferred(snap), 'LEFT');
  const differentRoom = { ...snap, roomId: 2 };
  assert.equal(memory.preferred(differentRoom), null);
  const scene = { ...analyzeScene(snap), hasPath: true, pathDirX: 1 };
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', memory.preferred(snap)), 'LEFT');
  assert.equal(chooseWalkDirection({ ...scene, pathDirX: 0 }, null, 'RIGHT', 'LEFT'), 'LEFT');
  const agent = new NeuralAgent(); agent.navigation.learn(snap, 'RIGHT', -2);
  await saveBrain(agent); const loaded = new NeuralAgent();
  assert.equal(await loadBrain(loaded), true);
  assert.equal(loaded.navigation.preferred(snap), 'LEFT');
});

test('tentativa sem progresso orienta escolha após recuperação', async () => {
  const sent: Array<{ index: number; value: number }> = [];
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot();
    const scene = { ...analyzeScene(snap), hasPath: true, pathDirX: 1 };
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController() as unknown as { capturingBaseline: boolean; stuckTicks: number; runGameplay: (s: WramSnapshot, v: VisionData, scene: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    controller.capturingBaseline = true;
    await controller.runGameplay(snap, vision, scene, {}, 0);
    controller.stuckTicks = 8;
    await controller.runGameplay(snap, vision, scene, {}, 0);
    for (let i = 0; i < 20; i++) await controller.runGameplay(snap, vision, scene, {}, 0);
    const presses = sent.filter((event) => event.value === 1).map((event) => event.index);
    assert.deepEqual(presses.slice(0, 2), [7, 6]);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('IA não envia teclado sintético e tenta novamente quando o núcleo fica pronto', () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  const emu: { gameManager?: { simulateInput: (p: number, i: number, v: number) => void } } = {};
  let dispatched = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: emu } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { dispatchEvent: () => { dispatched++; } } });
  try {
    syncGameInputs(['RIGHT', 'A']);
    assert.equal(dispatched, 0);
    emu.gameManager = { simulateInput: (_p, index, value) => sent.push({ index, value }) };
    syncGameInputs(['RIGHT', 'A']);
    assert.deepEqual(sent, [{ index: 7, value: 1 }]);
    releaseAiGameInputs();
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('nenhum comando das 17 ações históricas pode executar pulo ou tiro', () => {
  assert.equal(AI_ACTIONS.length, 17); // compatibilidade dos pesos
  for (const action of AI_ACTIONS) {
    assert.deepEqual(action.press(), action.id === 4 ? ['RIGHT'] : action.id === 5 ? ['LEFT'] : []);
  }
});


test('porta cinza próxima bloqueia apenas seu lado; alternativa colorida pode ser buscada', () => {
  const snap = snapshot(); addCap(snap, 0xc842, 6, 3);
  // Segunda tampa azul no lado oposto.
  word(snap.ram, 0x1c39, 0xc8a2);
  word(snap.ram, 0x1c89, (3 * 12 + 1) * 2);
  const scene = analyzeScene(snap);
  assert.equal(scene.grayDoorRight, true);
  assert.equal(scene.grayDoorLeft, false);
  assert.equal(scene.walkRightBlocked, true);
  assert.equal(scene.nearestDoor?.state, 'blue');
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', 'RIGHT'), 'LEFT');
  // Se não há lado disponível, não tenta passar por outra tampa cinza.
  const both = { ...scene, walkLeftBlocked: true };
  assert.equal(chooseWalkDirection(both, null, 'RIGHT'), null);
  // Porta cinza distante não bloqueia toda a sala.
  const remote = snapshot(); addCap(remote, 0xc842, 8, 3);
  const remoteScene = analyzeScene(remote);
  assert.equal(remoteScene.blockedDoors > 0, true);
  assert.equal(remoteScene.grayDoorRight, false);
  assert.equal(chooseWalkDirection(remoteScene, null, 'RIGHT'), 'RIGHT');
  // Tampa desbloqueada não deve ser tratada como cinza.
  const unlocked = snapshot(); addCap(unlocked, 0xc842, 6, 3, 0xc4b1);
  assert.equal(analyzeScene(unlocked).grayDoorRight, false);
});

test('recuperação evita direção travada em treino e jogo, sem repetir indefinidamente', () => {
  const snap = snapshot(), recovery = new WalkRecovery();
  recovery.observe(snap, 1000); recovery.setDirection('RIGHT');
  let avoided: Array<'LEFT' | 'RIGHT'> = [];
  for (let i = 0; i < 20; i++) avoided = recovery.observe(snap, 1000 + i * 34);
  assert.deepEqual(avoided, ['RIGHT']);
  const scene = analyzeScene(snap);
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', 'RIGHT', null, avoided), 'LEFT');
  recovery.setDirection('LEFT');
  for (let i = 0; i < 20; i++) avoided = recovery.observe(snap, 2000 + i * 34);
  assert.deepEqual(avoided, ['LEFT', 'RIGHT']);
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', null, null, avoided), null);
  assert.deepEqual(recovery.observe(snap, 8000), []);
  recovery.setDirection('RIGHT');
  for (let i = 0; i < 5; i++) recovery.observe(snap, 8100 + i * 34);
  snap.samusX += 40;
  assert.deepEqual(recovery.observe(snap, 9000), []); // nova região limpa tentativas antigas
});

test('sem ação possível, inatividade mantém recompensa estável', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot(); snap.roomId = 0;
    const scene = { ...analyzeScene(snap), walkLeftBlocked: true, walkRightBlocked: true };
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { capturingBaseline: boolean; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    internal.capturingBaseline = true;
    for (let i = 0; i < 30; i++) await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.equal(controller.getEpisodeStats().reward, 0);
    assert.equal(sent.some((event) => event.value === 1), false);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});


test('estado 8 da partida é exibido como jogo, não cutscene', () => {
  assert.equal(classifyScreen(null, 0x08), 'game');
  assert.equal(classifyScreen(null, 0x03), 'menu-list');
  assert.equal(classifyScreen(null, 0x1a), 'cutscene');
});

test('em modo jogo o controlador troca de lado quando fica travado, sem pular', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot();
    const scene = analyzeScene(snap);
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    for (let i = 0; i < 22; i++) await internal.runGameplay(snap, vision, scene, {}, 0);
    const presses = sent.filter((event) => event.value === 1).map((event) => event.index);
    assert.deepEqual(presses, [7, 6]);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('sem movimento não se ganha nem perde recompensa, mesmo após recuperação', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const previousPerformance = globalThis.performance;
  let now = 0;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    let snap = snapshot();
    const scene = { ...analyzeScene(snap), hasPath: true, pathDirX: 1, pathLength: 10 };
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { capturingBaseline: boolean; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    internal.capturingBaseline = true;
    for (let i = 0; i < 200; i++) { now += 180; await internal.runGameplay(snap, vision, scene, {}, 0); }
    const stableReward = controller.getEpisodeStats().reward;
    assert.ok(sent.some((event) => event.index === 6 && event.value === 1));
    assert.ok(sent.some((event) => event.index === 7 && event.value === 1));
    for (let i = 0; i < 400; i++) { now += 180; await internal.runGameplay(snap, vision, scene, {}, 0); }
    assert.equal(controller.getEpisodeStats().reward, stableReward);
    assert.ok(sent.every((event) => event.index === 6 || event.index === 7));
    // Dano real continua contabilizado mesmo sem deslocamento.
    snap = { ...snap, health: snap.health - 10 };
    await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.ok(controller.getEpisodeStats().reward < stableReward);
    // Progresso rearma o aprendizado de travamento para um novo obstáculo.
    snap = { ...snap, samusX: snap.samusX + 40 };
    now += 180; await internal.runGameplay(snap, vision, scene, {}, 0);
    const afterMovement = controller.getEpisodeStats().reward;
    for (let i = 0; i < 70; i++) { now += 180; await internal.runGameplay(snap, vision, scene, {}, 0); }
    assert.equal(controller.getEpisodeStats().reward, afterMovement);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

function dropRoom(): WramSnapshot {
  const snap = snapshot();
  word(snap.ram, 0x07a7, 12);
  snap.samusX = 8 * 16; snap.samusY = 3 * 16;
  for (let x = 6; x < 12; x++) word(snap.ram, 0x10002 + (4 * 12 + x) * 2, 0x8000);
  addCap(snap, 0xc842, 10, 3);
  return snap;
}

test('identifica abertura inferior próxima e dá preferência a ela sem pular', () => {
  const snap = dropRoom();
  const scene = analyzeScene(snap);
  assert.equal(scene.dropDirection, 'LEFT');
  assert.equal(scene.grayDoorRight, true);
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', 'RIGHT'), 'LEFT');
  assert.deepEqual(walkingInputs([chooseWalkDirection(scene, null, 'RIGHT')!]), ['LEFT']);
  // Um tile perigoso ou piso inexistente não é considerado uma abertura válida.
  word(snap.ram, 0x10002 + (6 * 12 + 5) * 2, 0xa000);
  assert.equal(analyzeScene(snap).dropDirection, null);
  const unsupported = snapshot(); word(unsupported.ram, 0x07a7, 12);
  assert.equal(analyzeScene(unsupported).dropDirection, null);
});

test('mantém direção apesar da preferência oscilar e libera se houver bloqueio', () => {
  const snap = snapshot(), scene = analyzeScene(snap), intent = new WalkIntent();
  assert.equal(intent.choose(snap, scene, 'LEFT', [], false), 'LEFT');
  for (let i = 0; i < 100; i++) {
    assert.equal(intent.choose(snap, scene, i % 2 ? 'LEFT' : 'RIGHT', [], false), 'LEFT');
  }
  assert.equal(intent.choose(snap, { ...scene, walkLeftBlocked: true }, 'RIGHT', [], false), 'RIGHT');
  assert.equal(intent.choose(snap, scene, 'LEFT', ['RIGHT'], false), 'LEFT');
  assert.equal(intent.choose(snap, scene, 'RIGHT', [], true), null);
});

test('controlador anda em direção ao poço e solta a direção durante a queda', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    let snap = dropRoom();
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    for (const x of [128, 120, 112, 104, 96, 88]) {
      snap = { ...snap, samusX: x };
      await internal.runGameplay(snap, vision, analyzeScene(snap), {}, 0);
    }
    assert.deepEqual(sent.filter((e) => e.value === 1).map((e) => e.index), [6]);
    snap = { ...snap, samusY: 51 };
    await internal.runGameplay(snap, vision, analyzeScene(snap), {}, 0);
    snap = { ...snap, samusY: 59 };
    await internal.runGameplay(snap, vision, analyzeScene(snap), {}, 0);
    assert.deepEqual(sent, [{ index: 6, value: 1 }, { index: 6, value: 0 }]);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('porta de PLM cinza com passagem livre é tratada como aberta, não como bloqueio', () => {
  const snap = snapshot(); addCap(snap, 0xc842, 6, 2);
  // Evidência de transição real junto à tampa, cujos quatro blocos estão livres.
  word(snap.ram, 0x10002 + (3 * 12 + 7) * 2, 0x9000);
  const scene = analyzeScene(snap);
  assert.equal(scene.grayDoorRight, false);
  assert.equal(scene.walkRightBlocked, false);
  assert.equal(scene.nearestDoor?.state, 'open');
  assert.equal(chooseWalkDirection(scene, null, 'RIGHT', 'LEFT'), 'RIGHT');
  const intent = new WalkIntent();
  assert.equal(intent.choose(snap, scene, 'RIGHT', [], false), 'RIGHT');
  const progressed = { ...snap, samusX: snap.samusX + 8 };
  assert.equal(intent.choose(progressed, analyzeScene(progressed), 'LEFT', [], false), 'RIGHT');
  // Uma tampa sólida não é liberada só pela presença de transição próxima.
  word(snap.ram, 0x10002 + (3 * 12 + 6) * 2, 0x8000);
  const closed = analyzeScene(snap);
  assert.equal(closed.grayDoorRight, true);
  assert.equal(closed.walkRightBlocked, true);
  assert.equal(chooseWalkDirection(closed, null, 'RIGHT'), 'LEFT');
  assert.equal(intent.choose(snap, closed, 'LEFT', [], false), 'LEFT');
});

test('não presume porta cinza aberta quando faltam dados de transição', () => {
  const snap = snapshot(); addCap(snap, 0xc842, 6, 2);
  const scene = analyzeScene(snap);
  assert.equal(scene.grayDoorRight, true);
  assert.equal(scene.walkRightBlocked, true);
});

test('detecta voltas repetidas e retoma quando o ambiente muda ou há ajuda manual', () => {
  const snap = snapshot(), scene = analyzeScene(snap), intent = new WalkIntent();
  assert.equal(intent.choose(snap, scene, 'RIGHT', [], false), 'RIGHT');
  for (let i = 0; i < 5; i++) {
    const direction = i % 2 === 0 ? 'LEFT' : 'RIGHT';
    const position = { ...snap, samusX: i % 2 === 0 ? 160 : 64 };
    const result = intent.choose(position, scene, direction, [direction === 'LEFT' ? 'RIGHT' : 'LEFT'], false);
    if (i < 4) assert.equal(result, direction);
    else assert.equal(result, null);
  }
  assert.equal(intent.cycling, true);
  for (let i = 0; i < 50; i++) assert.equal(intent.choose({ ...snap, samusX: 160 }, scene, 'LEFT', [], false), null);
  const changed = { ...scene, grayDoorRight: true };
  assert.equal(intent.choose({ ...snap, samusX: 160 }, changed, 'LEFT', [], false), null);
  assert.equal(intent.choose({ ...snap, samusX: 160 }, scene, 'LEFT', [], false), null); // ruído não libera
  assert.equal(intent.choose({ ...snap, samusX: 160 }, changed, 'LEFT', [], false), null);
  assert.equal(intent.choose({ ...snap, samusX: 160 }, changed, 'LEFT', [], false), null);
  assert.equal(intent.choose({ ...snap, samusX: 160 }, changed, 'LEFT', [], false), 'LEFT');
  assert.equal(intent.cycling, false);
});

test('a direção de descida não alterna se a estimativa do vão oscila', () => {
  const snap = snapshot(), scene = { ...analyzeScene(snap), dropDirection: 'LEFT' as const };
  const intent = new WalkIntent();
  assert.equal(intent.choose(snap, scene, 'LEFT', [], false), 'LEFT');
  const flipped = { ...scene, dropDirection: 'RIGHT' as const };
  for (let i = 0; i < 40; i++) assert.equal(intent.choose(snap, flipped, 'RIGHT', [], false), 'LEFT');
  assert.equal(intent.choose(snap, flipped, 'RIGHT', ['LEFT'], false), 'RIGHT');
});

test('controlador interrompe vaivém entre obstáculos e aceita ajuda manual', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, previousPerformance = globalThis.performance;
  let now = 0, held: number | null = null;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => {
    sent.push({ index, value }); if (value === 1) held = index; else if (held === index) held = null;
  } }, started: true } } });
  try {
    let snap = snapshot(); const scene = analyzeScene(snap);
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { walkIntent: WalkIntent; currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    for (let i = 0; i < 600 && !internal.walkIntent.cycling; i++) {
      now += 180;
      await internal.runGameplay(snap, vision, scene, {}, 0);
      snap = { ...snap, samusX: Math.max(64, Math.min(160, snap.samusX + (held === 7 ? 4 : held === 6 ? -4 : 0))) };
    }
    assert.equal(internal.walkIntent.cycling, true);
    assert.match(internal.currentAction, /ciclo detectado/);
    assert.equal(held, null);
    const pressCount = sent.filter((event) => event.value === 1).length;
    for (let i = 0; i < 100; i++) { now += 180; await internal.runGameplay(snap, vision, scene, {}, 0); }
    assert.equal(sent.filter((event) => event.value === 1).length, pressCount);
    snap = { ...snap, samusY: snap.samusY + 40 }; // movimento manual/descida
    now += 180; await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.equal(internal.walkIntent.cycling, false);
    assert.ok(sent.every((event) => event.index === 6 || event.index === 7));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('detector registra inatividade sem penalidade e reinicia ao haver progresso', () => {
  const monitor = new MovementReward(), snap = snapshot();
  assert.equal(monitor.observe(snap).idle, false);
  for (let i = 0; i < 19; i++) assert.equal(monitor.observe(snap).idle, false);
  assert.equal(monitor.observe(snap).idle, true);
  const moved = { ...snap, samusX: snap.samusX + 20 };
  assert.equal(monitor.observe(moved).frontier, 0.3);
  for (let i = 0; i < 19; i++) assert.equal(monitor.observe(moved).idle, false);
  assert.equal(monitor.observe(moved).idle, true);
  assert.equal(monitor.observe({ ...moved, roomId: 2 }).idle, false);
  monitor.reset();
  assert.equal(monitor.observe(snap).idle, false);
});

test('vai e volta repetido é detectado sem bônus por refazer caminho', () => {
  const monitor = new MovementReward(), snap = snapshot();
  monitor.observe(snap);
  let loops = 0, bonus = 0;
  for (const x of [80, 96, 112, 96, 80, 64, 80, 96, 112, 96, 80, 64, 80, 96, 112, 96]) {
    const result = monitor.observe({ ...snap, samusX: x });
    loops += Number(result.loop);
    bonus += result.frontier;
  }
  assert.equal(bonus, 0.8999999999999999); // apenas os três novos limites à direita
  assert.ok(loops >= 2);
  const newRoom = monitor.observe({ ...snap, roomId: 2 });
  assert.equal(newRoom.loop, false);
});

test('tela preta não acumula penalidade de inatividade', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: () => {} }, started: true } } });
  try {
    const snap = { ...snapshot(), roomId: 0 };
    const scene = analyzeScene(snap);
    const vision = { isBlackScreen: true } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { capturingBaseline: boolean; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    internal.capturingBaseline = true;
    for (let i = 0; i < 50; i++) await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.equal(controller.getEpisodeStats().reward, 0);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador não ganha nem perde recompensa por ida e volta repetido durante treino', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: () => {} }, started: true } } });
  try {
    const snap = snapshot(), scene = analyzeScene(snap);
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { capturingBaseline: boolean; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    internal.capturingBaseline = true;
    await internal.runGameplay(snap, vision, scene, {}, 0);
    for (const x of [80, 96, 112, 96, 80, 64]) await internal.runGameplay({ ...snap, samusX: x }, vision, scene, {}, 0);
    const afterOneReturn = controller.getEpisodeStats().reward;
    for (const x of [80, 96, 112, 96, 80, 64, 80, 96, 112, 96]) await internal.runGameplay({ ...snap, samusX: x }, vision, scene, {}, 0);
    assert.equal(controller.getEpisodeStats().reward, afterOneReturn);
    assert.ok(controller.getAgent().navigation.export().every(([, value]) => value.value >= 0));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('rota azul caminha à direita e pausa ao cair, sem liberar salto', () => {
  let snap = { ...snapshot(), roomId: ROUTE_ROOM };
  const route = new RoomRoute(), scene = analyzeScene(snap);
  assert.deepEqual(route.decide(snap, scene, 0, false), { phase: 'blue', direction: 'RIGHT', jump: false });
  snap = { ...snap, samusY: snap.samusY + 4 };
  assert.deepEqual(route.decide(snap, scene, 180, false), { phase: 'blue', direction: null, jump: false });
  snap = { ...snap, samusY: snap.samusY + 4 };
  assert.equal(route.decide(snap, scene, 360, false)?.direction, null);
  route.decide(snap, scene, 540, false); route.decide(snap, scene, 720, false);
  assert.equal(route.decide(snap, scene, 900, false)?.direction, 'RIGHT');
  assert.equal(route.decide({ ...snap, roomId: 1 }, scene, 1000, false), null);
});

test('rota vermelha exige contagem decrescente comprovada e localização específica', () => {
  const snap = { ...snapshot(), roomId: ROUTE_ROOM, timerStatus: 6, timerBcd: 0x0100 };
  const scene = analyzeScene(snap), route = new RoomRoute();
  assert.deepEqual(route.decide(snap, scene, 0, false), { phase: 'verify', direction: null, jump: false });
  const next = { ...snap, timerBcd: 0x0059 };
  const red = route.decide(next, scene, 1000, false);
  assert.deepEqual(red, { phase: 'escape', direction: 'RIGHT', jump: true });
  assert.equal(route.decide(next, scene, 4001, false)?.phase, 'verify');
  assert.equal(route.decide({ ...next, roomId: 7 }, scene, 4100, false), null);
  assert.equal(route.decide(next, scene, 4200, true), null);
  assert.equal(route.decide({ ...next, timerStatus: 3 }, scene, 4300, false)?.phase, 'verify');
  assert.equal(route.decide({ ...next, timerBcd: 0x00fa }, scene, 4400, false)?.phase, 'verify');
});

test('tecla de salto da rota é configurada, limitada e nunca igual à tecla de tiro', () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = { ...snapshot(), roomId: ROUTE_ROOM, timerStatus: 6, timerBcd: 0x0059 };
    word(snap.ram, 0x09b2, 0x0040); word(snap.ram, 0x09b4, 0x8000); // tiro X, pulo B
    assert.equal(configuredJumpKey(snap), 'B');
    syncEscapeRoomInputs(snap, 'RIGHT', true, false);
    assert.deepEqual(sent, [{ index: 7, value: 1 }]);
    syncEscapeRoomInputs(snap, 'RIGHT', true, true);
    assert.deepEqual(sent.slice(-1), [{ index: 0, value: 1 }]);
    syncEscapeRoomInputs({ ...snap, roomId: 1 }, 'RIGHT', true, true);
    assert.deepEqual(sent.slice(-1), [{ index: 0, value: 0 }]);
    syncEscapeRoomInputs({ ...snap, timerStatus: 0 }, 'RIGHT', true, true);
    assert.equal(sent.filter((e) => e.index === 0 && e.value === 1).length, 1);
    word(snap.ram, 0x09b4, 0x0040); // mesmo botão configurado como tiro: falha segura
    assert.equal(configuredJumpKey(snap), null);
    syncEscapeRoomInputs(snap, 'RIGHT', true, true);
    assert.ok(sent.every((e) => e.index === 7 || e.index === 0));
    word(snap.ram, 0x09b4, 0x0080); // pulo A
    assert.equal(configuredJumpKey(snap), 'A');
    syncEscapeRoomInputs(snap, 'RIGHT', true, true);
    assert.deepEqual(sent.slice(-1), [{ index: 8, value: 1 }]);
    // Uma entrada manual mantida não é solta ao liberar a IA.
    sendGameInput('A', true);
    releaseAiGameInputs();
    assert.equal(sent.at(-1)?.index, 7);
    sendGameInput('A', false);
    assert.deepEqual(sent.at(-1), { index: 8, value: 0 });
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador só aciona salto após confirmar contagem na sala indicada e solta ao sair', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, previousPerformance = globalThis.performance;
  let now = 0;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    let snap = { ...snapshot(), roomId: ROUTE_ROOM };
    word(snap.ram, 0x09b2, 0x0040); word(snap.ram, 0x09b4, 0x8000);
    const scene = analyzeScene(snap), vision = { isBlackScreen: false, openLeft: 1, openRight: 0 } as VisionData;
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.match(internal.currentAction, /rota azul/);
    assert.deepEqual(sent, [{ index: 7, value: 1 }]);
    snap = { ...snap, timerStatus: 6, timerBcd: 0x0100 }; now += 180;
    await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.match(internal.currentAction, /confirmando/);
    assert.equal(sent.some((e) => e.index === 0 && e.value === 1), false);
    snap = { ...snap, timerBcd: 0x0059 }; now += 1000;
    await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.match(internal.currentAction, /pular/);
    assert.ok(sent.some((e) => e.index === 0 && e.value === 1));
    snap = { ...snap, roomId: 2 }; now += 180;
    await internal.runGameplay(snap, vision, analyzeScene(snap), {}, 0);
    assert.ok(sent.some((e) => e.index === 0 && e.value === 0));
    assert.ok(sent.every((e) => [0, 6, 7].includes(e.index)));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('memória pode explorar alternativa quando tentativa conhecida não rendeu pontos', () => {
  const memory = new NavigationMemory(), snap = snapshot();
  assert.equal(memory.preferred(snap), null);
  memory.learn(snap, 'RIGHT', 0);
  assert.equal(memory.preferred(snap), 'LEFT');
  memory.learn(snap, 'LEFT', 1);
  assert.equal(memory.preferred(snap), 'LEFT');
  const persisted = new NavigationMemory();
  persisted.import(memory.export());
  assert.equal(persisted.preferred(snap), 'LEFT');
});

test('treino registra retorno zero para direção executada sem progresso', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: () => {} }, started: true } } });
  try {
    const snap = snapshot(), scene = analyzeScene(snap);
    const vision = { isBlackScreen: false, openLeft: 0, openRight: 1 } as VisionData;
    const controller = new AiController();
    const internal = controller as unknown as { capturingBaseline: boolean; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    internal.capturingBaseline = true;
    await internal.runGameplay(snap, vision, scene, {}, 0);
    const before = controller.getEpisodeStats().reward;
    for (let i = 0; i < 20; i++) await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.equal(controller.getEpisodeStats().reward, before);
    const entries = controller.getAgent().navigation.export();
    assert.ok(entries.some(([key, value]) => key.endsWith(':RIGHT') && value.value === 0));
    assert.equal(controller.getAgent().navigation.preferred(snap), 'LEFT');
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador aplica referência visual com caminhada e sem disparar outros botões', async () => {
  const { PNG } = await import('pngjs');
  const { readFileSync } = await import('node:fs');
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot(), scene = analyzeScene(snap);
    const vision = { isBlackScreen: false, openLeft: 1, openRight: 0, playerPositionReliable: true, playerX: 32, playerY: 35,
      framePixels: new Uint8ClampedArray(PNG.sync.read(readFileSync('tests/fixtures/visual-route/12.png')).data) } as unknown as VisionData;
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: ReturnType<typeof analyzeScene>, gm: object, delay: number) => Promise<void> };
    await internal.runGameplay(snap, vision, scene, {}, 0);
    await internal.runGameplay(snap, vision, scene, {}, 0);
    assert.match(internal.currentAction, /passo 12: andar esquerda/);
    assert.ok(sent.some((e) => e.index === 6 && e.value === 1));
    assert.ok(sent.every((e) => [6, 7].includes(e.index)));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

function escapeFixture() {
  const snap = { ...snapshot(), roomId: 123, timerStatus: 6, timerBcd: 0x0100 };
  word(snap.ram, 0x09b2, 0x0080); // tiro A
  word(snap.ram, 0x09b4, 0x8000); // salto B
  const radarCells = Array(165).fill('.');
  radarCells[5 * 15 + 7] = 'P'; radarCells[5 * 15 + 8] = '#'; radarCells[6 * 15 + 7] = '#';
  const scene = { ...analyzeScene(snap), roomWidth: 12, roomHeight: 8, radarCells, ceilingBlocked: false,
    hazardAhead: false, grayDoorRight: false, grayDoorLeft: false, walkRightBlocked: false,
    hasPath: true, pathDirX: 1 };
  const vision = { isBlackScreen: false, playerPositionReliable: true, openRight: 1, openLeft: 0 } as VisionData;
  return { snap, scene, vision };
}

test('salto na fuga exige temporizador decrescente, chão estável e degrau baixo', () => {
  const { snap, scene, vision } = escapeFixture(), jump = new EscapeJump();
  const decide = (time: number, bcd: number, overrides = {}) =>
    jump.decide({ ...snap, timerBcd: bcd, ...overrides }, scene, vision, 'RIGHT', [], time);
  assert.equal(decide(0, 0x0100), null);
  assert.deepEqual(decide(1000, 0x0059), { direction: 'RIGHT', jump: false });
  assert.deepEqual(decide(1180, 0x0059), { direction: 'RIGHT', jump: false });
  assert.deepEqual(decide(1360, 0x0059), { direction: 'RIGHT', jump: true });
  assert.deepEqual(decide(1540, 0x0059), { direction: 'RIGHT', jump: true });
  assert.deepEqual(decide(1720, 0x0059), { direction: 'RIGHT', jump: false });
  assert.equal(decide(1900, 0x0100), null); // timer aumentando invalida confirmação
  assert.equal(decide(2000, 0x0059, { roomId: ROUTE_ROOM }), null);
  assert.equal(decide(2100, 0x0059, { gameState: 9 }), null);
});

test('salto de fuga rejeita porta cinza, parede alta, perigo, queda e mapeamento ambíguo', () => {
  const cases: Array<(f: ReturnType<typeof escapeFixture>) => void> = [
    (f) => { f.scene.grayDoorRight = true; },
    (f) => { f.scene.radarCells[4 * 15 + 8] = '#'; },
    (f) => { f.scene.hazardAhead = true; },
    (f) => { f.scene.radarCells[6 * 15 + 7] = '.'; },
    (f) => { f.vision.playerPositionReliable = false; },
    (f) => { word(f.snap.ram, 0x09b4, 0x0080); },
  ];
  for (const change of cases) {
    const f = escapeFixture(), jump = new EscapeJump(); change(f);
    jump.decide(f.snap, f.scene, f.vision, 'RIGHT', [], 0);
    for (const now of [1000, 1180, 1360, 1540, 1720]) {
      assert.equal(jump.decide({ ...f.snap, timerBcd: 0x0059 }, f.scene, f.vision, 'RIGHT', [], now), null);
    }
  }
});

test('ponte de salto temporizado não usa tecla de tiro nem permite sala original sem sua rota', () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const { snap } = escapeFixture();
    syncTimedEscapeJumpInputs(snap, 'RIGHT', false);
    assert.deepEqual(sent, [{ index: 7, value: 1 }]);
    syncTimedEscapeJumpInputs(snap, 'RIGHT', true);
    assert.deepEqual(sent.at(-1), { index: 0, value: 1 });
    syncTimedEscapeJumpInputs({ ...snap, roomId: ROUTE_ROOM }, 'RIGHT', true);
    assert.deepEqual(sent.at(-1), { index: 0, value: 0 });
    assert.ok(sent.every((e) => e.index !== 8));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador aplica salto de fuga e solta o botão quando temporizador fica inválido', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, previousPerformance = globalThis.performance;
  let now = 0;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const { snap, scene, vision } = escapeFixture();
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: typeof scene, gm: object, delay: number) => Promise<void> };
    await internal.runGameplay(snap, vision, scene, {}, 0);
    for (now of [1000, 1180, 1360]) await internal.runGameplay({ ...snap, timerBcd: 0x0059 }, vision, scene, {}, 0);
    assert.match(internal.currentAction, /salto experimental/);
    assert.ok(sent.some((e) => e.index === 0 && e.value === 1));
    now += 180;
    await internal.runGameplay({ ...snap, timerStatus: 0 }, vision, scene, {}, 0);
    assert.ok(sent.some((e) => e.index === 0 && e.value === 0));
    assert.ok(sent.every((e) => [0, 6, 7].includes(e.index)));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('tentativas de salto são limitadas e uma leitura perdida exige nova confirmação do timer', () => {
  const { snap, scene, vision } = escapeFixture(), jump = new EscapeJump();
  const call = (at: number, bcd: number, v = vision) => jump.decide({ ...snap, timerBcd: bcd }, scene, v, 'RIGHT', [], at);
  call(0, 0x0100); call(1000, 0x0059); call(1180, 0x0059);
  assert.equal(call(1360, 0x0059)?.jump, true);
  call(1720, 0x0059);
  assert.equal(call(2300, 0x0058)?.jump, true);
  call(2660, 0x0058);
  assert.equal(call(3200, 0x0057)?.jump, true);
  call(3560, 0x0057);
  assert.equal(call(4100, 0x0056), null);
  assert.equal(call(4200, 0x0056, { ...vision, isBlackScreen: true }), null);
  assert.equal(call(4300, 0x0056), null);
});

test('após trocar de sala, evita regressar pela porta de entrada, mas só perto dela', () => {
  const guard = new DoorProgress(), snap = snapshot();
  assert.deepEqual(guard.observe(snap, 0), []);
  guard.remember(snap, 'RIGHT', 0);
  const next = { ...snap, roomId: 2, samusX: 32, samusY: 80 };
  assert.deepEqual(guard.observe(next, 500), ['LEFT']);
  assert.deepEqual(guard.observe(next, 9000), ['LEFT']);
  assert.deepEqual(guard.observe({ ...next, samusX: 110 }, 9100), []);
  assert.deepEqual(guard.observe(next, 9200), ['LEFT']);
  guard.reset(); guard.observe(snap, 0); guard.remember(snap, 'RIGHT', 0);
  assert.deepEqual(guard.observe(next, 6000), []); // direção antiga não comprova transição
});

function shotFixture() {
  const f = escapeFixture();
  f.scene.radarCells[5 * 15 + 8] = 's';
  return f;
}

test('tiro comum só após timer comprovado e bloco alinhado em duas observações', () => {
  const { snap, scene, vision } = shotFixture();
  const shot = new EscapeBlockShot();
  const decide = (time: number, bcd: number) => shot.decide({ ...snap, timerBcd: bcd }, scene, vision, time);
  assert.equal(decide(0, 0x0100), null);
  assert.deepEqual(decide(1000, 0x0059), { shoot: false, direction: 'RIGHT' });
  assert.deepEqual(decide(1040, 0x0059), { shoot: true, direction: 'RIGHT' });
  assert.deepEqual(decide(1140, 0x0059), { shoot: false, direction: 'RIGHT' });
  assert.deepEqual(decide(1540, 0x0059), { shoot: true, direction: 'RIGHT' });
  scene.radarCells[5 * 15 + 8] = '.';
  assert.equal(decide(1580, 0x0059), null); // bloco aberto: solta imediatamente
});

test('tiro no bloco é rejeitado para inimigo na trajetória, míssil ou obstáculos', () => {
  const cases: Array<(f: ReturnType<typeof shotFixture>) => void> = [
    f => { f.snap.selectedHudItem = 1; },
    f => { f.snap.enemies = [enemy(f.snap.samusX + 16, f.snap.samusY)]; },
    f => { f.scene.radarCells[5 * 15 + 8] = 'D'; },
    f => { f.vision.playerPositionReliable = false; },
    f => { word(f.snap.ram, 0x09b2, 0x0040); },
    f => { word(f.snap.ram, 0x09b4, 0x0080); },
    f => { f.snap.facing = 0; },
  ];
  for (const modify of cases) {
    const f = shotFixture(); modify(f); const shot = new EscapeBlockShot();
    shot.decide(f.snap, f.scene, f.vision, 0);
    for (const time of [1000, 1040, 1100])
      assert.equal(shot.decide({ ...f.snap, timerBcd: 0x0059 }, f.scene, f.vision, time), null);
  }
});

test('barreira do tiro de bloco preserva controles manuais e não usa míssil', () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const { snap } = shotFixture();
    syncEscapeBlockShot(snap, false);
    assert.equal(sent.length, 0);
    syncEscapeBlockShot(snap, true);
    assert.deepEqual(sent, [{ index: 8, value: 1 }]);
    syncEscapeBlockShot({ ...snap, selectedHudItem: 1 }, true);
    assert.deepEqual(sent.at(-1), { index: 8, value: 0 });
    syncEscapeBlockShot({ ...snap, roomId: ROUTE_ROOM }, true);
    assert.equal(sent.length, 2);
    assert.ok(sent.every(e => e.index === 8));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador atira no bloco e libera o botão quando o bloco some', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, previousPerformance = globalThis.performance;
  let now = 0;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const { snap, scene, vision } = shotFixture();
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: typeof scene, gm: object, delay: number) => Promise<void> };
    await internal.runGameplay(snap, vision, scene, {}, 0);
    now = 1000; await internal.runGameplay({ ...snap, timerBcd: 0x0059 }, vision, scene, {}, 0);
    assert.match(internal.currentAction, /confirmando bloco/);
    now = 1040; await internal.runGameplay({ ...snap, timerBcd: 0x0059 }, vision, scene, {}, 0);
    assert.match(internal.currentAction, /atirar no bloco/);
    assert.ok(sent.some(e => e.index === 8 && e.value === 1));
    scene.radarCells[5 * 15 + 8] = '.';
    now = 1080; await internal.runGameplay({ ...snap, timerBcd: 0x0059 }, vision, scene, {}, 0);
    assert.ok(sent.some(e => e.index === 8 && e.value === 0));
    assert.ok(sent.every(e => [6, 7, 8].includes(e.index)));
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('controlador mantém progresso depois de transição e não volta pela porta de entrada', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, previousPerformance = globalThis.performance;
  let now = 0;
  const sent: Array<{ index: number; value: number }> = [];
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { EJS_emulator: { gameManager: { simulateInput: (_p: number, index: number, value: number) => sent.push({ index, value }) }, started: true } } });
  try {
    const snap = snapshot();
    const vision = { isBlackScreen: false, playerPositionReliable: true, openLeft: 0, openRight: 1 } as VisionData;
    const right = { ...analyzeScene(snap), hasPath: true, pathDirX: 1, walkLeftBlocked: false, walkRightBlocked: false };
    const controller = new AiController(); controller.setMode('play');
    const internal = controller as unknown as { currentAction: string; runGameplay: (s: WramSnapshot, v: VisionData, sc: typeof right, gm: object, delay: number) => Promise<void> };
    await internal.runGameplay(snap, vision, right, {}, 0);
    assert.match(internal.currentAction, /direita/);
    now = 500;
    const next = { ...snap, roomId: 2, samusX: 32 };
    const left = { ...right, pathDirX: -1 };
    await internal.runGameplay(next, vision, left, {}, 0);
    assert.doesNotMatch(internal.currentAction, /esquerda/);
    assert.equal(sent.some(e => e.index === 6 && e.value === 1), false);
    now = 6000;
    await internal.runGameplay(next, vision, left, {}, 0);
    assert.equal(sent.some(e => e.index === 6 && e.value === 1), false);
  } finally {
    releaseAllGameInputs();
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previousPerformance });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
  }
});

test('tiro de bloco é limitado a três pulsos e para sem confirmação de contagem', () => {
  const { snap, scene, vision } = shotFixture(); const shot = new EscapeBlockShot();
  const see = (at: number, bcd: number) => shot.decide({ ...snap, timerBcd: bcd }, scene, vision, at);
  see(0, 0x0100); see(1000, 0x0059);
  assert.equal(see(1040, 0x0059)?.shoot, true);
  assert.equal(see(1140, 0x0059)?.shoot, false);
  assert.equal(see(1540, 0x0059)?.shoot, true);
  assert.equal(see(1640, 0x0059)?.shoot, false);
  assert.equal(see(2040, 0x0058)?.shoot, true);
  assert.equal(see(2140, 0x0058), null);
  assert.equal(see(2400, 0x0059), null); // relógio subiu: confirmação invalidada
});
