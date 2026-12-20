// Headless playtest harness for RetroPlay's local AI agent.
//
// Why this exists: the agent loop lives in the browser (EmulatorPlayer + EmulatorJS),
// so measuring "how does the platform AI behave over a long session" needs a harness
// that reproduces that loop outside the browser:
//
//   snes9x (WASM libretro core, romdev-core-host)  ->  256x224 RGB frame
//        |                                                     |
//        |  input: RetroPad bits                letterbox 240x160 (same as emulatorBridge)
//        v                                                     v
//   host.setInput({ports:[...]})  <-  AIAction.keys  <-  LocalVisionAgent.decide(frame, profile, diff, wram)
//
// The WRAM snapshot is produced by the app's own `readMetroidWram()`, which is handed a
// save-state blob with the EmulatorJS "RAM:" marker pointing at the core's 128 KB WRAM.
// Nothing in the agent is stubbed or re-implemented: same decide(), same keys, same cadence
// (the app sleeps 90-160 ms between decisions, so we hold the buttons for the equivalent
// number of emulated frames, ~5-10).
//
// Usage:
//   npx tsx playtest/aiPlaytest.ts                # 25 minutes of game time (default)
//   GAME_MINUTES=5 SNAPSHOT_EVERY=600 npx tsx playtest/aiPlaytest.ts
import fs from 'node:fs';
import path from 'node:path';
// @ts-ignore - untyped CJS/ESM mix from the romdev host package
import { LibretroHost } from 'romdev-core-host';
// @ts-ignore
import * as snesPlatform from 'romdev-platform-snes';
import {
  decideMetroidMenuInput,
  describeMetroidMenuObservation,
  readSpecialToggleEnabled,
  shouldSendMetroidMenuInput,
} from '../src/ai-player.js';
import { LocalVisionAgent, shouldMorphAtSideDoorThreshold, shouldMorphToEnterSideDoor, shouldPrepareMorphForSideDoor } from '../src/lib/localVisionAI';
import { readMetroidWram, resolveMetroidMenuScreen, setSnesRomHeader } from '../src/lib/snesWram';
import { invalidateRamCache } from '../src/lib/emulatorBridge';
import type { AIAction, AIKey, CapturedFrame } from '../src/types/emulator';

const ROOT = path.resolve(import.meta.dirname, '..');
const ROM = path.join(ROOT, 'public/games/Super Metroid.sfc');
const OUT_DIR = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(ROOT, 'playtest/out');
const FRAMES_DIR = path.join(OUT_DIR, 'frames');
fs.mkdirSync(FRAMES_DIR, { recursive: true });

const GAME_MINUTES = Number(process.env.GAME_MINUTES || 25);
const INITIAL_STATE_PATH = process.env.INITIAL_STATE_PATH ? path.resolve(process.env.INITIAL_STATE_PATH) : null;
const FRAME_MS = 1000 / 60;
const TARGET_FRAMES = Math.round(GAME_MINUTES * 60 * 60);
const SNAPSHOT_EVERY = Number(process.env.SNAPSHOT_EVERY || 1800); // ~30 s of game time
const DEBUG_SCREENSHOT_TICKS = new Set(
  (process.env.DEBUG_SCREENSHOT_TICKS || '')
    .split(',')
    .map((tick) => Number(tick.trim()))
    .filter((tick) => Number.isFinite(tick) && tick > 0),
);
const MENU_BUDGET_TICKS = Number(process.env.MENU_BUDGET_TICKS || 320); // bounded menu-controller decisions before failing
const MENU_SAMPLE_FRAMES = 72;
const MENU_NAVIGATION_FRAMES = 60;
const MENU_TAP_FRAMES = 3;
const MENU_INPUT_INTERVAL_MS = 1200;
const AI_PROFILE = (process.env.AI_PROFILE || 'action') as 'action' | 'rpg';
const TARGET_DIFF = process.env.TARGET_DIFF || 'Super / Super Fácil';

