import type { SceneAnalysis } from './sceneAnalyzer';
import type { WramSnapshot } from './wramReader';
import type { WalkDirection } from './walkingPolicy';
import type { VisionData } from './visionSensor';
import { configuredJumpKey, ROUTE_ROOM } from './roomRoute';

/** Decodifica minutos/segundos do timer de Super Metroid, sem presumir o hack. */
function seconds(bcd: number): number | null {
  const byte = (value: number) => (value >> 4) <= 9 && (value & 15) <= 9 ? (value >> 4) * 10 + (value & 15) : null;
  const min = byte((bcd >> 8) & 255), sec = byte(bcd & 255);
  return min === null || sec === null || sec >= 60 ? null : min * 60 + sec;
}

/** Salto experimental para obstáculos baixos durante fuga temporizada comprovada. */
export class EscapeJump {
  private previous: number | null = null;
  private confirmedAt = -Infinity;
  private previousY: number | null = null;
  private groundedTicks = 0;
  private room = 0;
  private activeUntil = -Infinity;
  private direction: WalkDirection | null = null;
  private nextAttemptAt = -Infinity;
  private region = '';
  private attempts = 0;

  reset(): void {
    this.previous = null; this.confirmedAt = -Infinity; this.previousY = null; this.groundedTicks = 0;
    this.room = 0; this.activeUntil = -Infinity; this.direction = null; this.nextAttemptAt = -Infinity;
    this.region = ''; this.attempts = 0;
  }

  decide(snap: WramSnapshot, scene: SceneAnalysis, vision: VisionData | null,
    desired: WalkDirection | null, avoided: readonly WalkDirection[], now: number): { direction: WalkDirection; jump: boolean } | null {
    const status = snap.timerStatus & 0xff;
    const time = seconds(snap.timerBcd);
    if (snap.gameState !== 8 || snap.roomId === ROUTE_ROOM || !snap.roomId || status < 4 || status > 6 ||
        time === null || time <= 0 || !vision || vision.isBlackScreen || !vision.playerPositionReliable) {
      this.reset(); return null;
    }
    if (this.room !== snap.roomId) { this.reset(); this.room = snap.roomId; }
    if (this.previous !== null && time < this.previous && this.previous - time <= 5) this.confirmedAt = now;
    if (this.previous !== null && time > this.previous) this.confirmedAt = -Infinity;
    this.previous = time;
    if (now - this.confirmedAt > 3000 || !configuredJumpKey(snap)) {
      this.activeUntil = -Infinity; this.direction = null; return null;
    }
    const radar = scene.radarCells;
    if (scene.roomWidth < 12 || scene.roomHeight < 8 || radar.length !== 165 || !desired) {
      this.activeUntil = -Infinity; this.direction = null; return null;
    }
    const prohibited = (dir: WalkDirection) => avoided.includes(dir) ||
      (dir === 'LEFT' ? scene.grayDoorLeft : scene.grayDoorRight);
    if (this.direction && now < this.activeUntil && !prohibited(this.direction) && !scene.hazardAhead && !scene.ceilingBlocked)
      return { direction: this.direction, jump: true };
    this.direction = null;
    const stable = this.previousY !== null && Math.abs(snap.samusY - this.previousY) <= 1;
    this.previousY = snap.samusY;
    this.groundedTicks = stable ? this.groundedTicks + 1 : 0;
    const x = desired === 'LEFT' ? -1 : 1;
    const cell = (dx: number, dy: number) => radar[(5 + dy) * 15 + 7 + dx];
    const clear = (dx: number, dy: number) => ['.', 'o'].includes(cell(dx, dy));
    // Um bloco na altura da Samus, espaço de pelo menos dois tiles acima dele,
    // teto livre e chão próximo. Nunca tenta pular porta, perigo ou parede alta.
    const shortLedge = cell(x, 0) === '#' && clear(0, -1) && clear(0, -2) && clear(x, -1) && clear(x, -2);
    const grounded = cell(0, 1) === '#' || cell(0, 2) === '#';
    if (prohibited(desired) || !shortLedge || !grounded || scene.ceilingBlocked || scene.hazardAhead) return null;
    const region = `${snap.roomId}:${Math.floor(snap.samusX / 32)}:${Math.floor(snap.samusY / 32)}:${desired}`;
    if (region !== this.region) { this.region = region; this.attempts = 0; }
    if (this.attempts >= 3) return null;
    // Mantém a direção enquanto confirma estabilidade e durante o intervalo entre pulsos.
    if (this.groundedTicks < 2 || now < this.nextAttemptAt) return { direction: desired, jump: false };
    this.attempts++;
    this.direction = desired;
    this.activeUntil = now + 250;
    this.nextAttemptAt = now + 900;
    return { direction: desired, jump: true };
  }
}
