/**
 * spatialGuard — a camada que faltava entre "a Samus se move" e "a Samus avança".
 *
 * O `actionGuardian.ts` mede **travamento**: ele conta ticks em que a Samus não ganha nada e
 * sobe uma escada de desvio (impulso → inverter → varrer → ler mapa → bloquear a sala). Ele é
 * bom, mas ele tem um ponto cego estrutural: **ele só enxerga quem para**.
 *
 * O vídeo do X-Fusion 1.3 mostrou exatamente esse ponto cego. Entre 02:40 e 03:23 a agente
 * ficou 40 s (≈350 ticks) pulando e atirando no canto superior esquerdo da sala pós-túnel —
 * e, durante quase todo esse tempo, ela **estava se movendo**: subia, caía na escadaria,
 * subia de novo. Para o sentinela, movimento é progresso; para o humano que assiste, é um
 * loop. Nenhum contador de "ticks parada" dispararia, e a escada de escape nunca engatava.
 *
 * Aqui mora a peça que faltava: um detector de **ciclo espacial** — a repetição do mesmo
 * par de posições — e as regras de política que ele aciona:
 *
 *  - `SpatialLoopDetector` → detecta o ciclo (mesma célula revisitada, dentro de uma janela
 *    deslizante, sem ganho líquido de deslocamento). É a asserção que o sentinela não fazia.
 *  - `RegionPenalty` → penalidade temporária por região (a "coisa já tentada" com cooldown).
 *  - `StepAssist` → degrau baixo: pulo curto na direção, e inversão se o degrau não ceder.
 *  - `probeFloor` → aberturas no piso (poço vertical): para de pular e deixa a queda acontecer.
 *  - `ActionThrottle` → orçamento de frequência de pulo e tiro (o "spin-jump spam").
 *  - `classifyPhase` → MENU / CUTSCENE / EXPLORE / ESCAPE, com a troca de fase limpando as
 *    penalidades (na fuga, a porta que era trancada vira saída).
 *
 * Regra de ouro do módulo: **nenhuma coordenada fixa**. Tudo é derivado de geometria local
 * (posição relativa à largura/altura da sala) e do histórico de posições. Uma regra que só
 * funciona na sala 0x8CB3 é uma regra que quebra na próxima ROM.
 *
 * Módulo **puro**: sem DOM, sem emulador, sem WRAM. Roda em ~0,05 ms por tick.
 */

/* ------------------------------------------------------------------ geometria */

export type Dir = 'LEFT' | 'RIGHT';

/** terço horizontal da sala (a Recovery olha isto, não coordenadas) */
export type HThird = 'L' | 'C' | 'R';
/** banda vertical da sala: metade de cima ou metade de baixo */
export type VBand = 'TOP' | 'BOTTOM';

export interface Region {
  h: HThird;
  v: VBand;
}

export const regionId = (r: Region): string => `${r.h}:${r.v}`;

/**
 * Divide a sala em 3 faixas horizontais × 2 bandas verticais.
 *
 * A banda vertical é a metade da ALTURA DA SALA, não a altura da Samus: o piso de uma sala
 * alta fica na banda de baixo, e é contra ele que o ciclo da sala pós-túnel acontece.
 */
export function regionOf(x: number, y: number, roomWidthPx: number, roomHeightPx: number): Region {
  const w = Math.max(1, roomWidthPx);
  const h = Math.max(1, roomHeightPx);
  const third: HThird = x < w / 3 ? 'L' : x < (2 * w) / 3 ? 'C' : 'R';
  const band: VBand = y < h / 2 ? 'TOP' : 'BOTTOM';
  return { h: third, v: band };
}

/* ------------------------------------------------------ SpatialLoopDetector */

export interface SpatialFeed {
  tick: number;
  roomId: number;
  x: number;
  y: number;
  roomWidthPx: number;
  roomHeightPx: number;
  /** o chamador avisa que trocou de sala (o detector não adivinha) */
  roomChanged?: boolean;
  /** evento de progresso real (item, habilidade, energia) */
  progressEvent?: boolean;
  /** está no chão agora? */
  grounded: boolean;
  /** direção que o agente está empurrando neste tick (null = nenhuma) */
  pressing: Dir | null;
  /** deslocamento horizontal real deste tick (px) */
  dx: number;
  /** em combate: o ciclo é do jogo, não do agente */
  inCombat?: boolean;
}

