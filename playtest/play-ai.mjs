// Partida da IA: roda o Super Metroid headless com a política treinada
// (Q-learning greedy, eps=0) e coleta a telemetria de comportamento humano:
// itens coletados por tipo, HP mínimo/ticks baixo, Morfosfera (DOWN+B),
// trocas de slot (SELECT), fog com contador, combate/ kite de chefe e
// retorno ao objetivo após coleta. Relatório em out/ai-summary.json e
// eventos em out/ai-events.jsonl.
import { GameEnv, ACTIONS, ACTION_NAMES, loadPolicy } from "./ai.mjs";
import { ResourceTelemetry, ExplorationMemory } from "./wramSensor.mjs";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "out");
const SHOTS = path.join(OUT, "shots-ai");
mkdirSync(SHOTS, { recursive: true });

const FPS = 60;
const MINUTES = Number(process.env.MINUTES || 3);
const TOTAL_FRAMES = FPS * 60 * MINUTES;
const SHOT_EVERY = FPS * 20;
const DECISION_EVERY = 15; // frame skipping (igual ao treino)

const env = new GameEnv();
await env.boot();
console.log("Core carregado — partida greedy da IA");

const agent = loadPolicy(path.join(__dirname, "policy.json"));
console.log(`Política carregada: ${agent.q.size} estados aprendidos`);

const telemetry = new ResourceTelemetry();
const mem = new ExplorationMemory(16);
const visited = new Set();
const histogram = ACTION_NAMES.map(() => 0);
let prevPos = null;
let prevRes = env.readResources();
let startPos = null;
let returnedHome = 0;
let frame = 0;
let decisions = 0;
const t0 = Date.now();

const eventsPath = path.join(OUT, "ai-events.jsonl");
writeFileSync(eventsPath, "");

env.host.setInput({ ports: [{}] });

while (frame < TOTAL_FRAMES) {
  if (frame % DECISION_EVERY === 0) {
    const pos0 = env.readPlayer();
    if (!startPos) startPos = pos0;
    const state = agent.discretize(pos0, prevPos);

    const actionIdx = agent.act(state, false); // greedy
    const action = ACTIONS[actionIdx];
    env.host.setInput({ ports: [action] });
    env.stepFrames(DECISION_EVERY);
    frame += DECISION_EVERY;
    decisions++;

    const pos1 = env.readPlayer();
    const res1 = env.readResources();
    const enemy = env.nearestEnemy(pos1.x, pos1.y);

    const events = telemetry.observe(prevRes, res1, decisions, action, enemy);
    for (const ev of events) {
      appendFileSync(eventsPath, JSON.stringify(ev) + "\n");
      if (ev.kind.endsWith("pickup") || ev.kind.endsWith("tank") || ev.kind === "morph") mem.recordPickup();
    }

    const memNote = mem.note(pos1);
    const tileKey = `${state.tileX},${state.tileY}`;
    if (!visited.has(tileKey)) visited.add(tileKey);
    if (mem.returnTile && memNote.isNew) {
      mem.returnTile = null;
      returnedHome++;
    }

    histogram[actionIdx]++;
    prevPos = pos1;
    prevRes = res1;
  } else {
    env.stepFrames(1);
    frame += 1;
  }

  if (frame % SHOT_EVERY === 0) {
    const shot = env.screenshot();
    writeFileSync(path.join(SHOTS, `ai-${String(frame).padStart(6, "0")}.png`), Buffer.from(shot.pngBase64, "base64"));
  }

  if (frame % (FPS * 30) === 0 && frame > 0) {
    appendFileSync(path.join(OUT, "ai-log.txt"),
      `f=${frame} tilesExplorados=${visited.size} pickups=${telemetry.pickupTotal} wall=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
    console.log(`f=${frame} tiles=${visited.size} pickups=${telemetry.pickupTotal} wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

const summary = {
  mode: "Q-learning greedy (policy.json) + telemetria humana",
  gameMinutes: MINUTES,
  frames: TOTAL_FRAMES,
  decisions,
  tilesExplored: visited.size,
  returnedHome,
  actionHistogram: Object.fromEntries(ACTION_NAMES.map((name, i) => [name, histogram[i]])),
  behavior: telemetry.toJSON(),
  startPosition: startPos,
  finalPosition: prevPos,
  wallSeconds: ((Date.now() - t0) / 1000).toFixed(1),
};
writeFileSync(path.join(OUT, "ai-summary.json"), JSON.stringify(summary, null, 2));
console.log("Partida da IA concluída:", JSON.stringify({ decisions, tiles: visited.size, pickups: summary.behavior.pickupTotal, minHp: summary.behavior.minHealth }));
process.exit(0);
