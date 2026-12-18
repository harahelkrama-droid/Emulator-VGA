/**
 * mapStrategy.ts — navegação de exploração com o mapa do jogo como referência.
 *
 * Módulo PURO (sem emulador, sem DOM, síncrono): recebe observações e devolve decisões.
 * O `LocalVisionAgent` é quem coleta as observações e aplica as decisões.
 *
 * Três responsabilidades, todas dirigidas pelo objetivo do projeto:
 *
 *   1. SABER SE ESTÁ PERDIDO  → detectLost()
 *      Não é "ficou parado": é andar sem descobrir sala nova, oscilar entre duas salas
 *      ou raspar na mesma parede. Cada causa tem uma recuperação diferente.
 *
 *   2. LER O MAPA DO JOGO     → readMapScreen()
 *      A tela de mapa do Super Metroid (START) pinta sala descoberta em rosa e sala ainda
 *      não mapeada em azul, com o ponto de Samus piscando em branco. Classificar esses
 *      pixels devolve (a) quanta área já foi revelada e (b) para onde está a massa de
 *      "desconhecido" em relação a Samus — que é exatamente a direção que a exploração
 *      deve favorecer. As cores da paleta variam por área, então "descoberto" é tratado
 *      como "qualquer coisa clara que não é o azul do mapa vazio".
 *
 *   3. DECIDIR O PRÓXIMO PASSO → planNextTarget() / buildChecklist()
 *      Checklist do objetivo (tanques, expansões de míssil/super/bomba, reservas,
 *      terminais de energia, chefes) + rota BFS no grafo de salas + BACKLOG: porta que não
 *      abre agora por falta de habilidade/munição não é descartada, é guardada com o motivo
 *      e reaberta quando o item chega. Cores de porta segundo o manual:
 *        azul = feixe ou bomba · vermelha = 5 mísseis · verde = 1 super míssil
 *        amarela = 1 power bomb · rosa = destravada · enferrujada = bloqueada
 */

/* ------------------------------------------------------------------ portas */

export type DoorColor = 'BLUE' | 'RED' | 'GREEN' | 'YELLOW' | 'PINK' | 'CORRODED' | 'UNKNOWN';
export type DoorNeed = 'NONE' | 'MISSILES' | 'SUPERS' | 'POWER_BOMBS' | 'BOMB_OR_BEAM' | 'BLOCKED' | 'UNKNOWN';

export interface DoorGate {
  color: DoorColor;
  need: DoorNeed;
  /** munição consumida por atravessar (o jogo gasta ao abrir a porta) */
  amount: number;
  /** rótulo curto para o HUD/explanação da decisão */
  label: string;
  /** só o item basta (munição se repõe em estação) ou precisa ter a munição AGORA? */
  needsAmmoNow: boolean;
}

/** Tabela do manual do Super Metroid, seção "Opening Hatches". */
export function gateForDoor(color: DoorColor, blockedByWall: boolean): DoorGate {
  // Uma porta vermelha/verde/amarela FECHADA é uma comporta a ser aberta (o leitor de WRAM
  // vê o bloco sólido e reporta blockedByWall), não uma parede: só confiamos em
  // blockedByWall quando a cor não diz nada de útil.
  if (blockedByWall && (color === 'UNKNOWN' || color === 'PINK' || color === 'CORRODED')) {
    return { color, need: 'BLOCKED', amount: 0, label: 'porta vedada (parede/bloco quebrável)', needsAmmoNow: false };
  }
  switch (color) {
    case 'RED':
      return { color, need: 'MISSILES', amount: 5, label: 'vermelha · 5 mísseis', needsAmmoNow: true };
    case 'GREEN':
      return { color, need: 'SUPERS', amount: 1, label: 'verde · 1 super míssil', needsAmmoNow: true };
    case 'YELLOW':
      return { color, need: 'POWER_BOMBS', amount: 1, label: 'amarela · 1 power bomb', needsAmmoNow: true };
    case 'BLUE':
      return { color, need: 'BOMB_OR_BEAM', amount: 0, label: 'azul · feixe ou bomba', needsAmmoNow: false };
    case 'PINK':
      return { color, need: 'NONE', amount: 0, label: 'aberta', needsAmmoNow: false };
    case 'CORRODED':
      return { color, need: 'BLOCKED', amount: 0, label: 'enferrujada · sem volta', needsAmmoNow: false };
    case 'UNKNOWN':
    default:
      return { color, need: 'UNKNOWN', amount: 0, label: 'cor desconhecida · testando', needsAmmoNow: false };
  }
}

export interface GateLoadout {
  hasMissileLauncher: boolean;
  hasSuperMissiles: boolean;
  hasPowerBombs: boolean;
  hasBombs: boolean;
  hasMorphBall: boolean;
  missiles: number;
  supers: number;
  powerBombs: number;
}

export interface GateCheck {
  /** dá para atravessar agora, neste tick? */
  openableNow: boolean;
  /** vai dar para atravessar quando a capacidade existir (munição se repõe)? */
  reachableEventually: boolean;
  /** o que falta, em uma frase; vazio quando nada falta */
  missing: string;
}

/** Duas perguntas diferentes: "abre agora?" e "um dia abre?". Ver nota no topo do módulo. */
export function checkGate(gate: DoorGate, lo: GateLoadout): GateCheck {
  switch (gate.need) {
    case 'NONE':
    case 'UNKNOWN':
      return { openableNow: true, reachableEventually: true, missing: '' };
    case 'BOMB_OR_BEAM':
      return { openableNow: true, reachableEventually: true, missing: '' };
    case 'BLOCKED':
      return {
        openableNow: false,
        reachableEventually: lo.hasMorphBall && lo.hasBombs,
        missing:
          lo.hasMorphBall && lo.hasBombs
            ? 'precisa explodir o bloco (bombas)'
            : 'bloco quebrável · falta morph ball + bombas',
      };
    case 'MISSILES': {
      const has = lo.hasMissileLauncher;
      return {
        openableNow: has && lo.missiles >= gate.amount,
        reachableEventually: has,
        missing: has
          ? `faltam ${Math.max(0, gate.amount - lo.missiles)} míssel(is) para a porta vermelha`
          : 'porta vermelha exige Missile Launcher',
      };
    }
    case 'SUPERS': {
      const has = lo.hasSuperMissiles;
      return {
        openableNow: has && lo.supers >= gate.amount,
        reachableEventually: has,
        missing: has
          ? `falta(m) ${Math.max(0, gate.amount - lo.supers)} super míssil(is) para a porta verde`
          : 'porta verde exige Super Missiles',
      };
    }
    case 'POWER_BOMBS': {
      const has = lo.hasPowerBombs;
      return {
        openableNow: has && lo.powerBombs >= gate.amount,
        reachableEventually: has,
        missing: has
          ? `falta(m) ${Math.max(0, gate.amount - lo.powerBombs)} power bomb(s) para a porta amarela`
          : 'porta amarela exige Power Bombs',
      };
    }
    default:
      return { openableNow: true, reachableEventually: true, missing: '' };
  }
}

/**
 * Classifica a cor de uma região do frame (recorte ao redor da porta).
 * Retorna null quando a região é escura demais para afirmar — o agente trata null como
 * "não sei", nunca como "azul".
 */
export interface DoorColorOptions {
  /** Durante o alarme vermelho, vermelho ambiente não prova que a comporta é de mísseis. */
  suppressRedDuringAlarm?: boolean;
}

export function classifyDoorColor(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius = 7,
  options: DoorColorOptions = {},
): DoorColor | null {
  let n = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  let bright = 0;
  for (let y = Math.max(0, Math.round(cy - radius)); y <= Math.min(height - 1, Math.round(cy + radius)); y += 1) {
    for (let x = Math.max(0, Math.round(cx - radius)); x <= Math.min(width - 1, Math.round(cx + radius)); x += 1) {
      const i = (y * width + x) * 4;
      const r = rgba[i] ?? 0;
      const g = rgba[i + 1] ?? 0;
      const b = rgba[i + 2] ?? 0;
      const lum = (r + g + b) / 3;
      if (lum < 34) continue; // fundo/fenda escura não conta
      // anel de fire fleas (Norfair/X-Fusion): pontinhos laranja AO REDOR da porta — sem
      // este filtro a moldura rosa é lida como "comporta vermelha de 5 mísseis"
      if (isIncandescentPixel(r, g, b)) continue;
      n += 1;
      red += r;
      green += g;
      blue += b;
      if (lum > 150) bright += 1;
    }
  }
  if (n < 12) return null;
  red /= n;
  green /= n;
  blue /= n;

  // rosa do manual ("área descoberta") e enferrujado marrom são tons quentes com azul alto/baixo
  if (red > 120 && blue > 90 && green < red * 0.8 && green < blue * 0.95) return 'PINK';
  if (red > 110 && green < 70 && blue < 80) {
    // O alarme do prólogo tinge também os batentes. Não transforme essa iluminação em um
    // requisito de cinco mísseis: a porta será reclassificada quando houver um frame neutro.
    return options.suppressRedDuringAlarm ? null : 'RED';
  }
  if (green > 110 && red < 110 && blue < 110) return 'GREEN';
  if (red > 140 && green > 120 && blue < 90) return 'YELLOW';
  if (blue > 110 && red < 100) return 'BLUE';
  if (red > 70 && red > green && green >= blue && bright / n < 0.15) return 'CORRODED';
  return 'UNKNOWN';
}