// --- EmulatorJS-shaped host on top of the WASM core --------------------------------------
// @ts-ignore
const host = new LibretroHost({ log: () => {} });
await host.loadCore(snesPlatform.core.jsPath, snesPlatform.core.wasmPath);
await host.loadMedia({ platform: 'snes', path: ROM });
const romProfile = setSnesRomHeader(new Uint8Array(fs.readFileSync(ROM)));
if (!romProfile) throw new Error(`ROM SNES não reconhecida pelo leitor de WRAM: ${ROM}`);
if (INITIAL_STATE_PATH) {
  if (!fs.existsSync(INITIAL_STATE_PATH)) throw new Error(`INITIAL_STATE_PATH não encontrado: ${INITIAL_STATE_PATH}`);
  const stateBytes = new Uint8Array(fs.readFileSync(INITIAL_STATE_PATH));
  if (stateBytes.byteLength === 0) throw new Error(`Save state vazio: ${INITIAL_STATE_PATH}`);
  // @ts-ignore - a API libretro do host aceita o estado binário bruto do core.
  await host.loadState(stateBytes);
  invalidateRamCache();
  process.stdout.write(`Save state carregado: ${INITIAL_STATE_PATH} (${stateBytes.byteLength} bytes)\n`);
}

// the app now captures at the core's native size (see CAPTURE_W in emulatorBridge): the
// 240x160 letterbox used to burn 29/28 columns of black into the analysis grid (finding F10).
const CAPTURE_W = 256;
const CAPTURE_H = 224;
let rgbaBuf = new Uint8ClampedArray(CAPTURE_W * CAPTURE_H * 4);

// INJEÇÃO DO CONTADOR DE AUTO-DESTRUIÇÃO ($7E:0943 timerStatus, $7E:0947/$7E:0946 min/s em BCD).
// Por que isto existe: em 25 min de ROM o jogo nunca armou o timer (`cd > 0` em 0 ticks), então o
// modo fuga do agente — a resposta ao print do usuário, sala explodindo enquanto ela para no poço —
// só tinha prova na simulação (mapAgentSim §M), nunca no hardware real. Escrever as mesmas três
// células que `readMetroidWram()` lê dá essa prova sem stub: o agente vê `countdownActive` de verdade,
// com BCD de verdade, e o que se mede é a REAÇÃO dele (alvo `fuga do contador`, sem START, sem parar
// no batente). O que NÃO se prova aqui: a explosão em si — essa é rotina do jogo, não nossa.
const FORCE_CD_AFTER = Number(process.env.FORCE_COUNTDOWN_AFTER || 0);
const FORCE_CD_SECONDS = Number(process.env.FORCE_COUNTDOWN_SECONDS || 45);
const bcd = (v: number) => (Math.floor(v / 10) << 4) | (v % 10);
function pokeRam(addr: number, bytes: number[]): void {
  try {
    // @ts-ignore - o host não tem tipos
    host.writeMemory('system_ram', addr, Uint8Array.from(bytes));
  } catch {
    /* core ainda não expõe a região */
  }
}

function captureFrame(fresh: boolean): CapturedFrame {
  const shot = host.screenshotRgba();
  const src: Uint8ClampedArray | Uint8Array = shot.rgba;
  const sw = shot.width as number;
  const sh = shot.height as number;
  const scale = Math.min(CAPTURE_W / sw, CAPTURE_H / sh);
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const dx = Math.round((CAPTURE_W - w) / 2);
  const dy = Math.round((CAPTURE_H - h) / 2);
  rgbaBuf.fill(0);
  for (let y = 0; y < CAPTURE_H; y++) {
    let sy = Math.floor((y - dy + 0.5) / scale);
    if (sy < 0) continue;
    if (sy >= sh) break;
    for (let x = 0; x < CAPTURE_W; x++) {
      let sx = Math.floor((x - dx + 0.5) / scale);
      if (sx < 0 || sx >= sw) continue;
      const si = (sy * sw + sx) * 4;
      const di = (y * CAPTURE_W + x) * 4;
      rgbaBuf[di] = src[si];
      rgbaBuf[di + 1] = src[si + 1];
      rgbaBuf[di + 2] = src[si + 2];
      rgbaBuf[di + 3] = 255;
    }
  }
  let sig = '';
  for (let i = 0; i < rgbaBuf.length; i += 1024) sig += rgbaBuf[i] + ',';
  return {
    base64Jpeg: '',
    width: CAPTURE_W,
    height: CAPTURE_H,
    rgba: rgbaBuf,
    signature: sig,
    source: 'canvas.drawImage',
    fresh,
  };
}

// save-state blob in the shape readMetroidWram() expects from EmulatorJS
const stateBuf = new Uint8Array(5 + 0x20000);
stateBuf.set([0x52, 0x41, 0x4d, 0x3a, 0x3a], 0); // "RAM::"
function readRamIntoState(): void {
  try {
    const ram = host.readMemory('system_ram', 0, 0x20000);
    stateBuf.set(ram.subarray(0, 0x20000), 5);
  } catch {
    /* core not ready */
  }
}

