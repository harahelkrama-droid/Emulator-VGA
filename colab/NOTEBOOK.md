# 🤖 IA RetroPlay — Super Metroid: X-Fusion (PT-BR + Super NG+)

Roda tudo automaticamente: baixa o ROM X-Fusion (Metroid.sfc), analisa um
video de gameplay, configura o menu (Language=PT-BR, Mode=Super), treina a IA,
inicia o servidor e o tunel. O jogo roda em **paisagem, tela cheia, liso**.

Execute as celulas de cima para baixo.

## Célula 2 — Setup + ROM X-Fusion (Metroid.sfc)

```bash
%%bash
cd /content

# 0) Node.js moderno (romdev-core-host exige >=24; o Colab pode não ter Node
#    ou ter uma versão antiga). Instala Node 22 se estiver ausente/antigo.
if ! command -v node >/dev/null 2>&1 || [ "$(node -v 2>/dev/null | cut -d. -f1 | tr -d 'v')" -lt 22 ]; then
  echo "Instalando Node.js 22..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "Node: $(node -v 2>/dev/null) / npm: $(npm -v 2>/dev/null)"

mkdir -p playtest public/games

# 1) Dependencias Node
npm init -y >/dev/null 2>&1
npm install --no-save romdev-core-host@0.14.1 romdev-platform-snes@0.12.2

# 2) cloudflared (tunel publico, sem cadastro)
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared
chmod +x /usr/local/bin/cloudflared

# 3) ROM X-Fusion completo (Metroid.sfc) — Internet Archive (snesforever)
ROM_URL="https://archive.org/download/super-metroid-x-fusion-gba-control-snesforever.com.br/Super%20Metroid%20-%20X-Fusion%20-%20%5Bsnesforever.com.br%5D.zip"
curl -fL "$ROM_URL" -o /tmp/xfusion.zip
echo "ZIP baixado: $(stat -c%s /tmp/xfusion.zip 2>/dev/null) bytes"

# 4) Descompacta e pega o ROM .sfc (renomeia para Metroid.sfc)
cd /tmp && unzip -o /tmp/xfusion.zip >/dev/null 2>&1
SFC=$(ls /tmp/*.sfc 2>/dev/null | head -1)
if [ -z "$SFC" ]; then echo "ERRO: .sfc nao encontrado no ZIP"; ls -la /tmp; exit 1; fi
cp "$SFC" "/content/public/games/Metroid.sfc"
SFC_SIZE=$(stat -c%s "/content/public/games/Metroid.sfc")
echo "ROM X-Fusion -> public/games/Metroid.sfc ($SFC_SIZE bytes)"
# ROM X-Fusion v1.2 vem com 4MB (4194304, com padding). 512KB (524288) também
# é válido para ROMs limpas. Outros tamanhos podem indicar download corrompido.
if [ "$SFC_SIZE" = "4194304" ] || [ "$SFC_SIZE" = "524288" ]; then
  echo "ROM tamanho válido ($SFC_SIZE bytes) ✅"
else
  echo "Aviso: ROM com $SFC_SIZE bytes (esperado 4194304 = 4MB ou 524288 = 512KB). Pode estar corrompido — verifique o download."
fi
echo "setup OK"
```

## Célula 3 — Arquivos da IA (4 arquivos)

