// Métricas da sessão headless (playtest/out/session.jsonl + events.jsonl).
// Uso: node playtest/analyze.mjs [caminho-da-pasta]
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve('playtest/out');
const rows = fs
  .readFileSync(path.join(dir, 'session.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const events = fs.existsSync(path.join(dir, 'events.jsonl'))
  ? fs
      .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  : [];

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : '—');
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const p = (a, q) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : 0);

const run = rows.filter((r) => r.phase === 'RUN');
const inGame = run.filter((r) => r.gs === 8);

const rooms = new Map();
for (const r of rows) {
  const k = r.room ?? -1;
  const e = rooms.get(k) || { room: k, ticks: 0, firstTick: r.tick, lastTick: r.tick, xs: new Set() };
  e.ticks++;
  e.lastTick = r.tick;
  if (r.x != null) e.xs.add(r.x);
  rooms.set(k, e);
}

let best = null;
let cur = null;
for (const r of rows) {
  const k = `${r.room}@${r.x}`;
  if (cur && cur.k === k) cur.n++;
  else {
    if (cur && (!best || cur.n > best.n)) best = cur;
    cur = { k, n: 1, from: r.tick, to: r.tick };
  }
}
if (cur && (!best || cur.n > best.n)) best = cur;

const moves = [];
for (let i = 1; i < inGame.length; i++) {
  if (inGame[i].room === inGame[i - 1].room) moves.push(Math.abs(inGame[i].x - inGame[i - 1].x));
}

const reasons = new Map();
for (const r of rows) reasons.set(r.reason, (reasons.get(r.reason) || 0) + 1);

const keysHit = { LEFT: 0, RIGHT: 0, UP: 0, DOWN: 0, A: 0, B: 0, X: 0, Y: 0, SELECT: 0, START: 0, NONE: 0 };
for (const r of rows) {
  const ks = String(r.keys || '').split('+');
  for (const k of ks) if (k in keysHit) keysHit[k]++;
  if (ks.length === 1 && ks[0] === 'NONE') keysHit.NONE++;
}

const lines = [];
const L = (s = '') => lines.push(s);

