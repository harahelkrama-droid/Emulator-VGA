import type { SceneAnalysis } from './sceneAnalyzer';
import type { WramSnapshot } from './wramReader';
import type { WalkDirection } from './walkingPolicy';
import type { GameKey } from '../types/emulator';

export const ROUTE_ROOM = 36019;

/** Só usa uma tecla de salto se a configuração na WRAM for inequívoca e diferente do tiro. */
export function configuredJumpKey(snap: WramSnapshot): GameKey | null {
  if (snap.ram.length <= 0x09b5) return null;
  const word = (offset: number) => snap.ram[offset] | (snap.ram[offset + 1] << 8);
  const shot = word(0x09b2), jump = word(0x09b4);
  const keys: Record<number, GameKey> = { 0x8000: 'B', 0x4000: 'Y', 0x0080: 'A', 0x0040: 'X' };
  return keys[jump] && keys[shot] && jump !== shot ? keys[jump] : null;
}

function timerSeconds(snap: WramSnapshot): number | null {
  const decode = (value: number): number | null => {
    const hi = value >>> 4, lo = value & 15;
    return hi <= 9 && lo <= 9 ? hi * 10 + lo : null;
  };
  const seconds = decode(snap.timerBcd & 255), minutes = decode(snap.timerBcd >>> 8);
  return seconds === null || minutes === null || seconds >= 60 ? null : minutes * 60 + seconds;
}

type RouteDecision = {
  phase: 'blue' | 'verify' | 'escape';
  direction: WalkDirection | null;
  jump: boolean;
};

/** Ações aproximadas da sala indicada pelo usuário, com prova de contagem regressiva. */
export class RoomRoute {
  private previousTime: number | null = null;
  private previousStatus = 0;
  private confirmedAt = -Infinity;
  private phase: 'seek' | 'climb' = 'seek';
  private launchY: number | null = null;
  private jumpTick = 0;
  private wasInRoom = false;
  private lastY: number | null = null;
  private falling = false;
  private quietTicks = 0;

  reset(): void {
    this.previousTime = null; this.previousStatus = 0; this.confirmedAt = -Infinity;
    this.phase = 'seek'; this.launchY = null; this.jumpTick = 0; this.wasInRoom = false;
    this.lastY = null; this.falling = false; this.quietTicks = 0;
  }

  decide(snap: WramSnapshot, scene: SceneAnalysis, now: number, black: boolean): RouteDecision | null {
    if (black || snap.gameState !== 8 || snap.roomId !== ROUTE_ROOM) { this.reset(); return null; }
    const status = snap.timerStatus & 0xff;
    const seconds = timerSeconds(snap);
    const active = status >= 4 && status <= 6;
    if (active && this.previousStatus >= 4 && this.previousStatus <= 6 && seconds !== null && this.previousTime !== null &&
        seconds < this.previousTime && this.previousTime - seconds <= 5) this.confirmedAt = now;
    if (!active || seconds === null || (this.previousTime !== null && seconds > this.previousTime)) this.confirmedAt = -Infinity;
    this.previousStatus = status;
    this.previousTime = seconds;
    if (!this.wasInRoom) { this.phase = 'seek'; this.wasInRoom = true; }

    // Não supõe uma rota em leituras corrompidas ou sem dimensões plausíveis.
    if (scene.roomWidth < 12 || scene.roomWidth > 64 || scene.roomHeight < 8) return { phase: 'verify', direction: null, jump: false };
    if (status !== 0) {
      if (!active || seconds === null || seconds <= 0 || now - this.confirmedAt > 3000)
        return { phase: 'verify', direction: null, jump: false };
      const launchX = Math.round(scene.roomWidth * 16 * 0.36);
      if (this.phase === 'seek' && snap.samusX <= launchX) {
        this.phase = 'climb'; this.launchY = snap.samusY; this.jumpTick = 0;
      }
      if (this.phase === 'seek') return { phase: 'escape', direction: 'LEFT', jump: false };
      // Pulsos intercalados: deixam o salto ser novamente acionado ao pousar.
      const jump = this.launchY !== null && snap.samusY > this.launchY - 48 && this.jumpTick++ % 6 < 2;
      return { phase: 'escape', direction: 'RIGHT', jump };
    }

    // Primeira visita: anda à direita e solta a direção durante a queda.
    if (this.lastY !== null && snap.samusY > this.lastY + 1) { this.falling = true; this.quietTicks = 0; }
    else if (this.falling && ++this.quietTicks >= 3) this.falling = false;
    this.lastY = snap.samusY;
    return { phase: 'blue', direction: this.falling ? null : 'RIGHT', jump: false };
  }
}
