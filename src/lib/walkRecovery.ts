import type { WramSnapshot } from './wramReader';
import type { WalkDirection } from './walkingPolicy';

/** Evita repetir temporariamente direções que não produziram deslocamento. */
export class WalkRecovery {
  private region = '';
  private origin: { x: number; y: number } | null = null;
  private direction: WalkDirection | null = null;
  private stagnant = 0;
  private avoidUntil: Partial<Record<WalkDirection, number>> = {};

  reset(): void {
    this.region = '';
    this.origin = null;
    this.direction = null;
    this.stagnant = 0;
    this.avoidUntil = {};
  }

  observe(snap: WramSnapshot, now: number): WalkDirection[] {
    const region = `${snap.roomId}:${Math.floor(snap.samusX / 32)}:${Math.floor(snap.samusY / 32)}`;
    if (region !== this.region) {
      this.reset();
      this.region = region;
    }
    if (!this.origin) this.origin = { x: snap.samusX, y: snap.samusY };
    const distance = Math.abs(snap.samusX - this.origin.x) + Math.abs(snap.samusY - this.origin.y);
    if (distance >= 4) {
      this.stagnant = 0;
      this.origin = { x: snap.samusX, y: snap.samusY };
    } else if (this.direction) {
      this.stagnant++;
      if (this.stagnant >= 20) {
        this.avoidUntil[this.direction] = now + 5000;
        this.stagnant = 0;
      }
    }
    return (['LEFT', 'RIGHT'] as const).filter((direction) => (this.avoidUntil[direction] ?? 0) > now);
  }

  setDirection(direction: WalkDirection | null): void {
    if (direction !== this.direction) this.stagnant = 0;
    this.direction = direction;
  }
}