/* -------------------------------------------------------------- estar perdido */

export type LostCause = 'OSCILLATION' | 'NO_PROGRESS' | 'STALL' | 'CORNER' | 'REENTERED_DOOR';

export interface LostInput {
  /** ticks desde a última sala nunca antes vista */
  ticksSinceNewRoom: number;
  /** ticks sem progresso mensurável (item, habilidade, dano em chefe, sala nova) */
  ticksSinceProgress: number;
  /** histórico recente de ids de sala, mais antigo primeiro */
  roomTrail: number[];
  /** ticks preso no mesmo lugar (sem deslocamento líquido) */
  positionStallTicks: number;
  /** há chefe vivo na sala (não adianta "consultar mapa" no meio da luta) */
  bossEngaged: boolean;
  /** em luta com mob */
  inCombat: boolean;
  /** cutscene/menu/consulta de mapa em andamento */
  busy: boolean;
}

export interface LostVerdict {
  lost: boolean;
  cause: LostCause | null;
  /** 0..3 — 2+ justifica interromper a heurística e consultar o mapa */
  severity: number;
  note: string;
}

const LOST_NEW_ROOM_TICKS = 900;
const LOST_PROGRESS_TICKS = 1200;
const LOST_STALL_TICKS = 240;

/** Conta ids repetidos na cauda da trilha: oscilar entre {A,B} aparece como 2 únicos em 12. */
function oscillation(trail: number[]): { cycles: number; unique: number } {
  const win = trail.slice(-12);
  if (win.length < 8) return { cycles: 0, unique: win.length };
  const unique = new Set(win).size;
  const cycles = Math.round(win.length / Math.max(1, unique));
  // 12 visitas todas à mesma sala NÃO é oscilação: é falta de progresso (STALL)
  return { cycles: unique === 1 ? 0 : cycles, unique };
}

export function detectLost(i: LostInput): LostVerdict {
  if (i.busy || i.bossEngaged) {
    return { lost: false, cause: null, severity: 0, note: 'ocupado · não interrompe para ler o mapa' };
  }
  const osc = oscillation(i.roomTrail);
  const repeatedRooms = osc.unique <= 2 && osc.cycles >= 4;
  const noNewRoom = i.ticksSinceNewRoom >= LOST_NEW_ROOM_TICKS;
  const noProgress = i.ticksSinceProgress >= LOST_PROGRESS_TICKS;
  const stalled = i.positionStallTicks >= LOST_STALL_TICKS;

  let severity = 0;
  let cause: LostCause | null = null;
  let note = '';
  if (repeatedRooms) {
    severity += 2;
    cause = 'OSCILLATION';
    note = `oscilando entre ${osc.unique} sala(s) em ${i.roomTrail.slice(-12).length} visitas`;
  }
  if (stalled) {
    severity += repeatedRooms ? 1 : 2;
    cause = cause ?? (i.inCombat ? 'CORNER' : 'STALL');
    note = note || `sem deslocamento por ${i.positionStallTicks} ticks`;
  }
  if (noNewRoom) {
    severity += 1;
    cause = cause ?? 'NO_PROGRESS';
    note = note || `${Math.round(i.ticksSinceNewRoom / 10)}s sem descobrir sala nova`;
  }
  if (noProgress && !noNewRoom) {
    severity += 1;
    cause = cause ?? 'NO_PROGRESS';
    note = note || 'nada de novo (item/habilidade/chefe) há muito tempo';
  }
  if (i.inCombat && !repeatedRooms && !stalled) {
    severity = Math.min(3, severity + 1);
    cause = cause ?? 'REENTERED_DOOR';
  }
  severity = Math.min(3, severity);
  return { lost: severity >= 2, cause: severity >= 2 ? cause : null, severity, note: note || 'progresso normal' };
}

/* ------------------------------------------------------------- leitura do mapa */

export type MapHintDir = 'LEFT' | 'RIGHT' | 'UP' | 'DOWN';

export interface MapReading {
  ok: boolean;
  /** % de salas reveladas que já estão "descobertas" (rosa) — cobertura do que o mapa mostra */
  coveragePct: number;
  /** pixels de área azul (ainda não mapeada) e rosa (mapeada) */
  bluePx: number;
  pinkPx: number;
  /** posição do cursor/ponto de Samus na tela, se o classificador achou */
  samus: { x: number; y: number } | null;
  /** para onde está a maior massa de "desconhecido" a partir de Samus */
  hint: { dir: MapHintDir; score: number; label: string } | null;
  note: string;
}

/** Margens da área útil do mapa (o cabeçalho e a barra de status não são sala). */
const MAP_TOP = 0.2;
const MAP_BOTTOM = 0.86;

function isMapBlue(r: number, g: number, b: number, lum: number): boolean {
  return lum > 24 && lum < 190 && b > r + 22 && b > g + 12;
}

function isMapLight(r: number, g: number, b: number, lum: number): boolean {
  // "descoberto": qualquer coisa clara que não seja o azul do vazio
  return lum >= 96 && !isMapBlue(r, g, b, lum);
}

