import { GameEnv, QLearningAgent, ACTIONS, savePolicy, configureMenu } from "./ai.mjs";
import { ResourceTelemetry, ExplorationMemory, hasMorphBall, healthRatio } from "./wramSensor.mjs";
import { mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "out");
mkdirSync(OUT, { recursive: true });

const EPISODES = Number(process.env.EPISODES || 20);
// Mais frames por episódio = mais decisões de treino (120 frames = só 8 decisões
// com SKIP=15). 1800 frames = 120 decisões/episódio. SKIP mantido em 15.
const FRAMES_PER_EP = Number(process.env.FRAMES_PER_EP || 1800);
const SKIP = 15;

const env = new GameEnv();
await env.boot();

// Configurar menu (Language=PT-BR, Mode=Super NG+) antes de treinar. As
// opções sao salvas pelo jogo, entao persistem nos resets de treino.
const menuRes = await configureMenu(env);
console.log(`Menu: ${menuRes.ok ? "PT-BR + Super configurado" : "nao confirmado (continuando)"}`);
console.log(`Core carregado — treino (skip=${SKIP})`);

const agent = new QLearningAgent({ gamma: 0.95, alpha: 0.2, eps: 0.3, tileSize: 16 });
const telemetry = new ResourceTelemetry();
const mem = new ExplorationMemory(16);
let totalSteps = 0,
  totalNewTiles = 0;
const t0 = Date.now();

const DEFENSIVE = (a) => Boolean(a.b || a.a || (a.left && a.a));

// Garante que o jogo está iniciado (configureMenu tentou; se não, tenta
// escapar do título/cutscene como o watchdog do servidor).
if (!menuRes.started) {
  await env.tap({ start: true }, 8);
  await env.tap({ a: true }, 8);
  await env.idle(500);
}