export interface SpatialVerdict {
  /**
   * Ciclo espacial CONFIRMADO: o agente se move, mas repete o mesmo par de posições.
   * É o caso do vídeo (escadaria ⇄ vão superior esquerdo) que o sentinela nunca viu.
   */
  loopDetected: boolean;
  /** 0 = nada · 1 = suspeita (pacing horizontal, mesmo eixo) · 2 = ciclo confirmado */
  severity: 0 | 1 | 2;
  /** quantas vezes o agente voltou a uma célula já visitada dentro da janela */
  revisits: number;
  /** células distintas revisitadas */
  revisitedCells: number;
  /** linhas distintas cobertas pelas revisitas (1 = pacing, >=2 = ciclo com eixo vertical) */
  rows: number;
  /** deslocamento horizontal líquido dentro da janela (px) — o ciclo devolve ela ao ponto de partida */
  netDx: number;
  /** região (terço × banda) onde o ciclo está acontecendo */
  region: Region | null;
  /** ticks desde a última troca de sala */
  ticksInRoom: number;
  /** a Samus está na metade de cima da sala? */
  aboveFloorBand: boolean;
  /** desde quando o ciclo atual vem se repetindo (tick) — 0 se não há ciclo */
  cycleSince: number;
  /** há quanto tempo o ciclo se repete (ticks) */
  cycleTicks: number;
}

/** janela deslizante do detector (≈2,8 s a 115 ms/tick) */
const WINDOW_TICKS = 24;
/** revisitas mínimas dentro da janela para falar em ciclo */
const MIN_REVISITS = 3;
/** deslocamento líquido máximo (px) para o ciclo contar como "voltou ao ponto de partida" */
const MAX_NET_DX = 32;
/** duração mínima do ciclo (ticks ≈ 4 s) antes de virar diagnóstico */
const MIN_CYCLE_TICKS = 34;
/** células distintas na janela — acima disso o agente está explorando, não ciclando */
const MAX_WINDOW_CELLS = 10;

interface CellVisit {
  count: number;
  firstTick: number;
  lastTick: number;
}

export class SpatialLoopDetector {
  private roomId = -1;
  private ticksInRoom = 0;
  private visits = new Map<string, CellVisit>();
  private samples: Array<{ tick: number; x: number; y: number; cell: string; by: number }> = [];
  private lastCell = '';
  private verdict: SpatialVerdict = {
    loopDetected: false,
    severity: 0,
    revisits: 0,
    revisitedCells: 0,
    rows: 0,
    netDx: 0,
    region: null,
    ticksInRoom: 0,
    aboveFloorBand: false,
    cycleSince: 0,
    cycleTicks: 0,
  };

  reset(): void {
    this.roomId = -1;
    this.ticksInRoom = 0;
    this.visits.clear();
    this.samples = [];
    this.lastCell = '';
    this.verdict = { ...this.verdict, loopDetected: false, severity: 0, revisits: 0, revisitedCells: 0, rows: 0, netDx: 0, region: null, ticksInRoom: 0, cycleSince: 0, cycleTicks: 0 };
  }