export function readMapScreen(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): MapReading {
  const empty: MapReading = {
    ok: false,
    coveragePct: 0,
    bluePx: 0,
    pinkPx: 0,
    samus: null,
    hint: null,
    note: 'sem frame para ler o mapa',
  };
  if (!rgba || rgba.length === 0 || width <= 0 || height <= 0) return empty;

  const y0 = Math.floor(height * MAP_TOP);
  const y1 = Math.floor(height * MAP_BOTTOM);
  let blue = 0;
  let pink = 0;
  let ink = 0;
  let warmRed = 0;
  let blueCx = 0;
  let blueCy = 0;
  // grade grossa de tinta: texto de cabeçalho concentra tudo em poucas células
  const gridCols = 8;
  const gridRows = 6;
  const inkGrid = new Float32Array(gridCols * gridRows);

  // amostragem 2×2 para caber no orçamento de um tick
  for (let y = y0; y < y1; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const r = rgba[i] ?? 0;
      const g = rgba[i + 1] ?? 0;
      const b = rgba[i + 2] ?? 0;
      const lum = (r + g + b) / 3;
      if (lum < 24) continue;
      const gx = Math.min(gridCols - 1, Math.floor((x / width) * gridCols));
      const gy = Math.min(gridRows - 1, Math.floor(((y - y0) / Math.max(1, y1 - y0)) * gridRows));
      inkGrid[gy * gridCols + gx] += 1;
      ink += 1;
      // vermelho quente de cenário (arena de chefe, torre de fuga): não é paleta de mapa
      if (r > 120 && g < 80 && b < 80) warmRed += 1;
      if (isMapBlue(r, g, b, lum)) {
        blue += 1;
        blueCx += x;
        blueCy += y;
      } else if (isMapLight(r, g, b, lum)) {
        pink += 1;
      }
    }
  }

  const seen = blue + pink;
  if (seen < 60) {
    return { ...empty, note: 'tela atual não parece o mapa (pouca tinta)' };
  }
  // Um mapa do jogo SEMPRE tem pelo menos a sala atual já em rosa (descoberta). Um
  // laboratório/corredor azulado com tinta quase só azul e sem essa massa clara é cenário,
  // não consulta — calibragem em quadros reais da gravação da sessão (BSL/lab azul).
  if (blue >= 24 && pink < 40) {
    return { ...empty, note: 'fundo azulado sem salas em rosa · não é o mapa' };
  }
  // Arena de chefe / torre vermelha: o vermelho quente não existe na paleta do mapa; quando
  // domina a amostragem e não há quase rosa, é cenário de combate, não a tela do START.
  if (warmRed > ink * 0.25 && pink < 240) {
    return { ...empty, note: 'cenário vermelho quente · não é o mapa' };
  }
  const coveragePct = Math.round((pink / seen) * 100);

  // ponto de Samus: o pixel mais claro isolado (pisca em branco)
  let sx = 0;
  let sy = 0;
  let sLum = -1;
  for (let y = y0; y < y1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = rgba[i] ?? 0;
      const g = rgba[i + 1] ?? 0;
      const b = rgba[i + 2] ?? 0;
      const lum = (r + g + b) / 3;
      if (lum < 215) continue;
      if (lum > sLum) {
        sLum = lum;
        sx = x;
        sy = y;
      }
    }
  }
  const samus = sLum >= 215 ? { x: sx, y: sy } : null;

  let gridMax = 0;
  for (let k = 0; k < inkGrid.length; k += 1) gridMax = Math.max(gridMax, inkGrid[k]);
  if (gridMax > ink * 0.55 && pink < 240) {
    return { ...empty, note: 'tela com texto concentrado · não é o mapa' };
  }

  let hint: MapReading['hint'] = null;
  if (blue >= 24) {
    const ax = blueCx / blue;
    const ay = blueCy / blue;
    const ox = (samus?.x ?? width / 2) - ax; // >0 ⇒ desconhecido à esquerda
    const oy = (samus?.y ?? (y0 + y1) / 2) - ay; // >0 ⇒ desconhecido acima
    const horiz = Math.abs(ox);
    const vert = Math.abs(oy);
    const dir: MapHintDir = horiz >= vert ? (ox > 0 ? 'LEFT' : 'RIGHT') : oy > 0 ? 'UP' : 'DOWN';
    const dominant = Math.max(horiz, vert) / Math.max(1, horiz + vert);
    const strength = Math.min(1, blue / Math.max(1, blue + pink) + 0.25) * dominant;
    if (strength > 0.12) {
      hint = {
        dir,
        score: Math.round(strength * 100) / 100,
        label: `desconhecido a ${
          dir === 'LEFT' ? 'esquerda' : dir === 'RIGHT' ? 'direita' : dir === 'UP' ? 'acima' : 'abaixo'
        } de Samus (${coveragePct}% do mapa coberto)`,
      };
    }
  }

  return {
    ok: true,
    coveragePct,
    bluePx: blue * 4,
    pinkPx: pink * 4,
    samus,
    hint,
    note: hint ? `mapa lido · ${hint.label}` : `mapa lido · sem área desconhecida visível (${coveragePct}% coberto)`,
  };
}

/* ------------------------------------------------------------------- checklist */

/** Totais do Super Metroid vanilla para 100% (46×5=230 mísseis, 10×5 super, 10×5 bombas). */
export interface CompletionTotals {
  readonly missileExpansions: number;
  readonly superExpansions: number;
  readonly bombExpansions: number;
  readonly energyTanks: number;
  readonly reserveTanks: number;
}

export const COMPLETION_TOTALS: CompletionTotals = {
  missileExpansions: 46,
  superExpansions: 10,
  bombExpansions: 10,
  energyTanks: 14,
  reserveTanks: 4,
};

/**
 * Totais do hack X-Fusion conferidos no 100% zerado do GebirgeBR (YouTube 7I3R3Rfv-3k,
 * 2025-11-21): a lista de itens do canal marca 47 pickups de míssil e 7 Reserve-X em 7
 * setores (SRX/MDK/TRO/PYR/AQA/ARC/NOC). Supers e power bombs não aparecem na lista que
 * conseguimos ler — mantemos o palpite vanilla e o checklist continua honesto no "≈".
 */
export const XFUSION_TOTALS: CompletionTotals = {
  missileExpansions: 47,
  superExpansions: 10,
  bombExpansions: 10,
  energyTanks: 14,
  reserveTanks: 7,
};

export const XFUSION_SECTORS = ['SRX', 'MDK', 'TRO', 'PYR', 'AQA', 'ARC', 'NOC'] as const;


export const CORE_ABILITIES = [
  { bit: 'MORPH_BALL', label: 'Morph Ball' },
  { bit: 'BOMBS', label: 'Bombs' },
  { bit: 'HI_JUMP', label: 'Hi-Jump Boots' },
  { bit: 'SPACE_JUMP', label: 'Space Jump' },
  { bit: 'SPRING_BALL', label: 'Spring Ball' },
  { bit: 'VARIA', label: 'Varia Suit' },
  { bit: 'GRAVITY', label: 'Gravity Suit' },
  { bit: 'SCREW', label: 'Screw Attack' },
  { bit: 'GRAPPLE', label: 'Grappling Beam' },
  { bit: 'XRAY', label: 'X-Ray Scope' },
  { bit: 'CHARGE', label: 'Charge Beam' },
  { bit: 'ICE', label: 'Ice Beam' },
  { bit: 'WAVE', label: 'Wave Beam' },
  { bit: 'SPAZER', label: 'Spazer' },
] as const;

export type CoreAbilityBit = (typeof CORE_ABILITIES)[number]['bit'];

export interface ChecklistProgress {
  maxHealth: number;
  maxReserve: number;
  maxMissiles: number;
  maxSupers: number;
  maxPowerBombs: number;
  /** habilidades presentes (bit → true) */
  abilities: Partial<Record<CoreAbilityBit, boolean>>;
  /** chefes vencidos (vínculo sala→estratégia do codex) */
  bossesDefeated: number;
  bossesKnown: number;
  /** painéis/terminais de energia já acionados */
  terminalsDone: number;
  terminalsKnown: number;
  /** salas conhecidas no grafo ainda não entraram */
  roomsUnvisited: number;
}

export interface ChecklistItem {
  id: string;
  kind: 'TANK' | 'RESERVE' | 'MISSILE' | 'SUPER' | 'BOMB' | 'ABILITY' | 'BOSS' | 'TERMINAL' | 'MAP';
  label: string;
  have: number;
  total: number;
  done: boolean;
  note: string;
  /** peso relativo na prioridade de exploração */
  weight: number;
}

function tanks(maxHealth: number): number {
  return Math.max(0, Math.floor((maxHealth - 99) / 100));
}

export function buildChecklist(
  p: ChecklistProgress,
  totals: CompletionTotals = COMPLETION_TOTALS,
): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  const et = tanks(p.maxHealth);
  items.push({
    id: 'energy-tanks',
    kind: 'TANK',
    label: 'Tanques de energia',
    have: et,
    total: totals.energyTanks,
    done: et >= totals.energyTanks,
    note: `vida máxima ${p.maxHealth} (99 + 100×tanques)`,
    // energia é o que sustenta tudo o resto: sem tanque não se passa de Phantoon/Mother Brain
    weight: 10,
  });
  const rt = Math.max(0, Math.floor(p.maxReserve / 100));
  items.push({
    id: 'reserve-tanks',
    kind: 'RESERVE',
    label: 'Tanques de reserva',
    have: rt,
    total: totals.reserveTanks,
    done: p.maxReserve <= 0 ? true : rt >= totals.reserveTanks,
    note: p.maxReserve <= 0 ? 'nenhum reservatório (opcional, mas conta no 100%)' : `reserva ${p.maxReserve}`,
    weight: 4,
  });
  const pushCap = (
    id: string,
    kind: ChecklistItem['kind'],
    label: string,
    cap: number,
    total: number,
    weight: number,
  ) => {
    const have = Math.floor(cap / 5);
    items.push({
      id,
      kind,
      label,
      have,
      total,
      done: have >= total,
      note: `capacidade atual ${cap}`,
      weight,
    });
  };
  pushCap('missiles', 'MISSILE', 'Expansões de míssil', p.maxMissiles, totals.missileExpansions, 8);
  pushCap('supers', 'SUPER', 'Expansões de super míssil', p.maxSupers, totals.superExpansions, 8);
  pushCap('bombs', 'BOMB', 'Expansões de power bomb', p.maxPowerBombs, totals.bombExpansions, 7);

  for (const ab of CORE_ABILITIES) {
    const have = p.abilities[ab.bit] === true;
    items.push({
      id: `ability-${ab.bit.toLowerCase()}`,
      kind: 'ABILITY',
      label: ab.label,
      have: have ? 1 : 0,
      total: 1,
      done: have,
      note: have ? 'equipada' : 'procurar no mapa',
      // sem a habilidade, metade do mapa é muro: destravá-la destrava rota
      weight: have
        ? 0
        : ab.bit === 'MORPH_BALL' || ab.bit === 'BOMBS' || ab.bit === 'VARIA'
          ? 9
          : 6,
    });
  }

  items.push({
    id: 'bosses',
    kind: 'BOSS',
    label: 'Chefes derrotados',
    have: p.bossesDefeated,
    total: Math.max(p.bossesKnown, p.bossesDefeated),
    done: p.bossesKnown > 0 && p.bossesDefeated >= p.bossesKnown,
    note: p.bossesKnown === 0 ? 'nenhum chefe encontrado ainda no grafo' : `${p.bossesDefeated} de ${p.bossesKnown} encontrados`,
    weight: p.bossesKnown > p.bossesDefeated ? 11 : 0,
  });
  items.push({
    id: 'terminals',
    kind: 'TERMINAL',
    label: 'Terminais / energia reativada',
    have: p.terminalsDone,
    total: Math.max(p.terminalsKnown, p.terminalsDone),
    done: p.terminalsKnown > 0 && p.terminalsDone >= p.terminalsKnown,
    note: p.terminalsKnown === 0 ? 'nenhum painel visto' : `${p.terminalsDone} de ${p.terminalsKnown} painéis acionados`,
    // é isto que o pedido chama de "reativar todas as energias": cada painel economiza backtracking
    weight: p.terminalsKnown > p.terminalsDone ? 6 : 0,
  });
  items.push({
    id: 'map',
    kind: 'MAP',
    label: 'Salas por visitar',
    have: 0,
    total: p.roomsUnvisited,
    done: p.roomsUnvisited === 0,
    note: p.roomsUnvisited === 0 ? 'nada conhecido pendente no grafo' : `${p.roomsUnvisited} sala(s) conhecida(s) ainda não entrada(s)`,
    weight: p.roomsUnvisited > 0 ? 5 : 0,
  });
  return items;
}