// @ts-ignore
globalThis.window = {
  // @ts-ignore
  EJS_core: 'snes',
  EJS_emulator: {
    started: true,
    paused: false,
    // @ts-ignore
    gameManager: {
      getState: async () => stateBuf,
      simulateInput: () => {},
      screenshot: async () => {
        throw new Error('harness uses screenshotRgba directly');
      },
    },
  },
};

const RETRO_BUTTON: Record<Exclude<AIKey, 'NONE'>, string> = {
  B: 'b',
  Y: 'y',
  SELECT: 'select',
  START: 'start',
  UP: 'up',
  DOWN: 'down',
  LEFT: 'left',
  RIGHT: 'right',
  A: 'a',
  X: 'x',
  L: 'l',
  R: 'r',
};
const MENU_AI_KEYS: ReadonlySet<string> = new Set([
  'UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT', 'NONE',
]);

function parseMenuAIKey(key: string): AIKey {
  if (!MENU_AI_KEYS.has(key)) throw new Error(`Controlador de menu retornou tecla desconhecida: ${key}`);
  return key as AIKey;
}

function applyKeys(keys: AIKey[]): void {
  const port: Record<string, boolean> = {};
  for (const k of keys) {
    if (k === 'NONE') continue;
    const b = RETRO_BUTTON[k as Exclude<AIKey, 'NONE'>];
    if (b) port[b] = true;
  }
  host.setInput({ ports: [port] });
}

function step(n: number): void {
  for (let i = 0; i < n; i++) host.renderOneFrame();
}

// --- logging ------------------------------------------------------------------------------
const jsonlPath = path.join(OUT_DIR, 'session.jsonl');
const eventsPath = path.join(OUT_DIR, 'events.jsonl');
fs.writeFileSync(jsonlPath, '');
fs.writeFileSync(eventsPath, '');
let jsonlBuf = '';
let eventsBuf = '';
let frameIdx = 0;
let gameplayFrameIdx = 0;
let startedWall = Date.now();

function emitEvent(e: Record<string, unknown>): void {
  eventsBuf += JSON.stringify({ t: Math.round(frameIdx / 60), ...e }) + '\n';
}

function maybeSnapshot(): void {
  if (SNAPSHOT_EVERY <= 0 || frameIdx % SNAPSHOT_EVERY !== 0) return;
  try {
    const { pngBase64 } = host.screenshot();
    fs.writeFileSync(path.join(FRAMES_DIR, `g${String(Math.round(frameIdx / 60)).padStart(4, '0')}s.png`), Buffer.from(pngBase64, 'base64'));
  } catch {
    /* ignore */
  }
}

function wramPeek(): { gameState: number; health: number; roomId: number; menuScreen: number } {
  readRamIntoState();
  const base = 5;
  const u16 = (a: number) => stateBuf[base + a] | (stateBuf[base + a + 1] << 8);
  return { gameState: u16(0x0998), health: u16(0x09c2), roomId: u16(0x079b), menuScreen: stateBuf[base + 0x00d1] ?? 0 };
}

// --- phase A: can the agent get itself out of the title screen? ---------------------------
const agent = new LocalVisionAgent();
agent.reset();

const runLog: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  rom: path.basename(ROM),
  core: 'snes9x (romdev-core-host, WASM libretro)',
  agent: 'ai-player menu controller + src/lib/localVisionAI.ts LocalVisionAgent.decide()',
  profile: AI_PROFILE,
  targetDifficulty: TARGET_DIFF,
  targetGameMinutes: GAME_MINUTES,
  initialState: INITIAL_STATE_PATH ? path.basename(INITIAL_STATE_PATH) : null,
  capture: `${CAPTURE_W}x${CAPTURE_H} letterboxed from 256x224`,
};

emitEvent({ kind: 'RUN_START', ...runLog });

let tick = 0;
let decisionMsTotal = 0;
let phase: 'MENU_AGENT' | 'RUN' = INITIAL_STATE_PATH ? 'RUN' : 'MENU_AGENT';
const menuFlow = {
  stage: 'choose-save',
  specialVisited: new Set<number>(),
  specialStartPending: false,
  specialPendingToggle: null as { cursor: number; waitTicks: number } | null,
  specialVerificationError: null as string | null,
  controlsExitPending: false,
  controlsExitSent: false,
  controlsReturnStage: null as string | null,
};
const sentMenuInputs = new Map<string, number>();
let lastMenuProgress = '';