  feed(i: SpatialFeed): SpatialVerdict {
    const fresh = i.roomChanged || i.roomId !== this.roomId;
    if (fresh) {
      this.roomId = i.roomId;
      this.ticksInRoom = 0;
      this.visits.clear();
      this.samples = [];
      this.lastCell = '';
    }
    this.ticksInRoom++;

    const bx = Math.floor(i.x / 16);
    const by = Math.floor(i.y / 16);
    const cell = `${bx},${by}`;

    if (i.progressEvent) {
      // Progresso real = o mundo mudou (item, habilidade, energia). As posições anteriores
      // já não explicam nada, então o histórico de visitas é zerado — igual ao
      // `StuckSentinel.forgive()`. Sem isto, um item coletado no meio do ciclo não
      // interromperia o diagnóstico.
      this.visits.clear();
      this.samples = [];
      this.lastCell = '';
    }

    const seen = this.visits.get(cell);
    if (seen) {
      seen.count++;
      seen.lastTick = i.tick;
    } else {
      this.visits.set(cell, { count: 1, firstTick: i.tick, lastTick: i.tick });
    }

    this.samples.push({ tick: i.tick, x: i.x, y: i.y, cell, by });
    while (this.samples.length && this.samples[0]!.tick < i.tick - WINDOW_TICKS) this.samples.shift();

    // ── contagem de revisitas dentro da janela ──────────────────────────────────────
    // Só conta como revisita a MUDANÇA de célula: ficar parada na mesma célula é
    // travamento (isso é do `StuckSentinel`), não é ciclo.
    const seenCells = new Set<string>();
    const revisited = new Set<string>();
    const rows = new Set<number>();
    let revisits = 0;
    let prev = '';
    for (const s of this.samples) {
      if (s.cell === prev) continue;
      prev = s.cell;
      if (seenCells.has(s.cell)) {
        revisits++;
        revisited.add(s.cell);
      }
      seenCells.add(s.cell);
      rows.add(s.by);
    }

    const first = this.samples[0];
    const netDx = first ? Math.abs(i.x - first.x) : 0;
    const region = regionOf(i.x, i.y, i.roomWidthPx, i.roomHeightPx);

    // ── o ciclo começa quando a célula "martelada" foi vista pela 1ª vez ───────────
    // A duração do ciclo é medida a partir dessa primeira visita: é o tempo real de
    // "falta de progresso", que é o que o RNF01 cobra (no máximo 5 s).
    let cycleSince = 0;
    let cycleTicks = 0;
    let hammered: CellVisit | null = null;
    for (const v of this.visits.values()) {
      if (v.count < 2) continue;
      if (!hammered || v.count > hammered.count) hammered = v;
    }
    if (hammered) {
      cycleSince = hammered.firstTick;
      cycleTicks = i.tick - hammered.firstTick;
    }

    const distinctWindowCells = seenCells.size;
    const verticalAxis = rows.size >= 2;
    const confined = distinctWindowCells <= MAX_WINDOW_CELLS;

    let severity: 0 | 1 | 2 = 0;
    if (
      !i.inCombat &&
      !i.progressEvent &&
      revisits >= MIN_REVISITS &&
      netDx < MAX_NET_DX &&
      confined &&
      cycleTicks >= MIN_CYCLE_TICKS
    ) {
      // eixo vertical (sobe/cai no mesmo par de células) = ciclo confirmado;
      // só na mesma linha = pacing horizontal, que o `StuckSentinel` já resolve.
      severity = verticalAxis ? 2 : 1;
    }

    this.verdict = {
      loopDetected: severity === 2,
      severity,
      revisits,
      revisitedCells: revisited.size,
      rows: rows.size,
      netDx,
      region,
      ticksInRoom: this.ticksInRoom,
      aboveFloorBand: region.v === 'TOP',
      cycleSince,
      cycleTicks,
    };
    return this.verdict;
  }

  get current(): SpatialVerdict {
    return this.verdict;
  }
}

/* ------------------------------------------------------------- RegionPenalty */

/**
 * "Não é por aqui" com cooldown.
 *
 * A regra do RF02: quando um canto da sala não deu em nada, ele recebe uma penalidade
 * temporária — não definitiva. Passado o cooldown, a região volta a ser tentável, porque
 * pode ter mudado (munição nova, porta que abriu, fase que virou).
 */
export class RegionPenalty {
  private map = new Map<string, number>();

  penalize(key: string, untilTick: number): void {
    const current = this.map.get(key) ?? 0;
    if (untilTick > current) this.map.set(key, untilTick);
  }

  isPenalized(key: string, tick: number): boolean {
    const until = this.map.get(key);
    return until !== undefined && until > tick;
  }

  untilFor(key: string): number {
    return this.map.get(key) ?? 0;
  }

  /** limpa tudo (troca de fase global: o mundo mudou, as penalidades velha não valem) */
  clear(): void {
    this.map.clear();
  }

  /**
   * As penalidades VIGENTES agora (observabilidade do RF02).
   *
   * Cada entrada é "isto aqui já foi tentado e não deu em nada, até o tick X". É o que
   * permite responder "por que ela não foi por ali?" sem caçar no log.
   */
  entries(tick: number): Array<{ key: string; untilTick: number }> {
    const out: Array<{ key: string; untilTick: number }> = [];
    for (const [key, untilTick] of this.map) {
      if (untilTick > tick) out.push({ key, untilTick });
    }
    return out.sort((a, b) => b.untilTick - a.untilTick);
  }

