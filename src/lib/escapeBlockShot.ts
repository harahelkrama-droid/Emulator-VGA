import type { WramSnapshot } from './wramReader';
import type { SceneAnalysis } from './sceneAnalyzer';
import type { VisionData } from './visionSensor';
import type { WalkDirection } from './walkingPolicy';
import { configuredJumpKey, ROUTE_ROOM } from './roomRoute';

function decodeTimer(bcd: number): number | null {
  const decode = (v: number) => (v >> 4) < 10 && (v & 15) < 10 ? (v >> 4) * 10 + (v & 15) : null;
  const min = decode((bcd >> 8) & 255), sec = decode(bcd & 255);
  return min === null || sec === null || sec >= 60 ? null : min * 60 + sec;
}

/** Tiro comum restrito a bloco de tiro alinhado e sem inimigos na linha. */
export class EscapeBlockShot {
  private room = 0;
  private previous: number | null = null;
  private confirmedAt = -Infinity;
  private candidate = '';
  private hits = 0;
  private pulseUntil = -Infinity;
  private nextAt = -Infinity;
  private attempts = 0;

  reset(): void {
    this.room = 0; this.previous = null; this.confirmedAt = -Infinity; this.candidate = ''; this.hits = 0;
    this.pulseUntil = -Infinity; this.nextAt = -Infinity; this.attempts = 0;
  }

  decide(snap: WramSnapshot, scene: SceneAnalysis, vision: VisionData | null, now: number): { shoot: boolean; direction: WalkDirection } | null {
    const timer = decodeTimer(snap.timerBcd), status = snap.timerStatus & 255;
    if (snap.gameState !== 8 || !snap.roomId || snap.roomId === ROUTE_ROOM || status < 4 || status > 6 ||
        timer === null || timer <= 0 || !vision || vision.isBlackScreen || !vision.playerPositionReliable) {
      this.reset(); return null;
    }
    if (snap.roomId !== this.room) { this.reset(); this.room = snap.roomId; }
    if (this.previous !== null && timer < this.previous && this.previous - timer <= 5) this.confirmedAt = now;
    if (this.previous !== null && timer > this.previous) this.confirmedAt = -Infinity;
    this.previous = timer;
    // GBA configurado pelo usuário: A é tiro. Sem prova da arma comum ou do
    // mapeamento, não seleciona míssil e não dispara.
    const shot = snap.ram.length > 0x09b3 ? snap.ram[0x09b2] | (snap.ram[0x09b3] << 8) : 0;
    if (now - this.confirmedAt > 3000 || shot !== 0x0080 || !configuredJumpKey(snap) ||
        snap.selectedHudItem !== 0 || scene.radarCells.length !== 165 || ![4, 8].includes(snap.facing)) {
      this.candidate = ''; this.hits = 0; this.pulseUntil = -Infinity; return null;
    }
    const direction: WalkDirection = snap.facing === 8 ? 'RIGHT' : 'LEFT';
    const delta = direction === 'RIGHT' ? 1 : -1;
    let distance = 0;
    for (let d = 1; d <= 3; d++) {
      const cell = scene.radarCells[5 * 15 + 7 + d * delta];
      if (cell === 's') { distance = d; break; }
      if (cell !== '.' && cell !== 'o') break;
    }
    // Não dispara se qualquer inimigo estiver próximo à linha do tiro: em
    // particular não arrisca tratar o olho como bloco.
    const occupied = snap.enemies.some((enemy) => {
      const dx = (enemy.x - snap.samusX) * delta;
      return dx >= -16 && dx <= (distance + 2) * 16 && Math.abs(enemy.y - snap.samusY) <= 32 + enemy.yRadius;
    });
    if (!distance || occupied) { this.candidate = ''; this.hits = 0; this.pulseUntil = -Infinity; return null; }
    const target = `${snap.roomId}:${scene.samusTx + distance * delta}:${scene.samusTy}:${direction}`;
    if (target !== this.candidate) {
      this.candidate = target; this.hits = 1; this.pulseUntil = -Infinity; this.nextAt = -Infinity; this.attempts = 0;
      return { shoot: false, direction };
    }
    this.hits++;
    if (now < this.pulseUntil) return { shoot: true, direction };
    if (this.attempts >= 3) return null;
    if (this.hits < 2 || now < this.nextAt) return { shoot: false, direction };
    this.attempts++;
    this.pulseUntil = now + 80;
    this.nextAt = now + 500;
    return { shoot: true, direction };
  }
}
