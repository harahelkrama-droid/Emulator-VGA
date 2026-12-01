import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { readResources, readEnemies, nearestEnemy, WRAM } from "./wramSensor.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
// X-Fusion ROM completo (Metroid.sfc). Override com a variável XFUSION_ROM.
export const ROM = process.env.XFUSION_ROM || path.join(ROOT, "public/games/Metroid.sfc");

// Samus position: SNES WRAM, little-endian. Offsets canônicos do Super
// Metroid (compatíveis com wramSensor.mjs: samusX=0x0af6, samusY=0x0afa).
const OFF_X = 0x0af6, OFF_Y = 0x0afa;
const RAM_READ_OFFSET = 0x0af0;
const RAM_READ_LEN = 16;

// Reads a SNES WRAM window by reconstructing absolute offsets (the core's
// system_ram base is 0x000000; these 2-byte LE addresses are absolute).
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
    // Super Metroid takes ~360 frames to reach its title screen. Boot long
    // enough that the first streamed frame is already a real image (not black).
    this.host.stepFrames(420);
  }

  async resetEpisode() {
    this.host.hardReset();
    await this.stepFramesAsync(120);
  }

  /** Yield the event loop so the HTTP server keeps serving requests
   *  (/health, /frame, /control, /stream.png) while long operations run. */
  async yield() {
    await new Promise((r) => setTimeout(r, 0));
  }

  /** Step frames in chunks, yielding periodically so the event loop stays
   *  responsive (used by menu configuration / resets — not by the hot loop). */
  async stepFramesAsync(n, chunk = 60) {
    for (let i = 0; i < n; i += chunk) {
      this.host.stepFrames(Math.min(chunk, n - i));
      await this.yield();
    }
  }

  readPlayer() {
    const ram = this.host.readMemory("system_ram", RAM_READ_OFFSET, RAM_READ_LEN);
    const ox = OFF_X - RAM_READ_OFFSET, oy = OFF_Y - RAM_READ_OFFSET;
    // Little-endian (SNES 65816 WRAM): baixo primeiro, depois alto.
    return {
      x: ram[ox] | (ram[ox + 1] << 8),
      y: ram[oy] | (ram[oy + 1] << 8),
    };
  }

  readResources() {
    return readResources(absoluteBlock(this.host, RES_OFFSET, RES_LEN));
  }

  readEnemies() {
    return readEnemies(absoluteBlock(this.host, ENEMY_OFFSET, ENEMY_LEN));
  }

  nearestEnemy(sx, sy) {
    return nearestEnemy(this.readEnemies(), sx, sy);
  }

  step(action) {
    this.host.setInput({ ports: [action] });
    this.host.stepFrames(1);
  }

  /** Holds an action for `hold` frames, then releases (idle) for `hold` frames.
   *  Used for menu navigation: a button "tap" the menu registers per press.
   *  Assíncrono: yield o loop de eventos para o servidor responder a requisições. */
  async tap(action, hold = 4) {
    this.host.setInput({ ports: [action] });
    this.host.stepFrames(hold);
    this.host.setInput({ ports: [{}] });
    this.host.stepFrames(hold);
    await this.yield();
  }

  /** Releases all inputs and advances `frames` frames (menu settling).
   *  Assíncrono: yield o loop de eventos para o servidor responder a requisições. */
  async idle(frames = 4) {
    this.host.setInput({ ports: [{}] });
    this.host.stepFrames(frames);
    await this.yield();
  }

  stepFrames(n) {
    this.host.stepFrames(n);
  }

  // screenshot() returns { width, height, pngBase64 } — a base64 PNG string.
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
    this.q = new Map();
    this.stateCount = 0;
  }

  // Chave inclui roomId + zona do inimigo: evita colisão entre salas que
  // usam coordenadas (x, y) parecidas.
  key(state) {
    this.stateCount = Math.max(this.stateCount, this.q.size + 1);
    return `${state.roomId}:${state.tileX},${state.tileY},${state.dir},${state.enemyZone}`;
  }

  qFor(state) {
    const k = this.key(state);
    if (!this.q.has(k)) this.q.set(k, new Float32Array(ACTIONS.length));
    return [k, this.q.get(k)];
  }

  discretize(pos, prevPos, roomId = 0, enemy = null) {
    const tileX = Math.floor(pos.x / this.tileSize);
    const tileY = Math.floor(pos.y / this.tileSize);
    let dir = "idle";
    if (prevPos) {
      const dx = pos.x - prevPos.x, dy = pos.y - prevPos.y;
      if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) > 0) dir = dx > 0 ? "E" : "W";
      else if (Math.abs(dy) > 0) dir = dy > 0 ? "S" : "N";
    }
    let enemyZone = "none";
    if (enemy && enemy.dist < 140) {
      const side = enemy.dx >= 0 ? "R" : "L";
      enemyZone = enemy.hp >= 200 ? `BOSS_${side}` : `EN_${side}`;
    }
    return { roomId, tileX, tileY, dir, enemyZone };
  }

  // Retorna -1 para estado inédito (sem Q) — sinal para a camada tática
  // usar fallback exploratório. Evita a IA travar sempre na ação 0.
  act(state, train = true) {
    const k = this.key(state);
    const qv = this.q.get(k);
    if (!qv) return -1;
    if (train && Math.random() < this.eps) return Math.floor(Math.random() * qv.length);
    let best = 0;
    let allZero = true;
    for (let i = 0; i < qv.length; i++) {
      if (qv[i] !== 0) allZero = false;
      if (qv[i] > qv[best]) best = i;
    }
    return allZero ? -1 : best;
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
  { right: true },                    // 0: andar direita
  { left: true },                     // 1: andar esquerda
  { right: true, x: true },           // 2: andar + atirar direita
  { left: true, x: true },            // 3: andar + atirar esquerda
  { right: true, a: true },           // 4: andar + pular direita
  { left: true, a: true },            // 5: andar + pular esquerda
  { right: true, a: true, x: true },  // 6: pular + atirar direita
  { left: true, a: true, x: true },   // 7: pular + atirar esquerda
  { a: true },                        // 8: pular parado
  { x: true },                        // 9: atirar
  { up: true, x: true },              // 10: atirar pra cima
  { down: true, a: true },            // 11: morph ball / descer
  { up: true },                       // 12: mirar cima
  { down: true },                     // 13: agachar
];

