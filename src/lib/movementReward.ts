import type { WramSnapshot } from './wramReader';
import type { WalkDirection } from './walkingPolicy';

/** Mede inatividade e voltas na mesma altura, sem recompensar distância repetida. */
export class MovementReward {
  private room: number | null = null;
  private previous: { x: number; y: number } | null = null;
  private stationaryOrigin: { x: number; y: number } | null = null;
  private stationaryTicks = 0;
  private minX = 0;
  private maxX = 0;
  private lastDirection: WalkDirection | null = null;
  private turns: Array<{ x: number; y: number; direction: WalkDirection }> = [];

  reset(): void {
    this.room = null;
    this.previous = null;
    this.stationaryOrigin = null;
    this.stationaryTicks = 0;
    this.lastDirection = null;
    this.turns = [];
    this.minX = 0;
    this.maxX = 0;
  }

  observe(snap: WramSnapshot): { idle: boolean; loop: boolean; frontier: number } {
    const x = snap.samusX, y = snap.samusY;
    if (this.room !== snap.roomId || !this.previous || !this.stationaryOrigin) {
      this.reset();
      this.room = snap.roomId;
      this.previous = { x, y };
      this.stationaryOrigin = { x, y };
      this.minX = x;
      this.maxX = x;
      return { idle: false, loop: false, frontier: 0 };
    }

    let idle = false, loop = false, frontier = 0;
    if (Math.abs(x - this.stationaryOrigin.x) + Math.abs(y - this.stationaryOrigin.y) >= 4) {
      this.stationaryOrigin = { x, y };
      this.stationaryTicks = 0;
    } else if (++this.stationaryTicks % 20 === 0) {
      idle = true;
    }
    if (x >= this.maxX + 16) { this.maxX = x; frontier = 0.3; }
    else if (x <= this.minX - 16) { this.minX = x; frontier = 0.3; }
    const dx = x - this.previous.x;
    const direction: WalkDirection | null = dx > 0 ? 'RIGHT' : dx < 0 ? 'LEFT' : null;
    if (direction && this.lastDirection && direction !== this.lastDirection) {
      const repeated = this.turns.some((turn) => turn.direction === direction &&
        Math.abs(turn.x - this.previous!.x) <= 16 && Math.abs(turn.y - this.previous!.y) <= 16);
      const lastTurn = this.turns[this.turns.length - 1];
      if (repeated && (!lastTurn || Math.abs(lastTurn.x - this.previous.x) >= 4)) loop = true;
      this.turns.push({ x: this.previous.x, y: this.previous.y, direction });
      if (this.turns.length > 12) this.turns.shift();
    }
    if (direction) this.lastDirection = direction;
    this.previous = { x, y };
    return { idle, loop, frontier: loop ? 0 : frontier };
  }
}
