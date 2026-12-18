import assert from 'node:assert/strict';
import { HazardMemory } from '../src/lib/hazardMemory';

// 1) Pancada positiva cria zona com custo dentro; ponto distante continua livre.
let mem = new HazardMemory();
mem.recordHit(36081, 1560, 176, 4, 'perigo ambiental', 10);
assert.equal(mem.deathsIn(36081), 0);
assert.equal(mem.hitsIn(36081), 1);
assert.ok(mem.repulseCost(36081, 1560, 176) > 0);
assert.equal(mem.repulseCost(36081, 40, 176), 0);

// 2) Dano não positivo e sala inválida são ignorados.
mem.recordHit(36081, 1560, 176, 0, 'sem dano', 11);
mem.recordHit(0, 1560, 176, 5, 'sem sala', 12);
assert.equal(mem.hitsIn(36081), 1);

// 3) Pancadas repetidas crescem o custo até o teto (48).
for (let t = 2; t <= 12; t += 1) mem.recordHit(36081, 1560 + (t % 3) * 8, 176, 2, 'perigo ambiental', t);
assert.equal(mem.hitsIn(36081), 12);
assert.equal(mem.repulseCost(36081, 1560, 176), 48);

// 4) Morte eleva o peso e passa a dominar a zona, mesmo com poucas pancadas.
mem.recordDeath(36081, 1560, 176, 'perigo ambiental', 400);
assert.equal(mem.deathsIn(36081), 1);
assert.equal(mem.repulseCost(36081, 1560, 176), 48);
mem.recordDeath(36081, 1560, 176, 'perigo ambiental', 800);
mem.recordDeath(36081, 1560, 176, 'perigo ambiental', 1200);
assert.equal(mem.deathsIn(36081), 3);
assert.equal(mem.repulseCost(36081, 1560, 176), 48);

// 5) Envelope cresce com a posição: um ponto deslocado entra na folga (zoneAt != null).
mem.recordHit(35895, 200, 120, 3, 'combate', 20);
mem.recordHit(35895, 320, 220, 3, 'combate', 21);
assert.ok(mem.zoneAt(35895, 260, 170));
assert.equal(mem.zoneAt(35895, 40, 40), null);

// 6) Salas diferentes não compartilham zona nem custo.
assert.equal(mem.repulseCost(35895, 200, 120) > 0, true);
assert.equal(mem.deathsIn(35895), 0);

// 7) Peso de porta: porta sobre a zona recebe repulsa; porta longe não.
assert.ok(mem.doorRepulse(36081, 1560, 176) > 0);
assert.equal(mem.doorRepulse(35895, 40, 40), 0);

// 8) Resumo de zona: centro e contagens para a retirada crítica escolher a porta mais longe.
mem.recordHit(35833, 200, 176, 5, 'perigo ambiental', 30);
mem.recordHit(35833, 280, 176, 5, 'perigo ambiental', 31);
mem.recordDeath(35833, 240, 176, 'perigo ambiental', 32);
const summary = mem.zoneSummary(35833);
assert.ok(summary);
assert.ok(summary!.centerX > 200 && summary!.centerX < 280);
assert.equal(summary!.hits, 2);
assert.equal(summary!.deaths, 1);
assert.equal(mem.zoneSummary(0), null);

// 9) clear() zera tudo e repulse volta a 0.
mem.clear();
assert.equal(mem.list().length, 0);
assert.equal(mem.repulseCost(36081, 1560, 176), 0);
assert.equal(mem.doorRepulse(36081, 1560, 176), 0);

// 10) Morte sem coordenada ainda registra contagem da sala (respawn fora da evidência).
mem.recordDeath(36151, -1, -1, 'causa desconhecida', 900);
assert.equal(mem.deathsIn(36151), 1);

// 11) Causa da zona vem da evidência registrada e persiste no snapshot.
const zone = mem.list().find((z) => z.roomId === 36151);
assert.equal(zone?.cause, 'causa desconhecida');

console.log('hazardMemoryCheck: 11 grupos de asserções ok');
