import type { WalkDirection } from './walkingPolicy';
import type { WramSnapshot } from './wramReader';

/** Retorno médio por sala, região e direção; aprende somente de ações executadas. */
export class NavigationMemory {
  private entries = new Map<string, { value: number; count: number }>();
  private key(snap: WramSnapshot, direction: WalkDirection): string {
    return `${snap.roomId}:${Math.floor(snap.samusX / 32)}:${Math.floor(snap.samusY / 32)}:${direction}`;
  }
  learn(snap: WramSnapshot, direction: WalkDirection, reward: number): void {
    if (!snap.roomId || !Number.isFinite(reward)) return;
    const key = this.key(snap, direction);
    const old = this.entries.get(key);
    const clipped = Math.max(-5, Math.min(5, reward));
    this.entries.set(key, { value: old ? old.value * 0.8 + clipped * 0.2 : clipped, count: Math.min(1000, (old?.count ?? 0) + 1) });
    if (this.entries.size > 4000) this.entries.delete(this.entries.keys().next().value!);
  }
  preferred(snap: WramSnapshot): WalkDirection | null {
    if (!snap.roomId) return null;
    const left = this.entries.get(this.key(snap, 'LEFT'));
    const right = this.entries.get(this.key(snap, 'RIGHT'));
    if (!left && !right) return null;
    // Uma direção já testada sem retorno não supera a alternativa inédita.
    if (left && !right && Math.abs(left.value) < 0.1) return 'RIGHT';
    if (right && !left && Math.abs(right.value) < 0.1) return 'LEFT';
    const l = left?.value ?? 0, r = right?.value ?? 0;
    if (Math.abs(l - r) < 0.1) return null;
    return l > r ? 'LEFT' : 'RIGHT';
  }
  export(): Array<[string, { value: number; count: number }]> { return [...this.entries.entries()]; }
  import(data: unknown): void {
    if (!Array.isArray(data)) return;
    this.entries.clear();
    for (const entry of data.slice(0, 4000)) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !/^\d+:\d+:\d+:(LEFT|RIGHT)$/.test(entry[0])) continue;
      const v = entry[1];
      if (!v || !Number.isFinite(v.value) || !Number.isFinite(v.count) || v.count < 1) continue;
      this.entries.set(entry[0], { value: Math.max(-5, Math.min(5, v.value)), count: Math.min(1000, Math.floor(v.count)) });
    }
  }
}
