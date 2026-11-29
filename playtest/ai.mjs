// IA RetroPlay: agente de Q-learning que joga Super Metroid headless.
//
// Visão: estado do jogo extraído da RAM (posição do jogador no WRAM) +
// direção do último movimento. Ações: 12 combinações de botões do controlador.
// Recompensa: bônus por visitar novos mapas (exploração), penalidade por
// passos sem progresso. Treinado com epsilon-greedy.
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
export const ROM = path.join(ROOT, "public/games/Super Metroid.sfc");

// Offsets WRAM do jogador (achados por probe de diferença de RAM)
const OFF_X = 0x01fd9; // 2 bytes LE
const OFF_Y = 0x01fdb; // 2 bytes LE
const RAM_READ_OFFSET = 0x01fd0;
const RAM_READ_LEN = 16;

export class GameEnv {
  constructor() {
    this.host = new LibretroHost();
    this.coreLoaded = false;
  }

  async boot() {
    await this.host.loadCore(platform.core.jsPath, platform.core.wasmPath);
    await this.host.loadMedia({ platform: "snes", path: ROM });
    this.coreLoaded = true;
    this.host.stepFrames(120); // state inicial estável
  }

  async resetEpisode() {
    this.host.hardReset();
    this.host.stepFrames(120);
  }

  readPlayer() {
    const ram = this.host.readMemory("system_ram", RAM_READ_OFFSET, RAM_READ_LEN);
    const ox = OFF_X - RAM_READ_OFFSET;
    const oy = OFF_Y - RAM_READ_OFFSET;
    return {
      x: (ram[ox] << 8) | ram[ox + 1],
      y: (ram[oy] << 8) | ram[oy + 1],
    };
  }

  step(action) {
    this.host.setInput({ ports: [action] });
    this.host.stepFrames(1);
  }

  // Roda n frames com a entrada atual já configurada (sem tocar na RAM).
  stepFrames(n) {
    this.host.stepFrames(n);
  }

  screenshot() {
    return this.host.screenshot();
  }

  get frameCount() {
    return this.host.getStatus().frameCount;
  }
}

export class QLearningAgent {
  constructor({ tileSize = 16, gamma = 0.95, alpha = 0.2, eps = 0.3 } = {}) {
    this.tileSize = tileSize;
    this.gamma = gamma;
    this.alpha = alpha;
    this.eps = eps;
    this.q = new Map(); // "x,y,dir" -> Float32Array(12)
    this.stateCount = 0;
  }

  key(tileX, tileY, dir) {
    this.stateCount = Math.max(this.stateCount, this.q.size + 1);
    return `${tileX},${tileY},${dir}`;
  }

  qFor(state) {
    const k = this.key(state.tileX, state.tileY, state.dir);
    if (!this.q.has(k)) this.q.set(k, new Float32Array(12));
    return [k, this.q.get(k)];
  }

  discretize(pos, prevPos) {
    const tileX = Math.floor(pos.x / this.tileSize);
    const tileY = Math.floor(pos.y / this.tileSize);
    let dir = "idle";
    if (prevPos) {
      const dx = pos.x - prevPos.x;
      const dy = pos.y - prevPos.y;
      if (Math.abs(dx) >= Math.abs(dy)) dir = dx > 0 ? "E" : "W";
      else if (Math.abs(dy) > 0) dir = dy > 0 ? "S" : "N";
    }
    return { tileX, tileY, dir };
  }

  act(state, train = true) {
    const [, qv] = this.qFor(state);
    if (train && Math.random() < this.eps) {
      return Math.floor(Math.random() * qv.length);
    }
    let best = 0;
    for (let i = 1; i < qv.length; i++) if (qv[i] > qv[best]) best = i;
    return best;
  }

  learn(state, action, reward, nextState) {
    const [, qv] = this.qFor(state);
    const [, qvNext] = this.qFor(nextState);
    let bestNext = -Infinity;
    for (let i = 0; i < qvNext.length; i++) bestNext = Math.max(bestNext, qvNext[i]);
    qv[action] += this.alpha * (reward + this.gamma * bestNext - qv[action]);
  }
}

export const ACTIONS = [
  { up: true },
  { down: true },
  { left: true },
  { right: true },
  { a: true },
  { b: true },
  { x: true },
  { y: true },
  { right: true, b: true },
  { left: true, a: true },
  {},
  { start: true },
];

export function savePolicy(agent, filePath) {
  const obj = {};
  for (const [k, v] of agent.q) obj[k] = Array.from(v);
  writeFileSync(filePath, JSON.stringify(obj));
}

export function loadPolicy(filePath) {
  const agent = new QLearningAgent({ eps: 0 });
  const obj = JSON.parse(readFileSync(filePath, "utf8"));
  for (const k of Object.keys(obj)) agent.q.set(k, Float32Array.from(obj[k]));
  return agent;
}
