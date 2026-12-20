#!/usr/bin/env node
/**
 * Relatório de fuga com temporizador headless (`FORCE_COUNTDOWN_AFTER`).
 *
 * Uso: node playtest/cdReport.mjs playtest/<dir>
 * Lê events.jsonl (DEATH/DAMAGE/COUNTDOWN) e session.jsonl (decisões com cd != null),
 * e imprime + grava `<dir>/report-cd.md`:
 *  - mortes dentro/fora da janela do contador, com tecla e célula;
 *  - dano ocorrido enquanto o temporizador estava ativo;
 *  - uso de teclas na janela (especialmente A = pulo, X = tiro, UP);
 *  - portas observadas na janela (lado, y, bloqueada) e motivos dominantes;
 *  - ganho vertical (ticks com A e y subindo) — diagnóstico de "não pula na plataforma".
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('uso: node playtest/cdReport.mjs playtest/<dir>');
  process.exit(1);
}
const read = (name) =>
  fs
    .readFileSync(path.join(dir, name), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const events = read('events.jsonl');
const decisions = read('session.jsonl');

const cdRows = decisions.filter((r) => r.cd != null);
const cdStart = cdRows.length ? cdRows[0].tick : -1;
const cdEnd = cdRows.length ? cdRows[cdRows.length - 1].tick : -1;
const inCd = (tick) => cdStart > 0 && tick >= cdStart && tick <= cdEnd;

const deaths = events.filter((e) => e.kind === 'DEATH');
const damages = events.filter((e) => e.kind === 'DAMAGE');
const cdDamages = damages.filter((e) => inCd(e.tick));

// Histograma de teclas na janela
const keyCount = new Map();
let aTicks = 0;
let upTicks = 0;
let climbTicks = 0;
let prevY = new Map();
for (const r of cdRows) {
  const keys = typeof r.keys === 'string' ? r.keys.split('+') : [];
  for (const k of keys) keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
  if (keys.includes('A')) aTicks++;
  if (keys.includes('UP')) upTicks++;
  const py = prevY.get(r.room);
  if (keys.includes('A') && py != null && r.y < py - 2) climbTicks++;
  prevY.set(r.room, r.y);
}

// Motivos e salas na janela
const reasonCount = new Map();
const roomCount = new Map();
for (const r of cdRows) {
  reasonCount.set(r.reason, (reasonCount.get(r.reason) ?? 0) + 1);
  roomCount.set(r.room, (roomCount.get(r.room) ?? 0) + 1);
}
const topReasons = [...reasonCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
const rooms = [...roomCount.entries()].sort((a, b) => b[1] - a[1]);

// Portas observadas durante a janela (agrega por sala+chave)
const doorObs = new Map();
for (const r of cdRows) {
  for (const d of r.doorDetails ?? []) {
    const k = `${r.room}:${d.key}`;
    if (!doorObs.has(k)) doorObs.set(k, { room: r.room, ...d, ticks: 0 });
    doorObs.get(k).ticks++;
  }
}
const doorsSorted = [...doorObs.values()].sort(
  (a, b) => a.room - b.room || a.y - b.y,
);

// Transições de sala na janela
const roomTransitions = events
  .filter((e) => e.kind === 'ROOM' && inCd(e.tick))
  .map((e) => ({ tick: e.tick, from: e.from, to: e.to, reason: e.reason }));

// Posição vertical extrema na janela por sala
const vertical = new Map();
for (const r of cdRows) {
  const cur = vertical.get(r.room) ?? { minY: Infinity, maxY: -Infinity, samples: 0 };
  cur.minY = Math.min(cur.minY, r.y);
  cur.maxY = Math.max(cur.maxY, r.y);
  cur.samples++;
  vertical.set(r.room, cur);
}

const fmtRoom = (id) => `0x${(id >>> 0).toString(16).toUpperCase()}`;
const lines = [];
const push = (s = '') => lines.push(s);

push(`# Relatório de fuga com temporizador — ${dir}`);
push('');
push(`- Janela do contador: ticks **${cdStart}–${cdEnd}** (${cdRows.length} decisões com \`cd != null\`)`);
push(`- Total de mortes no run: ${deaths.length} · **mortes na janela: ${deaths.filter((d) => inCd(d.tick)).length}**`);
push(`- Dano na janela: ${cdDamages.length} evento(s)`);
push('');

push('## Mortes (todas, com marcação da janela)');
push('');
push('| tick | na fuga? | sala | causa | x,y | célula | teclas no GAME OVER |');
push('| --- | --- | --- | --- | --- | --- | --- |');
for (const d of deaths) {
  push(
    `| ${d.tick} | ${inCd(d.tick) ? '**SIM**' : 'não'} | ${fmtRoom(d.room)} | ${d.cause ?? '?'} | ${d.x},${d.y} | ${d.cellBx},${d.cellBy} | ${(d.keys ?? []).join('+')} |`,
  );
}
push('');

push('## Dano durante o contador');
push('');
if (cdDamages.length === 0) {
  push('_Nenhum evento DAMAGE enquanto o temporizador estava ativo._');
} else {
  push('| tick | sala | de→para HP | x,y | célula | teclas | motivo |');
  push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const d of cdDamages) {
    push(
      `| ${d.tick} | ${fmtRoom(d.room)} | ${d.from}→${d.to} | ${d.x},${d.y} | ${d.cellBx},${d.cellBy} | ${(d.keys ?? []).join('+')} | ${(d.reason ?? '').slice(0, 60)} |`,
    );
  }
}
push('');

push('## Teclas na janela de fuga');
push('');
push('| tecla | ticks | % da janela |');
push('| --- | --- | --- |');
for (const [k, n] of [...keyCount.entries()].sort((a, b) => b[1] - a[1])) {
  push(`| ${k} | ${n} | ${((100 * n) / cdRows.length).toFixed(1)}% |`);
}
push('');
push(`- Pulo (A): ${aTicks} ticks (${((100 * aTicks) / cdRows.length).toFixed(1)}%)`);
push(`- UP segurado: ${upTicks} ticks`);
push(`- Ticks com A e y subindo (ganho vertical): ${climbTicks}`);
push('');

push('## Salas e motivos dominantes');
push('');
push('| sala | ticks | y mínimo→máximo (altura) |');
push('| --- | --- | --- |');
for (const [room, n] of rooms) {
  const v = vertical.get(room);
  push(`| ${fmtRoom(room)} | ${n} | ${v.minY} → ${v.maxY} |`);
}
push('');
push('| motivo | ticks |');
push('| --- | --- |');
for (const [reason, n] of topReasons) push(`| ${reason.slice(0, 90)} | ${n} |`);
push('');

push('## Portas observadas na janela (ordem por y = altura)');
push('');
push('| sala | chave | lado | x,y | bloqueada? | ticks de observação |');
push('| --- | --- | --- | --- | --- | --- |');
for (const d of doorsSorted) {
  push(`| ${fmtRoom(d.room)} | ${d.key} | ${d.side} | ${d.x},${d.y} | ${d.blocked ? 'sim' : 'não'} | ${d.ticks} |`);
}
push('');

push('## Transições de sala durante a fuga');
push('');
if (roomTransitions.length === 0) {
  push('_Nenhuma transição registrada na janela._');
} else {
  push('| tick | de | para | motivo |');
  push('| --- | --- | --- | --- |');
  for (const t of roomTransitions) push(`| ${t.tick} | ${fmtRoom(t.from)} | ${fmtRoom(t.to)} | ${(t.reason ?? '').slice(0, 60)} |`);
}
push('');

const md = lines.join('\n');
fs.writeFileSync(path.join(dir, 'report-cd.md'), md);
console.log(md);
