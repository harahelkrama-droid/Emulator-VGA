import type { WalkDirection } from './walkingPolicy';
import type { WramSnapshot } from './wramReader';

/** Evita regressar pela porta de entrada enquanto não existe roteiro explícito. */
export class DoorProgress {
  private room = 0;
  private lastDirection: WalkDirection | null = null;
  private lastDirectionAt = -Infinity;
  private entry: { room: number; x: number; y: number; backward: WalkDirection } | null = null;

  reset(): void { this.room = 0; this.lastDirection = null; this.lastDirectionAt = -Infinity; this.entry = null; }

  observe(snap: WramSnapshot, now: number): WalkDirection[] {
    if (!snap.roomId || snap.gameState !== 8) return [];
    if (this.room && snap.roomId !== this.room) {
      this.entry = this.lastDirection && now - this.lastDirectionAt <= 5000 && now >= this.lastDirectionAt
        ? { room: snap.roomId, x: snap.samusX, y: snap.samusY,
          backward: this.lastDirection === 'LEFT' ? 'RIGHT' : 'LEFT' } : null;
      this.lastDirection = null;
      this.lastDirectionAt = -Infinity;
    }
    this.room = snap.roomId;
    const entry = this.entry;
    if (!entry || entry.room !== snap.roomId || Math.abs(snap.samusX - entry.x) > 64 || Math.abs(snap.samusY - entry.y) > 48) return [];
    return [entry.backward];
  }

  remember(snap: WramSnapshot, direction: WalkDirection | null, now: number): void {
    if (snap.gameState !== 8 || !snap.roomId || !direction) return;
    this.lastDirection = direction; this.lastDirectionAt = now;
  }
}