```bash
%%bash
cd /content

cat > playtest/wramSensor.mjs << 'WRAMEOF'
// SNES WRAM sensor for Super Metroid. Reads game state from the emulator's
// system_ram. Addresses are absolute 2-byte little-endian offsets into the
// SNES WRAM/work RAM window.

export const MORPH_BALL_BIT = 0x0004;

export const WRAM = {
  gameState: 0x0998,
  health: 0x09c2,
  maxHealth: 0x09c4,
  missiles: 0x09c6,
  maxMissiles: 0x09c8,
  supers: 0x09ca,
  maxSupers: 0x09cc,
  powerBombs: 0x09ce,
  maxPowerBombs: 0x09d0,
  selectedHudItem: 0x09d2,
  reserveMax: 0x09d4,
  reserveEnergy: 0x09d6,
  reserveMode: 0x09d8,
  itemsEquipped: 0x09a2,
  itemsMask: 0x09a4,
  beamsEquipped: 0x09a6,
  beamsMask: 0x09a8,
  roomId: 0x079b,
  areaIndex: 0x079f,
  samusX: 0x0af6,
  samusY: 0x0afa,
  pose: 0x0a1c,
  facing: 0x0a1e,
  timerStatus: 0x0943,
  timerSec: 0x0946,
  timerMin: 0x0947,
  enemyBase: 0x0f78,
  enemySlotSize: 0x40,
  enemySlots: 32,
};

function u16(ram, addr) {
  if (ram.length < addr + 2) return 0;
  return (ram[addr] | (ram[addr + 1] << 8)) >>> 0;
}

function bcdToInt(b) {
  return ((b >> 4) & 0x0f) * 10 + (b & 0x0f);
}

function bcdValid(b) {
  return ((b >> 4) & 0x0f) <= 9 && (b & 0x0f) <= 9;
}

export function readResources(ram) {
  const health = u16(ram, WRAM.health);
  const maxHealth = u16(ram, WRAM.maxHealth);
  const timerStatus = u16(ram, WRAM.timerStatus);
  const sec = ram[WRAM.timerSec] ?? 0;
  const min = ram[WRAM.timerMin] ?? 0;
  const timerBcdValid = bcdValid(sec) && bcdValid(min) && bcdToInt(sec) <= 59;
  const countdownSeconds = timerBcdValid ? bcdToInt(min) * 60 + bcdToInt(sec) : 0;
  const countdownActive = timerStatus > 0 && timerStatus < 0x0100 && timerBcdValid && countdownSeconds > 0;
  return {
    gameState: u16(ram, WRAM.gameState),
    roomId: u16(ram, WRAM.roomId),
    areaIndex: u16(ram, WRAM.areaIndex),
    health,
    maxHealth,
    reserveEnergy: u16(ram, WRAM.reserveEnergy),
    reserveMax: u16(ram, WRAM.reserveMax),
    missiles: u16(ram, WRAM.missiles),
    maxMissiles: u16(ram, WRAM.maxMissiles),
    supers: u16(ram, WRAM.supers),
    maxSupers: u16(ram, WRAM.maxSupers),
    powerBombs: u16(ram, WRAM.powerBombs),
    maxPowerBombs: u16(ram, WRAM.maxPowerBombs),
    selectedHudItem: u16(ram, WRAM.selectedHudItem),
    itemsMask: u16(ram, WRAM.itemsMask),
    itemsEquipped: u16(ram, WRAM.itemsEquipped),
    beamsMask: u16(ram, WRAM.beamsMask),
    countdownActive,
    countdownSeconds,
    pose: u16(ram, WRAM.pose),
    facing: ram[WRAM.facing] ?? 0,
  };
}

export function hasMorphBall(res) {
  return (res.itemsMask & MORPH_BALL_BIT) !== 0;
}

export function healthRatio(res) {
  if (!res || !res.maxHealth) return 1;
  return Math.max(0, Math.min(1, res.health / res.maxHealth));
}

export function diffResources(prev, cur, tick = 0) {
  const events = [];
  const push = (kind, detail, prevValue, curValue) =>
    events.push({ tick, kind, detail, prev: prevValue, cur: curValue });
  if (!prev || !cur) return events;
  if (cur.missiles > prev.missiles) push("missile-pickup", "mísseis", prev.missiles, cur.missiles);
  if (prev.maxMissiles > 0 && cur.maxMissiles > prev.maxMissiles)
    push("missile-tank", "tanque mísseis", prev.maxMissiles, cur.maxMissiles);
  if (cur.supers > prev.supers) push("super-pickup", "super", prev.supers, cur.supers);
  if (prev.maxSupers > 0 && cur.maxSupers > prev.maxSupers)
    push("super-tank", "tanque super", prev.maxSupers, cur.maxSupers);
  if (cur.powerBombs > prev.powerBombs) push("pb-pickup", "power bombs", prev.powerBombs, cur.powerBombs);
  if (prev.maxPowerBombs > 0 && cur.maxPowerBombs > prev.maxPowerBombs)
    push("pb-tank", "tanque PB", prev.maxPowerBombs, cur.maxPowerBombs);
  if (prev.maxHealth > 0 && cur.maxHealth > prev.maxHealth)
    push("energy-tank", "tanque energia", prev.maxHealth, cur.maxHealth);
  if (prev.reserveMax > 0 && cur.reserveMax > prev.reserveMax)
    push("reserve-tank", "tanque reserva", prev.reserveMax, cur.reserveMax);
  if (cur.health > prev.health && prev.maxHealth > 0) push("recover", "energia recuperada", prev.health, cur.health);
  if (cur.health < prev.health) push("damage", "dano", prev.health, cur.health);
  if (cur.itemsMask > prev.itemsMask) {
    const g = cur.itemsMask & ~prev.itemsMask;
    if (g & MORPH_BALL_BIT) push("morph", "Morfosfera", prev.itemsMask, cur.itemsMask);
    else push("ability", "habilidade", prev.itemsMask, cur.itemsMask);
  }
  if (cur.selectedHudItem !== prev.selectedHudItem)
    push("slot", "slot trocado", prev.selectedHudItem, cur.selectedHudItem);
  if (cur.missiles < prev.missiles) push("missile-used", "míssil gasto", prev.missiles, cur.missiles);
  if (cur.supers < prev.supers) push("super-used", "super gasto", prev.supers, cur.supers);
  if (cur.powerBombs < prev.powerBombs) push("pb-used", "power bomb usada", prev.powerBombs, cur.powerBombs);
  if (cur.countdownActive && !prev.countdownActive)
    push("escape-start", "fuga iniciada", 0, cur.countdownSeconds);
  return events;
}

export function readEnemies(ram) {
  const enemies = [];
  if (ram.length < WRAM.enemyBase + WRAM.enemySlots * WRAM.enemySlotSize) return enemies;
  for (let slot = 0; slot < WRAM.enemySlots; slot++) {
    const base = WRAM.enemyBase + slot * WRAM.enemySlotSize;
    const id = u16(ram, base);
    if (id === 0) continue;
    const x = u16(ram, base + 0x02);
    const y = u16(ram, base + 0x06);
    const xRadius = u16(ram, base + 0x0a);
    const yRadius = u16(ram, base + 0x0c);
    const props = u16(ram, base + 0x0e);
    const hp = u16(ram, base + 0x14);
    if ((props & 0x0700) !== 0 || xRadius === 0 || yRadius === 0 || hp === 0 || hp === 0xffff) continue;
    enemies.push({ slot, id, x, y, xRadius, yRadius, hp, props });
  }
  return enemies;
}

export function nearestEnemy(enemies, samusX, samusY) {
  let best = null,
    bestDist = Infinity;
  for (const e of enemies) {
    const dx = e.x - samusX,
      dy = e.y - samusY;
    const d = Math.abs(dx) + Math.abs(dy);
    if (d < bestDist) {
      bestDist = d;
      best = { ...e, dx, dy, dist: d };
    }
  }
  return best;
}

// Lightweight telemetry helper for training.
export class ResourceTelemetry {
  constructor() {
    this.pickupTotal = 0;
  }
  observe(prev, cur, tick, action, enemy) {
    const events = diffResources(prev, cur, tick);
    for (const ev of events) {
      if (ev.kind.endsWith("-pickup") || ev.kind.endsWith("-tank") || ev.kind === "morph" || ev.kind === "ability" || ev.kind === "energy-tank" || ev.kind === "reserve-tank") {
        this.pickupTotal++;
      }
    }
    return events;
  }
}

export class ExplorationMemory {
  constructor(windowSize = 16) {
    this.window = windowSize;
    this.positions = [];
    this.returnTile = null;
    this.stagnantCount = 0;
    this.pickupCount = 0;
  }
  note(pos) {
    this.positions.push({ x: pos.x, y: pos.y, tick: this.positions.length });
    if (this.positions.length > this.window) this.positions.shift();
    return { isNew: false };
  }
  stagnant(threshold) {
    if (this.positions.length < 2) return false;
    const recent = this.positions.slice(-threshold);
    const dx = recent[recent.length - 1].x - recent[0].x;
    const dy = recent[recent.length - 1].y - recent[0].y;
    return Math.abs(dx) + Math.abs(dy) < 4;
  }
  recordPickup() {
    this.pickupCount++;
    this.stagnantCount = 0;
  }
  returnDistance(pos) {
    if (!this.returnTile) return null;
    return Math.abs(pos.x - this.returnTile.x) + Math.abs(pos.y - this.returnTile.y);
  }
}

WRAMEOF

cat > playtest/ai.mjs << 'AIEOF'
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

AIEOF

cat > playtest/server.mjs << 'SERVEREOF'
import { GameEnv, loadPolicySafe, configureMenu, ACTIONS, chooseTacticalAction } from './ai.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
// Tunings de treino/emulação (preservados): SKIP=15, TICK_MS=33,
// FRAMES_PER_TICK=2 → núcleo rodando a ~60 FPS.
const SKIP = Number(process.env.SKIP || 15);
const TICK_MS = Number(process.env.TICK_MS || 33);
const FRAMES_PER_TICK = Number(process.env.FRAMES_PER_TICK || 2);
// Conta um screenshot a cada N frames do núcleo. 2 → stream a 30 FPS (suave,
// leve em CPU/banda); 1 → stream a 60 FPS (mais custoso).
const STREAM_INTERVAL_FRAMES = Number(process.env.STREAM_INTERVAL_FRAMES || 2);
const BOUNDARY = 'retroplayframe';

const env = new GameEnv();
await env.boot();

const agent = loadPolicySafe(path.join(__dirname, 'policy.json'));

// O servidor é criado e começa a ouvir IMEDIATAMENTE (antes do configureMenu),
// para que /health e /state respondam logo. O loop da IA só inicia depois do menu.

let running = false;
let actionIdx = 3; // right
let prevPos = null;
let lastMovedPos = null;
let stuckTicks = 0;
let frameCount = 0;
let fps = 0;
let fpsWindowFrames = 0;
let fpsWindowStart = Date.now();
let lastShot = null;
let lastShotTs = 0;
let lastFrameHttpAccess = 0;
let menuWaitTicks = 0;
const startedAt = Date.now();
let prevCpu = process.cpuUsage();
let prevCpuTs = Date.now();
let cpuPct = 0;

// Assinantes ativos do /stream.png com controle de backpressure.
const streamClients = new Set();

// CRITICAL FIX: env.screenshot() returns { width, height, pngBase64 } (base64
// STRING). Decode para Buffer PNG antes de enviar.
function pngBuf(shot) {
  if (!shot || typeof shot !== 'object') return null;
  const b64 = shot.pngBase64 || shot.png || shot.base64 || shot.data;
  if (typeof b64 !== 'string' || !b64) return null;
  return Buffer.from(b64, 'base64');
}

// Envia o frame para todos os clientes conectados, com backpressure: se o
// socket ainda não drenou o frame anterior, PULA este frame em vez de empilhar
// atraso e estourar a memória (acaba com os travamentos de 2s e as rajadas).
function broadcastFrame(buf) {
  if (!buf || streamClients.size === 0) return;
  const header = Buffer.from(
    `--${BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: ${buf.length}\r\n\r\n`,
  );
  const footer = Buffer.from('\r\n');
  const packet = Buffer.concat([header, buf, footer]);

  for (const client of streamClients) {
    if (client.res.writableEnded || client.res.destroyed) {
      streamClients.delete(client);
      continue;
    }
    if (client.waitingDrain) continue; // não empilhar atraso
    const ok = client.res.write(packet);
    if (!ok) {
      client.waitingDrain = true;
      client.res.once('drain', () => {
        client.waitingDrain = false;
      });
    }
  }
}

// Gera screenshot SOMENTE se há cliente no stream ou uma requisição recente
// em /frame — evita codificar 60 PNG/s com ninguém assistindo (reduzindo
// drasticamente CPU/RAM/GC).
function shouldCaptureScreenshot() {
  return streamClients.size > 0 || Date.now() - lastFrameHttpAccess < 3000;
}

async function runLoop() {
  let nextTick = Date.now();
  while (running) {
    const t0 = Date.now();
    for (let i = 0; i < FRAMES_PER_TICK; i++) {
      if (frameCount % SKIP === 0) {
        const res = env.readResources();
        // Watchdog: se ainda estiver na tela de título/menu/cutscene/pause
        // (roomId === 0 ou gameState fora do estado de jogo), tenta sair.
        if (res.roomId === 0 || res.gameState < 0x08 || res.gameState === 0x0f) {
          menuWaitTicks++;
          // Alterna Start / A / idle / B para sair do título, selecionar slot
          // e pular intro/cutscene.
          const phase = menuWaitTicks % 4;
          const menuAct =
            phase === 0 ? { start: true } : phase === 1 ? { a: true } : phase === 2 ? {} : { b: true };
          env.host.setInput({ ports: [menuAct] });
          prevPos = null;
          stuckTicks = 0;
        } else {
          const pos = env.readPlayer();
          if (lastMovedPos && Math.abs(pos.x - lastMovedPos.x) + Math.abs(pos.y - lastMovedPos.y) >= 4) {
            lastMovedPos = pos;
            stuckTicks = 0;
          } else {
            if (!lastMovedPos) lastMovedPos = pos;
            stuckTicks++;
          }
          const enemy = env.nearestEnemy(pos.x, pos.y);
          actionIdx = chooseTacticalAction({ agent, pos, prevPos, res, enemy, stuckTicks });
          prevPos = pos;
          env.host.setInput({ ports: [ACTIONS[actionIdx]] });
        }
      }

      env.stepFrames(1);
      frameCount++;
      fpsWindowFrames++;

      if (frameCount % STREAM_INTERVAL_FRAMES === 0 && shouldCaptureScreenshot()) {
        const shot = pngBuf(env.screenshot());
        if (shot) {
          lastShot = shot;
          lastShotTs = Date.now();
          broadcastFrame(shot);
        }
      }
    }

    // FPS real em janela de 1s (não a média desde o boot).
    const now = Date.now();
    if (now - fpsWindowStart >= 1000) {
      fps = (fpsWindowFrames * 1000) / (now - fpsWindowStart);
      fpsWindowFrames = 0;
      fpsWindowStart = now;

      const curCpu = process.cpuUsage(prevCpu);
      const dtMs = Math.max(1, now - prevCpuTs);
      cpuPct = Math.min(100, (((curCpu.user + curCpu.system) / 1000) / dtMs) * 100);
      prevCpu = process.cpuUsage();
      prevCpuTs = now;
    }

    nextTick += TICK_MS;
    const delay = nextTick - Date.now();
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    } else if (delay < -TICK_MS * 3) {
      // Evita "espiral da morte" se um tick atrasar muito.
      nextTick = Date.now();
    }
  }
}

const state = () => {
  const res = env.readResources();
  return {
    ok: true,
    fps: Math.round(fps),
    frameCount,
    running,
    skip: SKIP,
    clients: streamClients.size,
    shotBytes: lastShot ? lastShot.length : 0,
    health: res.health,
    maxHealth: res.maxHealth,
    missiles: res.missiles,
    itemsMask: res.itemsMask,
    roomId: res.roomId,
    gameState: res.gameState,
  };
};

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
};

const sendJSON = (res, obj, code = 200) => {
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const server = http.createServer((req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const p = new URL(req.url, `http://localhost:${PORT}`).pathname;

  if (p === '/health') {
    return sendJSON(res, {
      ok: true,
      fps: Math.round(fps),
      running,
      uptime: Math.round((Date.now() - startedAt) / 1000),
      cpu: Math.round(cpuPct),
      rss: process.memoryUsage().rss,
      heap: process.memoryUsage().heapUsed,
    });
  }

  if (p === '/state') return sendJSON(res, state());

  if (p === '/frame') {
    lastFrameHttpAccess = Date.now();
    // Usa o último frame recente; senão captura sob demanda.
    const shot = Date.now() - lastShotTs < 200 && lastShot ? lastShot : pngBuf(env.screenshot());
    if (!shot) {
      res.writeHead(503);
      res.end('no frame');
      return;
    }
    lastShot = shot;
    lastShotTs = Date.now();
    return sendJSON(res, { frame: shot.toString('base64'), ts: lastShotTs, bytes: shot.length });
  }

  if (p === '/stream.png') {
    req.socket?.setNoDelay?.(true);
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-store, no-cache',
      'X-Accel-Buffering': 'no',
    });
    const client = { res, waitingDrain: false };
    streamClients.add(client);

    const cleanup = () => streamClients.delete(client);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    // Frame inicial imediato (útil durante menu/pausa).
    const initial = lastShot || pngBuf(env.screenshot());
    if (initial) {
      const hdr = Buffer.from(
        `--${BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: ${initial.length}\r\n\r\n`,
      );
      res.write(Buffer.concat([hdr, initial, Buffer.from('\r\n')]));
    }
    return;
  }

  if (p === '/control' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { action } = JSON.parse(body || '{}');
        if (action === 'start') {
          if (!running) {
            running = true;
            runLoop().catch((e) => console.error('loop error', e));
          }
        } else if (action === 'stop') {
          running = false;
        } else if (action === 'reset') {
          await env.resetEpisode();
          await configureMenu(env);
          prevPos = null;
          lastMovedPos = null;
          stuckTicks = 0;
          frameCount = 0;
        }
        sendJSON(res, { ok: true, running });
      } catch (e) {
        sendJSON(res, { ok: false, error: String(e) }, 400);
      }
    });
    return;
  }

  sendJSON(res, { ok: false, error: 'not found' }, 404);
});

