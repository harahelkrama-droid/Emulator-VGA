// Treina a IA RetroPlay: Q-learning sobre estado (tile do mapa + direção),
// com reward shaping inspirado no jogador humano do vídeo de referência:
//
//  * Coleta de itens: bônus forte ao detectar aumento de mísseis/supers/PB,
//    tanque de energia, reserva ou Morfosfera (sensor WRAM).
//  * Objetivo sempre à frente: bônus por ladrilho novo, viés de fronteira e
//    penalidade de loop; após coleta, reward por voltar ao waypoint principal.
//  * Sobrevivência de chefe: HP baixo vira modo defensivo (pulo + tiro), dano
//    penaliza, inimigo de vida alta (chefe) premia kite (pulo/recuar atirando).
//  * Fuga com contador: movimento é reforçado quando o timer de fuga está ativo.
//  * Equipamento: DOWN+B (Morfosfera) é recomposto quando adquirida; SELECT
//    troca de slot com recompensa ao efetivar a troca.
//
// Salva a política em playtest/policy.json e um relatório de treino com a
// telemetria de comportamento (itens, HP baixo, morfo, slot, fuga, combate).
import { GameEnv, QLearningAgent, ACTIONS, ACTION_NAMES, savePolicy } from "./ai.mjs";
import {
  ResourceTelemetry,
  ExplorationMemory,
  hasMorphBall,
  healthRatio,
} from "./wramSensor.mjs";
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "out");
mkdirSync(OUT, { recursive: true });

const EPISODES = Number(process.env.EPISODES || 40);
const FRAMES_PER_EP = Number(process.env.FRAMES_PER_EP || 120);
const SKIP = 15; // frames por decisão (frame skipping)

const env = new GameEnv();
await env.boot();
console.log(`Core carregado — treino com reward shaping humano (skip=${SKIP})`);

const agent = new QLearningAgent({ gamma: 0.95, alpha: 0.2, eps: 0.3, tileSize: 16 });
const telemetry = new ResourceTelemetry();
const mem = new ExplorationMemory(16);

let totalSteps = 0;
let totalNewTiles = 0;
let returnedHome = 0;
let actionHistogram = ACTION_NAMES.map(() => 0);
const history = [];
const t0 = Date.now();

const DEFENSIVE = (a) => Boolean(a.b || a.a || (a.left && a.a));

