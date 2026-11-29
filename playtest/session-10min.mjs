// Jogatina de 10 minutos: roda o Super Metroid headless por 10 minutos de
// tempo de jogo (60 fps x 600 s = 36000 frames) com uma política de
// exploração simples, salvando screenshots e métricas periodicamente.
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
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
const MINUTES = 10;
const TOTAL_FRAMES = FPS * 60 * MINUTES; // 36000
const SHOT_EVERY = FPS * 15; // a cada 15 s de jogo
const LOG_EVERY = FPS * 30;  // a cada 30 s de jogo

const host = new LibretroHost();
await host.loadCore(platform.core.jsPath, platform.core.wasmPath);
await host.loadMedia({ platform: "snes", path: ROM });
console.log(`Jogatina: ${MINUTES} min de jogo = ${TOTAL_FRAMES} frames`);

// Estado do jogador no WRAM (offsets achados no probe: posição + direção)
function playerState() {
  const ram = host.readMemory("system_ram", 0, 64 * 1024);
  const x = (ram[0x01fd9] << 8) | ram[0x01fda];
  const y = (ram[0x01fdb] << 8) | ram[0x01fdc];
  return { x, y };
}

const ACTIONS = [
  { right: true },
  { left: true },
  { up: true },
  { down: true },
  { a: true },
  { b: true },
  { x: true },
  { y: true },
  { right: true, b: true },
  { left: true, a: true },
  {},
  { start: true },
];

let frame = 0;
let frameAcc = 0;
let posLog = [];
const t0 = Date.now();

host.setInput({ ports: [{}] });

while (frame < TOTAL_FRAMES) {
  // Política de exploração: escolhe uma ação a cada ~0.5 s de jogo e mantém
  if (frame % 30 === 0) {
    const action = ACTIONS[Math.floor(Math.random() * ACTIONS.length)];
    host.setInput({ ports: [action] });
  }
  host.stepFrames(1);
  frame++;
  frameAcc++;

  if (frame % SHOT_EVERY === 0) {
    const shot = host.screenshot();
    writeFileSync(path.join(SHOTS, `shot-${String(frame).padStart(6, "0")}.png`), Buffer.from(shot.pngBase64, "base64"));
  }

  if (frame % LOG_EVERY === 0) {
    const s = playerState();
    posLog.push({ frame, x: s.x, y: s.y });
    const elapsed = Date.now() - t0;
    appendFileSync(path.join(OUT, "session-log.txt"),
      `f=${frame} (${(frame / FPS).toFixed(0)}s jogo) x=${s.x} y=${s.y} wall=${(elapsed / 1000).toFixed(1)}s\n`);
    console.log(`f=${frame} x=${s.x} y=${s.y} wall=${(elapsed / 1000).toFixed(1)}s`);
  }
}

const summary = {
  frames: frame,
  gameSeconds: frame / FPS,
  minutes: frame / FPS / 60,
  wallSeconds: (Date.now() - t0) / 1000,
  shotsSaved: Math.floor(frame / SHOT_EVERY),
  finalPosition: posLog[posLog.length - 1],
  positionsSampled: posLog.length,
};
writeFileSync(path.join(OUT, "session-summary.json"), JSON.stringify(summary, null, 2));
console.log("Resumo:", JSON.stringify(summary));
console.log("Jogatina de 10 minutos concluída ✅");
process.exit(0);