L('# Sessão de playtest — métricas');
L('');
L(`Fonte: \`${path.relative(process.cwd(), path.join(dir, 'session.jsonl'))}\` (${rows.length} decisões)`);
L('');
L('## Cobertura');
L('');
L('| métrica | valor |');
L('|---|---|');
L(`| frames emulados | ${rows.at(-1).f} |`);
L(`| tempo de jogo | ${(rows.at(-1).gms / 1000).toFixed(1)} s (${(rows.at(-1).gms / 60000).toFixed(2)} min) |`);
L(`| ticks dentro do jogo (gameState=8) | ${inGame.length} (${pct(inGame.length, rows.length)}) |`);
L(`| decisões por segundo de jogo | ${(inGame.length / (rows.at(-1).gms / 1000)).toFixed(2)} |`);
L(`| frames entre decisões (média) | ${mean(rows.map((r) => r.holdFrames)).toFixed(2)} → ${((mean(rows.map((r) => r.holdFrames)) * 1000) / 60).toFixed(0)} ms de latência |`);
L(`| custo da decisão | média ${mean(rows.map((r) => r.dms)).toFixed(3)} ms · p95 ${p(rows.map((r) => r.dms), 0.95)} ms · máx ${Math.max(...rows.map((r) => r.dms))} ms |`);
L(`| frame novo vs reaproveitado | ${pct(rows.filter((r) => r.fresh).length, rows.length)} fresco |`);
L('');
L('## Progresso');
L('');
L('| métrica | valor |');
L('|---|---|');
L(`| salas visitadas | ${[...rooms.keys()].filter((k) => k > 0).length} |`);
for (const e of [...rooms.values()].sort((a, b) => b.ticks - a.ticks)) {
  L(
    `| sala ${e.room} | ${e.ticks} ticks (${pct(e.ticks, rows.length)}), ticks ${e.firstTick}–${e.lastTick}, ${e.xs.size} posições-x |`,
  );
}
L(`| maior período congelado (mesma sala + mesmo x) | ${best.n} ticks ≈ ${((best.n * mean(rows.map((r) => r.holdFrames)) * 1000) / 60 / 1000).toFixed(0)} s |`);
L(`| |Δx| por decisão dentro da sala | média ${mean(moves).toFixed(2)} px · p95 ${p(moves, 0.95)} px · máx ${Math.max(...moves)} px |`);
L(`| estados (sala,x,y) distintos | ${new Set(inGame.map((r) => `${r.room}@${r.x},${r.y}`)).size} em ${inGame.length} |`);
L(`| cobertura do mapa | ${Math.max(...inGame.map((r) => r.cover || 0))}% |`);
L(`| backlog de portas trancadas | ${Math.max(...inGame.map((r) => r.backlog || 0))} |`);
L(`| deaths / dano | ${events.filter((e) => e.kind === 'DEATH').length} mortes, ${events.filter((e) => e.kind === 'DAMAGE').length} eventos de dano |`);
L('');
L('## Teclas');
L('');
L('| tecla | ticks | % da sessão |');
L('|---|---|---|');
for (const [k, v] of Object.entries(keysHit)) L(`| ${k} | ${v} | ${pct(v, rows.length)} |`);
L('');
L('## Modos / decisões');
L('');
const modes = new Map();
for (const r of rows) modes.set(r.mode, (modes.get(r.mode) || 0) + 1);
L('| modo | ticks | % |');
L('|---|---|---|');
for (const [m, v] of [...modes.entries()].sort((a, b) => b[1] - a[1])) L(`| ${m} | ${v} | ${pct(v, rows.length)} |`);
L('');
L('| motivo (top 12) | ticks | % |');
L('|---|---|---|');
for (const [reason, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
  L(`| ${String(reason).replace(/\|/g, '/')} | ${n} | ${pct(n, rows.length)} |`);
}
L('');
L('## Detector de "estou perdido"');
L('');
const sev = new Map();
for (const r of rows) sev.set(r.lostSev, (sev.get(r.lostSev) || 0) + 1);
L('| severidade | ticks |');
L('|---|---|');
for (const [s, n] of [...sev.entries()].sort((a, b) => a[0] - b[0])) L(`| ${s} | ${n} |`);
L(`| lost=true | ${rows.filter((r) => r.lost).length} ticks |`);
L(`| causas reportadas | ${[...new Set(rows.map((r) => r.lostCause).filter(Boolean))].join(', ') || 'nenhuma'} |`);
L('');
L('## Munição / inventário observado');
L('');
const inv = (k) => [...new Set(rows.map((r) => r[k]).filter((v) => v != null))].sort((a, b) => a - b);
L(`- mísseis: ${inv('mis').join('→') || '—'} · supers: ${inv('sup').join('→')} · power bombs: ${inv('pb').join('→')}`);
L(`- item do HUD selecionado: ${[...new Set(rows.map((r) => r.hud))].join(',')} (0 = feixe)`);
L(`- nº de habilidades declaradas pelo WRAM: ${[...new Set(rows.map((r) => r.abil))].join(',')}`);
L(`- energia: ${Math.min(...rows.filter((r) => r.hp != null).map((r) => r.hp))}–${Math.max(...rows.filter((r) => r.hp != null).map((r) => r.hp))} / ${Math.max(...rows.filter((r) => r.hpMax != null).map((r) => r.hpMax))}`);
L(`- inimigos na tela: ${[...new Set(rows.map((r) => r.en))].join(',') || '—'} · PLMs: ${[...new Set(rows.map((r) => r.plm))].join(',')} · portas: ${[...new Set(rows.map((r) => r.doors))].join(',')}`);
L('');
L('## Sensor de itens e execução (referência humana)');
L('');
{
  let prevHpMax = null;
  let prevMis = null;
  let prevSup = null;
  let prevPb = null;
  let prevAbil = null;
  let tankGrows = 0;
  let missileGrows = 0;
  let missileShots = 0;
  let superGrows = 0;
  let pbGrows = 0;
  let maskGrows = 0;
  for (const r of inGame) {
    if (prevHpMax != null && r.hpMax != null && r.hpMax > prevHpMax) tankGrows++;
    if (prevMis != null && r.mis != null) {
      if (r.mis > prevMis) missileGrows++;
      if (r.mis < prevMis) missileShots++;
    }
    if (prevSup != null && r.sup != null && r.sup > prevSup) superGrows++;
    if (prevPb != null && r.pb != null && r.pb > prevPb) pbGrows++;
    if (prevAbil != null && r.abil != null && r.abil > prevAbil) maskGrows++;
    if (r.hpMax != null) prevHpMax = r.hpMax;
    if (r.mis != null) prevMis = r.mis;
    if (r.sup != null) prevSup = r.sup;
    if (r.pb != null) prevPb = r.pb;
    if (r.abil != null) prevAbil = r.abil;
  }
  const morphTicks = rows.filter((r) => {
    const ks = String(r.keys || '').split('+');
    return ks.includes('DOWN') && ks.includes('B');
  }).length;
  const mapReads = rows.filter((r) => String(r.reason || '').includes('Mapa')).length;
  const kindHist = new Map();
  for (const r of rows) kindHist.set(r.targetKind, (kindHist.get(r.targetKind) || 0) + 1);
  L(`- tanques de energia (hpMax crescente): ${tankGrows} transição(ões)`);
  L(`- mísseis: crescimentos de estoque ${missileGrows} · decréscimos (tiros) ${missileShots} · teto observado ${Math.max(...rows.map((r) => r.mis ?? 0))}`);
  L(`- supers: ${superGrows} transição(ões) · max ${Math.max(...rows.map((r) => r.sup ?? 0))} · power bombs: ${pbGrows} transição(ões) · max ${Math.max(...rows.map((r) => r.pb ?? 0))}`);
  L(`- habilidades (mask/abil) em crescimento: ${maskGrows} transição(ões)`);
  L(`- Morfosfera em uso (DOWN+B): ${morphTicks} ticks (${pct(morphTicks, rows.length)})`);
  L(`- troca de slot (SELECT): ${keysHit.SELECT} ticks (${pct(keysHit.SELECT, rows.length)}) · item de HUD !=0: ${rows.filter((r) => r.hud != null && r.hud !== 0).length} ticks`);
  L(`- consultas de mapa (motivo "Mapa"): ${mapReads} ticks`);
  L(`- alvo por targetKind: ${[...kindHist.entries()].map(([k, n]) => `${k ?? '—'}=${n}`).join(' · ')}`);
  L(`- itens visíveis na sala (items>0): ${rows.filter((r) => (r.items ?? 0) > 0).length} ticks`);
}
L('');
L('## Eventos');
L('');
const kinds = new Map();
for (const e of events) kinds.set(e.kind, (kinds.get(e.kind) || 0) + 1);
for (const [k, n] of [...kinds.entries()].sort((a, b) => b[1] - a[1])) L(`- ${k}: ${n}`);
const stuckVals = rows.map((r) => r.stuck || 0);
L(`- contador de travamento da sala: máx ${Math.max(...stuckVals)} ticks; ≥100 em ${stuckVals.filter((s) => s >= 100).length} ticks (${pct(stuckVals.filter((s) => s >= 100).length, rows.length)})`);
L('');
console.log(lines.join('\n'));

// ── portão de regressão (§12 do relatório) ───────────────────────────────────────────────
// Impresso no final e espelhado em `<dir>/gate.md`, para que um `npm run check:playtest` futuro
// possa ler PASS/FAIL sem abrir o resto. As duas regras são as que o playtest de 25 min violou:
//   R1  ≥ 5 salas diferentes em 25 min de jogo
//   R2  nenhuma sequência de >240 ticks na mesma sala sem ganho horizontal (≥20 px) nem troca de
//       sala — é o "presa em x=37 por 21,9 min" virando critério objetivo
{
  const g = [];
  const say = (s) => {
    g.push(s);
  };
  const inGameRows = rows.filter((r) => r.gs === 8);
  const seq = inGameRows.length ? inGameRows : rows;
  let run = 1,
    worstRun = 1,
    worstAt = null,
    anchorX = seq[0]?.x ?? 0,
    anchorY = seq[0]?.y ?? 0,
    anchorRoom = seq[0]?.room ?? -1,
    frozenRun = 1,
    worstFrozen = 1,
    worstFrozenAt = null;
  for (let i = 1; i < seq.length; i++) {
    const r = seq[i];
    const prev = seq[i - 1];
    const sameRoom = r.room === prev.room;
    if (!sameRoom) {
      run = 1;
      frozenRun = 1;
      anchorRoom = r.room;
      anchorX = r.x;
      anchorY = r.y;
      continue;
    }
    run++;
    // GANHO SÓ HORIZONTAL, de propósito. Deixei entrar "|Δy| ≥ 40" e o portão passou a perdoar o
    // sintoma exato do relatório: no poço ela quicava 40 px por pulo, então "ganhou altura" a cada
    // 8 ticks e os 9.221 ticks viraram 145. Escalada de verdade troca de sala ou anda na horizontal;
    // pulo no lugar não. (A isenção que ficou é a de luta de chefe.)
    const gained = Math.abs(r.x - anchorX) >= 20;
    // (a isenção de combate foi testada e REJEITADA: ela mascara o laço de 9.221 ticks da
    // sessão-base, porque havia inimigo na tela. O portão é deliberadamente mais duro que o
    // StuckSentinel — é o "piso" do relatório, não a regra do agente.)
    if (gained) {
      anchorX = r.x;
      anchorY = r.y;
      frozenRun = 1;
    } else if (r.boss != null) {
      // BRIGA DE CHEFE é a única isenção. "Qualquer inimigo vivo na sala" foi testado e rejeitado:
      // é exatamente o que escondia os 9.221 ticks da sessão-base (havia Readme na tela). O chefe,
      // não — e é a mesma regra que o EscapeLadder usa para não intervir no meio da luta.
      frozenRun = 1;
      anchorX = r.x;
      anchorY = r.y;
    } else {
      frozenRun++;
      if (frozenRun > worstFrozen) {
        worstFrozen = frozenRun;
        worstFrozenAt = { tick: r.tick, room: r.room, x: r.x };
      }
    }
    if (run > worstRun) {
      worstRun = run;
      worstAt = { tick: r.tick, room: r.room, from: prev.tick };
    }
  }
  // OS LIMIARES ESCALAM COM A JANELA: `npm run check:playtest` roda 5 min de jogo, o relatório
  // cobrou 25. Fixar "≥5 salas" faria o probe rápido reprovar por comprimento, não por defeito —
  // e um portão que reclama do tamanho é um portão que vão desligar.
  const gameSec = Math.max(...rows.map((r) => r.gms || 0)) / 1000;
  const minutes = gameSec / 60;
  const minRooms = Math.max(3, Math.round(minutes / 4));
  const maxFrozen = Math.max(240, Math.round(minutes * 10));
  const roomCount = rooms.size;
  const r1 = roomCount >= minRooms;
  const r2 = worstFrozen <= maxFrozen;
  const selPct = (keysHit.SELECT || 0) / Math.max(1, rows.length);
  say('## Portão de regressão (§12)');
  say('');
  say(
      `- ${r1 ? 'PASS' : 'FAIL'} · R1 salas visitadas: ${roomCount} (mínimo ${minRooms} em ${minutes.toFixed(0)} min)`,
    );
  say(
    `- ${r2 ? 'PASS' : 'FAIL'} · R2 maior trecho preso (mesma sala, sem 20 px de ganho horizontal, fora de luta de chefe): ${worstFrozen} ticks · limite ${maxFrozen}${worstFrozenAt ? ` @tick ${worstFrozenAt.tick} sala ${worstFrozenAt.room} x=${worstFrozenAt.x}` : ''}`,
  );
  say(`- contexto · maior período na mesma sala (em movimento conta): ${worstRun} ticks${worstAt ? ` @sala ${worstAt.room}` : ''}`);
  say(`- contexto · SELECT pressionado em ${(100 * selPct).toFixed(1)}% dos ticks (porta verde/amarela exige girar o slot)`);
  say(`- contexto · decisões por segundo de jogo: ${(rows.length / Math.max(1, gameSec)).toFixed(2)} · custo médio ${mean(rows.map((r) => r.dms || 0)).toFixed(2)} ms/decisão`);
  say(`- contexto · travamento declarado pelo agente: máx ${Math.max(...stuckVals)} ticks, ≥240 em ${stuckVals.filter((s) => s >= 240).length} ticks`);
  const cdTicks = rows.filter((r) => (r.cd ?? 0) > 0).length;
  say(
    `- contexto · ticks com contagem regressiva da área (modo fuga): ${cdTicks}${
      cdTicks === 0 ? ' · a janela nunca entrou em fuga — o portão NÃO cobre o modo fuga (ver mapAgentSim §M)' : ''
    }`,
  );
  say(`- contexto · correções de si mesma registradas: ${Math.max(...rows.map((r) => r.corr ?? 0), 0)}`);
  say(`- contexto · ticks com aperto curto (≤3 frames): ${rows.filter((r) => (r.holdFrames ?? 9) <= 3).length} de ${rows.length} (${pct(rows.filter((r) => (r.holdFrames ?? 9) <= 3).length, rows.length)})`);
  // R3/R4/R5 · MODO FUGA COM PROVA DE HARDWARE. Só valem quando a sessão tem ticks de contador —
  // que é zero em qualquer janela normal (a ROM não arma o timer sozinha em 25 min). Para cobrir o
  // modo fuga no ROM real: `FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45 npx tsx
  // playtest/aiPlaytest.ts` injeta $7E:0943/$0947/$0946, as mesmas células que readMetroidWram lê.
  // Sem isso o portão é cego exatamente ao cenário do print do usuário.
  const cdRows = rows.filter((r) => r.phase === 'RUN' && (r.cd ?? 0) > 0);
  let cdWorstFrozen = 0;
  let cdFrozenAt = null;
  {
    let prevCd = null;
    let frozenRun = 0;
    let cdAnchorX = 0;
    let cdAnchorRoom = null;
    for (const r of cdRows) {
      const cont =
        prevCd && r.room === cdAnchorRoom && r.room === prevCd.room && Math.abs((r.x ?? 0) - cdAnchorX) < 20;
      if (!cont) {
        frozenRun = 1;
        cdAnchorX = r.x ?? 0;
        cdAnchorRoom = r.room;
      } else {
        frozenRun++;
        if (frozenRun > cdWorstFrozen) {
          cdWorstFrozen = frozenRun;
          cdFrozenAt = { tick: r.tick, room: r.room, x: r.x };
        }
      }
      prevCd = r;
    }
  }
  const cdStart = cdRows.filter((r) => (r.keys || '').split('+').includes('START')).length;
  const cdFuga = cdRows.filter((r) => /fuga do contador/.test(r.target || '')).length;
  const cdHold = cdRows.filter((r) => !/LEFT|RIGHT|UP|DOWN/.test(r.keys || '')).length;
  const cdCoverPct = cdRows.length ? Math.round((1000 * cdFuga) / cdRows.length) / 10 : 0;
  const maxCdFrozen = 90;
  const r3 = cdRows.length === 0 || cdWorstFrozen <= maxCdFrozen;
  const r4 = cdStart === 0;
  const r5 = cdRows.length === 0 || cdCoverPct >= 30;
  say('');
  say('## Modo fuga sob contador (R3–R5)');
  say('');
  if (cdRows.length === 0) {
    say('- n/d · nenhum tick de contador nesta sessão — rode com `FORCE_COUNTDOWN_AFTER` para cobrir');
  } else {
    say(
      `- ${r3 ? 'PASS' : 'FAIL'} · R3 maior trecho preso sob o contador: ${cdWorstFrozen} ticks · limite ${maxCdFrozen}${cdFrozenAt ? ` @tick ${cdFrozenAt.tick} sala ${cdFrozenAt.room} x=${cdFrozenAt.x}` : ''} (${cdRows.length} ticks de fuga)`,
    );
    say(
      `- ${r4 ? 'PASS' : 'FAIL'} · R4 START pressionado sob o contador: ${cdStart} ticks (mapa não se abre com a área explodindo)`,
    );
    say(
      `- ${r5 ? 'PASS' : 'FAIL'} · R5 alvo de fuga em ${cdCoverPct}% dos ticks (${cdFuga}/${cdRows.length}) · sem tecla direcional em ${Math.round((1000 * cdHold) / cdRows.length) / 10}%`,
    );
  }
  say('');
  const gateOk = r1 && r2 && r3 && r4 && r5;
  say(gateOk ? '**GATE: PASS**' : '**GATE: FAIL**');
  fs.writeFileSync(path.join(dir, 'gate.md'), g.join('\n') + '\n');
  console.log('\n' + g.join('\n'));
  process.exitCode = gateOk ? 0 : 1;
}