// Optional route trace for reproducing pathfinder decisions from a live WRAM room snapshot.
// Enable with DEBUG_PATH_ROOM_ID=<decimal room id> and an optional tick interval.
const debugPathRoomId = Number(process.env.DEBUG_PATH_ROOM_ID || 0);
const debugPathFromTick = Number(process.env.DEBUG_PATH_FROM_TICK || 0);
const debugPathToTick = Number(process.env.DEBUG_PATH_TO_TICK || Number.MAX_SAFE_INTEGER);
let debugRoomSnapshotSaved = false;
let debugPathResults: Array<{ targets: any[]; result: any }> = [];
if (debugPathRoomId > 0) {
  const internals = agent as unknown as {
    planPathInRoom: (wram: any, targets: any[]) => any;
  };
  const originalPlanPathInRoom = internals.planPathInRoom;
  internals.planPathInRoom = function (wram: any, targets: any[]) {
    const result = originalPlanPathInRoom.call(this, wram, targets);
    if (
      wram?.valid &&
      wram.roomId === debugPathRoomId &&
      tick >= debugPathFromTick &&
      tick <= debugPathToTick
    ) {
      debugPathResults.push({ targets, result });
      fs.appendFileSync(
        path.join(OUT_DIR, 'path-debug.jsonl'),
        JSON.stringify({
          tick,
          roomId: wram.roomId,
          samusX: wram.samusX,
          samusY: wram.samusY,
          itemsMask: wram.itemsMask,
          targets,
          result,
          entryDoorKey: (this as any).entryDoorKey,
          activeDoorKey: (this as any).activeDoorKey,
          moveDir: (this as any).moveDir,
          progressStallTicks: (this as any).progressStallTicks,
          stepIndex: (this as any).stepIndex,
        }) + '\n',
      );
    }
    return result;
  };
}
let lastHealth = -1;
let lastRoom = -1;
let deaths = 0;
let deathEpisode = false;
const DEATH_GAME_STATES = new Set([6, 7, 0x1f, 0x20]);