/** Objetivo completo? (o "depois volta" do pedido: só volta quando não falta mais nada aberto) */
export function missionComplete(list: ChecklistItem[]): boolean {
  return list.every((it) => it.done || it.total === 0);
}

export function openObjectives(list: ChecklistItem[]): ChecklistItem[] {
  return list
    .filter((it) => !it.done && it.total > 0)
    .sort((a, b) => b.weight - a.weight || b.total - b.have - (a.total - a.have));
}

export function describeChecklistForUi(list: ChecklistItem[]): string {
  const open = openObjectives(list);
  if (open.length === 0) return 'checklist completo · hora de voltar e fechar o jogo';
  return open.slice(0, 3).map((it) => `${it.label} ${it.have}/${it.total}`).join(' · ');
}

/* ------------------------------------------------------------- grafo e rota */

export interface NavDoor {
  key: string;
  color: DoorColor;
  /** a sala do outro lado já é conhecida? */
  targetRoomId?: number;
  blockedByWall: boolean;
  /** amostras de cor insuficientes para afirmar */
  unknownColor?: boolean;
}

export interface NavRoom {
  id: number;
  areaIndex: number;
  visited: boolean;
  /** itens vistos e ainda não coletados */
  itemsPending: number;
  bossName?: string;
  bossDefeated?: boolean;
  /** painéis/terminais não acionados */
  terminalsPending: number;
  doors: NavDoor[];
  /** custo de perigo (dano sofrido ali antes) */
  danger: number;
}

export interface NavGraph {
  current: number;
  rooms: Map<number, NavRoom>;
}

export interface NavBacklogEntry {
  roomId: number;
  doorKey: string;
  need: DoorNeed;
  missing: string;
  /** o que libera: bit de habilidade (se aplicável) ou 'AMMO' */
  unlockBy: CoreAbilityBit | 'AMMO';
  note: string;
}

export interface NavTarget {
  kind: 'ITEM' | 'BOSS' | 'TERMINAL' | 'FRONTIER' | 'RETARGET' | 'SHIP';
  roomId: number;
  /** sequência de portas a atravessar a partir da sala atual */
  route: string[];
  firstDoor: string | null;
  label: string;
  reason: string;
  score: number;
}

export interface PlanInput {
  graph: NavGraph;
  loadout: GateLoadout;
  /** viés vindo da leitura da tela de mapa */
  hint: { dir: MapHintDir; score: number } | null;
  /** sala→chefe do codex, para priorizar sala de chefe não vencida */
  bossRooms: Map<number, { name: string; defeated: boolean }>;
  /** se true, o objetivo é voltar pelo caminho mais seguro (nada pendente) */
  everythingDone: boolean;
  /** salas já registradas como "esperar habilidade" */
  backlogKeys: Set<string>;
  /** primeira sala descoberta da sessão (onde a nave/rota inicial ficou) */
  startRoomId?: number;
}

export interface PlanResult {
  target: NavTarget | null;
  backlog: NavBacklogEntry[];
  note: string;
}

export function directionForDoor(key: string): 'LEFT' | 'RIGHT' | 'UP' | 'DOWN' {
  const k = key.toUpperCase();
  if (k.includes('LEFT')) return 'LEFT';
  if (k.includes('UP')) return 'UP';
  if (k.includes('DOWN')) return 'DOWN';
  return 'RIGHT';
}

/**
 * Melhor porta desconhecida de uma sala: a que aponta para onde o mapa diz que há
 * "desconhecido" ganha, as opostas perdem. Sem leitura de mapa, ordem natural.
 */
function pickUnknownDoor(
  room: NavRoom,
  lo: GateLoadout,
  hint: { dir: MapHintDir; score: number } | null,
): NavDoor | null {
  const open = room.doors.filter((d) => d.targetRoomId === undefined && !d.blockedByWall);
  if (open.length === 0) return null;
  if (!hint) return open[0]!;
  let best: NavDoor | null = null;
  let bestScore = -Infinity;
  for (const d of open) {
    const dir = directionForDoor(d.key);
    let sc = 0;
    if (dir === hint.dir) sc += 12 * hint.score;
    else if (
      (dir === 'LEFT' && hint.dir === 'RIGHT')
      || (dir === 'RIGHT' && hint.dir === 'LEFT')
      || (dir === 'UP' && hint.dir === 'DOWN')
      || (dir === 'DOWN' && hint.dir === 'UP')
    ) {
      sc -= 6 * hint.score;
    }
    // porta que dá para abrir agora tem vantagem; a que só falta munição ainda é candidata
    const chk = edgeOpenable(room, d, lo);
    if (chk.openableNow) sc += 4;
    else if (!chk.reachableEventually) sc -= 20;
    if (sc > bestScore) {
      bestScore = sc;
      best = d;
    }
  }
  return best;
}

function edgeOpenable(room: NavRoom, door: NavDoor, lo: GateLoadout): GateCheck {
  const gate = gateForDoor(door.color, door.blockedByWall);
  return checkGate(gate, lo);
}

/** BFS no grafo de salas usando só arestas que dá para atravessar agora. */
export function bfsRoute(graph: NavGraph, from: number, to: number, lo: GateLoadout): string[] | null {
  if (from === to) return [];
  const queue: Array<{ id: number; path: string[] }> = [{ id: from, path: [] }];
  const seen = new Set<number>([from]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const room = graph.rooms.get(cur.id);
    if (!room) continue;
    if (cur.path.length > 14) continue; // mapa grande: corta busca sem valor
    for (const door of room.doors) {
      const next = door.targetRoomId;
      if (next === undefined || seen.has(next)) continue;
      if (!edgeOpenable(room, door, lo).openableNow) continue;
      const path = [...cur.path, door.key];
      if (next === to) return path;
      seen.add(next);
      queue.push({ id: next, path });
    }
  }
  return null;
}

interface RoomScore {
  score: number;
  kind: NavTarget['kind'];
  label: string;
  reason: string;
}

/**
 * Escolhe o próximo alvo de exploração.
 *
 * Ordem de valor (a do pedido): item/coleta → terminal de energia → chefe → fronteira
 * desconhecida, sempre só por rotas atravessáveis. O que não dá para abrir agora vira
 * backlog com o motivo e o item que destrava.
 */