export const ACTION_NAMES = ACTIONS.map((a) => {
  const keys = Object.keys(a).sort();
  return keys.length ? keys.join('+') : 'idle';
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
    const row = Float32Array.from({ length: ACTIONS.length }, (_, i) => obj[k][i] ?? 0);
    agent.q.set(k, row);
  }
  return agent;
}

// Carrega a política de forma segura: se o policy.json estiver ausente,
// corrompido ou com formato antigo, retorna um agente limpo sem quebrar o
// servidor (a IA começa explorando via camada tática).
export function loadPolicySafe(filePath) {
  const agent = new QLearningAgent({ eps: 0.05 });
  try {
    const obj = JSON.parse(readFileSync(filePath, "utf8"));
    for (const k of Object.keys(obj)) {
      const row = Float32Array.from({ length: ACTIONS.length }, (_, i) => obj[k][i] ?? 0);
      agent.q.set(k, row);
    }
  } catch {
    // Sem policy.json prévio: começa limpo sem quebrar o servidor.
  }
  return agent;
}

// ---------------------------------------------------------------------------
// Camada tática de jogatina em tempo real.
// Combate/fuga reativa e anti-travamento, para a IA não ficar parada em
// tiles novos (em produção, estados não-visitados retornam -1 da Q-table).
// ---------------------------------------------------------------------------
let exploreDir = 0; // 0 = direita, 1 = esquerda

export function chooseTacticalAction({ agent, pos, prevPos, res, enemy, stuckTicks }) {
  // Fuga do SA-X / Boss muito próximo.
  if (enemy && enemy.hp >= 200 && enemy.dist < 96) {
    if (enemy.dx > 0) return stuckTicks > 4 ? 7 : 5; // foge para esquerda pulando
    return stuckTicks > 4 ? 6 : 4; // foge para direita pulando
  }

  // Combate contra inimigo próximo.
  if (enemy && enemy.dist < 88) {
    if (enemy.dx >= 0) return enemy.dist < 36 ? 6 : 2; // direita + tiro (pula se colado)
    return enemy.dist < 36 ? 7 : 3; // esquerda + tiro
  }

  // Anti-travamento (parede, degrau ou porta fechada exigindo tiro).
  if (stuckTicks >= 6) {
    if (stuckTicks % 8 === 6) return exploreDir === 0 ? 2 : 3; // atira na direção (abre portas)
    if (stuckTicks % 8 === 7) return exploreDir === 0 ? 4 : 5; // pula o degrau
    if (stuckTicks >= 20) {
      if (stuckTicks === 20) return 11; // tenta morph ball
      exploreDir = exploreDir === 0 ? 1 : 0; // inverte a direção
    }
  }

  // Consulta a Q-table.
  const state = agent.discretize(pos, prevPos, res.roomId, enemy);
  const qAct = agent.act(state, false);
  if (qAct >= 0 && Math.random() > 0.08) return qAct;

  // Estado inédito: explora na direção atual, intercalando tiro/pulo.
  const r = Math.random();
  if (r < 0.55) return exploreDir === 0 ? 0 : 1; // anda
  if (r < 0.78) return exploreDir === 0 ? 4 : 5; // pula andando
  return exploreDir === 0 ? 2 : 3; // anda atirando (abre portas)
}