let cdTicksSeen = 0;
while (phase === 'MENU_AGENT' || gameplayFrameIdx < TARGET_FRAMES) {
  tick++;
  if (FORCE_CD_AFTER > 0 && tick >= FORCE_CD_AFTER && tick < FORCE_CD_AFTER + FORCE_CD_SECONDS * 6) {
    // ~6 ticks de decisão por segundo de jogo na cadência do laço; o ROM reescreve as células, então
    // o poke é reafirmado todo tick enquanto o timer sintético dura
    const rem = Math.max(0, FORCE_CD_SECONDS - Math.floor((tick - FORCE_CD_AFTER) / 6));
    pokeRam(0x0943, [1, 0]);
    pokeRam(0x0946, [bcd(rem)]);
    pokeRam(0x0947, [bcd(0)]);
  }
  readRamIntoState();
  const wram = await readMetroidWram();
  if (
    !debugRoomSnapshotSaved &&
    debugPathRoomId > 0 &&
    wram?.valid &&
    wram.roomId === debugPathRoomId &&
    tick >= debugPathFromTick &&
    tick <= debugPathToTick
  ) {
    fs.writeFileSync(path.join(OUT_DIR, `room-${wram.roomId}-${tick}.json`), JSON.stringify({
      tick, roomId: wram.roomId, samusX: wram.samusX, samusY: wram.samusY,
      roomWidthBlocks: wram.roomWidthBlocks, roomHeightBlocks: wram.roomHeightBlocks,
      itemsMask: wram.itemsMask, doors: wram.doors,
      blockTypes: wram.blockTypes ? Array.from(wram.blockTypes) : null,
      btsBytes: wram.btsBytes ? Array.from(wram.btsBytes) : null,
    }, null, 2));
    debugRoomSnapshotSaved = true;
  }
  debugPathResults = [];
  const frameFresh = tick % 2 === 1; // emulate the app's frame cache (maxCacheAgeMs)
  const frame = captureFrame(frameFresh);
  if (
    phase === 'MENU_AGENT' &&
    wram?.valid &&
    wram.gameState === 8 &&
    wram.roomId > 0 &&
    menuFlow.specialVisited.size === 8
  ) {
    phase = 'RUN';
    emitEvent({
      kind: 'PHASE',
      tick,
      phase: 'RUN',
      note: `menu completo: ${menuFlow.specialVisited.size}/8 opções Especial ON; gameState=8, roomId=${wram.roomId}`,
    });
  }
  if (phase === 'MENU_AGENT' && tick >= MENU_BUDGET_TICKS) {
    emitEvent({
      kind: 'FATAL',
      tick,
      note: `menu não concluído; etapa=${menuFlow.stage}, Especial=${menuFlow.specialVisited.size}/8`,
    });
    break;
  }
  const t0 = Date.now();
  let action: AIAction;
  let menuHoldFrames: number | null = null;
  if (phase === 'MENU_AGENT') {
    const specialEnabled =
      wram?.valid &&
      resolveMetroidMenuScreen(wram.gameState, wram.menuScreen, wram.menuSubscreen) === 6
        ? readSpecialToggleEnabled(frame.rgba, frame.width, frame.height, wram.menuCursor)
        : null;
    const visitedBefore = new Set(menuFlow.specialVisited);
    const menuDecision = decideMetroidMenuInput(wram, menuFlow, { specialEnabled });
    const now = frameIdx * FRAME_MS + MENU_INPUT_INTERVAL_MS;
    let menuKeys: AIKey[] = [];
    let reason = menuDecision?.action ?? 'Aguardando identificação/transição de menu';

    if (
      menuDecision?.keys.length &&
      shouldSendMetroidMenuInput(wram, menuFlow, menuDecision.keys, sentMenuInputs, now)
    ) {
      menuKeys = menuDecision.keys.map(parseMenuAIKey);
      const isNavigation = menuKeys.some((key) => key === 'UP' || key === 'DOWN');
      menuHoldFrames = isNavigation ? MENU_NAVIGATION_FRAMES : MENU_TAP_FRAMES;
    } else if (menuDecision?.keys.length) {
      reason = `Aguardando o menu responder · ${reason}`;
    } else {
      menuHoldFrames = 0;
    }

    for (const cursor of menuFlow.specialVisited) {
      if (!visitedBefore.has(cursor)) {
        emitEvent({ kind: 'MENU_OPTION_ON', tick, option: cursor + 1, total: 8 });
      }
    }
    const progress = `${menuFlow.stage}:${wram?.menuScreen}:${wram?.menuCursor}:${menuFlow.specialVisited.size}`;
    if (progress !== lastMenuProgress) {
      emitEvent({
        kind: 'MENU_PROGRESS',
        tick,
        stage: menuFlow.stage,
        screen: wram ? describeMetroidMenuObservation(wram) : null,
        menuSubscreen: wram?.menuSubscreen ?? null,
        cursor: wram?.menuCursor ?? null,
        specialOptionsOn: menuFlow.specialVisited.size,
      });
      lastMenuProgress = progress;
    }
    action = {
      key: menuKeys[0] ?? 'NONE',
      keys: menuKeys.length ? menuKeys : ['NONE'],
      time: MENU_INPUT_INTERVAL_MS,
      phase: 'menu',
      reason,
    };
  } else {
    try {
      action = agent.decide(frame, AI_PROFILE, TARGET_DIFF, wram);
    } catch (err) {
      emitEvent({ kind: 'AGENT_THROW', tick, message: (err as Error).message, stack: ((err as Error).stack || '').split('\n').slice(0, 4).join(' | ') });
      action = { key: 'NONE', keys: ['NONE'], time: 120, phase: 'run', reason: 'exception' } as AIAction;
    }
  }
  const decisionMs = Date.now() - t0;
  decisionMsTotal += decisionMs;
  const actionHoldFrames =
    phase === 'MENU_AGENT'
      ? menuHoldFrames ?? 0
      : Math.max(1, Math.round(Math.min(160, Math.max(17, action.time || 120)) / FRAME_MS));

  const keys = action.keys && action.keys.length > 0 ? action.keys : [action.key];
  if (
    debugPathRoomId > 0 &&
    wram?.valid &&
    wram.roomId === debugPathRoomId &&
    tick >= debugPathFromTick &&
    tick <= debugPathToTick
  ) {
    const debugAgent = agent as unknown as Record<string, any>;
    const horizontalKeys = keys.filter((key) => key === 'LEFT' || key === 'RIGHT');
    const debugPlan = debugPathResults[0]?.result ?? null;
    const debugDoor = debugPlan?.goalKey
      ? wram.doors.find((door) => door.key === debugPlan.goalKey) ?? null
      : null;
    const doorTileAbove = debugDoor && wram.blockTypes
      ? wram.blockTypes[(debugDoor.by - 1) * wram.roomWidthBlocks + debugDoor.bx] ?? null
      : null;
    const debugSamusBx = Math.max(0, Math.min(wram.roomWidthBlocks - 1, Math.floor(wram.samusX / 16)));
    const debugSamusBy = Math.max(1, Math.min(wram.roomHeightBlocks - 2, Math.floor(wram.samusY / 16)));
    const floorTile = debugAgent.resolveBlockType?.(wram, debugSamusBx, debugSamusBy + 1)
      ?? (wram.blockTypes ? wram.blockTypes[(debugSamusBy + 1) * wram.roomWidthBlocks + debugSamusBx] ?? null : null);
    fs.appendFileSync(
      path.join(OUT_DIR, 'decision-debug.jsonl'),
      JSON.stringify({
        tick,
        roomId: wram.roomId,
        samusX: wram.samusX,
        samusY: wram.samusY,
        plans: debugPathResults,
        execution: {
          keys,
          horizontal: horizontalKeys.length > 0 ? horizontalKeys[horizontalKeys.length - 1] : 'NONE',
          scene: action.sceneLabel ?? action.snapshot?.sceneLabel ?? null,
          reason: action.reason ?? action.snapshot?.reason ?? null,
          holdFrames: actionHoldFrames,
        },
        controller: {
          moveDir: debugAgent.moveDir,
          samusVx: debugAgent.samusVx,
          samusVy: debugAgent.samusVy,
          jumpHoldRemaining: debugAgent.jumpHoldRemaining,
          jumpCooldown: debugAgent.jumpCooldown,
          progressStallTicks: debugAgent.progressStallTicks,
          stepIndex: debugAgent.stepIndex,
        },
        doorMorph: {
          target: debugDoor?.key ?? null,
          tileAboveEntry: doorTileAbove,
          requiresBall: debugDoor ? shouldMorphToEnterSideDoor(debugDoor, (wram.itemsMask & 0x0004) !== 0, doorTileAbove ?? 0) : false,
          aligned: debugDoor
            ? shouldMorphAtSideDoorThreshold(
                debugDoor,
                (wram.itemsMask & 0x0004) !== 0,
                doorTileAbove ?? 0,
                wram.samusX,
                wram.samusY,
                debugAgent.samusVy ?? 0,
              )
            : false,
          grounded: debugAgent.isSamusGrounded?.(wram) ?? null,
          prepared: debugDoor
            ? shouldPrepareMorphForSideDoor(
                debugDoor,
                (wram.itemsMask & 0x0004) !== 0,
                doorTileAbove ?? 0,
                wram.samusX,
                wram.samusY,
                debugAgent.isSamusGrounded?.(wram) ?? false,
                floorTile ?? 0,
                debugAgent.samusVx ?? 0,
                debugAgent.samusVy ?? 0,
              )
            : false,
          samusVy: debugAgent.samusVy ?? null,
          belowTile: floorTile,
          morphDoorKey: debugAgent.morphDoorKey ?? null,
          morphDoorTapStage: debugAgent.morphDoorTapStage ?? null,
          itemMask: wram.itemsMask,
          pose: wram.pose,
        },
      }) + '\n',
    );
  }

  const snap = action.snapshot;
  const mode = snap?.mode ?? (phase === 'RUN' ? 'EXPLORE' : 'CUTSCENE');
  const label = snap?.behaviorLabel ?? action.sceneLabel ?? (phase === 'MENU_AGENT' ? 'Menu' : 'Gameplay');
  const scene = snap?.sceneLabel ?? action.sceneLabel ?? label;
  const reason = snap?.reason ?? action.reason ?? 'Sem motivo reportado';

  if (wram && wram.valid) {
    if (lastHealth >= 0 && wram.health < lastHealth) {
      emitEvent({
        kind: 'DAMAGE',
        tick,
        from: lastHealth,
        to: wram.health,
        room: wram.roomId,
        area: wram.areaIndex,
        x: wram.samusX,
        y: wram.samusY,
        hp: wram.health,
        hpMax: wram.maxHealth,
        cellBx: Math.floor(wram.samusX / 16),
        cellBy: Math.floor(wram.samusY / 16),
        mode,
        reason,
      });
    }
    // Morte não é só health==0: o hack troca para gameState 6/7/0x1F/0x20 antes/depois
    // do respawn. Conta uma vez por episódio, não uma vez por tick de game over.
    const deathSignal =
      (wram.health === 0 && lastHealth > 0) ||
      (DEATH_GAME_STATES.has(wram.gameState) &&
        (wram.health === 0 || wram.gameState === 0x1f || wram.gameState === 0x20));
    if (deathSignal && !deathEpisode) {
      deathEpisode = true;
      deaths++;
      emitEvent({
        kind: 'DEATH',
        tick,
        room: wram.roomId,
        area: wram.areaIndex,
        x: snap?.deathState?.damageX ?? wram.samusX,
        y: snap?.deathState?.damageY ?? wram.samusY,
        hp: 0,
        hpMax: wram.maxHealth,
        cellBx: Math.floor((snap?.deathState?.damageX ?? wram.samusX) / 16),
        cellBy: Math.floor((snap?.deathState?.damageY ?? wram.samusY) / 16),
        deathsInRoom: snap?.deathState?.deathsInRoom ?? null,
        mode,
        gameState: wram.gameState,
        label: snap?.deathState?.kind ?? 'Morte sem classificação',
        cause: snap?.deathState?.cause ?? snap?.failureMemory?.causes?.[0]?.cause ?? 'causa desconhecida',
        reason,
        countdownActive: Boolean(wram.countdownActive),
        countdownSeconds: wram.countdownActive ? wram.countdownSeconds : null,
        keys,
        samusX: wram.samusX,
        samusY: wram.samusY,
        pose: wram.pose,
      });
    }
    if (deathEpisode && wram.gameState === 8 && wram.health > 0) deathEpisode = false;
    lastHealth = wram.health;
    if (wram.countdownActive) {
      cdTicksSeen++;
      if (cdTicksSeen === 1) {
        emitEvent({
          kind: 'COUNTDOWN',
          tick,
          room: wram.roomId,
          seconds: wram.countdownSeconds,
          target: snap?.mapExploration?.target?.label ?? 'Fuga do contador',
          scene,
          mode,
          reason,
        });
      }
    }
    if (wram.roomId !== lastRoom) {
      emitEvent({ kind: 'ROOM', tick, from: lastRoom, to: wram.roomId, area: wram.areaIndex, mode, reason });
      lastRoom = wram.roomId;
    }
  }

  const holdFrames = actionHoldFrames;
  applyKeys(keys);
  if (phase === 'MENU_AGENT') {
    step(holdFrames);
    applyKeys([]);
    step(MENU_SAMPLE_FRAMES - holdFrames);
    frameIdx += MENU_SAMPLE_FRAMES;
  } else {
    // Same cadence contract as EmulatorPlayer: floor is one frame (17 ms), not 90 ms.
    step(holdFrames);
    frameIdx += holdFrames;
    gameplayFrameIdx += holdFrames;
  }
  maybeSnapshot();
  if (DEBUG_SCREENSHOT_TICKS.has(tick)) {
    try {
      const { pngBase64 } = host.screenshot();
      fs.writeFileSync(path.join(OUT_DIR, `tick-${tick}.png`), Buffer.from(pngBase64, 'base64'));
    } catch {
      /* ignore headless screenshot failures */
    }
  }

  const mapx = snap?.mapExploration;
  const boss = snap?.bossFight;
  const rec = {
    tick,
    f: gameplayFrameIdx,
    gms: Math.round(gameplayFrameIdx * FRAME_MS),
    phase,
    fresh: frameFresh,
    dms: decisionMs,
    mode,
    label,
    scene,
    reason,
    keys: keys.join('+'),
    holdFrames,
    hp: wram?.valid ? wram.health : null,
    hpMax: wram?.valid ? wram.maxHealth : null,
    room: wram?.valid ? wram.roomId : null,
    area: wram?.valid ? wram.areaIndex : null,
    roomW: wram?.valid ? wram.roomWidthPx : null,
    roomH: wram?.valid ? wram.roomHeightPx : null,
    doorDetails: wram?.valid
      ? wram.doors.map((door) => ({ key: door.key, side: door.side, x: door.x, y: door.y, blocked: door.blockedByWall }))
      : null,
    x: wram?.valid ? wram.samusX : null,
    y: wram?.valid ? wram.samusY : null,
    gs: wram?.valid ? wram.gameState : null,
    pose: wram?.valid ? wram.pose : null,
    face: wram?.valid ? wram.facingDir : null,
    camX: wram?.valid ? wram.cameraX : null,
    camY: wram?.valid ? wram.cameraY : null,
    hud: wram?.valid ? wram.selectedHudItem : null,
    rsv: wram?.valid ? wram.reserveEnergy : null,
    st: wram?.valid ? wram.roomWidthBlocks : null,
    sb: wram?.valid ? wram.roomHeightBlocks : null,
    en: wram?.valid ? wram.enemies.length : null,
    ig: wram?.valid ? wram.ignoredBackgroundEnemies : null,
    doors: wram?.valid ? wram.doors.length : null,
    plm: wram?.valid ? wram.plms.length : null,
    items: wram?.valid ? wram.roomItems.length : null,
    mis: wram?.valid ? wram.missiles : null,
    sup: wram?.valid ? wram.supers : null,
    pb: wram?.valid ? wram.powerBombs : null,
    abil: wram?.valid ? wram.abilities.length : null,
    lost: mapx?.lost ?? false,
    lostCause: mapx?.lostCause ?? null,
    lostSev: mapx?.lostSeverity ?? 0,
    cover: mapx ? Math.round((mapx.mapRead?.coveragePct ?? 0) * 10) / 10 : null,
    targetKind: mapx?.target?.kind ?? null,
    target: mapx?.target?.label ?? null,
    route: mapx?.target?.route?.length ?? 0,
    backlog: mapx?.backlog?.length ?? 0,
    hazard: mapx?.floorHazard ?? null,
    corr: mapx?.corrections?.length ?? 0,
    stuck: snap?.interaction?.stuckInRoomTicks ?? 0,
    rooms: mapx?.roomsExplored ?? 0,
    boss: boss ? `${boss.bossName}/${boss.role}/${boss.ammoLabel}${boss.windowOpen ? '/WIN' : ''}/dmg${boss.damageDealt}` : null,
    bossName: boss?.bossName ?? null,
    bossRole: boss?.role ?? null,
    bossMayFire: boss?.mayFire ?? false,
    bossNoDamageShots: boss?.consecutiveNoDamageShots ?? 0,
    bossForceMissile: boss?.forceMissile ?? false,
    bossDryFireRetreat: boss?.dryFireRetreat ?? false,
    bossDamageDealt: boss?.damageDealt ?? 0,
    bossShot: Boolean(wram?.valid && keys.includes(wram.controls.shoot)),
    bossHpTotal: boss && wram?.valid ? wram.enemies.reduce((sum, enemy) => sum + enemy.hp, 0) : null,
    cd: wram?.valid && wram.countdownActive ? wram.countdownSeconds : null,
  };
  jsonlBuf += JSON.stringify(rec) + '\n';

  if (tick % 60 === 0) {
    fs.appendFileSync(jsonlPath, jsonlBuf);
    fs.appendFileSync(eventsPath, eventsBuf);
    jsonlBuf = '';
    eventsBuf = '';
    const wallS = (Date.now() - startedWall) / 1000;
    const gameS = gameplayFrameIdx / 60;
    process.stdout.write(
      `[tick ${tick}] game=${gameS.toFixed(0)}s wall=${wallS.toFixed(1)}s x${(gameS / wallS).toFixed(1)} ` +
        `mode=${rec.mode} keys=${rec.keys} hp=${rec.hp}/${rec.hpMax} room=${rec.room} x=${rec.x} ` +
        `dec=${(decisionMsTotal / tick).toFixed(2)}ms :: ${(rec.reason || '').slice(0, 90)}\n`,
    );
  }
}