export function planNextTarget(input: PlanInput): PlanResult {
  const { graph, loadout, hint, bossRooms, everythingDone } = input;
  const here = graph.rooms.get(graph.current);
  const backlog: NavBacklogEntry[] = [];
  if (!here) return { target: null, backlog, note: 'sala atual sem registro no grafo' };

  // Portas fechadas da sala atual que exigem item/munição: entram no backlog mesmo
  // quando a sala do outro lado ainda é desconhecida. Sem este registro a comporta
  // vermelha/verde/amarela fica sem motivo visível e a IA insiste nela por milhares
  // de ticks; com o item adquirido, `reopenBacklog()` reabre a entrada.
  for (const d of here.doors) {
    if (!d.blockedByWall) continue;
    const chk = edgeOpenable(here, d, loadout);
    if (chk.openableNow || !chk.reachableEventually) continue;
    const gate = gateForDoor(d.color, true);
    backlog.push({
      roomId: here.id,
      doorKey: d.key,
      need: gate.need,
      missing: chk.missing,
      unlockBy:
        gate.need === 'MISSILES' || gate.need === 'SUPERS' || gate.need === 'POWER_BOMBS'
          ? 'AMMO'
          : gate.need === 'BLOCKED'
            ? 'BOMBS'
            : 'MORPH_BALL',
      note: `porta ${gate.label} · sala 0x${here.id.toString(16)}`,
    });
  }

  const scoreRoom = (room: NavRoom, route: string[], isCurrent = false): RoomScore | null => {
    const dist = route.length;
    let score = -dist * 3 - room.danger * 2;
    let kind: NavTarget['kind'] = 'FRONTIER';
    let label = `sala 0x${room.id.toString(16)}`;
    const reasons: string[] = [];

    if (room.itemsPending > 0) {
      score += 34 + 6 * room.itemsPending;
      kind = 'ITEM';
      label = `${room.itemsPending} item(ns) · ${label}`;
      reasons.push('coleta pendente');
    }
    // MISSÃO PRINCIPAL: terminais de energia (energia auxiliar das bases) têm
    // prioridade sobre chefes comuns — só se luta contra chefe quando não há
    // energia pendente nem itens para coletar pelo caminho normal do jogo.
    if (room.terminalsPending > 0) {
      score += 30;
      if (kind === 'FRONTIER') kind = 'TERMINAL';
      reasons.push('reativar energia (missão principal)');
    }
    const boss = bossRooms.get(room.id);
    if (boss && !boss.defeated) {
      score += 28;
      kind = 'BOSS';
      label = `chefe ${boss.name} · ${label}`;
      reasons.push('chefe declarado pelo codex');
    } else if (room.bossName && !room.bossDefeated) {
      score += 28;
      kind = 'BOSS';
      label = `chefe ${room.bossName} · ${label}`;
      reasons.push('chefe visto na sala');
    }
    if (!room.visited && !isCurrent) {
      score += 16;
      reasons.push('sala nova');
    }
    // fronteira: portas ainda sem sala do outro lado
    let unknownDoors = 0;
    for (const d of room.doors) {
      if (d.targetRoomId === undefined && !d.blockedByWall) {
        unknownDoors += 1;
        if (hint) {
          const dir = directionForDoor(d.key);
          if (dir === hint.dir) score += 12 * hint.score;
          else if (
            (dir === 'LEFT' && hint.dir === 'RIGHT')
            || (dir === 'RIGHT' && hint.dir === 'LEFT')
            || (dir === 'UP' && hint.dir === 'DOWN')
            || (dir === 'DOWN' && hint.dir === 'UP')
          ) {
            score -= 6 * hint.score;
          }
        }
      }
    }
    if (unknownDoors > 0) {
      score += 10 + 4 * unknownDoors;
      reasons.push(`${unknownDoors} porta(s) sem mapa`);
    } else if (reasons.length === 0 || (isCurrent && room.itemsPending === 0 && room.terminalsPending === 0 && !(room.bossName && !room.bossDefeated))) {
      // sala atual sem nada a fazer aqui: não serve de alvo (senão o plano diz "fique onde está")
      return null;
    }
    return { score, kind, label, reason: reasons.join(' · ') };
  };

  // 1) alvos conhecidos no grafo
  let best: { room: NavRoom; route: string[]; s: RoomScore } | null = null;
  for (const room of graph.rooms.values()) {
    if (room.id === graph.current) {
      const s = scoreRoom(room, [], true);
      if (s && (!best || s.score > best.s.score)) best = { room, route: [], s };
      continue;
    }
    const route = bfsRoute(graph, graph.current, room.id, loadout);
    if (!route) {
      // sem rota atravessável: registra o gargalo (primeira porta que não abre no caminho)
      const gate = blockedDoorToward(graph, graph.current, room.id, loadout);
      if (gate) backlog.push(gate);
      continue;
    }
    const s = scoreRoom(room, route);
    if (!s) continue;
    if (!best || s.score > best.s.score) best = { room, route, s };
  }

  if (everythingDone) {
    // "e depois volta": o plano precisa de um destino, senão o modo SHIP só muda o rótulo.
    // Casa = primeira sala da sessão (nave/rota de Tourian); se a rota não é mais conhecida,
    // seguimos para a fronteira mais próxima em vez de ficar parado.
    const home = input.startRoomId ?? graph.current;
    const route = home !== graph.current ? (bfsRoute(graph, graph.current, home, loadout) ?? []) : [];
    const localDoor = route.length === 0 ? pickUnknownDoor(here, loadout, hint) : null;
    const door = route[0] ?? localDoor?.key ?? null;
    return {
      target: {
        kind: 'SHIP',
        roomId: route.length > 0 ? home : graph.current,
        route: route.length > 0 ? route : door ? [door] : [],
        firstDoor: door,
        label: route.length > 0 ? `voltar à sala 0x${home.toString(16)}` : 'nada pendente aqui',
        reason: route.length > 0
          ? 'checklist completo · voltar pelo caminho conhecido'
          : 'checklist completo · sem rota para casa: testar a porta que falta',
        score: 100,
      },
      backlog,
      note: 'checklist completo · modo retorno',
    };
  }

  if (best) {
    const wasBacklog = input.backlogKeys.has(`${best.room.id}`);
    // alvo na sala atual: o "primeiro passo" é a porta mais promissora daqui
    const localDoor = best.route.length === 0 ? pickUnknownDoor(best.room, loadout, hint) : null;
    return {
      target: {
        kind: best.s.kind,
        roomId: best.room.id,
        route: best.route.length === 0 && localDoor ? [localDoor.key] : best.route,
        firstDoor: (best.route[0] ?? localDoor?.key) ?? null,
        label: best.s.label,
        reason: wasBacklog ? `backlog reaberto · ${best.s.reason}` : best.s.reason,
        score: Math.round(best.s.score * 10) / 10,
      },
      backlog,
      note: `alvo ${best.s.kind} · ${best.route.length} porta(s) · ${best.s.reason}`,
    };
  }

  // 2) nada pontual: a porta desconhecida que o mapa recomenda já é progresso
  const frontierDoor = pickUnknownDoor(here, loadout, hint);
  if (frontierDoor) {
    return {
      target: {
        kind: 'FRONTIER',
        roomId: here.id,
        route: [frontierDoor.key],
        firstDoor: frontierDoor.key,
        label: `porta ${frontierDoor.key} sem mapa`,
        reason: hint ? `fronteira · ${hint.dir} favorecida pelo mapa` : 'fronteira sem alvo conhecido',
        score: 8,
      },
      backlog,
      note: 'sem alvo conhecido · testando porta desconhecida',
    };
  }

  return { target: null, backlog, note: 'nada pendente no grafo · continue andando para descobrir salas' };
}

/** Acha a primeira porta do caminho até `to` que não dá para abrir agora. */
function blockedDoorToward(graph: NavGraph, from: number, to: number, lo: GateLoadout): NavBacklogEntry | null {
  const queue: Array<{ id: number; path: Array<{ key: string; roomId: number; door: NavDoor }> }> = [
    { id: from, path: [] },
  ];
  const seen = new Set<number>([from]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const room = graph.rooms.get(cur.id);
    if (!room) continue;
    if (cur.path.length > 14) continue;
    for (const door of room.doors) {
      const next = door.targetRoomId;
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      const step = { key: door.key, roomId: room.id, door };
      if (next === to) {
        for (const st of [...cur.path, step]) {
          const fromRoom = graph.rooms.get(st.roomId);
          if (!fromRoom) continue;
          const chk = edgeOpenable(fromRoom, st.door, lo);
          if (!chk.openableNow && chk.reachableEventually) {
            const gate = gateForDoor(st.door.color, st.door.blockedByWall);
            const need = gate.need;
            return {
              roomId: st.roomId,
              doorKey: st.key,
              need,
              missing: chk.missing,
              unlockBy:
                need === 'MISSILES' || need === 'SUPERS' || need === 'POWER_BOMBS'
                  ? 'AMMO'
                  : need === 'BLOCKED'
                    ? 'BOMBS'
                    : 'MORPH_BALL',
              note: `porta ${gate.label} · sala 0x${st.roomId.toString(16)}`,
            };
          }
        }
        return null;
      }
      queue.push({ id: next, path: [...cur.path, step] });
    }
  }
  return null;
}

