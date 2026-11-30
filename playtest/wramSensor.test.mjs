// Teste unitário puro do sensor WRAM (sem core de emulação).
// Execução: npm run check:sensor
import assert from "node:assert/strict";
import {
  WRAM,
  MORPH_BALL_BIT,
  readResources,
  diffResources,
  readEnemies,
  nearestEnemy,
  hasMorphBall,
  healthRatio,
  ResourceTelemetry,
  ExplorationMemory,
} from "./wramSensor.mjs";

function makeRam() {
  return new Uint8Array(0x2000);
}
function putU16(ram, addr, value) {
  ram[addr] = value & 0xff;
  ram[addr + 1] = (value >> 8) & 0xff;
}

// 1. Leitura de recursos
{
  const ram = makeRam();
  putU16(ram, WRAM.health, 50);
  putU16(ram, WRAM.maxHealth, 99);
  putU16(ram, WRAM.missiles, 5);
  putU16(ram, WRAM.maxMissiles, 10);
  putU16(ram, WRAM.itemsMask, MORPH_BALL_BIT);
  putU16(ram, WRAM.roomId, 35709);
  const res = readResources(ram);
  assert.equal(res.health, 50);
  assert.equal(res.maxHealth, 99);
  assert.equal(res.missiles, 5);
  assert.equal(res.maxMissiles, 10);
  assert.equal(res.roomId, 35709);
  assert.equal(hasMorphBall(res), true);
  assert.ok(Math.abs(healthRatio(res) - 50 / 99) < 1e-9);
}

// 2. Detecção de coleta, dano, morfo e troca de slot
{
  const prev = makeRam();
  const cur = makeRam();
  putU16(prev, WRAM.missiles, 5);
  putU16(cur, WRAM.missiles, 8);
  putU16(prev, WRAM.maxMissiles, 10);
  putU16(cur, WRAM.maxMissiles, 14);
  putU16(prev, WRAM.health, 50);
  putU16(cur, WRAM.health, 20);
  putU16(prev, WRAM.itemsMask, 0);
  putU16(cur, WRAM.itemsMask, MORPH_BALL_BIT);
  putU16(prev, WRAM.selectedHudItem, 0);
  putU16(cur, WRAM.selectedHudItem, 1);
  const events = diffResources(readResources(prev), readResources(cur), 7);
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.includes("missile-pickup"));
  assert.ok(kinds.includes("missile-tank"));
  assert.ok(kinds.includes("damage"));
  assert.ok(kinds.includes("morph"));
  assert.ok(kinds.includes("slot"));
}

// 3. Tanque de energia aumenta HP máximo
{
  const prev = makeRam();
  const cur = makeRam();
  putU16(prev, WRAM.maxHealth, 99);
  putU16(cur, WRAM.maxHealth, 130);
  const events = diffResources(readResources(prev), readResources(cur), 1);
  assert.ok(events.some((e) => e.kind === "energy-tank"));
}

// 4. Contador de fuga BCD
{
  const ram = makeRam();
  putU16(ram, WRAM.timerStatus, 1);
  ram[WRAM.timerMin] = 0x47; // BCD 47 s
  ram[WRAM.timerSec] = 0x13; // BCD 13 s
  const res = readResources(ram);
  assert.equal(res.countdownActive, true);
  assert.equal(res.countdownSeconds, 47 * 60 + 13);
}

// 5. Leitura de inimigos: válido entra; cenário/intangível é filtrado
{
  const ram = makeRam();
  const base = WRAM.enemyBase;
  putU16(ram, base + 0x00, 0x1234); // id
  putU16(ram, base + 0x02, 200); // x
  putU16(ram, base + 0x06, 120); // y
  putU16(ram, base + 0x0a, 16);
  putU16(ram, base + 0x0c, 16);
  putU16(ram, base + 0x0e, 0);
  putU16(ram, base + 0x14, 320); // hp de chefe
  const enemies = readEnemies(ram);
  assert.equal(enemies.length, 1);
  assert.equal(enemies[0].hp, 320);
  const near = nearestEnemy(enemies, 210, 120);
  assert.ok(near && near.dist < 30);

  const bad = makeRam();
  putU16(bad, base + 0x00, 0x5678);
  putU16(bad, base + 0x0e, 0x0100); // intangível/cenário
  putU16(bad, base + 0x0a, 16);
  putU16(bad, base + 0x0c, 16);
  putU16(bad, base + 0x14, 999);
  assert.equal(readEnemies(bad).length, 0);
}

// 6. Telemetria humana: coletas, HP baixo, morfo, slot, fuga, kite de chefe
{
  const tel = new ResourceTelemetry();
  const prev = makeRam();
  const cur = makeRam();
  putU16(prev, WRAM.missiles, 3);
  putU16(cur, WRAM.missiles, 6);
  putU16(prev, WRAM.health, 80);
  putU16(prev, WRAM.maxHealth, 99);
  putU16(cur, WRAM.health, 15);
  putU16(cur, WRAM.maxHealth, 99);
  putU16(cur, WRAM.timerStatus, 1);
  cur[WRAM.timerMin] = 0x01; // BCD 1 min
  cur[WRAM.timerSec] = 0x30; // BCD 30 s
  const enemy = { hp: 320, dist: 20, dx: 10, dy: 5, x: 0, y: 0, xRadius: 16, yRadius: 16, id: 1, slot: 0, props: 0 };
  const events = tel.observe(readResources(prev), readResources(cur), 1, { down: true, b: true, select: true }, enemy);
  assert.ok(events.some((e) => e.kind === "missile-pickup"));
  assert.equal(tel.pickupTotal, 1);
  assert.equal(tel.lowHpTicks, 1);
  assert.equal(tel.morphTicks, 1);
  assert.equal(tel.selectTicks, 1);
  assert.equal(tel.escapeTicks, 1);
  assert.equal(tel.combatTicks, 1);
  assert.equal(tel.bossKiteTicks, 1);
}

// 7. Memória de exploração: ladrilho novo, estagnação, fronteira, retorno
{
  const mem = new ExplorationMemory(16);
  const first = mem.note({ x: 10, y: 10 });
  assert.equal(first.isNew, true);
  for (let i = 0; i < 25; i++) mem.note({ x: 10, y: 10 });
  assert.equal(mem.stagnant(24), true);
  const dir = mem.frontierDir({ x: 10, y: 10 });
  assert.ok(["r", "l", "u", "d"].includes(dir));
  mem.recordPickup();
  assert.notEqual(mem.returnTile, null);
  const d0 = mem.returnDistance({ x: 10, y: 10 });
  const d1 = mem.returnDistance({ x: 40, y: 10 });
  if (d0 !== null && d1 !== null) assert.ok(d1 >= d0);
}

console.log("wramSensor: todos os testes passaram ✅");