// ---------------------------------------------------------------------------
// Menu auto-configuration (Super Metroid: X-Fusion)
// ---------------------------------------------------------------------------
// Goal: open the in-game menu, set Language = PT-BR and Mode = Super (NG+),
// then start the game. Super (NG+) is verifiable via WRAM: Samus starts with
// all major upgrades, so maxMissiles / itemsMask are high. We try candidate
// button sequences and keep the first that yields Super mode — that also
// confirms the menu layout/order is correct.
//
// Calibration note: the exact menu order/press counts depend on the real
// X-Fusion menu. If no candidate confirms Super mode, adjust ORDERS / the
// press counts below (or send the menu screenshot to fine-tune).

const DPAD = { up: { up: true }, down: { down: true }, left: { left: true }, right: { right: true } };
const A_BTN = { a: true };
const START_BTN = { start: true };
const TAP = (a, hold = 4) => [a, hold];
// Sentinel de "aguardar/settle" entre etapas do menu (nada pressionado).
const IDLE = { idle: true };

// Mode order (X-Fusion): Super, Easy, Normal, Hard, Omega, X-Mode.
// Default is Normal (index 2). To reach Super (index 0):
//   up   -> Normal(2) -> Hard(3) -> Omega(4) -> X-Mode(5) -> Super(0)  => 4 presses
//   down -> Normal(2) -> Easy(1) -> Super(0)                          => 2 presses
// Language order (README): English, French, Japanese, German, Italian,
// Spanish, PT-BR, Russian, Simp. Chinese, Trad. Chinese. Default English(0).
// To reach PT-BR(6): down 6 (ou up 4). (ROM v1.2 pode ter menos idiomas;
// o idioma nao bloqueia o inicio — o foco é chegar em "Start Game".)
const MODE_PRESETS = { up: 4, down: 2 };
const LANG_PRESETS = { up: 4, down: 6 };

// Fluxo do menu Super Metroid / X-Fusion:
//   1) Title -> START -> tela de SLOTS DE SAVE (SAMUS DATA)
//   2) Seleciona um slot (A) -> OPTION MODE
//   3) OPTION MODE: navega até Mode (Super), Language (PT-BR) e Start Game.
// A etapa 2 (seleção de slot) é obrigatória — sem ela a navegação erra e o
// jogo fica travado no menu (gameState=0x2/0x3, roomId=0).
function buildSequence({ order, modeDir, langDir, confirm }) {
  const modeIdx = order.indexOf("mode");
  const langIdx = order.indexOf("language");
  const startIdx = order.indexOf("start");
  const modeAct = modeDir === "up" ? DPAD.up : DPAD.down;
  const langAct = langDir === "up" ? DPAD.up : DPAD.down;
  const conf = confirm === "a" ? A_BTN : START_BTN;
  const taps = [];

  // 1) Abre o menu: Title -> tela de slots de save.
  taps.push(TAP(START_BTN, 8));
  taps.push([IDLE, 40]);

  // 2) Seleciona o slot 1 (destaco por padrão) -> OPTION MODE.
  taps.push(TAP(A_BTN, 8));
  taps.push([IDLE, 40]);

  // 3) Navega no OPTION MODE até Mode e define Super (NG+).
  for (let i = 0; i < modeIdx; i++) taps.push(TAP(DPAD.right));
  for (let i = 0; i < MODE_PRESETS[modeDir]; i++) taps.push(TAP(modeAct));
  taps.push([IDLE, 20]);

  // 4) Navega até Language e define PT-BR.
  const toLang = langIdx - modeIdx;
  for (let i = 0; i < Math.abs(toLang); i++) taps.push(TAP(toLang > 0 ? DPAD.right : DPAD.left));
  for (let i = 0; i < LANG_PRESETS[langDir]; i++) taps.push(TAP(langAct));
  taps.push([IDLE, 20]);

  // 5) Navega até Start Game e confirma.
  const toStart = startIdx - langIdx;
  for (let i = 0; i < Math.abs(toStart); i++) taps.push(TAP(toStart > 0 ? DPAD.right : DPAD.left));
  taps.push(TAP(conf, 8));
  taps.push([IDLE, 80]);
  return taps;
}

