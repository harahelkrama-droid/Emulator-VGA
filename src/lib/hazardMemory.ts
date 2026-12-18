/**
 * Memória de perigo por zona — módulo PURO (sem DOM, sem emulador, sem WRAM).
 *
 * O relatório dos playtests antigos (RELATORIO-IA-JOGO-10min, item I3/E5) mostrou que a
 * agente repetia o mesmo ciclo de dano e morte numa faixa da sala: a célula 16×16 marcada
 * como perigo mudava de coordenada a cada pancada (a Samus anda entre os golpes), então o
 * veto fino nunca segurava. Aqui a evidência vira uma ZONA por sala (envelope x/y + nº de
 * pancadas + nº de mortes) que o pathfinding usa como custo extra e a escolha de porta
 * como peso de desempate.
 *
 * Consumido por `localVisionAgentCore.ts`; coberto por `scripts/hazardMemoryCheck.ts`.
 */

export interface HazardZoneRecord {
  roomId: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** quantos ticks de dano pequeno foram registrados na zona. */
  hits: number;
  /** soma de HP perdido na zona (número absoluto). */
  deltaHp: number;
  /** mortes atribuídas à zona (dano de evidência ou respawn na sala). */
  deaths: number;
  cause: string;
  lastTick: number;
}

const HIT_BAND = 44;
const DEATH_BAND = 80;
const PAD_LOOKUP = 12;

export class HazardMemory {
  private zones = new Map<number, HazardZoneRecord>();

  clear(): void {
    this.zones.clear();
  }

  /** Registro de pancada pequena/ambiental (HP caiu neste tick). */
  recordHit(roomId: number, x: number, y: number, deltaHp: number, cause: string, tick: number): void {
    if (roomId <= 0 || !(deltaHp > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const zone = this.upsert(roomId, x, y, HIT_BAND);
    zone.hits += 1;
    zone.deltaHp += deltaHp;
    zone.cause = cause || zone.cause;
    zone.lastTick = tick;
    this.grow(zone, x, y, HIT_BAND);
  }

  /** Registro de morte na sala (a zona também absorve a última posição com dano, se houver). */
  recordDeath(roomId: number, x: number, y: number, cause: string, tick: number): void {
    if (roomId <= 0) return;
    const hasPoint = Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0;
    const zone = this.upsert(roomId, hasPoint ? x : 0, hasPoint ? y : 0, DEATH_BAND);
    zone.deaths += 1;
    zone.cause = cause || zone.cause;
    zone.lastTick = tick;
    if (hasPoint) this.grow(zone, x, y, DEATH_BAND);
  }

  deathsIn(roomId: number): number {
    return this.zones.get(roomId)?.deaths ?? 0;
  }

  hitsIn(roomId: number): number {
    return this.zones.get(roomId)?.hits ?? 0;
  }

  /** Zona que cobre o ponto (com folga de leitura). */
  zoneAt(roomId: number, x: number, y: number): HazardZoneRecord | null {
    const zone = this.zones.get(roomId);
    if (!zone) return null;
    if (
      x >= zone.minX - PAD_LOOKUP &&
      x <= zone.maxX + PAD_LOOKUP &&
      y >= zone.minY - PAD_LOOKUP &&
      y <= zone.maxY + PAD_LOOKUP
    ) {
      return zone;
    }
    return null;
  }

  /**
   * Custo extra de movimento para o pathfinding (Dijkstra). Zona dentro → custo alto;
   * fora da borda mas na folga → custo baixo; longe → 0. A escala de mortes pesa mais
   * que a de pancadas repetidas: morrer 2+ vezes no mesmo lugar não pode mais ser rota
   * preferencial.
   */
  repulseCost(roomId: number, x: number, y: number): number {
    const zone = this.zoneAt(roomId, x, y);
    if (!zone) return 0;
    const inside =
      x >= zone.minX && x <= zone.maxX && y >= zone.minY && y <= zone.maxY;
    const base = inside ? 18 : 7;
    const hitWeight = 6 * Math.min(6, zone.hits);
    const deathWeight = 14 * Math.min(3, zone.deaths);
    return Math.min(48, base + hitWeight + deathWeight);
  }

  /** Peso de desempate na escolha de porta (0 quando a porta está longe da zona). */
  doorRepulse(roomId: number, doorX: number, doorY: number): number {
    const zone = this.zones.get(roomId);
    if (!zone) return 0;
    const near = this.zoneAt(roomId, doorX, doorY);
    if (!near) return 0;
    return Math.min(30, 8 + 10 * Math.min(3, near.deaths) + 3 * Math.min(6, near.hits));
  }

  /**
   * Resumo da zona da sala (centro e tamanho) para a retirada de emergência decidir o
   * lado mais afastado da faixa de dano quando a porta ainda está longe da zona.
   */
  zoneSummary(roomId: number): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    centerX: number;
    centerY: number;
    hits: number;
    deaths: number;
    cause: string;
  } | null {
    const zone = this.zones.get(roomId);
    if (!zone) return null;
    return {
      minX: zone.minX,
      maxX: zone.maxX,
      minY: zone.minY,
      maxY: zone.maxY,
      centerX: (zone.minX + zone.maxX) / 2,
      centerY: (zone.minY + zone.maxY) / 2,
      hits: zone.hits,
      deaths: zone.deaths,
      cause: zone.cause,
    };
  }

  list(): HazardZoneRecord[] {
    return [...this.zones.values()];
  }

  private upsert(roomId: number, x: number, y: number, band: number): HazardZoneRecord {
    let zone = this.zones.get(roomId);
    if (!zone) {
      zone = {
        roomId,
        minX: x - band / 2,
        maxX: x + band / 2,
        minY: y - band / 2,
        maxY: y + band / 2,
        hits: 0,
        deltaHp: 0,
        deaths: 0,
        cause: '',
        lastTick: -1,
      };
      this.zones.set(roomId, zone);
    }
    return zone;
  }

  private grow(zone: HazardZoneRecord, x: number, y: number, band: number): void {
    const half = band / 2;
    if (x - half < zone.minX) zone.minX = x - half;
    if (x + half > zone.maxX) zone.maxX = x + half;
    if (y - half < zone.minY) zone.minY = y - half;
    if (y + half > zone.maxY) zone.maxY = y + half;
  }
}
