import type { SceneAnalysis } from './sceneAnalyzer';
import type { WalkDirection } from './walkingPolicy';
import type { WramSnapshot } from './wramReader';

/** Mantém a direção e interrompe ciclos curtos de ida e volta. */
export class WalkIntent {
  private room: number | null = null;
  private direction: WalkDirection | null = null;
  private lastDirected: WalkDirection | null = null;
  private originY: number | null = null;
  private reversals: Array<{ x: number; y: number; direction: WalkDirection }> = [];
  private cycle: { x: number; y: number; signature: string } | null = null;
  private changedSignature = '';
  private changedTicks = 0;
  private dropping = false;
  private lastY: number | null = null;
  private fallingQuiet = 0;

  reset(): void {
    this.room = null;
    this.direction = null;
    this.lastDirected = null;
    this.originY = null;
    this.reversals = [];
    this.cycle = null;
    this.changedSignature = '';
    this.changedTicks = 0;
    this.dropping = false;
    this.lastY = null;
    this.fallingQuiet = 0;
  }

  get cycling(): boolean { return this.cycle !== null; }

  private signature(scene: SceneAnalysis): string {
    const door = scene.nearestDoor;
    return [scene.walkLeftBlocked, scene.walkRightBlocked, scene.grayDoorLeft, scene.grayDoorRight,
      scene.dropDirection, door?.state, door?.tx, door?.ty].join(':');
  }

  choose(snap: WramSnapshot, scene: SceneAnalysis, desired: WalkDirection | null,
    avoided: readonly WalkDirection[], isBlack: boolean): WalkDirection | null {
    if (snap.roomId !== this.room) { this.reset(); this.room = snap.roomId; }
    if (isBlack) { this.direction = null; this.dropping = false; this.lastY = null; return null; }
    if (this.cycle) {
      const signature = this.signature(scene);
      if (signature !== this.cycle.signature) {
        if (signature === this.changedSignature) this.changedTicks++;
        else { this.changedSignature = signature; this.changedTicks = 1; }
      } else { this.changedSignature = ''; this.changedTicks = 0; }
      // Reinicia só quando a cena muda de forma consistente ou alguém desloca
      // a personagem; o simples vencimento de um temporizador não recomeça o ciclo.
      if (Math.abs(snap.samusX - this.cycle.x) >= 32 || Math.abs(snap.samusY - this.cycle.y) >= 32 || this.changedTicks >= 3) {
        this.reset(); this.room = snap.roomId;
      } else return null;
    }
    if (this.originY === null) this.originY = snap.samusY;
    if (Math.abs(snap.samusY - this.originY) >= 48) {
      this.originY = snap.samusY;
      this.reversals = [];
      this.lastDirected = null;
    }

    // Ao começar a cair na abertura, solta a direção para não atravessar o poço.
    if (this.dropping && this.lastY !== null && snap.samusY > this.lastY) {
      this.direction = null;
      this.fallingQuiet = 0;
    } else if (this.dropping && this.direction === null) {
      this.fallingQuiet++;
      if (this.fallingQuiet >= 3) this.dropping = false;
    }
    this.lastY = snap.samusY;
    if (this.dropping && this.direction === null) return null;

    const available = (d: WalkDirection): boolean => !avoided.includes(d) &&
      !(d === 'LEFT' ? scene.walkLeftBlocked : scene.walkRightBlocked);
    if (this.direction && !available(this.direction)) { this.direction = null; this.dropping = false; }
    const drop = (!scene.hasPath || scene.pathDirY > 0) && scene.dropDirection === desired && desired !== null;
    // Uma abertura já escolhida não é abandonada só porque a estimativa mudou.
    if (drop && desired && available(desired) && (!this.dropping || !this.direction)) {
      this.direction = desired;
      this.dropping = true;
    } else if (!this.direction) {
      this.direction = desired && available(desired) ? desired : null;
      this.dropping = false;
    }

    if (this.direction && this.lastDirected && this.direction !== this.lastDirected) {
      const repeated = this.reversals.filter((turn) => turn.direction === this.direction &&
        Math.abs(turn.x - snap.samusX) <= 16 && Math.abs(turn.y - snap.samusY) <= 16).length;
      this.reversals.push({ x: snap.samusX, y: snap.samusY, direction: this.direction });
      if (this.reversals.length > 12) this.reversals.shift();
      if (repeated >= 2) {
        this.cycle = { x: snap.samusX, y: snap.samusY, signature: this.signature(scene) };
        this.direction = null;
        this.dropping = false;
        return null;
      }
    }
    if (this.direction) this.lastDirected = this.direction;
    return this.direction;
  }
}
