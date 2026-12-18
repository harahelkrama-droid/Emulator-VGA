/* ==== RETROPLAY · guarda espacial (cópia leve) ====
 *
 * Por que um trecho separado: a cópia leve (public/standalone.html) e o export do GitHub
 * (src/lib/githubExport.ts) têm CADA UM o seu próprio laço de IA, e esse laço é uma cópia
 * independente do LocalVisionAgent do app. A guarda espacial (RF01–RF06) é o que impede o
 * laço de 40 s no canto da sala que o sentinela de travamento não enxerga — e o sentinela
 * mede parada, não repetição.
 *
 * Este trecho é a MESMA regra do src/lib/spatialGuard.ts, em JavaScript puro, sem DOM:
 *  - detector de ciclo espacial (célula revisitada, sem ganho líquido, com eixo vertical);
 *  - recuperação em duas fases: descer ao piso e varrer na direção da abertura;
 *  - abertura de piso (poço vertical) derivada da geometria, sem coordenada fixa;
 *  - penalidade regional com cooldown e invalidação na virada de fase global (RF02).
 *
 * As MESMAS regras vivem em src/lib/spatialGuard.ts, com suíte própria
 * (npm run check:spatial). Este arquivo é a porta de entrada para a cópia leve; se as duas
 * divergirem, o comportamento diverge entre o app e o site — por isso o script de sync
 * injeta este texto nos dois lugares e o CI verifica.
 *
 * NÃO usar template literal nem a sintaxe de interpolar aqui: este texto é injetado dentro de um template
 * literal do TypeScript (src/lib/githubExport.ts).
 */
var SPAT_WINDOW = 24;        // janela deslizante do detector (≈2,8 s a 115 ms/tick)
var SPAT_MIN_REVISITS = 3;   // revisitas mínimas na janela para falar em ciclo
var SPAT_MAX_NET_DX = 32;    // deslocamento líquido máximo (px) — o ciclo devolve ao ponto de partida
var SPAT_MIN_CYCLE = 34;     // duração mínima do ciclo (≈4 s) antes do diagnóstico
var SPAT_MAX_CELLS = 10;     // células distintas na janela — acima disso é exploração
var SPAT_RECOVERY_TICKS = 60; // teto da recuperação (≈7 s)
var SPAT_REGION_COOLDOWN = 150;
var SPAT_SOLID = { 8: 1, 10: 1, 1: 1, 11: 1, 12: 1, 14: 1, 15: 1 };
var spState = {
  room: -1,
  samples: [],
  visits: new Map(),
  phase: 'EXPLORE',
  recovery: null,
  penalties: new Map(),
};

/** o bloco (bx,by) é chão firme? (mesma tabela do spatialGuard.ts) */
function spSolid(w, bx, by) {
  if (!w || !w.bt || !w.rw || !w.rh) return false;
  if (bx < 0 || by < 0 || bx >= w.rw || by >= w.rh) return by >= w.rh;
  var t = blk(w, bx, by);
  if (t === 0x9) return by === w.rh - 1;
  return SPAT_SOLID[t] === 1;
}

/** a região do ciclo: terço horizontal × banda vertical (sem coordenada fixa) */
function spRegion(x, y, wpx, hpx) {
  var third = x < wpx / 3 ? 'L' : x < (2 * wpx) / 3 ? 'C' : 'R';
  var band = y < hpx / 2 ? 'TOP' : 'BOTTOM';
  return third + ':' + band;
}

/**
 * Onde está a ABERTURA do piso (RF03): a linha de baixo para cima que tem chão firme E um
 * vão. É o poço vertical do canto inferior direito na sala pós-túnel, a passagem baixa numa
 * sala de Norfair, e nada numa sala sem saída — tudo derivado da geometria.
 */
function spFloorOpening(w) {
  if (!w || !w.bt || !w.rw || !w.rh) return null;
  for (var by = w.rh - 1; by >= 1; by--) {
    var solid = 0;
    var gaps = [];
    for (var bx = 0; bx < w.rw; bx++) {
      if (spSolid(w, bx, by)) solid++;
      else gaps.push(bx);
    }
    if (solid < 2 || !gaps.length) continue;
    var best = -1;
    var bestDist = 1e9;
    for (var i = 0; i < gaps.length; i++) {
      var d = Math.abs(gaps[i] * 16 + 8 - w.sx);
      if (d < bestDist) {
        bestDist = d;
        best = gaps[i];
      }
    }
    if (best < 0) continue;
    return {
      bx: best,
      by: by,
      dir: best * 16 + 8 > w.sx ? 'RIGHT' : 'LEFT',
      dist: bestDist,
    };
  }
  return null;
}

/** o primeiro bloco firme abaixo de fromBy naquela coluna (o apoio da coluna) */
function spSupportRow(w, bx, fromBy) {
  if (!w || !w.bt || !w.rw || !w.rh) return -1;
  if (bx < 0 || bx >= w.rw) return -1;
  for (var by = Math.max(0, fromBy); by < w.rh; by++) {
    if (spSolid(w, bx, by)) return by;
  }
  return -1;
}

/**
 * Para que lado o terreno DESCE a partir de onde a Samus está.
 *
 * A preferência é o lado da abertura do piso (é para lá que ela quer ir). Mas se esse lado é
 * um paredão (o apoio é MAIS ALTO), o lado que desce é o outro — foi o que travou a primeira
 * versão da recuperação: ela empurrava contra a lateral de uma plataforma em vez de descer.
 */
