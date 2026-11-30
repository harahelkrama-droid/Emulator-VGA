// IA RetroPlay: agente de Q-learning que joga Super Metroid headless.
//
// Visão: estado do jogo extraído da RAM (posição do jogador no WRAM) +
// direção do último movimento + recursos (energia/mísseis/supers/PB/Morfosfera)
// lidos pelo sensor WRAM. Ações: 15 combinações de botões, incluindo
// DOWN+B (Morfosfera), SELECT (troca de slot) e START (mapa), como o jogador
// humano do vídeo de referência. Recompensa (em train-ai.mjs): exploração,
// coleta de itens, sobrevivência em HP baixo, tática de chefe e retorno ao
// objetivo após desvio.
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import {
  readResources,
  readEnemies,
  nearestEnemy,
  WRAM,
} from "./wramSensor.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
export const ROM = path.join(ROOT, "public/games/Super Metroid.sfc");

// Offsets de posição achados por probe de diferença de RAM (probe-memory.mjs)
const OFF_X = 0x01fd9; // 2 bytes LE
const OFF_Y = 0x01fdb; // 2 bytes LE
const RAM_READ_OFFSET = 0x01fd0;
const RAM_READ_LEN = 16;

// Leitura com endereçamento absoluto: o core devolve bytes a partir do offset
// pedido, então montamos um buffer onde o byte i corresponde ao endereço i.
function absoluteBlock(host, offset, len) {
  const raw = host.readMemory("system_ram", offset, len);
  const full = new Uint8Array(offset + len);
  full.set(raw, offset);
  return full;
}

const RES_OFFSET = 0x0780;
const RES_LEN = 0x0900;
const ENEMY_OFFSET = WRAM.enemyBase;
const ENEMY_LEN = WRAM.enemySlots * WRAM.enemySlotSize;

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

  /** Recursos do HUD: HP, mísseis, supers, PB, reserva, itens, slot, timer. */
  readResources() {
    const ram = absoluteBlock(this.host, RES_OFFSET, RES_LEN);
    return readResources(ram);
  }

  /** Inimigos vivos da sala atual (para kite/tiro no chefe). */
  readEnemies() {
    const ram = absoluteBlock(this.host, ENEMY_OFFSET, ENEMY_LEN);
    return readEnemies(ram);
  }

  nearestEnemy(samusX, samusY) {
    return nearestEnemy(this.readEnemies(), samusX, samusY);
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
    this.q = new Map(); // "x,y,dir" -> Float32Array(ACTIONS.length)
    this.stateCount = 0;
  }

  key(tileX, tileY, dir) {
    this.stateCount = Math.max(this.stateCount, this.q.size + 1);
    return `${tileX},${tileY},${dir}`;
  }

  qFor(state) {
    const k = this.key(state.tileX, state.tileY, state.dir);
    if (!this.q.has(k)) this.q.set(k, new Float32Array(ACTIONS.length));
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

// 15 ações: mapeamento humano do vídeo — tiro (a), pulo/run (b), corrida+pulo,
// recuar atirando, Morfosfera DOWN+B, troca de slot SELECT, pulo mirando em
// cima, START para consultar o mapa.
export const ACTIONS = [
  { up: true },               // 0
  { down: true },             // 1
  { left: true },             // 2
  { right: true },           // 3
  { a: true },                // 4 tiro
  { b: true },                // 5 pulo / run
  { x: true },                // 6
  { y: true },                // 7
  { right: true, b: true },   // 8 corrida + salto
  { left: true, a: true },    // 9 recuar atirando (kite)
  { down: true, b: true },    // 10 Morfosfera / rolamento
  { select: true },           // 11 trocar slot de arma
  { up: true, b: true },      // 12 salto mirando para cima
  {},                         // 13 parado
  { start: true },            // 14 mapa / menu
];

export const ACTION_NAMES = ACTIONS.map((a, i) => {
  if (a.select) return "select";
  if (a.start) return "start";
  if (a.down && a.b) return "morph(down+b)";
  if (a.left && a.a) return "back-fire";
  if (a.right && a.b) return "run-jump";
  if (a.up && a.b) return "up-jump";
  return Object.keys(a)[0] ?? "idle";
});

export function savePolicy(agent, filePath) {
  const obj = {};
  for (const [k, v] of agent.q) obj[k] = Array.from(v);
  writeFileSync(filePath, JSON.stringify(obj));
}

export function loadPolicy(filePath) {
  const agent = new QLearningAgent({ eps: 0 });
  const obj = JSON.parse(readFileSync(filePath, "utf8"));
  for (const k of Object.keys(obj)) {
    // Compatibilidade: políticas antigas tinham vetor de 12 ações;
    // novas ações (morph/select/up-jump) nascem com Q=0.
    const old = obj[k];
    const row = Float32Array.from({ length: ACTIONS.length }, (_, i) => old[i] ?? 0);
    agent.q.set(k, row);
  }
  return agent;
}