  /** limpa só as penalidades de uma sala */
  clearRoom(roomId: number): void {
    const prefix = `${roomId}:`;
    for (const key of [...this.map.keys()]) {
      if (key.startsWith(prefix)) this.map.delete(key);
    }
  }
}

/* ---------------------------------------------------------------- StepAssist */

export type StepAction = 'NONE' | 'JUMP_FORWARD' | 'INVERT';

export interface StepVerdict {
  action: StepAction;
  /** direção do bloqueio (a que ela estava empurrando) */
  dir: Dir | null;
  /** ticks encostada no degrau */
  blockedTicks: number;
  reason: string;
}

export interface StepInput {
  tick: number;
  pressing: Dir | null;
  /** deslocamento horizontal real deste tick (px) */
  dx: number;
  /** está no chão? */
  grounded: boolean;
  /** posição horizontal atual (para medir se o pulo rendeu algo) */
  x: number;
}

/**
 * Degrau baixo e micro-obstáculo lateral (RF04).
 *
 * O sintoma do vídeo (02:19–02:27): a Samus encosta num bloco baixo e **fica** — sete
 * segundos parada contra o degrau, sem pular e sem recuar. A regra aqui é o que um humano
 * faz: um pulo curto para frente; se o degrau não cedeu, inverter e voltar pela saída.
 */
export class StepAssist {
  private blockedTicks = 0;
  private dir: Dir | null = null;
  private jumped = false;
  private jumpStartX = 0;
  private awaitingLanding = false;
  private jumpFailed = false;
  private inverted = false;

  constructor(
    /** ticks encostada antes do pulo curto (0,6 s ≈ 5 ticks a 115 ms) */
    private readonly blockTicks = 5,
    /** ticks a mais encostada depois do pouso antes de inverter */
    private readonly retryTicks = 6,
  ) {}

  reset(): void {
    this.blockedTicks = 0;
    this.dir = null;
    this.jumped = false;
    this.awaitingLanding = false;
    this.jumpFailed = false;
    this.inverted = false;
  }

  feed(i: StepInput): StepVerdict {
    const none = (reason: string): StepVerdict => ({
      action: 'NONE',
      dir: this.dir,
      blockedTicks: this.blockedTicks,
      reason,
    });

    if (!i.pressing) {
      this.blockedTicks = 0;
      this.dir = null;
      this.jumped = false;
      this.awaitingLanding = false;
      this.jumpFailed = false;
      this.inverted = false;
      return none('sem direção pressionada');
    }

    if (i.pressing !== this.dir) {
      // mudou a direção: o bloqueio anterior não vale mais
      this.dir = i.pressing;
      this.blockedTicks = 0;
      this.jumped = false;
      this.awaitingLanding = false;
      this.jumpFailed = false;
      this.inverted = false;
    }

    const moved = Math.abs(i.dx) >= 2;

    if (this.awaitingLanding) {
      if (!i.grounded) {
        // ainda no ar do pulo curto
        return none('pulo curto em curso');
      }
      this.awaitingLanding = false;
      this.jumpFailed = Math.abs(i.x - this.jumpStartX) < 6;
      if (!this.jumpFailed) {
        // o pulo rendeu: o degrau era mesmo um degrau
        this.reset();
        return none('pulo curto resolveu o degrau');
      }
    }

    if (moved) {
      this.blockedTicks = 0;
      this.jumped = false;
      this.jumpFailed = false;
      this.inverted = false;
      return none('avançando');
    }

    if (!i.grounded) {
      // no ar o degrau não se mede
      return none('no ar');
    }

    this.blockedTicks++;

    if (!this.jumped && this.blockedTicks >= this.blockTicks) {
      this.jumped = true;
      this.awaitingLanding = true;
      this.jumpStartX = i.x;
      return {
        action: 'JUMP_FORWARD',
        dir: this.dir,
        blockedTicks: this.blockedTicks,
        reason: `degrau baixo: ${this.blockedTicks} ticks sem avanço em ${this.dir}`,
      };
    }

    if (this.jumpFailed && !this.inverted && this.blockedTicks >= this.blockTicks + this.retryTicks) {
      this.inverted = true;
      return {
        action: 'INVERT',
        dir: this.dir,
        blockedTicks: this.blockedTicks,
        reason: `degrau não cedeu ao pulo · invertendo para ${this.dir === 'RIGHT' ? 'LEFT' : 'RIGHT'}`,
      };
    }

    return none(`encostada no degrau há ${this.blockedTicks} ticks`);
  }