function spDescendDir(w, fallback) {
  if (!w || !w.rw) return fallback;
  var bx = Math.floor(w.sx / 16);
  var fromBy = Math.max(0, Math.floor(w.sy / 16) - 1);
  var here = spSupportRow(w, bx, fromBy);
  var opening = spFloorOpening(w);
  var pref = opening ? opening.dir : fallback;
  var prefCol = bx + (pref === 'RIGHT' ? 1 : -1);
  var otherCol = bx - (pref === 'RIGHT' ? 1 : -1);
  var prefRow = spSupportRow(w, prefCol, fromBy);
  var otherRow = spSupportRow(w, otherCol, fromBy);
  if (prefRow >= 0 && here >= 0 && prefRow > here) return pref;
  if (otherRow >= 0 && here >= 0 && otherRow > here) return pref === 'RIGHT' ? 'LEFT' : 'RIGHT';
  return pref;
}

/**
 * Alimenta o detector e decide se há recuperação em curso.
 *
 * A virada de fase global (EXPLORE ⇄ ESCAPE, entrada/saída de menu) invalida a memória de
 * porta fechada e as penalidades regionais: na fuga com cronômetro a porta que era trancada
 * na exploração azul é a rota de saída do nível (RF02/RF05).
 */
function spFeed(w) {
  if (!w) return null;
  var phase = w.tm ? 'ESCAPE' : w.gs !== 8 ? 'MENU' : 'EXPLORE';
  if (phase !== spState.phase) {
    if (typeof graph !== 'undefined' && graph && graph.forEach) {
      graph.forEach(function (n) {
        if (!n.doors) return;
        n.doors.forEach(function (d) {
          d.locked = false;
        });
      });
    }
    spState.penalties.clear();
    spState.recovery = null;
    spState.phase = phase;
    spState.room = -1;
  }
  if (w.room !== spState.room) {
    spState.room = w.room;
    spState.samples.length = 0;
    spState.visits.clear();
  }
  var bx = Math.floor(w.sx / 16);
  var by = Math.floor(w.sy / 16);
  var cell = bx + ',' + by;
  var seen = spState.visits.get(cell);
  if (seen) seen.count++;
  else spState.visits.set(cell, { count: 1, firstTick: step });
  spState.samples.push({ tick: step, x: w.sx, y: w.sy, cell: cell, by: by });
  while (spState.samples.length && spState.samples[0].tick < step - SPAT_WINDOW) spState.samples.shift();

  // revisitas dentro da janela (a MUDANÇA de célula conta; ficar parada é travamento)
  var seenCells = {};
  var rows = {};
  var revisits = 0;
  var prev = '';
  for (var i = 0; i < spState.samples.length; i++) {
    var s = spState.samples[i];
    if (s.cell === prev) continue;
    prev = s.cell;
    if (seenCells[s.cell]) revisits++;
    else seenCells[s.cell] = 1;
    rows[s.by] = 1;
  }
  var distinct = Object.keys(seenCells).length;
  var rowCount = Object.keys(rows).length;
  var first = spState.samples[0];
  var netDx = first ? Math.abs(w.sx - first.x) : 0;
  var hammered = null;
  spState.visits.forEach(function (v) {
    if (v.count < 2) return;
    if (!hammered || v.count > hammered.count) hammered = v;
  });
  var cycleTicks = hammered ? step - hammered.firstTick : 0;
  // em combate o ciclo é do JOGO, não do agente: uma luta de chefe também revisita células
  var inCombat = false;
  if (w.enemies && w.enemies.length) {
    for (var e = 0; e < w.enemies.length; e++) {
      if (w.enemies[e].hp >= 450) {
        inCombat = true;
        break;
      }
    }
  }
  var loop =
    !inCombat &&
    revisits >= SPAT_MIN_REVISITS &&
    netDx < SPAT_MAX_NET_DX &&
    distinct <= SPAT_MAX_CELLS &&
    cycleTicks >= SPAT_MIN_CYCLE &&
    rowCount >= 2;

  // ── ciclo da recuperação ────────────────────────────────────────────────────────
  if (spState.recovery) {
    var r = spState.recovery;
    var leftRoom = w.room !== r.room;
    var expired = step > r.until;
    var edge = w.sx <= 24 || (w.rwPx > 0 && w.sx >= w.rwPx - 24);
    if (leftRoom || expired || edge || phase === 'ESCAPE') {
      spState.recovery = null;
    } else {
      var opening = spFloorOpening(w);
      var standRow = spSupportRow(w, Math.floor(w.sx / 16), Math.max(0, Math.floor(w.sy / 16) - 1));
      if (r.phase === 'DESCEND' && opening && standRow >= opening.by) r.phase = 'SWEEP';
      if (r.phase === 'SWEEP' && opening) r.sweep = opening.dir;
      r.dir = r.phase === 'SWEEP' ? r.sweep : r.dir;
    }
  }
  if (!spState.recovery && loop && phase === 'EXPLORE' && !w.tm) {
    var region = spRegion(w.sx, w.sy, w.rwPx, w.rhPx);
    spState.penalties.set(w.room + ':' + region, step + SPAT_REGION_COOLDOWN);
    var fallback = region.charAt(0) === 'L' ? 'RIGHT' : region.charAt(0) === 'R' ? 'LEFT' : dir;
    var chosen = spDescendDir(w, fallback);
    spState.recovery = {
      room: w.room,
      dir: chosen,
      sweep: chosen,
      phase: 'DESCEND',
      until: step + SPAT_RECOVERY_TICKS,
      region: region,
    };
  }
  return spState.recovery;
}

/** o plano de recuperação do tick (ou null): andar, sem pulo e sem tiro */
function spPlan(w) {
  var r = spState.recovery;
  if (!r) return null;
  if (!w || w.tm || w.gs !== 8) return null;
  return { dir: r.dir, phase: r.phase, region: r.region };
}
