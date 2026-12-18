import assert from 'node:assert/strict';
import type { DoorInfo } from '../src/lib/snesWram';
import { isAirborneThreat, planBossDodge } from '../src/lib/ai/combatTactics';

const openLeft: DoorInfo = {
  key: 'LEFT@0:0-0',
  side: 'LEFT',
  bx: 0,
  by: 10,
  x: 24,
  y: 160,
  blockedByWall: false,
  hasCapPlm: false,
  capCount: 0,
};
const blockedRight: DoorInfo = {
  ...openLeft,
  key: 'RIGHT@16:0-0',
  side: 'RIGHT',
  x: 232,
  blockedByWall: true,
};

const base = {
  role: 'ATTACK',
  movement: 'KEEP_MID_RANGE',
  rangeState: 'IN_RANGE',
  hpPct: 0.9,
  samusHpPct: 0.8,
  damagedThisTick: false,
  stepIndex: 0,
  targetX: 200,
  targetY: 150,
  samusX: 150,
  samusY: 176,
  roomWidthPx: 256,
  doors: [openLeft, blockedRight],
};

// 1) Chefe não-fatal tomando dano: foge para a porta aberta mais próxima e corre.
let plan = planBossDodge({ ...base, doNotKill: true, damagedThisTick: true });
assert.equal(plan.active, true);
assert.equal(plan.step, 'LEFT');
assert.equal(plan.dash, true);
assert.match(plan.reason, /não fatal/i);

// 2) Mesmo chefe sem dano e com vida alta (80%): esquiva desligada (mantém o plano).
plan = planBossDodge({ ...base, doNotKill: true, damagedThisTick: false });
assert.equal(plan.active, false);
assert.equal(plan.step, null);

// 3) Vida da Samus em 50% no chefe não-fatal: mantém distância mesmo sem dano no tick.
plan = planBossDodge({ ...base, doNotKill: true, samusHpPct: 0.5, damagedThisTick: false });
assert.equal(plan.active, true);
assert.equal(plan.step, 'LEFT');
assert.equal(plan.dash, true);

// 4) Sem porta aberta: shuffle para longe do corpo do chefe (alvo à direita → anda à esquerda).
plan = planBossDodge({
  ...base,
  doNotKill: true,
  doors: [blockedRight],
  damagedThisTick: true,
});
assert.equal(plan.active, true);
assert.equal(plan.step, 'LEFT');

// 5) HP crítico em chefe fatal: hop de esquiva sem virar retiro.
plan = planBossDodge({
  ...base,
  doNotKill: false,
  damagedThisTick: false,
  samusHpPct: 0.2,
  stepIndex: 3,
});
assert.equal(plan.active, true);
assert.equal(plan.jump, true);
assert.equal(plan.step, null);

// 6) FINALIZAÇÃO nunca é interrompida por esquiva.
plan = planBossDodge({
  ...base,
  doNotKill: false,
  role: 'FINISHER',
  damagedThisTick: true,
  samusHpPct: 0.1,
});
assert.equal(plan.active, false);

// 7) DO_NOT_CHASE (retire) também segue a porta aberta.
plan = planBossDodge({
  ...base,
  doNotKill: false,
  movement: 'DO_NOT_CHASE',
  damagedThisTick: true,
});
assert.equal(plan.active, true);
assert.equal(plan.step, 'LEFT');
assert.match(plan.reason, /Retirada/i);

// 8) Ameaça aérea: entidade animada, viva, acima e perto o bastante.
assert.equal(isAirborneThreat({ hp: 40, aiHandler: 7, y: 120 }, 176, 180), true);

// 9) Alvo no chão na mesma distância não é ameaça aérea.
assert.equal(isAirborneThreat({ hp: 40, aiHandler: 7, y: 176 }, 176, 180), false);

// 10) Cenário/prop (aiHandler 0) não é ameaça aérea.
assert.equal(isAirborneThreat({ hp: 40, aiHandler: 0, y: 120 }, 176, 180), false);

// 11) Inimigo morto não é alvo aéreo.
assert.equal(isAirborneThreat({ hp: 0, aiHandler: 7, y: 120 }, 176, 180), false);

// 12) Acima mas muito longe (>220) não engage no filtro comum.
assert.equal(isAirborneThreat({ hp: 40, aiHandler: 7, y: 120 }, 176, 260), false);

console.log('combatTacticsCheck: 12 asserções ok');