  get blockedFor(): number {
    return this.blockedTicks;
  }
}

/* ----------------------------------------------------------------- FloorProbe */

export interface FloorView {
  /** largura da sala em blocos */
  width: number;
  /** altura da sala em blocos */
  height: number;
  /** o bloco (bx,by) é chão firme? */
  isSolid(bx: number, by: number): boolean;
}

export interface FloorProbe {
  /** não há chão logo abaixo — a Samus está sobre um poço (ou no ar) */
  openBelow: boolean;
  /** há uma abertura no chão à frente, na direção */
  openAhead: boolean;
  /** distância em blocos até a primeira abertura à frente (-1 se nenhuma) */
  openAheadAt: number;
}

/** tipos de bloco que contam como chão firme no mapa do SNES */
const SOLID_FLOOR = new Set([0x8, 0xa, 0x1, 0xb, 0xc, 0xe, 0xf]);

export function isSolidFloorTile(tile: number, by: number, height: number): boolean {
  if (tile === 0x9) return by === height - 1;
  return SOLID_FLOOR.has(tile);
}

/**
 * Procura aberturas no piso (RF03).
 *
 * O poço vertical no canto inferior direito da sala pós-túnel é a saída do nível. Uma
 * agente que dá um pulo por cima do poço ou que fica quicando na beirada não desce nunca.
 * A regra é: **quando o chão à frente acaba, não pule — ande para dentro e caia.**
 */
export function probeFloor(
  view: FloorView,
  bx: number,
  by: number,
  dir: Dir | null,
  lookAhead = 3,
): FloorProbe {
  const openBelow = !view.isSolid(bx, by + 1);
  if (!dir) return { openBelow, openAhead: false, openAheadAt: -1 };
  const step = dir === 'RIGHT' ? 1 : -1;
  for (let d = 1; d <= lookAhead; d++) {
    const cx = bx + step * d;
    if (cx < 0 || cx >= view.width) break;
    if (!view.isSolid(cx, by + 1)) {
      return { openBelow, openAhead: true, openAheadAt: d };
    }
  }
  return { openBelow, openAhead: false, openAheadAt: -1 };
}

/**
 * Onde está a ABERTURA do piso (RF03).
 *
 * A varredura vai de baixo para cima e para na primeira linha que tem chão firme **e** um
 * vão. Isso dá a saída vertical do nível sem coordenada fixa: no vídeo do X-Fusion é o poço
 * no canto inferior direito da sala pós-túnel; numa sala de Norfair é a passagem baixa; numa
 * sala sem poço, devolve null e o agente segue o plano normal.
 *
 * A direção é a da abertura **mais próxima da Samus** — é a que ela alcança primeiro andando.
 */
export interface FloorOpening {
  /** coluna da abertura, em blocos */
  bx: number;
  /** direção para chegar lá */
  dir: Dir;
  /** distância em px */
  distance: number;
  /** linha (em blocos) do chão onde a abertura está */
  by: number;
}

export function findFloorOpening(view: FloorView, samusX: number): FloorOpening | null {
  for (let by = view.height - 1; by >= 1; by--) {
    const gaps: number[] = [];
    let solidCount = 0;
    for (let bx = 0; bx < view.width; bx++) {
      if (view.isSolid(bx, by)) solidCount++;
      else gaps.push(bx);
    }
    // uma linha só com ar não é chão; uma linha cheia não tem saída
    if (solidCount < 2 || gaps.length === 0) continue;
    let best = -1;
    let bestDist = Infinity;
    for (const g of gaps) {
      const d = Math.abs(g * 16 + 8 - samusX);
      if (d < bestDist) {
        bestDist = d;
        best = g;
      }
    }
    if (best < 0) continue;
    return {
      bx: best,
      dir: best * 16 + 8 > samusX ? 'RIGHT' : 'LEFT',
      distance: bestDist,
      by,
    };
  }
  return null;
}

/* -------------------------------------------------------------- ActionThrottle */

