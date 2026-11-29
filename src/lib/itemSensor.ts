/**
 * Sensor de itens da IA — reproduz a jogada humana observada no vídeo de referência:
 *
 *   1. Detectar objetos úteis (tanque de míssil, super míssil, power bomb / super bomba,
 *      tanque de energia, reserva, Morfosfera) por delta de estado do WRAM e por item
 *      visível na sala (`roomItems`).
 *   2. Lembrar onde cada item foi visto, mesmo depois de sair da sala (memória persistível).
 *   3. Oferecer alvos de coleta com orçamento de desvio; depois de coletar, o plano
 *      volta ao objetivo principal da missão.
 *
 * Módulo **puro**: não toca DOM nem IndexedDB. A gravação em `saveDb.ts` fica a cargo
 * do chamador para manter este arquivo testável fora do navegador.
 */

export type ItemKind =
  | 'missile'
  | 'super'
  | 'powerBomb'
  | 'energyTank'
  | 'reserveTank'
  | 'morphBall'
  | 'visibleItem';

/** Subconforme ao `MetroidWramSnapshot` que este sensor realmente lê. */
export interface ItemStateLike {
  missiles?: number;
  maxMissiles?: number;
  supers?: number;
  maxSupers?: number;
  powerBombs?: number;
  maxPowerBombs?: number;
  health?: number;
  maxHealth?: number;
  reserveEnergy?: number;
  reserveMax?: number;
  itemsMask?: number;
  roomId?: number;
  samusX?: number;
  samusY?: number;
}

export interface ItemPickupEvent {
  tick: number;
  kind: ItemKind;
  label: string;
  roomId: number | null;
  x: number | null;
  y: number | null;
  delta: Record<string, number>;
}

export interface KnownItem {
  key: string;
  kind: ItemKind;
  label: string;
  roomId: number;
  x: number | null;
  y: number | null;
  status: 'DETECTED' | 'COLLECTED';
  firstTick: number;
  collectedTick?: number;
}

/** Bit da Morfosfera na máscara de itens do SNES (alinhado ao gate usado em `executeCollectState`). */
export const MORPH_BALL_BIT = 0x0004;

export function hasMorphBall(itemsMask: number | undefined | null): boolean {
  return Boolean(itemsMask && (itemsMask & MORPH_BALL_BIT) !== 0);
}

const nz = (v: number | undefined | null): number => v ?? 0;
const grew = (prev: number | undefined | null, cur: number | undefined | null): number => nz(cur) - nz(prev);

/**
 * Compara dois estados consecutivos e devolve os itens efetivamente conquistados.
 * Só aumentos de teto/máscara contam como coleta; gasto de munição (missiles para baixo)
 * é registro de uso, não de item novo.
 */
export function detectPickups(
  prev: ItemStateLike | null,
  cur: ItemStateLike,
  tick: number,
): ItemPickupEvent[] {
  if (!prev) return [];
  const out: ItemPickupEvent[] = [];
  const roomId = cur.roomId ?? null;
  const x = cur.samusX ?? null;
  const y = cur.samusY ?? null;
  const push = (kind: ItemKind, label: string, delta: Record<string, number>): void => {
    out.push({ tick, kind, label, roomId, x, y, delta });
  };

  let d = grew(prev.maxMissiles, cur.maxMissiles);
  if (d > 0) push('missile', `Tanque de mísseis (+${d} no teto)`, { maxMissiles: d });
  d = grew(prev.maxSupers, cur.maxSupers);
  if (d > 0) push('super', `Super Míssil adquirido (+${d})`, { maxSupers: d });
  d = grew(prev.maxPowerBombs, cur.maxPowerBombs);
  if (d > 0) push('powerBomb', `Power Bomb / Super Bomba adquirido (+${d})`, { maxPowerBombs: d });
  d = grew(prev.maxHealth, cur.maxHealth);
  if (d > 0) push('energyTank', `Tanque de Energia (+${d} HP máximo)`, { maxHealth: d });
  d = grew(prev.reserveMax, cur.reserveMax);
  if (d > 0) push('reserveTank', `Reserva de Energia (+${d})`, { reserveMax: d });

  if (!hasMorphBall(prev.itemsMask) && hasMorphBall(cur.itemsMask)) {
    push('morphBall', 'Morfosfera adquirida (dutos estreitos liberados)', {
      itemsMask: nz(cur.itemsMask) - nz(prev.itemsMask),
    });
  }
  return out;
}

/** Resumo legível do arsenal atual, para o painel da IA e para o log de decisão. */
export function describeResources(s: ItemStateLike): string {
  const parts: string[] = [];
  parts.push(`HP ${nz(s.health)}/${nz(s.maxHealth)}`);
  parts.push(`mísseis ${nz(s.missiles)}/${nz(s.maxMissiles)}`);
  if (nz(s.maxSupers) > 0) parts.push(`supers ${nz(s.supers)}/${nz(s.maxSupers)}`);
  if (nz(s.maxPowerBombs) > 0) parts.push(`PB ${nz(s.powerBombs)}/${nz(s.maxPowerBombs)}`);
  parts.push(hasMorphBall(s.itemsMask) ? 'Morfosfera: sim' : 'Morfosfera: não');
  return parts.join(' · ');
}