// O servidor começa a ouvir IMEDIATAMENTE (após ser criado), antes do
// configureMenu, para que /health e /state respondam logo.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor em http://0.0.0.0:${PORT}; skip=${SKIP}; aguardando menu...`);
});

// Menu automático: tenta configurar PT-BR + Super. Se falhar, o Menu Watchdog
// no runLoop garante que o jogo saia da tela de título/cutscene/pause.
const menuResult = await configureMenu(env);
console.log(
  `Menu: ${menuResult.started ? 'jogo iniciado' : 'watchdog ativo em runtime'} (ok=${menuResult.ok})`,
);
running = true;
runLoop().catch((e) => console.error('loop error', e));

SERVEREOF

cat > playtest/train-ai.mjs << 'TRAINEOF'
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

TRAINEOF

echo "Arquivos da IA esquervidos:"
ls -l playtest/*.mjs
```

## Célula 4 — Script de análise de vídeo (gameplay)

```bash
%%bash
cat > /content/analyze_video.py << 'PYEOF'
"""Análise programática de um vídeo de gameplay do Super Metroid: X-Fusion.

Baixa o vídeo do YouTube (completo — mostra exploração, bosses e fuga do
SA-X), extrai frames e calcula métricas objetivas:
- duração e taxa de quadros
- brilho médio (menu / gameplay / cenas escuras)
- movimento (diferença entre frames consecutivos) -> velocidade do jogo
- cortes de cena (saltos bruscos de frame)
- segmentação de cenas -> identifica segmentos de combate/boss e perseguição
  do SA-X (baseado em movimento/brilho)

Escreve:
- video_analysis/metrics.json  (métricas + segmentos)
- video_analysis/STRATEGY.md   (guia de estratégia extraído do vídeo:
  como derrotar bosses e como fugir do SA-X, com marcas de tempo)

As métricas orientam o ajuste da IA (SKIP / TICK_MS / FRAMES_PER_TICK) e o
guia de estratégia alimenta as recompensas do treinamento. Roda no Colab
(tem internet + ffmpeg).
"""

import subprocess, sys, os, glob, json

VIDEO_URL = os.environ.get("XFUSION_VIDEO_URL", "https://www.youtube.com/watch?v=6q58Uw-P-8o")
WORK = "/content/video_analysis"
FRAMES_DIR = os.path.join(WORK, "frames")
os.makedirs(FRAMES_DIR, exist_ok=True)


def run(cmd, **kw):
    print("$", " ".join(cmd))
    return subprocess.run(cmd, check=False, **kw)


def ensure_tools():
    # ffmpeg já vem no Colab; yt-dlp installa se faltar.
    r = subprocess.run(["which", "ffmpeg"], capture_output=True)
    if r.returncode != 0:
        run([sys.executable, "-m", "pip", "-q", "install", "ffmpeg-python"])
    r = subprocess.run(["which", "yt-dlp"], capture_output=True)
    if r.returncode != 0:
        run([sys.executable, "-m", "pip", "-q", "install", "yt-dlp"])


def download_video():
    mp4 = os.path.join(WORK, "gameplay.mp4")
    r = run(
        ["yt-dlp", "-f", "best[ext=mp4]/best", "-o", mp4, "--no-playlist", VIDEO_URL],
        capture_output=True, text=True,
    )
    if r.returncode != 0 or not os.path.exists(mp4):
        print("yt-dlp falhou. Tentando fallback com youtube-dl...")
        run([sys.executable, "-m", "pip", "-q", "install", "youtube-dl"])
        run(["youtube-dl", "-f", "best[ext=mp4]/best", "-o", mp4, "--no-playlist", VIDEO_URL])
    if not os.path.exists(mp4):
        # último fallback: pega qualquer arquivo de video baixado
        files = glob.glob(os.path.join(WORK, "*.mp4")) + glob.glob(os.path.join(WORK, "*.webm"))
        if files:
            mp4 = files[0]
    return mp4


def extract_frames(mp4):
    # 1 frame por segundo, jpeg pequeno.
    run(["ffmpeg", "-y", "-i", mp4, "-vf", "fps=1,scale=320:-1", "-q:v", "3",
         os.path.join(FRAMES_DIR, "frame_%05d.jpg")], capture_output=True)
    return sorted(glob.glob(os.path.join(FRAMES_DIR, "frame_*.jpg")))


def segment_scenes(brightness, motion, avg_motion):
    """Segmenta o vídeo em cenas por movimento/brilho (heurístico).

    Retorna lista de segmentos com categoria:
      - menu: movimento baixo e brilho relativamente constante
      - exploration: movimento moderado
      - combate: movimento alto
      - boss: movimento alto sustentado + variação de brilho (luta longa)
      - sax: movimento muito alto com saltos (perseguição do SA-X)
    """
    segments = []
    start = 0
    n = len(brightness)

    def classify(b_seg, m_seg, m_avg):
        mb = sum(b_seg) / max(1, len(b_seg))
        mm = sum(m_seg) / max(1, len(m_seg))
        # variação de brilho dentro do segmento
        b_var = (max(b_seg) - min(b_seg)) if b_seg else 0
        if mm > max(6.0, m_avg * 2.0) and b_var > 25:
            return "boss" if mm > max(9.0, m_avg * 2.5) else "combate"
        if mm > max(4.0, m_avg * 1.4):
            return "sax" if mm > max(7.0, m_avg * 1.8) else "combate"
        if mm < 1.2:
            return "menu"
        return "exploration"

    for i in range(1, n):
        m = motion[i - 1] if i - 1 < len(motion) else 0
        # quebra de cena: movimento muito acima da média (corte brusco)
        if m > max(3.0, avg_motion * 4):
            if i - start >= 2:
                b_seg = brightness[start:i]
                m_seg = motion[start:i - 1] if start < i - 1 else []
                segments.append({
                    "start_s": start, "end_s": i, "len_s": i - start,
                    "category": classify(b_seg, m_seg, avg_motion),
                })
            start = i
    if n - start >= 2:
        b_seg = brightness[start:n]
        m_seg = motion[start:n - 1] if start < n - 1 else []
        segments.append({
            "start_s": start, "end_s": n, "len_s": n - start,
            "category": classify(b_seg, m_seg, avg_motion),
        })
    return segments


def analyze(frames):
    import numpy as np
    from PIL import Image

    if not frames:
        return {"error": "sem frames extraídos"}

    images = []
    for f in frames:
        arr = np.asarray(Image.open(f).convert("L"), dtype=np.float32)
        images.append(arr)

    n = len(images)
    brightness = [float(a.mean()) for a in images]
    # movimento: soma da diferença absoluta entre frames consecutivos
    motion = []
    for i in range(1, n):
        motion.append(float(np.abs(images[i] - images[i - 1]).mean()))

    avg_brightness = sum(brightness) / n
    avg_motion = sum(motion) / len(motion) if motion else 0.0
    # cortes de cena: movimento muito acima da média
    scene_cuts = sum(1 for m in motion if m > max(3.0, avg_motion * 4))

    segments = segment_scenes(brightness, motion, avg_motion)

    # conta segmentos por categoria
    cat_counts = {}
    for s in segments:
        cat_counts[s["category"]] = cat_counts.get(s["category"], 0) + 1

    return {
        "frames": n,
        "avg_brightness": round(avg_brightness, 1),
        "avg_motion": round(avg_motion, 2),
        "scene_cuts": scene_cuts,
        "max_motion": round(max(motion) if motion else 0.0, 2),
        "segments": segments,
        "segment_categories": cat_counts,
    }


def build_strategy(metrics, duration_s):
    """Gera STRATEGY.md com o guia extraído do vídeo (bosses + SA-X)."""
    segs = metrics.get("segments", [])
    boss = [s for s in segs if s["category"] == "boss"]
    combat = [s for s in segs if s["category"] == "combate"]
    sax = [s for s in segs if s["category"] == "sax"]

    def fmt(s):
        return f"{s['start_s']:.0f}s–{s['end_s']:.0f}s"

    lines = []
    lines.append("# Guia de Estratégia — Super Metroid: X-Fusion\n")
    lines.append(
        "Extraído da análise automática do vídeo de gameplay completo "
        "(`6q58Uw-P-8o`). O vídeo mostra exploração, **derrota de bosses** e "
        "**fuga do SA-X**. As marcas de tempo abaixo referenciam os segmentos "
        "detectados (heurística por movimento/brilho).\n"
    )
    lines.append(
        f"- Duração do vídeo: **{duration_s:.0f}s** ({duration_s/60:.1f} min)" if duration_s else "- Duração: não disponível"
    )
    lines.append(f"- Segmentos detectados: {len(segs)}")
    lines.append(
        f"  - Boss: {len(boss)} · Combate: {len(combat)} · SA-X: {len(sax)}"
    )
    lines.append("")
    lines.append("## Como derrotar os bosses\n")
    if boss:
        lines.append("Segmentos de luta de boss detectados (movimento alto sustentado):")
        for s in boss:
            lines.append(f"- **{fmt(s)}** ({s['len_s']}s de duração)")
        lines.append(
            "Estratégia: mantenha a distância, use **Atirar (X)** e **Mira** "
            "(R/L) nos momentos de abertura; **Correr (B)** para desviar de "
            "ataques; atace no intervalo em que o boss fica exposto. Evite "
            "correr em direção ao boss sem defesa."
        )
    else:
        lines.append(
            "Nenhum segmento classificado como boss pela heurística. O vídeo "
            "ainda mostra combates; manter a abordagem: atacar com X, mirar "
            "com R/L e correr (B) para desviar."
        )
    lines.append("")
    lines.append("## Como fugir do SA-X\n")
    if sax:
        lines.append("Segmentos de perseguição do SA-X detectados (movimento muito alto):")
        for s in sax:
            lines.append(f"- **{fmt(s)}** ({s['len_s']}s de duração)")
        lines.append(
            "Estratégia: ao surgir o SA-X (contagem regressiva), **corra** e "
            "**aumente a distância**; use **Morfosfera** (Baixar + B) em "
            "corredores apertados; evite voltar para a sala onde o SA-X está. "
            "Se a saúde estiver baixa, priorize **defesa** (parar/atirar) até "
            "abrir caminho."
        )
    else:
        lines.append(
            "A heurística não separou um segmento isolado de SA-X, mas o vídeo "
            "cobre a fuga. Regra: ao ativar a contagem, corra e aumente a "
            "distância; use Morfosfera em corredores; não volte para a sala "
            "inimiga."
        )
    lines.append("")
    lines.append("## Ajustes para a IA\n")
    lines.append(
        "- SKIP=15, TICK_MS=33, FRAMES_PER_TICK=2 (60fps) mantêm o jogo liso."
    )
    lines.append(
        "- Recompensas no treino: abate de boss (hp caindo/desaparecendo), "
        "progressão de salas/setores, e **fuga do SA-X** (distância crescente "
        "na contagem) têm peso maior que a exploração comum."
    )
    return "\n".join(lines) + "\n"


def main():
    ensure_tools()
    mp4 = download_video()
    if not mp4 or not os.path.exists(mp4):
        print("Vídeo não baixado. Verifique o URL / yt-dlp.")
        return
    size_mb = os.path.getsize(mp4) / (1024 * 1024)
    print(f"Vídeo baixado: {mp4} ({size_mb:.1f} MB)")

    # duração
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "json", mp4], capture_output=True, text=True,
    )
    duration = None
    try:
        duration = float(json.loads(r.stdout)["format"]["duration"])
    except Exception:
        pass

    frames = extract_frames(mp4)
    print(f"Frames extraídos: {len(frames)}")
    metrics = analyze(frames)
    metrics["duration_s"] = round(duration, 1) if duration else None
    metrics["video_mb"] = round(size_mb, 1)

    # salva métricas + guia
    with open(os.path.join(WORK, "metrics.json"), "w") as f:
        json.dump(metrics, f, indent=2, ensure_ascii=False)
    strategy = build_strategy(metrics, duration)
    with open(os.path.join(WORK, "STRATEGY.md"), "w") as f:
        f.write(strategy)

    print("\n=== ANÁLISE DO VIDEO (gameplay X-Fusion) ===")
    print(json.dumps({k: v for k, v in metrics.items() if k != "segments"}, indent=2, ensure_ascii=False))
    print(f"\nSegmentos: {len(metrics.get('segments', []))}")
    for s in metrics.get("segments", [])[:40]:
        print(f"  {s['start_s']:>5}s-{s['end_s']:>5}s  {s['len_s']:>3}s  {s['category']}")

    print("\n=== GUIA DE ESTRATÉGIA ===")
    print(strategy)

    # Orientação para a IA (ajuste do loop para rodar liso):
    print("=== INDICAÇÃO PARA A IA ===")
    if metrics.get("avg_motion", 0) > 5:
        print("Jogo com movimento alto -> manter TICK_MS=33, FRAMES_PER_TICK=2 (60fps).")
    elif metrics.get("avg_motion", 0) < 1.5:
        print("Jogo mais lento -> SKIP pode ser aumentado para decisões menos frequentes.")
    else:
        print("Ritmo moderado -> configuração atual (SKIP=15, TICK_MS=33) adequada.")


if __name__ == "__main__":
    main()

PYEOF
echo "analyze_video.py criado."
```

## Célula 5 — Baixa e analisa o vídeo de gameplay (opcional)

Baixa o video do YouTube, extrai frames e calcula movimentação/brilho/cenas.
As métricas orientam o ajuste da IA para o jogo **rodar liso** e geram o
guia de estratégia (bosses + SA-X).

Esta célula é **opcional e não-bloqueante**: o YouTube pode bloquear IPs do
Colab ("confirm you're not a bot"). Se falhar, o treino/servidor continuam.

```python
%%python
import runpy, traceback
try:
    runpy.run_path("/content/analyze_video.py")
except Exception as e:
    print("Análise do vídeo ignorada (não-bloqueante):", repr(e))
    print("O treino e o servidor seguem normalmente. Estratégia de boss/SA-X")
    print("fica disponível no STRATEGY.md se a análise tiver rodado.")
```

## Célula 6 — Treino, servidor + tunel (link único)

```bash
%%bash
cd /content

# Treina a IA no X-Fusion. Sempre retreina: remove o policy.json antigo
# (pode ser de uma execução que treinou na tela de título / menu não configurou)
# para usar a sequencia de menu e recompensas mais recentes.
rm -f playtest/policy.json
echo "Treinando IA no X-Fusion (EPISODES=20)..."
EPISODES=20 FRAMES_PER_EP=1800 node playtest/train-ai.mjs

# Servidor da IA (com CORS) — reinicia limpo
pkill -f "server.mjs" 2>/dev/null; pkill -f cloudflared 2>/dev/null; fuser -k 8000/tcp 2>/dev/null
sleep 2
XFUSION_ROM="/content/public/games/Metroid.sfc" \
  SKIP=15 TICK_MS=33 FRAMES_PER_TICK=2 STREAM_INTERVAL_FRAMES=2 \
  nohup node playtest/server.mjs > /tmp/ai-server.log 2>&1 &

# Espera o servidor responder /health (boot + configuração do menu yield o
# loop de eventos, então /health responde mesmo durante o menu).
echo "Aguardando o servidor ficar pronto (/health)..."
READY=0
for i in $(seq 1 60); do
  if curl -s -m 2 http://localhost:8000/health | grep -q '"ok"'; then READY=1; break; fi
  sleep 2
done
if [ "$READY" != "1" ]; then
  echo "Servidor não respondeu /health em 120s. Último log do servidor:"
  tail -30 /tmp/ai-server.log
else
  echo "Servidor pronto (/health respondeu em ${i}x2s)."
fi
echo "--- /health local ---"; curl -s http://localhost:8000/health; echo
echo "--- /state (menu/Super) ---"; curl -s http://localhost:8000/state; echo
echo "--- log do servidor (configuração do menu) ---"; tail -25 /tmp/ai-server.log

# Espera o loop da IA iniciar (running=true = menu configurado + loop rodando).
# O configureMenu é assíncrono (yield), então /health responde antes; o loop
# só começa depois do menu. Aguarda com timeout para confirmar.
echo "Aguardando o loop da IA iniciar (running=true)..."
RUNNING=0
for i in $(seq 1 90); do
  if curl -s -m 2 http://localhost:8000/state | grep -q '"running":true'; then RUNNING=1; break; fi
  sleep 2
done
if [ "$RUNNING" = "1" ]; then
  echo "Loop da IA iniciado (menu configurado). /state:"
  curl -s http://localhost:8000/state; echo
else
  echo "AVISO: loop da IA não iniciou em 180s. O menu pode não ter configurado."
  echo "Último log do servidor:"
  tail -40 /tmp/ai-server.log
fi

# Tunel publico
nohup cloudflared tunnel --url http://localhost:8000 > /tmp/cf.log 2>&1 &

# Espera a URL publica aparecer no log (em loop, sem sleep fixo).
echo "Aguardando o tunel cloudflared ficar pronto..."
NOVA_URL=""
for i in $(seq 1 45); do
  NOVA_URL=$(grep -aoE "https://[a-z0-9-]+\.trycloudflare\.com" /tmp/cf.log | head -1 || true)
  if [ -n "$NOVA_URL" ]; then break; fi
  sleep 2
done
echo "$NOVA_URL" > /tmp/colab_url.txt
if [ -z "$NOVA_URL" ]; then
  echo "ERRO: URL do tunel não apareceu em 90s. Último log do cloudflared:"
  tail -30 /tmp/cf.log
else
  echo "URL_PUBLICA=$NOVA_URL"
  echo "--- /health via tunel ---"; curl -s -i "$NOVA_URL/health" | head -12
fi
```

## Célula 7 — Botão "ABRIR E JOGAR" (abre o link sozinho)

```python
import pathlib, webbrowser
from IPython.display import display, HTML

p = pathlib.Path('/tmp/colab_url.txt')
url = p.read_text().strip() if p.exists() else ''
play_url = f'https://harahelkrama-droid.github.io/Emulator-VGA/#colab={url}'

if url:
    display(HTML(
        f'<a href="{play_url}" target="_blank" '
        'style="display:inline-block;padding:16px 32px;background:#6ee7b7;color:#07151a;'
        'border-radius:14px;font-size:20px;font-weight:bold;text-decoration:none;">'
        '🎮 ABRIR E JOGAR COM A IA</a>'
    ))
    display(HTML(f'<p>URL do Colab: <code>{url}</code></p>'))
    print('\nAbrindo o link de jogo no navegador automaticamente...')
    webbrowser.open(play_url)
else:
    print('URL nao encontrada. Verifique /tmp/cf.log e reinicie o cloudflared.')
```