for (let ep = 1; ep <= EPISODES; ep++) {
  await env.resetEpisode();
  const visited = new Set();
  let prevPos = null;
  let prevRes = env.readResources();
  let epNewTiles = 0;
  let epReward = 0;

  const decisions = Math.floor(FRAMES_PER_EP / SKIP);
  for (let d = 0; d < decisions; d++) {
    const pos0 = env.readPlayer();
    const state = agent.discretize(pos0, prevPos);

    let actionIdx = agent.act(state, true);
    let action = ACTIONS[actionIdx];

    // Anti-loop humano: travado sem ladrilho novo há muito tempo, força
    // exploração (pulo ou Morfosfera) em vez de repetir a mesma entrada.
    if (mem.stagnant(24) && Math.random() < 0.5) {
      actionIdx = Math.random() < 0.5 ? 5 : 10;
      action = ACTIONS[actionIdx];
    }

    env.host.setInput({ ports: [action] });
    env.stepFrames(SKIP);

    const pos1 = env.readPlayer();
    const res1 = env.readResources();
    const nextState = agent.discretize(pos1, pos0);
    const enemy = env.nearestEnemy(pos1.x, pos1.y);

    // --- Recompensa base: progresso + penalidade de parado + ladrilho novo
    const moved = Math.abs(pos1.x - pos0.x) + Math.abs(pos1.y - pos0.y);
    let reward = moved * 0.5 - 0.05;
    if (moved === 0) reward -= 2;

    const memNote = mem.note(pos1);
    const tileKey = `${nextState.tileX},${nextState.tileY}`;
    if (!visited.has(tileKey)) {
      visited.add(tileKey);
      epNewTiles++;
      reward += 10;
    }

    // --- Itens coletados (sensor de recursos) + telemetria humana
    const events = telemetry.observe(prevRes, res1, totalSteps, action, enemy);
    let pickupKind = null;
    for (const ev of events) {
      if (ev.kind === "missile-pickup" || ev.kind === "missile-tank") { reward += 25; pickupKind = ev.kind; }
      if (ev.kind === "super-pickup" || ev.kind === "super-tank") { reward += 25; pickupKind = ev.kind; }
      if (ev.kind === "pb-pickup" || ev.kind === "pb-tank") { reward += 25; pickupKind = ev.kind; }
      if (ev.kind === "energy-tank") { reward += 30; pickupKind = ev.kind; }
      if (ev.kind === "reserve-tank") { reward += 30; pickupKind = ev.kind; }
      if (ev.kind === "morph" || ev.kind === "ability") { reward += 35; pickupKind = ev.kind; }
      if (ev.kind === "damage") reward -= 1.5 * Math.min(50, ev.prev - ev.cur);
      if (ev.kind === "recover") reward += 0.5 * (ev.cur - ev.prev);
    }
    if (pickupKind) mem.recordPickup(); // waypoint de retorno ao fluxo principal

    // Retorno ao objetivo após o desvio de coleta (G8)
    if (mem.returnTile) {
      const d0 = mem.returnDistance(pos0);
      const d1 = mem.returnDistance(pos1);
      if (d0 !== null && d1 !== null) reward += (d0 - d1) * 0.8;
      if (memNote.isNew) { mem.returnTile = null; returnedHome++; }
    }

    // --- Sobrevivência: HP baixo vira kite defensivo (G4)
    const ratio = healthRatio(res1);
    if (ratio < 0.25 && res1.maxHealth > 0) {
      reward += DEFENSIVE(action) ? 1.5 : -1.2;
    }

    // --- Chefe: vida alta premia distância + salto-giro + tiro
    if (enemy && enemy.hp >= 200) {
      if (action.b) reward += 2;
      if (action.a) reward += 2;
      if ((action.right || action.left) && !action.b && !action.a) reward -= 1;
    } else if (enemy && enemy.dist < 64) {
      if (action.a) reward += 3;
    }

    // --- Fuga com contador: prioridade máxima de movimento (G5)
    if (res1.countdownActive) reward += moved * 1.5;

    // --- Morfosfera: DOWN+B recomposto quando o item pertence (G7)
    if (hasMorphBall(res1) && action.down && action.b) reward += 2;

    // --- Slot de arma: SELECT só vale se efetivar troca (G3)
    if (action.select) {
      reward += res1.selectedHudItem !== prevRes.selectedHudItem ? 1.5 : -0.4;
    }

    // --- Loop persistente: penalidade adicional de estagnação
    if (mem.stagnant(24)) reward -= 3;

    agent.learn(state, actionIdx, reward, nextState);
    actionHistogram[actionIdx]++;

    epReward += reward;
    totalSteps++;
    prevPos = pos1;
    prevRes = res1;
  }

  totalNewTiles += epNewTiles;
  if (ep % 10 === 0 || ep === EPISODES) {
    const wall = ((Date.now() - t0) / 1000).toFixed(1);
    history.push({ episode: ep, newTiles: epNewTiles, reward: epReward.toFixed(1), states: agent.q.size, wall });
    appendFileSync(path.join(OUT, "train-log.txt"),
      `ep=${ep} newTiles=${epNewTiles} reward=${epReward.toFixed(1)} states=${agent.q.size} wall=${wall}s\n`);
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
  returnedHome,
  avgNewTilesPerEpisode: (totalNewTiles / EPISODES).toFixed(2),
  statesLearned: agent.q.size,
  wallSeconds: ((Date.now() - t0) / 1000).toFixed(1),
  history: history,
  actionHistogram: Object.fromEntries(ACTION_NAMES.map((name, i) => [name, actionHistogram[i]])),
  behavior: telemetry.toJSON(),
};
writeFileSync(path.join(OUT, "train-summary.json"), JSON.stringify(summary, null, 2));
console.log("Treino concluído:", JSON.stringify({ steps: totalSteps, states: agent.q.size, pickups: summary.behavior.pickupTotal }));
console.log("Política salva: playtest/policy.json");
process.exit(0);