/**
 * Memória de itens do agente: o que foi visto (DETECTED) e o que já foi coletado
 * (COLLECTED). Substitui a "ausência de backlog de itens" observada nas duas runs:
 * a IA anotava o item, não guardava e voltava a passar pela mesma sala sem plano.
 */
export class ItemKnowledge {
  private items = new Map<string, KnownItem>();
  private pickupLog: ItemPickupEvent[] = [];

  noteDetected(kind: ItemKind, label: string, roomId: number, x: number | null, y: number | null, tick: number): void {
    const key = `${kind}:${roomId}:${x ?? '-'},${y ?? '-'}`;
    const existing = this.items.get(key);
    if (existing) {
      if (existing.status !== 'COLLECTED') {
        existing.label = label;
        existing.x = x ?? existing.x;
        existing.y = y ?? existing.y;
      }
      return;
    }
    this.items.set(key, { key, kind, label, roomId, x, y, status: 'DETECTED', firstTick: tick });
  }

  recordPickup(event: ItemPickupEvent): void {
    this.pickupLog.push(event);
    // A coordenada do evento é a posição de Samus ao coletar; a anotação de visível
    // usa a coordenada do PLM no chão — podem diferir alguns pixels. Por isso a
    // baixa por correspondência borrada: mesma sala, mesma espécie se houver; senão
    // o pendente mais próximo dentro de um raio de 64 px.
    const pendingRows = [...this.items.values()].filter(
      (it) => it.status === 'DETECTED' && it.roomId === event.roomId,
    );
    const dist = (it: KnownItem): number => {
      if (it.x == null || it.y == null || event.x == null || event.y == null) return 0;
      return Math.hypot(it.x - event.x, it.y - event.y);
    };
    const close = (it: KnownItem): boolean => dist(it) < 64;
    let target = pendingRows.find((it) => it.kind === event.kind && close(it));
    if (!target) {
      let best = Infinity;
      for (const it of pendingRows) {
        if (!close(it)) continue;
        const d = dist(it);
        if (d < best) {
          best = d;
          target = it;
        }
      }
    }
    if (target) {
      target.status = 'COLLECTED';
      target.collectedTick = event.tick;
      return;
    }
    this.items.set(`${event.kind}:${event.roomId ?? '-'}:${event.x ?? '-'},${event.y ?? '-'}`, {
      key: `${event.kind}:${event.roomId ?? '-'}:${event.x ?? '-'},${event.y ?? '-'}`,
      kind: event.kind,
      label: event.label,
      roomId: event.roomId ?? -1,
      x: event.x,
      y: event.y,
      status: 'COLLECTED',
      firstTick: event.tick,
      collectedTick: event.tick,
    });
  }

  pending(kind?: ItemKind): KnownItem[] {
    return [...this.items.values()]
      .filter((it) => it.status === 'DETECTED' && (!kind || it.kind === kind))
      .sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.firstTick - b.firstTick);
  }

  /** Alvo mais próximo do jogador; itens da sala atual ganham dos de outras salas. */
  nearest(roomId: number, x: number | null, y: number | null, maxRoomDetour = 3): KnownItem | null {
    const pending = this.pending();
    if (pending.length === 0) return null;
    const sameRoom = pending.filter((it) => it.roomId === roomId);
    const pool = sameRoom.length > 0 ? sameRoom : pending.slice(0, maxRoomDetour);
    const px = x ?? 0;
    const py = y ?? 0;
    pool.sort((a, b) => {
      const da = a.x == null || a.y == null ? 0 : Math.hypot(a.x - px, a.y - py);
      const db = b.x == null || b.y == null ? 0 : Math.hypot(b.x - px, b.y - py);
      return da - db;
    });
    return pool[0] ?? null;
  }

  collectedCount(kind?: ItemKind): number {
    return [...this.items.values()].filter((it) => it.status === 'COLLECTED' && (!kind || it.kind === kind)).length;
  }

  pickupEvents(): readonly ItemPickupEvent[] {
    return this.pickupLog;
  }

  toJSON(): KnownItem[] {
    return [...this.items.values()];
  }

  load(rows: unknown): void {
    if (!Array.isArray(rows)) return;
    for (const row of rows as KnownItem[]) {
      if (!row || typeof row.key !== 'string') continue;
      this.items.set(row.key, { ...row, status: row.status === 'COLLECTED' ? 'COLLECTED' : 'DETECTED' });
    }
  }
}

const PRIORITY: Record<ItemKind, number> = {
  energyTank: 0,
  missile: 1,
  super: 2,
  powerBomb: 2,
  reserveTank: 3,
  morphBall: 4,
  visibleItem: 5,
};