/**
 * Orçamento de frequência de pulo e tiro (RF06).
 *
 * O vídeo mostra "saltos giratórios e disparos contínuos contra paredes vazias" durante
 * toda a travessia. Nenhum dos dois é um bug de mira: é falta de orçamento. Um pulo a cada
 * 2 ticks no ar vira um pulo a cada ~0,23 s de tempo de jogo — o suficiente para a Samus
 * passar mais tempo no ar do que no chão, que é justamente o que sustenta o ciclo.
 */
export class ActionThrottle {
  private lastJump = -9999;
  private lastShoot = -9999;

  constructor(
    /** ticks mínimos entre dois pulos exploratórios (≈0,6 s a 115 ms/tick) */
    private readonly minJumpTicks = 5,
    /** ticks mínimos entre dois tiros de sonda (≈0,35 s) */
    private readonly minShootTicks = 4,
  ) {}

  /** consume um pulo; devolve false quando ainda não pode pular */
  takeJump(tick: number, priority = false): boolean {
    if (!priority && tick - this.lastJump < this.minJumpTicks) return false;
    this.lastJump = tick;
    return true;
  }

  /** consome um tiro; devolve false quando ainda não pode atirar */
  takeShoot(tick: number, priority = false): boolean {
    if (!priority && tick - this.lastShoot < this.minShootTicks) return false;
    this.lastShoot = tick;
    return true;
  }

  /** o pulo está em curso (o aperto do botão não conta como pulo novo) */
  get jumpTick(): number {
    return this.lastJump;
  }

  get shootTick(): number {
    return this.lastShoot;
  }

  reset(): void {
    this.lastJump = -9999;
    this.lastShoot = -9999;
  }
}

/* ------------------------------------------------------------ PhaseClassifier */

export type PlayPhase = 'MENU' | 'CUTSCENE' | 'EXPLORE' | 'ESCAPE';

export interface PhaseInput {
  /** o contador regressivo da fuga está rodando? */
  countdownActive: boolean;
  /** gameState do SNES: 8 = jogando */
  gameState: number;
  /** menu aberto (0 = nenhum) */
  menuScreen: number;
  /** o agente Detectou uma cutscene (sem controle de plataforma) */
  cutsceneHold?: boolean;
}

/**
 * Distingue as quatro situações em que o agente pode estar (RF05).
 *
 * A distinção importa porque cada uma tem política diferente — e, principalmente, porque
 * **a mudança de fase invalida as penalidades**: na fuga com cronômetro a porta superior
 * direita da sala pós-túnel, trancada na exploração, é a saída obrigatória. Uma penalidade
 * de "porta trancada" que sobrevive à virada de fase fecha a única saída do nível.
 */
export function classifyPhase(i: PhaseInput): PlayPhase {
  if (i.countdownActive) return 'ESCAPE';
  if (i.gameState !== 8) return 'MENU';
  if (i.cutsceneHold) return 'CUTSCENE';
  return 'EXPLORE';
}

/* ---------------------------------------------------------------- SpatialGuard */

/**
 *Agregador: uma única porta de entrada para o agente, com as peças acima expostas.
 */
export class SpatialGuard {
  readonly loop = new SpatialLoopDetector();
  readonly regions = new RegionPenalty();
  readonly step = new StepAssist();
  readonly throttle = new ActionThrottle();
  /** última fase observada (para detectar a virada EXPLORE → ESCAPE) */
  private phase: PlayPhase = 'EXPLORE';

  get lastPhase(): PlayPhase {
    return this.phase;
  }

  /**
   * Alimenta o detector e devolve o veredicto. Também detecta a virada de fase e, quando
   * ela acontece, **limpa as penalidades** — a regra de transição do RF02/RF05.
   *
   * A limpeza vale para QUALQUER virada, não só para a fuga: a memória de "aqui não dá" é
   * uma afirmação sobre o mundo, e uma virada de fase é a prova de que o mundo mudou. A
   * fuga é o caso mais importante (a porta superior trancada na exploração azul é a rota de
   * saída), mas o mesmo vale para entrar e sair de um menu ou de uma cutscene.
   */
  feed(input: SpatialFeed & { phase?: PlayPhase }): SpatialVerdict {
    if (input.phase && input.phase !== this.phase) {
      this.regions.clear();
      this.phase = input.phase;
    }
    return this.loop.feed(input);
  }

  reset(): void {
    this.loop.reset();
    this.regions.clear();
    this.step.reset();
    this.throttle.reset();
    this.phase = 'EXPLORE';
  }
}
