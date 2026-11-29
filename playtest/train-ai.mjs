// Treina a IA RetroPlay: Q-learning sobre estado (tile do mapa + direção),
// com frame skipping: uma decisão a cada SKIP frames, um único setInput por
// decisão e os frames rodados de uma vez (leitura de RAM só na decisão).
// Salva a política em playtest/policy.json e um relatório de treino.
import { GameEnv, QLearningAgent, ACTIONS, savePolicy } from "./ai.mjs";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "out");
mkdirSync(OUT, { recursive: true });

const EPISODES = 40;         // episódios de treinamento (versátil e rápido)
const FRAMES_PER_EP = 120;   // 2 s de jogo por episódio
const SKIP = 15;             // frames por decisão (frame skipping)

const env = new GameEnv();
await env.boot();
console.log(`Core carregado — iniciando treino (skip=${SKIP} frames/decisão)`);

const agent = new QLearningAgent({ gamma: 0.95, alpha: 0.2, eps: 0.3, tileSize: 16 });

let totalSteps = 0;
let totalNewTiles = 0;
const history = [];
const t0 = Date.now();

for (let ep = 1; ep <= EPISODES; ep++) {
  await env.resetEpisode();
  const visited = new Set();
  let prevPos = null;
  let epNewTiles = 0;
  let epReward = 0;

  // Número de decisões no episódio
  const decisions = Math.floor(FRAMES_PER_EP / SKIP);
  for (let d = 0; d < decisions; d++) {
    const pos = env.readPlayer();
    const state = agent.discretize(pos, prevPos);

    const actionIdx = agent.act(state, true);
    env.host.setInput({ ports: [ACTIONS[actionIdx]] });
    env.stepFrames(SKIP);

    const nextPos = env.readPlayer();
    const nextState = agent.discretize(nextPos, pos);

    // Recompensa: progresso forte (distância) + penalidade por ficar parado
    // + bônus por novo mapa. Força a IA a se mover de verdade.
    const moved = Math.abs(nextPos.x - pos.x) + Math.abs(nextPos.y - pos.y);
    let reward = moved * 0.5 - 0.05;
    if (moved === 0) reward -= 2; // penalidade por ação sem movimento
    const tileKey = `${nextState.tileX},${nextState.tileY}`;
    if (!visited.has(tileKey)) {
      visited.add(tileKey);
      epNewTiles++;
      reward += 10;
    }

    agent.learn(state, actionIdx, reward, nextState);
    epReward += reward;
    totalSteps++;
    prevPos = nextPos;
  }

  totalNewTiles += epNewTiles;
  if (ep % 10 === 0) {
    const wall = ((Date.now() - t0) / 1000).toFixed(1);
    history.push({ episode: ep, newTiles: epNewTiles, reward: epReward.toFixed(1), states: agent.q.size, wall });
    appendFileSync(path.join(OUT, "train-log.txt"), `ep=${ep} newTiles=${epNewTiles} reward=${epReward.toFixed(1)} states=${agent.q.size} wall=${wall}s\n`);
    console.log(`ep=${ep}/${EPISODES} newTiles=${epNewTiles} states=${agent.q.size} wall=${wall}s`);
  }
}

savePolicy(agent, path.join(__dirname, "policy.json"));

const summary = {
  episodes: EPISODES,
  framesPerEpisode: FRAMES_PER_EP,
  skipFrames: SKIP,
  totalSteps,
  totalNewTiles,
  avgNewTilesPerEpisode: (totalNewTiles / EPISODES).toFixed(2),
  statesLearned: agent.q.size,
  wallSeconds: ((Date.now() - t0) / 1000).toFixed(1),
  finalHistory: history,
};
writeFileSync(path.join(OUT, "train-summary.json"), JSON.stringify(summary, null, 2));
console.log("Treino concluído:", JSON.stringify(summary));
console.log("Política salva: playtest/policy.json");
process.exit(0);
