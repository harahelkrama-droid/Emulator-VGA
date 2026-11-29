// Jogo da IA: roda o Super Metroid headless usando a política treinada
// (Q-learning, eps=0 → greedy) por MINUTES de jogo, salvando screenshots e
// um relatório de desempenho (novos mapas explorados, distância percorrida).
import { GameEnv, ACTIONS, loadPolicy } from "./ai.mjs";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "out");
const SHOTS = path.join(OUT, "shots-ai");
mkdirSync(SHOTS, { recursive: true });

const FPS = 60;
const MINUTES = 3;                  // partida de demonstração da IA
const TOTAL_FRAMES = FPS * 60 * MINUTES;
const SHOT_EVERY = FPS * 20;        // screenshot a cada 20 s
const DECISION_EVERY = 15;          // frame skipping (igual ao treino)

const env = new GameEnv();
await env.boot();
console.log("Core carregado — iniciando partida da IA");

const agent = loadPolicy(path.join(__dirname, "policy.json"));
console.log(`Política carregada: ${agent.q.size} estados aprendidos`);

const visited = new Set();
let prevPos = null;
let startPos = null;
let totalNewTiles = 0;
let frame = 0;
let decisions = 0;
const t0 = Date.now();

env.host.setInput({ ports: [{}] });

while (frame < TOTAL_FRAMES) {
  if (frame % DECISION_EVERY === 0) {
    const pos = env.readPlayer();
    if (!startPos) startPos = pos;
    const state = agent.discretize(pos, prevPos);
    prevPos = pos;

    const actionIdx = agent.act(state, false); // greedy
    env.host.setInput({ ports: [ACTIONS[actionIdx]] });
    env.stepFrames(DECISION_EVERY);
    frame += DECISION_EVERY;
    decisions++;

    const tileKey = `${state.tileX},${state.tileY}`;
    if (!visited.has(tileKey)) {
      visited.add(tileKey);
      totalNewTiles++;
    }
  } else {
    env.stepFrames(1);
    frame += 1;
  }

  if (frame % SHOT_EVERY === 0) {
    const shot = env.screenshot();
    writeFileSync(path.join(SHOTS, `ai-${String(frame).padStart(6, "0")}.png`), Buffer.from(shot.pngBase64, "base64"));
  }

  if (frame % (FPS * 30) === 0 && frame > 0) {
    appendFileSync(path.join(OUT, "ai-log.txt"), `f=${frame} tilesExplorados=${visited.size} wall=${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
    console.log(`f=${frame} tiles=${visited.size} wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

const summary = {
  mode: "Q-learning greedy (policy.json)",
  gameMinutes: MINUTES,
  frames: TOTAL_FRAMES,
  decisions,
  tilesExplored: visited.size,
  totalNewTiles,
  wallSeconds: ((Date.now() - t0) / 1000).toFixed(1),
  startPosition: startPos,
  finalPosition: prevPos,
};
writeFileSync(path.join(OUT, "ai-summary.json"), JSON.stringify(summary, null, 2));
console.log("Partida da IA concluída:", JSON.stringify(summary));
process.exit(0);
