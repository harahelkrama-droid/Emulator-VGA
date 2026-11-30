// Jogatina headless com política heurística inspirada no jogador humano:
// sempre avançar para a fronteira menos explorada; se HP cair, virar kite
// defensivo (pulo + tiro/recuo); inimigo perto atira; travamento quebra com
// pulo/Morfosfera e consulta ao mapa (START); coleta itens e troca slot
// ocasionalmente. Roda por MINUTES (padrão 10) com screenshots e telemetria
// de comportamento (itens, HP baixo, morfo, slot, fuga, combate).
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import { ACTIONS, ACTION_NAMES } from "./ai.mjs";
import {
  ResourceTelemetry,
  ExplorationMemory,
  hasMorphBall,
  readResources,
  readEnemies,
  nearestEnemy,
} from "./wramSensor.mjs";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ROM = path.join(ROOT, "public/games/Super Metroid.sfc");
const OUT = path.join(__dirname, "out");
const SHOTS = path.join(OUT, "shots");
mkdirSync(SHOTS, { recursive: true });

const FPS = 60;
const MINUTES = Number(process.env.MINUTES || 10);
const TOTAL_FRAMES = FPS * 60 * MINUTES;
const SHOT_EVERY = FPS * 15;
const LOG_EVERY = FPS * 30;
const DECISION_EVERY = 30; // ~0,5 s por decisão

const host = new LibretroHost();
await host.loadCore(platform.core.jsPath, platform.core.wasmPath);
await host.loadMedia({ platform: "snes", path: ROM });
console.log(`Jogatina heurística: ${MINUTES} min de jogo = ${TOTAL_FRAMES} frames`);

function readPlayer() {
  const ram = host.readMemory("system_ram", 0x01fd0, 16);
  return {
    x: (ram[0x1fd9 - 0x1fd0] << 8) | ram[0x1fda - 0x1fd0],
    y: (ram[0x1fdb - 0x1fd0] << 8) | ram[0x1fdc - 0x1fd0],
  };
}

function readWramResources() {
  const raw = host.readMemory("system_ram", 0x0780, 0x0900);
  const full = new Uint8Array(0x1080);
  full.set(raw, 0x0780);
  return readResources(full);
}

function readNearestEnemy(pos) {
  const raw = host.readMemory("system_ram", 0x0f78, 0x800);
  const full = new Uint8Array(0x1778);
  full.set(raw, 0x0f78);
  return nearestEnemy(readEnemies(full), pos.x, pos.y);
}

// Política humana: prioridade fuga > HP baixo > inimigo > travamento > fronteira.
function chooseAction({ res, enemy, mem, decision, pos }) {
  if (res.countdownActive) return [3, 8, 3, 5][decision % 4]; // direita / corrida-pulo / pulo
  const ratio = res.maxHealth > 0 ? res.health / res.maxHealth : 1;
  if (ratio > 0 && ratio < 0.3) return [9, 5, 4, 8][decision % 4]; // recuar atirando, pulo, tiro, corrida-pulo
  if (enemy && enemy.dist < 64) return decision % 3 === 0 ? 5 : 4; // esquiva ou tiro
  if (mem.stagnant(18)) {
    if (hasMorphBall(res) && decision % 3 === 0) return 10; // DOWN+B nos dutos
    if (decision % 6 === 0) return 14; // START: consulta o mapa e repõe a rota
    return 5; // pulo quebra o loop
  }
  if (hasMorphBall(res) && decision % 35 === 0) return 10;
  if (decision % 45 === 0) return 11; // SELECT: troca de slot como o humano faz no combate
  if (decision % 9 === 0) return 4; // tiro de prevenção
  switch (mem.frontierDir(pos)) {
    case "r": return decision % 5 === 4 ? 8 : 3;
    case "l": return 2;
    case "d": return 1;
    case "u": return 0;
    default: return 3;
  }
}

const telemetry = new ResourceTelemetry();
const mem = new ExplorationMemory(16);
const visited = new Set();
const histogram = ACTION_NAMES.map(() => 0);
let prevRes = readWramResources();
let prevPos = null;
let returnedHome = 0;
let frame = 0;
let decision = 0;
let posLog = [];
const t0 = Date.now();

host.setInput({ ports: [{}] });

while (frame < TOTAL_FRAMES) {
  if (frame % DECISION_EVERY === 0) {
    const pos0 = readPlayer();
    const res0 = prevRes;
    const enemy = readNearestEnemy(pos0);
    const actionIdx = chooseAction({ res: res0, enemy, mem, decision, pos: pos0 });
    const action = ACTIONS[actionIdx];
    host.setInput({ ports: [action] });
    host.stepFrames(DECISION_EVERY);
    frame += DECISION_EVERY;

    const pos1 = readPlayer();
    const res1 = readWramResources();
    const events = telemetry.observe(res0, res1, decision, action, enemy);
    for (const ev of events) {
      if (ev.kind.endsWith("pickup") || ev.kind.endsWith("tank") || ev.kind === "morph") mem.recordPickup();
    }
    const note = mem.note(pos1);
    visited.add(`${Math.floor(pos1.x / 16)},${Math.floor(pos1.y / 16)}`);
    if (mem.returnTile && note.isNew) { mem.returnTile = null; returnedHome++; }
    histogram[actionIdx]++;
    prevPos = pos1;
    prevRes = res1;
    decision++;
  } else {
    host.stepFrames(1);
    frame++;
  }

  if (frame % SHOT_EVERY === 0) {
    const shot = host.screenshot();
    writeFileSync(path.join(SHOTS, `shot-${String(frame).padStart(6, "0")}.png`), Buffer.from(shot.pngBase64, "base64"));
  }

  if (frame % LOG_EVERY === 0) {
    const s = readPlayer();
    posLog.push({ frame, x: s.x, y: s.y });
    appendFileSync(path.join(OUT, "session-log.txt"),
      `f=${frame} (${(frame / FPS).toFixed(0)}s jogo) x=${s.x} y=${s.y} pickups=${telemetry.pickupTotal} wall=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
    console.log(`f=${frame} x=${s.x} y=${s.y} pickups=${telemetry.pickupTotal} wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

const summary = {
  mode: "heurística humana (fronteira, kite HP baixo, morfo, slot, mapa)",
  minutes: MINUTES,
  frames: frame,
  decisions: decision,
  tilesExplored: visited.size,
  returnedHome,
  actionHistogram: Object.fromEntries(ACTION_NAMES.map((name, i) => [name, histogram[i]])),
  behavior: telemetry.toJSON(),
  shotsSaved: Math.floor(frame / SHOT_EVERY),
  finalPosition: posLog[posLog.length - 1] ?? prevPos,
  positionsSampled: posLog.length,
  wallSeconds: (Date.now() - t0) / 1000,
};
writeFileSync(path.join(OUT, "session-summary.json"), JSON.stringify(summary, null, 2));
console.log("Resumo:", JSON.stringify({ decisions: decision, tiles: visited.size, pickups: summary.behavior.pickupTotal, minHp: summary.behavior.minHealth }));
console.log(`Jogatina de ${MINUTES} minutos concluída ✅`);
process.exit(0);