for (let ep = 1; ep <= EPISODES; ep++) {
  // NAO reseta para o título: o reset volta para a tela de título e a IA
  // treinaria sem jogar. Cada episódio é uma fatia de tempo de jogo contínuo.
  const visited = new Set();
  let prevPos = null;
  let prevRes = env.readResources();
  let prevEnemyHp = 0;
  let prevEnemyDist = 0;
  let epNewTiles = 0;
  let epReward = 0;
  const decisions = Math.floor(FRAMES_PER_EP / SKIP);

  for (let d = 0; d < decisions; d++) {
    const pos0 = env.readPlayer();
    const res0 = env.readResources();
    const enemy0 = env.nearestEnemy(pos0.x, pos0.y);
    const state = agent.discretize(pos0, prevPos, res0.roomId, enemy0);
    let actionIdx = agent.act(state, true);
    // Estados inéditos retornam -1 (sem Q): explora com ação aleatória.
    if (actionIdx < 0) actionIdx = Math.floor(Math.random() * ACTIONS.length);
    let action = ACTIONS[actionIdx];
    if (mem.stagnant(24) && Math.random() < 0.5) {
      actionIdx = Math.random() < 0.5 ? 5 : 10;
      action = ACTIONS[actionIdx];
    }
    env.host.setInput({ ports: [action] });
    env.stepFrames(SKIP);
    const pos1 = env.readPlayer();
    const res1 = env.readResources();
    const enemy = env.nearestEnemy(pos1.x, pos1.y);
    mem.note(pos1); // alimenta o ExplorationMemory (sem isso stagnant() é sempre false)
    const nextState = agent.discretize(pos1, pos0, res1.roomId, enemy);
    const moved = Math.abs(pos1.x - pos0.x) + Math.abs(pos1.y - pos0.y);

    let reward = moved * 0.5 - 0.05;
    if (moved === 0) reward -= 2;

    // X-Fusion (guia do vídeo): derrotar bosses. Inimigos de HP alto são
    // bosses/SA-X. Recompensa dano causado e abate.
    if (enemy) {
      const wasBoss = enemy.hp >= 200;
      const hpDrop = Math.max(0, prevEnemyHp - enemy.hp);
      if (wasBoss && hpDrop > 0) reward += 3 * Math.min(30, hpDrop); // dano no boss
      if (wasBoss && prevEnemyHp > 0 && enemy.hp === 0) reward += 60; // boss abatido
      if (wasBoss && enemy.dist > prevEnemyDist + 4) reward += 4; // se afastando de boss
    }

    const tileKey = `${nextState.tileX},${nextState.tileY}`;
    if (!visited.has(tileKey)) {
      visited.add(tileKey);
      epNewTiles++;
      reward += 10;
    }

    const events = telemetry.observe(prevRes, res1, totalSteps, action, enemy);
    let pickupKind = null;
    for (const ev of events) {
      if (ev.kind === "missile-pickup" || ev.kind === "missile-tank") {
        reward += 25;
        pickupKind = ev.kind;
      }
      if (ev.kind === "super-pickup" || ev.kind === "super-tank") {
        reward += 25;
        pickupKind = ev.kind;
      }
      if (ev.kind === "pb-pickup" || ev.kind === "pb-tank") {
        reward += 25;
        pickupKind = ev.kind;
      }
      if (ev.kind === "energy-tank") {
        reward += 30;
        pickupKind = ev.kind;
      }
      if (ev.kind === "reserve-tank") {
        reward += 30;
        pickupKind = ev.kind;
      }
      if (ev.kind === "morph" || ev.kind === "ability") {
        reward += 35;
        pickupKind = ev.kind;
      }
      if (ev.kind === "damage") reward -= 1.5 * Math.min(50, ev.prev - ev.cur);
      if (ev.kind === "recover") reward += 0.5 * (ev.cur - ev.prev);
    }
    if (pickupKind) mem.recordPickup();

    if (mem.returnTile) {
      const d0 = mem.returnDistance(pos0);
      const d1 = mem.returnDistance(pos1);
      if (d0 !== null && d1 !== null) reward += (d0 - d1) * 0.8;
    }

    const ratio = healthRatio(res1);
    if (ratio < 0.25 && res1.maxHealth > 0) reward += DEFENSIVE(action) ? 1.5 : -1.2;

    if (enemy && enemy.hp >= 200) {
      if (action.b) reward += 2;
      if (action.a) reward += 2;
      if ((action.right || action.left) && !action.b && !action.a) reward -= 1;
    } else if (enemy && enemy.dist < 64) {
      if (action.a) reward += 3;
    }

    if (res1.countdownActive) reward += moved * 1.5;

    // X-Fusion (guia do vídeo): fuga do SA-X. Quando a contagem regressiva
    // esta ativa e o inimigo proximo tem HP alto, o SA-X esta perseguindo.
    // Recompensa se a distância cresce e penaliza se diminui / se aproxima.
    if (res1.countdownActive && enemy && enemy.hp >= 200) {
      const distDelta = (enemy.dist - prevEnemyDist); // >0 = se afastou
      reward += distDelta * 0.8;
      if (distDelta < 0) reward -= 2.5; // se aproximou do SA-X
      // fugir: correr/movimento afastado é bom; voltar é ruim
      if (action.right || action.left || action.up || action.down) reward += 1.5;
      if (mem.stagnant(12)) reward -= 4;
    }

    if (hasMorphBall(res1) && action.down && action.b) reward += 2;
    if (action.select) reward += res1.selectedHudItem !== prevRes.selectedHudItem ? 1.5 : -0.4;
    if (mem.stagnant(24)) reward -= 3;

    // X-Fusion: progressao de salas/setores (avancar = recompensa)
    if (res1.roomId !== prevRes.roomId && res1.roomId !== 0) reward += 6;
    if (res1.areaIndex !== prevRes.areaIndex && res1.areaIndex !== 0) reward += 25;

    // X-Fusion: evitar SA-X (inimigos de HP alto) proximos sem defesa
    if (enemy && enemy.hp >= 200 && enemy.dist < 80) {
      if (!DEFENSIVE(action)) reward -= 4;
    }

    // Armazena o estado do inimigo proximo para o proximo tick.
    prevEnemyHp = enemy ? enemy.hp : 0;
    prevEnemyDist = enemy ? enemy.dist : 0;

    agent.learn(state, actionIdx, reward, nextState);
    epReward += reward;
    totalSteps++;
    prevPos = pos1;
    prevRes = res1;
  }
  totalNewTiles += epNewTiles;

  if (ep % 5 === 0 || ep === EPISODES) {
    const wall = ((Date.now() - t0) / 1000).toFixed(1);
    appendFileSync(path.join(OUT, "train-log.txt"), `ep=${ep} newTiles=${epNewTiles} reward=${epReward.toFixed(1)} states=${agent.q.size} wall=${wall}s\n`);
    console.log(`ep=${ep}/${EPISODES} newTiles=${epNewTiles} states=${agent.q.size} wall=${wall}s`);
  }
}

savePolicy(agent, path.join(__dirname, "policy.json"));
console.log("Treino concluído:", JSON.stringify({ steps: totalSteps, states: agent.q.size, pickups: telemetry.pickupTotal }));
console.log("Política salva: playtest/policy.json");
process.exit(0);