/** Quais itens recém-adquiridos reabrem entradas do backlog. */
export function reopenBacklog(
  backlog: NavBacklogEntry[],
  acquired: Partial<Record<DoorNeed | CoreAbilityBit, boolean>>,
): { keep: NavBacklogEntry[]; reopened: NavBacklogEntry[] } {
  const keep: NavBacklogEntry[] = [];
  const reopened: NavBacklogEntry[] = [];
  for (const e of backlog) {
    const ready =
      (e.need === 'MISSILES' && acquired.MISSILES === true)
      || (e.need === 'SUPERS' && acquired.SUPERS === true)
      || (e.need === 'POWER_BOMBS' && acquired.POWER_BOMBS === true)
      || (e.need === 'BLOCKED' && acquired.BOMBS === true)
      || (e.unlockBy !== 'AMMO' && acquired[e.unlockBy as CoreAbilityBit] === true);
    if (ready) reopened.push(e);
    else keep.push(e);
  }
  return { keep, reopened };
}

export function describeNavForUi(
  t: NavTarget | null,
  backlog: NavBacklogEntry[],
  reading: MapReading | null,
): string {
  const parts: string[] = [];
  if (t) parts.push(`${t.kind} · ${t.label}${t.route.length > 0 ? ` · rota ${t.route.join('→')}` : ''}`);
  else parts.push('sem alvo no grafo');
  if (backlog.length > 0) parts.push(`aguardando ${backlog.length} porta(s): ${backlog[0]!.missing}`);
  if (reading?.ok) parts.push(`mapa ${reading.coveragePct}% coberto`);
  return parts.join(' · ');
}
/* --------------------------------------------------------------- lava / chão */

/**
 * Detector de LAGO DE LAVA pelo frame.
 *
 * Por que pixel e não bloco: no Super Metroid a lava não é um bloco sólido — é uma
 * propriedade de dano do fundo. O mapa de blocos vê "ar" onde há um lago, então o
 * planejador de rota considera a superfície pisável e o agente anda para dentro, toma
 * dano, o escape forçado inverte o lado, e ele repete o ciclo até morrer. É exatamente o
 * formato da sala do screenshot (Samus numa saliência, faixa laranja no chão inteiro).
 *
 * Modelo: procura a LINHA mais alta cuja metade da tela é laranja-brilhante-contínuo
 * (superfície de lago) e marca tudo abaixo dela dentro da extensão horizontal do lago.
 * Exigir continuidade (run >= 8 células de 8px) é o que separa um lago da rocha
 * alaranjada salpicada de Norfair, que é irregular.
 */
export const MOLTEN_CELL = 8; // resolução da varredura, em px do SNES
export const MOLTEN_COLS = 32; // 256 / 8
export const MOLTEN_ROWS = 28; // 224 / 8

export interface MoltenLake {
  /** máscara MOLTEN_COLS*MOLTEN_ROWS em coordenadas de TELA (células de 8px) */
  mask: Uint8Array;
  /** linha (em células de 8px, coords de tela) da superfície; -1 se não achou lago */
  surfaceRow: number;
  /** extensão horizontal do lago em células de tela */
  col0: number;
  col1: number;
  /** quantas células marcadas (fração do chão) */
  cells: number;
  /** 'orange' = lava clássica do SM; 'red-hot' = paleta carmim do X-Fusion (Norfair) */
  tier: 'orange' | 'red-hot';
}

function isMolten(r: number, g: number, b: number): boolean {
  return r > 150 && g >= 55 && g <= 180 && b < 100 && r - b > 80;
}

/**
 * Núcleo incandescente da lava (bolha/clareio do lago). Medido no frame REAL do print
 * do usuário (Norfair X-Fusion, células de 8px): jato #f8c860. É a EVIDÊNCIA de lago —
 * sem nenhum pixel destes a camada red-hot não liga, o que protege salas vermelhas sem lava.
 */
export function isIncandescentPixel(r: number, g: number, b: number): boolean {
  return r > 195 && g >= 110 && g <= 215 && b >= 70 && b <= 170 && r - b > 85;
}

/**
 * Corpo da lava carmim do X-Fusion. Calibrado contra o mesmo frame: lava #d22b30/#d01010
 * (r≈208-210) vs o tijolo quente da plataforma #b11014 (r=177) e a sombra #930409 — o
 * corte r>185 separa os dois com folga; g/b baixos separam do laranja clássico.
 */
/**
 * Parâmetros do corte "esta célula é corpo de lava". A base é o que foi MEDIDO no print do
 * usuário, mas virou argumento porque o agente pode derivar outro calibração sozinho: quando
 * ele pisa num lugar que o detector dele dizia ser seguro e leva dano, os pixels daquele lugar
 * são a classe positiva e os do chão ao lado são a negativa (see deriveMoltenCalib). É o
 * mesmo raciocínio que um humano faz olhando o frame — só que aplicado no tick seguinte.
 */
export interface MoltenCalib {
  /** média R da célula acima disto é quente demais para ser chão */
  minRed: number;
  /** ...e média G abaixo disto (carmim é fraco em verde; laranja não passa aqui) */
  maxGreen: number;
  /** células de 8px contíguas para chamar uma linha de superfície do lago */
  minRun: number;
}

export const LAVA_CALIB_BASE: MoltenCalib = { minRed: 185, maxGreen: 80, minRun: 8 };

/** Limites do que a autocorreção pode fazer: fora daqui ela não tem opinião. */
export const LAVA_CALIB_LIMITS = {
  minRedMin: 150,
  minRedMax: 214,
  maxGreenMin: 55,
  maxGreenMax: 170,
  minRunMin: 6,
  minRunMax: 12,
} as const;

export function isRedHotLavaPixel(
  r: number,
  g: number,
  b: number,
  calib: MoltenCalib = LAVA_CALIB_BASE,
): boolean {
  return r > calib.minRed && g < calib.maxGreen && b < 95 && r - g > 105 && r - b > 95;
}

/**
 * Reconhece a dominante vermelha de iluminação do alarme comparando duas bandas da cena:
 * fundo (acima do piso) e chão. Lava vermelha ocupa o chão, mas normalmente não pinta também
 * o fundo inteiro com o mesmo desvio cromático; o pulso do alarme, sim.
 */
export function hasGlobalRedAlarmTint(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): boolean {
  if (!rgba || width < 64 || height < 64 || rgba.length < width * height * 4) return false;

  const sampleBand = (y0: number, y1: number): { redRatio: number; meanRedExcess: number } => {
    let samples = 0;
    let redPixels = 0;
    let redExcess = 0;
    const stepX = Math.max(4, Math.ceil(width / 64));
    const stepY = Math.max(4, Math.ceil(height / 56));
    for (let y = y0; y < y1; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        const r = rgba[i] ?? 0;
        const g = rgba[i + 1] ?? 0;
        const b = rgba[i + 2] ?? 0;
        samples++;
        redExcess += r - (g + b) / 2;
        if (r > 55 && r - g >= 24 && r - b >= 22 && r > g * 1.35 && r > b * 1.25) {
          redPixels++;
        }
      }
    }
    return {
      redRatio: redPixels / Math.max(1, samples),
      meanRedExcess: redExcess / Math.max(1, samples),
    };
  };

  const background = sampleBand(Math.floor(height * 0.24), Math.floor(height * 0.56));
  const floor = sampleBand(Math.floor(height * 0.68), Math.floor(height * 0.97));
  return (
    background.redRatio >= 0.5 &&
    floor.redRatio >= 0.5 &&
    background.meanRedExcess > 24 &&
    floor.meanRedExcess > 24 &&
    Math.abs(background.meanRedExcess - floor.meanRedExcess) <= 90
  );
}

export interface MoltenCalibSample {
  /** células de 8px (coords de TELA) onde doeu — a classe positiva */
  hurt: Array<{ r: number; c: number }>;
  /** células de 8px onde dá para ficar em pé — a classe negativa */
  safe: Array<{ r: number; c: number }>;
}

