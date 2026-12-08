/**
 * Verificação da guarda espacial (`src/lib/spatialGuard.ts`).
 *
 *   npm run check:spatial
 *
 * Este suíte existe por causa de um vídeo: o do X-Fusion 1.3, entre 02:40 e 03:23, em que a
 * agente ficou 40 s (≈350 ticks) pulando e atirando no canto superior esquerdo da sala
 * pós-túnel, **sem nunca ficar parada**. Todas as suítes anteriores passavam: o sentinela
 * mede travamento, e ela estava se movendo.
 *
 * Cada bloco abaixo é uma das afirmações da especificação transformada em teste. São
 * asserções sobre **geometria e histórico**, nunca sobre coordenadas de uma sala específica:
 * uma regra que só funciona na sala 0x8CB3 quebra na próxima ROM.
 *
 * Suíte pura: sem DOM, sem emulador, sem WRAM. Roda em ~20 ms.
 */
import {
  ActionThrottle,
  RegionPenalty,
  SpatialGuard,
  SpatialLoopDetector,
  StepAssist,
  classifyPhase,
  isSolidFloorTile,
  probeFloor,
  regionId,
  regionOf,
  type StepInput,
} from '../src/lib/spatialGuard';

let passed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `  ${detail}` : ''}`);
  }
}

function section(t: string): void {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

const ROOM = 0x8cb3;
const W = 512;
const H = 448;

/* ============================================================ A. geometria ===== */
section('A. Região: a sala é dividida em terços × bandas, sem coordenada fixa');
{
  const left = regionOf(20, 20, W, H);
  const mid = regionOf(256, 20, W, H);
  const right = regionOf(500, 20, W, H);
  const top = regionOf(256, 10, W, H);
  const bottom = regionOf(256, 400, W, H);
  check('terço esquerdo', left.h === 'L', left.h);
  check('terço central', mid.h === 'C', mid.h);
  check('terço direito', right.h === 'R', right.h);
  check('banda de cima', top.v === 'TOP', top.v);
  check('banda de baixo', bottom.v === 'BOTTOM', bottom.v);
  check('a região do ciclo do vídeo é a de cima à esquerda', regionId(left) === 'L:TOP', regionId(left));
  check('sala estreita não quebra a divisão', regionOf(5, 5, 64, 64).h === 'L');
}

/* ================================================== B. detector de ciclo ===== */
section('B. SpatialLoopDetector: o ciclo que o sentinela não via (02:40–03:23)');
{
  // O ciclo do vídeo: escadaria ⇄ vão superior esquerdo. A Samus NUNCA para — ela sobe,
  // bate na parede da esquerda, cai na escadaria e sobe de novo.
  const loopPattern: Array<{ x: number; y: number }> = [
    { x: 40, y: 40 }, // vão superior esquerdo
    { x: 24, y: 44 }, // parede sólida da esquerda
    { x: 32, y: 60 },
    { x: 56, y: 80 },
    { x: 64, y: 96 }, // escadaria
    { x: 56, y: 80 },
    { x: 32, y: 60 },
    { x: 24, y: 44 },
  ];

  const d = new SpatialLoopDetector();
  let detectedAt = -1;
  for (let t = 0; t < 120; t++) {
    const p = loopPattern[t % loopPattern.length]!;
    const v = d.feed({
      tick: t,
      roomId: ROOM,
      x: p.x,
      y: p.y,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: p.y >= 80,
      pressing: 'LEFT',
      dx: 0,
    });
    if (v.loopDetected && detectedAt < 0) detectedAt = t;
  }
  const v = d.current;
  check('o ciclo da sala pós-túnel é detectado', v.loopDetected, `severity=${v.severity}`);
  check('a severidade é a máxima (ciclo com eixo vertical)', v.severity === 2, `severity=${v.severity}`);
  check(
    'detecta em menos de 5 s de falta de progresso (≈43 ticks a 115 ms)',
    detectedAt >= 0 && detectedAt <= 43,
    `tick=${detectedAt}`,
  );
  check('a região do ciclo é a de cima à esquerda', v.region?.h === 'L' && v.region?.v === 'TOP', JSON.stringify(v.region));
  check('o deslocamento líquido é ~0 (ela volta ao ponto de partida)', v.netDx < 32, `netDx=${v.netDx}`);
  check('o ciclo tem eixo vertical (sobe e cai)', v.rows >= 2, `rows=${v.rows}`);
}
{
  // CONTRA-TESTE 1: pacing horizontal no corredor. Também revisita células, mas é o
  // `StuckSentinel.oscillating` que resolve — aqui não pode virar "ciclo vertical".
  const d = new SpatialLoopDetector();
  for (let t = 0; t < 200; t++) {
    const phase = Math.floor(t / 3) % 2;
    const x = 40 + phase * 24 + (t % 3) * 8;
    d.feed({
      tick: t,
      roomId: ROOM,
      x,
      y: 200,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: true,
      pressing: phase === 0 ? 'RIGHT' : 'LEFT',
      dx: 0,
    });
  }
  check('pacing horizontal no mesmo eixo NÃO é ciclo vertical', d.current.severity !== 2, `severity=${d.current.severity}`);
  check('pacing horizontal é sinalizado como suspeita (1)', d.current.severity === 1, `severity=${d.current.severity}`);
}
{
  // CONTRA-TESTE 2: exploração de verdade — muitas células distintas, ganho líquido.
  const d = new SpatialLoopDetector();
  for (let t = 0; t < 200; t++) {
    d.feed({
      tick: t,
      roomId: ROOM,
      x: 20 + t * 6,
      y: 60 + (t % 11) * 4,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: true,
      pressing: 'RIGHT',
      dx: 6,
    });
  }
  check('exploração com ganho líquido não é ciclo', d.current.loopDetected === false, `severity=${d.current.severity}`);
  check('e não há revisitas no caminho', d.current.revisits === 0, `revisits=${d.current.revisits}`);
}
{
  // CONTRA-TESTE 3: em combate o ciclo é do jogo (luta de chefe), não do agente.
  const d = new SpatialLoopDetector();
  for (let t = 0; t < 200; t++) {
    const p = [
      { x: 40, y: 40 },
      { x: 24, y: 44 },
      { x: 56, y: 80 },
      { x: 64, y: 96 },
      { x: 56, y: 80 },
      { x: 24, y: 44 },
    ][t % 6]!;
    d.feed({
      tick: t,
      roomId: ROOM,
      x: p.x,
      y: p.y,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: p.y >= 80,
      pressing: 'LEFT',
      dx: 0,
      inCombat: true,
    });
  }
  check('em combate o ciclo não dispara a recuperação', d.current.loopDetected === false, `severity=${d.current.severity}`);
}
{
  // CONTRA-TESTE 4: evento de progresso (item) quebra o ciclo.
  const d = new SpatialLoopDetector();
  let loop2 = false;
  for (let t = 0; t < 200; t++) {
    const p = [
      { x: 40, y: 40 },
      { x: 24, y: 44 },
      { x: 56, y: 80 },
      { x: 64, y: 96 },
      { x: 56, y: 80 },
      { x: 24, y: 44 },
    ][t % 6]!;
    const v = d.feed({
      tick: t,
      roomId: ROOM,
      x: p.x,
      y: p.y,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: p.y >= 80,
      pressing: 'LEFT',
      dx: 0,
      progressEvent: t % 30 === 0,
    });
    if (v.loopDetected) loop2 = true;
  }
  check('progresso real impede o diagnóstico de loop', loop2 === false);
}
{
  // Trocar de sala zera tudo.
  const d = new SpatialLoopDetector();
  for (let t = 0; t < 60; t++) {
    d.feed({
      tick: t,
      roomId: ROOM,
      x: 40 + (t % 5) * 8,
      y: 40,
      roomWidthPx: W,
      roomHeightPx: H,
      grounded: true,
      pressing: 'RIGHT',
      dx: 8,
    });
  }
  d.feed({
    tick: 60,
    roomId: ROOM + 1,
    x: 10,
    y: 10,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: 'RIGHT',
    dx: 0,
    roomChanged: true,
  });
  check('trocar de sala zera o contador de ticks na sala', d.current.ticksInRoom === 1, `ticks=${d.current.ticksInRoom}`);
  check('e zera as revisitas', d.current.revisits === 0, `revisits=${d.current.revisits}`);
}

/* ================================================= C. penalidade de região === */
section('C. RegionPenalty: "não é por aqui" TEM cooldown');
{
  const p = new RegionPenalty();
  p.penalize('L:TOP', 100);
  check('região penalizada está bloqueada antes do fim do cooldown', p.isPenalized('L:TOP', 99));
  check('e liberada depois', p.isPenalized('L:TOP', 100) === false);
  check('região não penalizada nunca bloqueia', p.isPenalized('R:BOTTOM', 10) === false);

  p.penalize(`${ROOM}:L:TOP`, 100);
  p.penalize(`${ROOM}:R:BOTTOM`, 100);
  p.clearRoom(ROOM);
  check('limpar a sala libera as penalidades dela', p.isPenalized(`${ROOM}:L:TOP`, 50) === false);

  p.penalize(`${ROOM}:L:TOP`, 100);
  p.clear();
  check('limpar tudo (troca de fase) libera as penalidades', p.isPenalized(`${ROOM}:L:TOP`, 50) === false);

  // observabilidade (RNF03): as penalidades VIGENTES são expostas, com o tick em que expiram
  const p2 = new RegionPenalty();
  p2.penalize(`${ROOM}:L:TOP`, 100);
  p2.penalize(`${ROOM}:R:BOTTOM`, 40);
  const live = p2.entries(50);
  check('a observabilidade lista só as penalidades vigentes', live.length === 1 && live[0]!.key === `${ROOM}:L:TOP`, JSON.stringify(live));
  check('e informa até quando vale', live[0]!.untilTick === 100, `untilTick=${live[0]?.untilTick}`);
  check('penalidade vencida não aparece na observabilidade', p2.entries(120).length === 0);
}

/* ======================================================= D. degrau baixo ===== */
section('D. StepAssist: degrau baixo (02:19–02:27)');
{
  const s = new StepAssist();
  const base: StepInput = { tick: 0, pressing: 'RIGHT', dx: 0, grounded: true, x: 100 };
  let action = 'NONE';
  let at = -1;
  for (let t = 1; t <= 5; t++) {
    const v = s.feed({ ...base, tick: t });
    if (v.action !== 'NONE') {
      action = v.action;
      at = t;
    }
  }
  check('encostada no degrau, o pulo curto vem em ~0,6 s (5 ticks)', action === 'JUMP_FORWARD' && at === 5, `action=${action}@${at}`);

  // o pulo acontece: ela sai do chão e volta no MESMO ponto (degrau não cedeu)
  const s2 = new StepAssist();
  let seq: string[] = [];
  for (let t = 1; t <= 20; t++) {
    const airborne = t >= 6 && t <= 8;
    const v = s2.feed({ ...base, tick: t, grounded: !airborne });
    if (v.action !== 'NONE') seq.push(`${v.action}@${t}`);
  }
  check('degrau que não cede → o pulo é tentado', seq.some((s) => s.startsWith('JUMP_FORWARD')), seq.join(','));
  check('e depois a direção é invertida (volta pela saída anterior)', seq.some((s) => s.startsWith('INVERT')), seq.join(','));
  check('a inversão acontece depois do pouso, não antes', seq.indexOf('INVERT@1') < 0 && seq.some((s) => s.startsWith('INVERT@')), seq.join(','));

  // se ela avança, o contador zera
  const s3 = new StepAssist();
  let afterMove = -1;
  for (let t = 1; t <= 10; t++) {
    const v = s3.feed({ ...base, tick: t, dx: t === 8 ? 5 : 0, x: 100 + (t >= 8 ? 5 : 0) });
    if (t === 8) afterMove = v.blockedTicks;
  }
  check('avanço real zera o contador de degrau', afterMove === 0, `blocked=${afterMove}`);

  // sem direção pressionada não há degrau
  const s4 = new StepAssist();
  let none = true;
  for (let t = 1; t <= 30; t++) {
    const v = s4.feed({ ...base, tick: t, pressing: null });
    if (v.action !== 'NONE') none = false;
  }
  check('sem direção pressionada nunca há pulo de degrau', none);
}

/* ================================================== E. aberturas no piso ===== */
section('E. probeFloor: o poço vertical do canto inferior direito');
{
  // sala 16×14 blocos; chão firme em tudo, MENOS nas colunas 13-15 (o poço) e nas linhas 0-1.
  const width = 16;
  const height = 14;
  const isSolid = (bx: number, by: number): boolean => {
    if (bx < 0 || by < 0 || bx >= width || by >= height) return false;
    if (bx >= 13 && by >= 10) return false; // poço vertical no canto inferior direito
    return by !== 0;
  };
  const view = { width, height, isSolid };

  const atFloor = probeFloor(view, 5, 9, 'RIGHT', 3);
  check('no meio do piso não há buraco', atFloor.openBelow === false && atFloor.openAhead === false);

  const nearPit = probeFloor(view, 11, 9, 'RIGHT', 3);
  check('a 2 blocos do poço a abertura à frente é vista', nearPit.openAhead === true, `openAheadAt=${nearPit.openAheadAt}`);
  check('e a distância é medida em blocos', nearPit.openAheadAt === 2, `openAheadAt=${nearPit.openAheadAt}`);

  const overPit = probeFloor(view, 13, 11, 'RIGHT', 3);
  check('em cima do poço não há chão abaixo', overPit.openBelow === true);

  const left = probeFloor(view, 11, 9, 'LEFT', 3);
  check('olhando para a esquerda a abertura não aparece', left.openAhead === false);

  check('tipo de bloco 0x8 é chão firme', isSolidFloorTile(0x8, 5, 14));
  check('tipo de bloco 0x0 (vazio) não é chão', isSolidFloorTile(0x0, 5, 14) === false);
  check('tipo 0x9 só é chão na última linha', isSolidFloorTile(0x9, 5, 14) === false && isSolidFloorTile(0x9, 13, 14));
}

/* ================================================ F. orçamento de ação ===== */
section('F. ActionThrottle: fim do spin-jump e do tiro contínuo');
{
  const th = new ActionThrottle(5, 4);
  check('primeiro pulo passa', th.takeJump(0) === true);
  check('pulo seguinte é barrado pelo orçamento', th.takeJump(1) === false);
  check('pulo com prioridade ignora o orçamento', th.takeJump(1, true) === true);
  check('depois do cooldown o pulo volta', th.takeJump(6) === true);

  const th2 = new ActionThrottle(5, 4);
  check('primeiro tiro passa', th2.takeShoot(0) === true);
  check('tiro seguinte é barrado', th2.takeShoot(2) === false);
  check('tiro com prioridade passa', th2.takeShoot(2, true) === true);
}

/* ==================================================== G. fase do jogo ===== */
section('G. classifyPhase: menu / cutscene / exploração / fuga');
{
  check('contador rodando = fuga', classifyPhase({ countdownActive: true, gameState: 8, menuScreen: 0 }) === 'ESCAPE');
  check('gameState fora do 8 = menu', classifyPhase({ countdownActive: false, gameState: 0, menuScreen: 1 }) === 'MENU');
  check('cutscene = cutscene', classifyPhase({ countdownActive: false, gameState: 8, menuScreen: 0, cutsceneHold: true }) === 'CUTSCENE');
  check('jogando normal = exploração', classifyPhase({ countdownActive: false, gameState: 8, menuScreen: 0 }) === 'EXPLORE');
}
{
  // A REGRA DE TRANSIÇÃO: na fuga, a porta que era trancada vira saída — as penalidades
  // antigas têm de morrer com a virada de fase.
  const g = new SpatialGuard();
  g.regions.penalize('0x8cb3:L:TOP', 9999);
  check('antes da virada a penalidade vale', g.regions.isPenalized('0x8cb3:L:TOP', 10));
  g.feed({
    tick: 1,
    roomId: ROOM,
    x: 10,
    y: 10,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: null,
    dx: 0,
    phase: 'ESCAPE',
  });
  check('a virada para fuga limpa as penalidades', g.regions.isPenalized('0x8cb3:L:TOP', 10) === false);
  check('e a fase ficou registrada', g.lastPhase === 'ESCAPE');
}

/* ================================================ H. agregado e reinício === */
section('H. SpatialGuard: o agregado que o agente consome');
{
  const g = new SpatialGuard();
  const v = g.feed({
    tick: 1,
    roomId: ROOM,
    x: 100,
    y: 100,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: 'RIGHT',
    dx: 0,
    phase: 'EXPLORE',
  });
  check('o agregado devolve o veredicto do detector', typeof v.loopDetected === 'boolean');
  check('o agregado expõe as penalidades', g.regions instanceof RegionPenalty);
  check('o agregado expõe o degrau', g.step instanceof StepAssist);
  check('o agregado expõe o orçamento de ação', g.throttle instanceof ActionThrottle);
  g.reset();
  check('reset limpa o detector', g.loop.current.loopDetected === false);
  check('reset limpa o orçamento', g.throttle.jumpTick === -9999);
}

/* ========================== I. transição de fase e portas esquecidas (RF02) === */
section('I. Virada de fase: a porta trancada na exploração pode estar liberada na fuga');
{
  // O agregado precisa EXPUIR a virada de fase, porque é ela que manda apagar a memória
  // de porta fechada. A memória mora no agente (grafo de salas), mas o gatilho mora aqui.
  const g = new SpatialGuard();
  g.regions.penalize(`${ROOM}:L:TOP`, 9999);
  g.feed({
    tick: 1,
    roomId: ROOM,
    x: 100,
    y: 100,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: null,
    dx: 0,
    phase: 'EXPLORE',
  });
  check('a fase inicial é registrada', g.lastPhase === 'EXPLORE');
  check('na exploração a penalidade vale', g.regions.isPenalized(`${ROOM}:L:TOP`, 10));
  g.feed({
    tick: 2,
    roomId: ROOM,
    x: 100,
    y: 100,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: null,
    dx: 0,
    phase: 'ESCAPE',
  });
  check('a virada para fuga limpa as penalidades', g.regions.isPenalized(`${ROOM}:L:TOP`, 10) === false);
  check('e a fase ficou registrada', g.lastPhase === 'ESCAPE');

  // e a virada para MENU também invalida: o mundo mudou de novo
  const g2 = new SpatialGuard();
  g2.regions.penalize(`${ROOM}:L:TOP`, 9999);
  g2.feed({
    tick: 1,
    roomId: ROOM,
    x: 100,
    y: 100,
    roomWidthPx: W,
    roomHeightPx: H,
    grounded: true,
    pressing: null,
    dx: 0,
    phase: 'MENU',
  });
  check('a virada para menu também invalida as penalidades', g2.regions.isPenalized(`${ROOM}:L:TOP`, 10) === false);
  check('e a fase ficou registrada', g2.lastPhase === 'MENU');
}

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mGUARDA ESPACIAL OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