fs.appendFileSync(jsonlPath, jsonlBuf);
fs.appendFileSync(eventsPath, eventsBuf);

// final state dump for the report
const finalPeek = wramPeek();
const summary = {
  ...runLog,
  ticks: tick,
  frames: gameplayFrameIdx,
  gameSeconds: Math.round(gameplayFrameIdx / 60),
  wallSeconds: Math.round((Date.now() - startedWall) / 1000),
  avgDecisionMs: Math.round((decisionMsTotal / tick) * 100) / 100,
  deaths,
  phase,
  menu: {
    stage: menuFlow.stage,
    specialOptionsOn: menuFlow.specialVisited.size,
    complete: menuFlow.specialVisited.size === 8 && phase === 'RUN',
  },
  finalPeek,
  selfCorrections: agent.exportSelfCorrections(),
  // só existe quando FORCE_COUNTDOWN_AFTER foi usado — é a prova de que o agente viu o contador do
  // hardware real, não um World de teste
  forcedCountdown: FORCE_CD_AFTER > 0 ? { afterTick: FORCE_CD_AFTER, seconds: FORCE_CD_SECONDS } : null,
};
fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
process.stdout.write('\n' + JSON.stringify(summary, null, 2) + '\n');
if (!summary.menu.complete) process.exitCode = 1;