export interface MoltenCalibReport {
  calib: MoltenCalib;
  /** as duas classes em hex, para o diagnóstico sair legível no HUD */
  hurtHex: string;
  safeHex: string;
  /** folga entre as classes em R; 0 = não dá para separar (e a correção é recusada) */
  gap: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function cellMeanAt(
  rgba: Uint8ClampedArray | Uint8Array,
  frameW: number,
  frameH: number,
  cr: number,
  cc: number,
  sx: number,
  sy: number,
): [number, number, number] | null {
  const px0 = Math.floor(cc * MOLTEN_CELL * sx);
  const px1 = Math.floor((cc + 1) * MOLTEN_CELL * sx) - 1;
  const py0 = Math.floor(cr * MOLTEN_CELL * sy);
  const py1 = Math.floor((cr + 1) * MOLTEN_CELL * sy) - 1;
  let rs = 0;
  let gs = 0;
  let bs = 0;
  let n = 0;
  for (let py = Math.max(0, py0); py <= Math.min(frameH - 1, py1); py += 1) {
    const row = py * frameW;
    for (let px = Math.max(0, px0); px <= Math.min(frameW - 1, px1); px += 1) {
      const i = (row + px) * 4;
      rs += rgba[i] ?? 0;
      gs += rgba[i + 1] ?? 0;
      bs += rgba[i + 2] ?? 0;
      n++;
    }
  }
  return n > 0 ? [rs / n, gs / n, bs / n] : null;
}

/**
 * MÉDIA RGB de uma célula de 8px do frame. Exposto porque a calibração derivada e o detector
 * têm que usar o MESMO estimador — a média da célula foi justamente o que separou lava de
 * plataforma no print real (amostra esparsa inverte o sinal em textura de tijolo).
 */
export function moltenCellMean(
  rgba: Uint8ClampedArray | Uint8Array,
  frameW: number,
  frameH: number,
  cr: number,
  cc: number,
): [number, number, number] | null {
  if (!rgba || rgba.length === 0 || frameW < 64 || frameH < 64) return null;
  if (cr < 0 || cc < 0 || cr >= MOLTEN_ROWS || cc >= MOLTEN_COLS) return null;
  return cellMeanAt(rgba, frameW, frameH, cr, cc, frameW / 256, frameH / 224);
}

const hex = (m: [number, number, number]): string =>
  `#${m.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;

/**
 * Autocalibração supervisionada pelo próprio erro: quem rotula os pixels é o WRAM (aqui
 * doeu / aqui é chão firme), não uma constante no código. Retorna null quando as duas
 * classes não separam — nesse caso NÃO há o que aprender, e o chamador tem que cair no
 * recuo conservador (marcar a célula) em vez de inventar threshold.
 *
 * No frame real do print isto reproduz a conta humana: lava #d22b30 (r≈210) contra
 * plataforma #b11014 (r=177) → corte ~193, do lado do 185 que eu tinha fixado à mão.
 */
export function deriveMoltenCalib(
  rgba: Uint8ClampedArray | Uint8Array,
  frameW: number,
  frameH: number,
  sample: MoltenCalibSample,
): MoltenCalibReport | null {
  if (!rgba || rgba.length === 0 || frameW < 64 || frameH < 64) return null;
  if (sample.hurt.length === 0 || sample.safe.length === 0) return null;
  const sx = frameW / 256;
  const sy = frameH / 224;
  const hurt: Array<[number, number, number]> = [];
  const safe: Array<[number, number, number]> = [];
  for (const cell of sample.hurt) {
    const m = cellMeanAt(rgba, frameW, frameH, cell.r, cell.c, sx, sy);
    if (m) hurt.push(m);
  }
  for (const cell of sample.safe) {
    const m = cellMeanAt(rgba, frameW, frameH, cell.r, cell.c, sx, sy);
    if (m) safe.push(m);
  }
  if (hurt.length === 0 || safe.length === 0) return null;

  // corte tem que ficar ABAIXO do mais escuro dos que doeram e ACIMA do mais claro dos firmes
  const hurtR = Math.min(...hurt.map((m) => m[0]));
  const safeR = Math.max(...safe.map((m) => m[0]));
  const gap = hurtR - safeR;
  if (gap < 12) return null; // dano de inimigo/espinho, não de cor de lava: nada a aprender

  const hurtG = Math.max(...hurt.map((m) => m[1]));
  const safeG = Math.max(...safe.map((m) => m[1]));
  // O corte fica ANCORADO no escuro que doeu (recuando no máximo 1/3 da folga), não no
  // meio do caminho: folga grande (chão cinza vs lava, no simulador) no meio do caminho daria
  // r>137 e passaria a ver lava em Sprite/portal quente. Ancorado, o corte no frame real do
  // print sai ~186 — a mesma coisa que a calibração humana (185) fez.
  const slack = Math.min(20, Math.floor(gap / 3));
  const calib: MoltenCalib = {
    minRed: clamp(Math.floor(hurtR) - slack, LAVA_CALIB_LIMITS.minRedMin, LAVA_CALIB_LIMITS.minRedMax),
    maxGreen: clamp(Math.floor(hurtG) + 12, LAVA_CALIB_LIMITS.maxGreenMin, LAVA_CALIB_LIMITS.maxGreenMax),
    // se o chão "seguro" tem verde ALTO demais para caber abaixo do nosso teto de G, o
    // predicado dele não depende de G — não há risco; caso contrário (chão esverdeado),
    // a folga do G é o que separa, então deixamos safeG + 4 valer também
    ...(safeG + 4 > hurtG + 12 ? { maxGreen: clamp(Math.floor(safeG) + 4, LAVA_CALIB_LIMITS.maxGreenMin, LAVA_CALIB_LIMITS.maxGreenMax) } : {}),
    minRun: LAVA_CALIB_BASE.minRun,
  };

  // teste adversário das duas direções: o predicado não pode chamar chão de lava,
  // e tem que chamar de lava tudo o que já nos machucou. Sem isso, a "correção" é recusada.
  for (let guard = 0; guard < 10; guard++) {
    const falsePos = safe.some((m) => isRedHotLavaPixel(m[0], m[1], m[2], calib));
    if (!falsePos) break;
    const worst = Math.max(...safe.filter((m) => isRedHotLavaPixel(m[0], m[1], m[2], calib)).map((m) => m[0]));
    if (worst >= LAVA_CALIB_LIMITS.minRedMax) return null;
    calib.minRed = clamp(Math.floor(worst) + 2, LAVA_CALIB_LIMITS.minRedMin, LAVA_CALIB_LIMITS.minRedMax);
  }
  if (safe.some((m) => isRedHotLavaPixel(m[0], m[1], m[2], calib))) return null;
  if (!hurt.every((m) => isRedHotLavaPixel(m[0], m[1], m[2], calib))) return null;

  return {
    calib,
    hurtHex: hex(hurt.reduce((a, m) => (m[0] < a[0] ? m : a), hurt[0]!)),
    safeHex: hex(safe.reduce((a, m) => (m[0] > a[0] ? m : a), safe[0]!)),
    gap,
  };
}

/**
 * Detecta o lago de lava no frame. `calib` é o que a autocorreção troca: sem ela vale a
 * paleta medida manualmente; com ela vale a calibração que o agente derivou do frame depois
 * de pisar onde o detector dele dizia que era seguro.
 */
export interface MoltenSenseOptions {
  /** Suspende apenas o tier red-hot quando o contador está ativo sob alarme vermelho global. */
  suppressRedHot?: boolean;
}

export function senseMoltenLake(
  rgba: Uint8ClampedArray | Uint8Array,
  frameW: number,
  frameH: number,
  calib: MoltenCalib = LAVA_CALIB_BASE,
  options: MoltenSenseOptions = {},
): MoltenLake | null {
  if (!rgba || rgba.length === 0 || frameW < 64 || frameH < 64) return null;
  const sx = frameW / 256;
  const sy = frameH / 224;
  const raw = new Uint8Array(MOLTEN_COLS * MOLTEN_ROWS);

  // a faixa superior é HUD (contadores laranjas) — não varremos ali
  const firstRow = Math.ceil((30 * sy) / (MOLTEN_CELL * sy));
  for (let cr = firstRow; cr < MOLTEN_ROWS; cr++) {
    let rowHits = 0;
    for (let cc = 0; cc < MOLTEN_COLS; cc++) {
      const px0 = Math.floor((cc * MOLTEN_CELL + MOLTEN_CELL * 0.25) * sx);
      const px1 = Math.floor((cc * MOLTEN_CELL + MOLTEN_CELL * 0.75) * sx);
      const py0 = Math.floor((cr * MOLTEN_CELL + MOLTEN_CELL * 0.25) * sy);
      const py1 = Math.floor((cr * MOLTEN_CELL + MOLTEN_CELL * 0.75) * sy);
      let hot = 0;
      let n = 0;
      for (let py = py0; py <= py1; py += Math.max(1, Math.round(2 * sy))) {
        for (let px = px0; px <= px1; px += Math.max(1, Math.round(2 * sx))) {
          const i = (py * frameW + px) * 4;
          n++;
          if (isMolten(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0)) hot++;
        }
      }
      // bolhas claras no meio do lago não podem contar como "não é lava"
      const lit = n > 0 && hot / n >= 0.55;
      raw[cr * MOLTEN_COLS + cc] = lit ? 1 : 0;
      if (lit) rowHits++;
    }
    // O que separa um lago de rocha alaranjada salpicada é a CONTINUIDADE horizontal:
    // 10 células de 8px seguidas = 80px de superfície lisa.
    const run = longestRun(raw, cr);
    if (run.len < 10) continue;
    if (rowHits < 8) continue;

    const mask = new Uint8Array(MOLTEN_COLS * MOLTEN_ROWS);
    for (let r = cr; r < MOLTEN_ROWS; r++) {
      for (let c = run.from; c <= run.to; c++) {
        // abaixo da superfície é lago mesmo se uma plataforma tapar a visão
        mask[r * MOLTEN_COLS + c] = 1;
      }
    }
    let cells = 0;
    for (let i = 0; i < mask.length; i++) cells += mask[i]!;
    return { mask, surfaceRow: cr, col0: run.from, col1: run.to, cells, tier: 'orange' };
  }
  // Faíscas do alarme podem satisfazer o limiar de incandescentes, enquanto a iluminação
  // vermelha uniforme faz o piso inteiro parecer lava. Nesse contexto, só descartamos o tier
  // red-hot; o detector laranja clássico continua ativo.
  if (options.suppressRedHot) return null;
  return senseRedHotLake(rgba, frameW, frameH, sx, sy, calib);
}

/**
 * Camada 2 — lago vermelho-incandescente do X-Fusion. O print real do usuário provou por
 * que o tier laranja não basta: a lava aqui é #d01010/#d22b30 (g≈16-43) e a varredura
 * laranja não vê NADA — o agente tratava o fundo do poço como chão e travava na margem.
 *
 * Calibração medida NO FRAME (não a olho): por célula de 8px compara-se a MÉDIA dos
 * pixels — lava do poço #d22b30 (r≈210) vs tijolo quente da plataforma #b11014 (r≈177)
 * vs painel de fundo #d01010. Fração por pixel falhou (trincas do tijolo escurecem a
 * lava clara; painéis lisos acendem), a média separou limpo. A partir daí vale a mesma
 * filosofia do tier laranja: superfície = linha com corrida ≥10 de células quentes, e
 * PREENCHE-SE o retângulo abaixo dela (dentro das colárias quentes daquela linha), com
 * a prova das bolhas incandescentes como gatilho — sem ≥2 pixels #f8c8xx, nada liga.
 */
function senseRedHotLake(
  rgba: Uint8ClampedArray | Uint8Array,
  frameW: number,
  frameH: number,
  sx: number,
  sy: number,
  calib: MoltenCalib,
): MoltenLake | null {
  const hot = new Uint8Array(MOLTEN_COLS * (MOLTEN_ROWS - 18));
  let incandescents = 0;
  for (let cr = 18; cr < MOLTEN_ROWS; cr++) {
    for (let cc = 0; cc < MOLTEN_COLS; cc++) {
      const px0 = Math.floor(cc * MOLTEN_CELL * sx);
      const px1 = Math.floor((cc + 1) * MOLTEN_CELL * sx) - 1;
      const py0 = Math.floor(cr * MOLTEN_CELL * sy);
      const py1 = Math.floor((cr + 1) * MOLTEN_CELL * sy) - 1;
      // média de TODA a célula (passo 1): a calibração no frame real mostrou que
      // amostra esparsa demais (o passo 2 do tier laranja) não reproduz a média do
      // bloco — em textura de tijolo a diferença inverte o sinal.
      let rs = 0;
      let gs = 0;
      let bs = 0;
      let n = 0;
      for (let py = py0; py <= py1; py += 1) {
        const row = py * frameW;
        for (let px = px0; px <= px1; px += 1) {
          const i = (row + px) * 4;
          const rr = rgba[i] ?? 0;
          const gg = rgba[i + 1] ?? 0;
          const bb = rgba[i + 2] ?? 0;
          rs += rr;
          gs += gg;
          bs += bb;
          n++;
          if (isIncandescentPixel(rr, gg, bb)) incandescents++;
        }
      }
      if (n === 0) continue;
      hot[(cr - 18) * MOLTEN_COLS + cc] = isRedHotLavaPixel(rs / n, gs / n, bs / n, calib) ? 1 : 0;
    }
  }
  if (incandescents < 2) return null;
  let totalHot = 0;
  for (let i = 0; i < hot.length; i++) totalHot += hot[i]!;
  if (totalHot < 12) return null; // um par de reflexos pontuais não é lago
  let surfaceRow = -1;
  let col0 = 0;
  let col1 = 0;
  for (let r = 0; r < MOLTEN_ROWS - 18; r++) {
    let best = 0;
    let cur = 0;
    let bf = 0;
    let bl = 0;
    let f = -1;
    for (let c = 0; c <= MOLTEN_COLS; c++) {
      const on = c < MOLTEN_COLS && hot[r * MOLTEN_COLS + c] === 1;
      if (on) {
        if (f < 0) f = c;
        cur++;
      } else {
        if (cur > best) {
          best = cur;
          bf = f;
          bl = c - 1;
        }
        cur = 0;
        f = -1;
      }
    }
    // 8 células = 64px: o poço do print tem a superfície APERTADA entre plataformas
    // (corridas de 12px+ só existiriam num lago aberto) — 10 como no laranja matava o
    // caso real; a segurança extra vem da continuidade abaixo + das bolhas.
    if (best < calib.minRun) continue;
    // A corrida precisa ter PROFUNDIDADE: painel/faixa decorativa morre em 1-2 linhas, lago
    // desce até o fim da banda. Medido no print: as 8 colunas do poço têm profundidade 5-6;
    // a faixa sintética de 2 linhas tem 1. Exige 60% das colunas com ≥3 linhas seguidas.
    let deep = 0;
    for (let c = bf; c <= bl; c++) {
      let d = 0;
      for (let rr = r; rr < MOLTEN_ROWS - 18; rr++) {
        if (hot[rr * MOLTEN_COLS + c] !== 1) break;
        d++;
      }
      if (d >= 3) deep++;
    }
    if (deep < best * 0.6) continue;
    surfaceRow = r + 18;
    col0 = bf;
    col1 = bl;
    break;
  }
  if (surfaceRow < 0) return null;
  const mask = new Uint8Array(MOLTEN_COLS * MOLTEN_ROWS);
  let cells = 0;
  for (let r = surfaceRow; r < MOLTEN_ROWS; r++) {
    for (let c = col0; c <= col1; c++) {
      mask[r * MOLTEN_COLS + c] = 1;
      cells++;
    }
  }
  return { mask, surfaceRow, col0, col1, cells, tier: 'red-hot' };
}

function longestRun(mask: Uint8Array, row: number): { len: number; from: number; to: number } {
  let best = { len: 0, from: 0, to: 0 };
  let cur = -1;
  for (let c = 0; c < MOLTEN_COLS; c++) {
    const on = mask[row * MOLTEN_COLS + c] === 1;
    if (on && cur < 0) cur = c;
    if ((!on || c === MOLTEN_COLS - 1) && cur >= 0) {
      const end = on ? c : c - 1;
      const len = end - cur + 1;
      if (len > best.len) best = { len, from: cur, to: end };
      cur = -1;
    }
  }
  return best;
}

/** Célula de sala (blocos de 16px) → linha da superfície do lago, também em blocos. */
export function lakeTopBlock(lake: MoltenLake, cameraY: number): number {
  return Math.floor((cameraY + lake.surfaceRow * MOLTEN_CELL) / 16);
}

