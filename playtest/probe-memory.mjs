// Probe: valida leitura de memória e localiza a posição do jogador no WRAM
// (diferença de RAM antes/depois de segurar DIREIRA).
import { LibretroHost } from "romdev-core-host";
import * as platform from "romdev-platform-snes";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ROM = path.join(ROOT, "public/games/Super Metroid.sfc");

const host = new LibretroHost();
await host.loadCore(platform.core.jsPath, platform.core.wasmPath);
await host.loadMedia({ platform: "snes", path: ROM });
host.stepFrames(120); // deixa o jogo no state inicial estável

const region = "system_ram";
console.log("regionSize:", host.regionSize(region));

const SIZE = 64 * 1024; // primeira metade do WRAM
const before = host.readMemory(region, 0, SIZE);

// Segura DIREIRA por 90 frames e compara
host.setInput({ ports: [{ right: true }] });
host.stepFrames(90);
host.setInput({ ports: [{}] });

const after = host.readMemory(region, 0, SIZE);

// Encontra endereços que mudaram plausivelmente (diferença contínua de 2 bytes)
const changes = [];
for (let i = 0; i + 1 < SIZE; i++) {
  if (before[i] !== after[i] || before[i + 1] !== after[i + 1]) {
    changes.push(i);
  }
}
console.log(`Endereços modificados: ${changes.length}`);
if (changes.length > 0) {
  // Grupo contíguo
  let groups = [];
  let start = changes[0];
  let prev = changes[0];
  for (const c of changes) {
    if (c === prev + 1) {
      prev = c;
    } else {
      groups.push([start, prev]);
      start = c;
      prev = c;
    }
  }
  groups.push([start, prev]);
  console.log("Grupos contíguos (start, end, hex):");
  for (const [a, b] of groups) {
    console.log(`  0x${a.toString(16).padStart(5, "0")} - 0x${b.toString(16).padStart(5, "0")}  (antes: ${before[a]}, ${before[a + 1]} | depois: ${after[a]}, ${after[a + 1]})`);
  }
}

host.hardReset();
console.log("Probe de memória OK ✅");
process.exit(0);