function buildCandidates() {
  const orders = [
    ["mode", "language", "controller", "special", "start"],
    ["language", "mode", "controller", "special", "start"],
    ["mode", "language", "start", "controller", "special"],
    ["start", "mode", "language", "controller", "special"],
  ];
  const out = [];
  // langDir nao afeta a verificacao de Super (itemsMask), entao fixa em "down".
  for (const order of orders) {
    for (const modeDir of ["up", "down"]) {
      out.push(buildSequence({ order, modeDir, langDir: "down", confirm: "start" }));
    }
  }
  // Fallbacks robustos (com seleção de slot): tentam iniciar o jogo mesmo
  // que a ordem exata do OPTION MODE esteja diferente.
  // A: Start -> slot -> Start (Start Game já destacado no OPTION MODE).
  out.push([TAP(START_BTN, 8), [IDLE, 40], TAP(A_BTN, 8), [IDLE, 40], TAP(START_BTN, 8), [IDLE, 80]]);
  // B: Start -> slot -> A (confirma Start Game com A).
  out.push([TAP(START_BTN, 8), [IDLE, 40], TAP(A_BTN, 8), [IDLE, 40], TAP(A_BTN, 8), [IDLE, 80]]);
  // C: Start -> slot -> Start -> Start (segundo Start confirma se o primeiro
  //    abriu uma sub-tela adicional).
  out.push([TAP(START_BTN, 8), [IDLE, 40], TAP(A_BTN, 8), [IDLE, 40], TAP(START_BTN, 8), [IDLE, 30], TAP(START_BTN, 8), [IDLE, 80]]);
  return out;
}

/** Runs the menu-configuration routine. Returns { ok, candidate, res, started }.
 *  - Tier 1: confirma Mode=Super (NG+) quando maxMissiles >= threshold (Samus
 *    carregada com todos os upgrades). Exige passar da cutscene de intro.
 *  - Tier 2: fallback — confirma que o jogo SAIU da tela de titulo (gameState
 *    ou roomId nao-zero), mesmo sem confirmar Super (cutscene ainda rodando).
 */
export async function configureMenu(env, log = console.log) {
  const SUPER_MISSILE_THRESHOLD = 20;
  const candidates = buildCandidates();
  log(`Configurando menu do X-Fusion (PT-BR + Super) — ${candidates.length} candidatos…`);

  const runCandidate = async (taps) => {
    env.host.hardReset();
    await env.stepFramesAsync(500); // chega a tela de titulo / "PRESS START"
    for (const [action, hold] of taps) {
      if (action.idle) await env.idle(hold);
      else await env.tap(action, hold);
    }
    // Tenta pular a cutscene de intro (A/Start) e espera o jogo carregar.
    await env.tap(A_BTN, 5);
    await env.tap(START_BTN, 5);
    await env.idle(500);
    return env.readResources();
  };

  // Tier 1: procura um candidato que confirme Super.
  for (let i = 0; i < candidates.length; i++) {
    const res = await runCandidate(candidates[i]);
    const superOk = res.maxMissiles >= SUPER_MISSILE_THRESHOLD;
    log(
      `  candidato ${i + 1}/${candidates.length}: maxMissiles=${res.maxMissiles} ` +
        `itemsMask=0x${(res.itemsMask >>> 0).toString(16)} room=0x${(res.roomId >>> 0).toString(16)} ` +
        `gameState=0x${(res.gameState >>> 0).toString(16)} -> ${superOk ? "SUPER ✅" : "não"}`,
    );
    if (superOk) {
      log(`Menu configurado (candidato ${i + 1}): Language=PT-BR, Mode=Super (NG+).`);
      return { ok: true, candidate: i, res, started: true };
    }
  }

  // Tier 2: nenhum confirmou Super. Pega o primeiro que entrou em uma sala
  // (roomId != 0) — sinal confiável de que o jogo está jogando, não na tela
  // de título/menu (gameState alone pode ser 0x3 mesmo no título).
  log("Nenhum candidato confirmou Super (possivel cutscene). Tentando detectar inicio do jogo…");
  for (let i = 0; i < candidates.length; i++) {
    const res = await runCandidate(candidates[i]);
    const started = res.roomId !== 0;
    log(
      `  candidato ${i + 1}/${candidates.length} (tier2): gameState=0x${(res.gameState >>> 0).toString(16)} ` +
        `room=0x${(res.roomId >>> 0).toString(16)} -> ${started ? "INICIADO ✅" : "titulo/menu"}`,
    );
    if (started) {
      log(`Jogo iniciado (candidato ${i + 1}). Super nao confirmado por WRAM — verifique o menu.`);
      return { ok: false, candidate: i, res, started: true };
    }
  }

  log("Nenhum candidato iniciou o jogo. Revisar o menu manualmente / ajustar ORDERS.");
  return { ok: false, started: false };
}
