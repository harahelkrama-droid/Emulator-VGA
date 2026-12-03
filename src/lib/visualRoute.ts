import references from '../data/visualRouteReferences.json';
import type { VisionData } from './visionSensor';
import type { WramSnapshot } from './wramReader';
import type { WalkDirection } from './walkingPolicy';

const WIDTH = 64, HEIGHT = 48;
const templates = references.map(({ step, pixels }) => {
  const binary = atob(pixels);
  return { step, pixels: Uint8Array.from(binary, (char) => char.charCodeAt(0)) };
});

/** Distância de cor ponderada; ignora HUD, anotações, personagem e avisos cobertos na referência. */
export function referenceDistance(frame: Uint8Array | Uint8ClampedArray, step: number,
  player: { x: number; y: number } | null = null): number {
  const ref = templates.find((item) => item.step === step)?.pixels;
  if (!ref || frame.length !== WIDTH * HEIGHT * 4) return Infinity;
  let total = 0, weight = 0, features = 0;
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const p = (y * WIDTH + x) * 4;
    if (!ref[p + 3] || (player && Math.abs(x - player.x) <= 4 && Math.abs(y - player.y) <= 5)) continue;
    const bright = (ref[p] + ref[p + 1] + ref[p + 2]) / 3 > 12;
    const w = bright ? 3 : 1;
    if (bright) features++;
    total += w * (Math.abs(ref[p] - frame[p]) + Math.abs(ref[p + 1] - frame[p + 1]) + Math.abs(ref[p + 2] - frame[p + 2])) / 3;
    weight += w;
  }
  return weight && features >= 150 ? total / weight : Infinity;
}

type Decision = { step: number; direction: WalkDirection | null; reason: string };

/**
 * Roteiro visual experimental, baseado nos passos 12–28. Sem sequência ou
 * confiança suficiente, não inventa posição nem usa pulo/tiro. As direções são
 * explícitas, não extraídas automaticamente da linha desenhada.
 */
export class VisualRoute {
  private step = 0;
  private candidate = 0;
  private hits = 0;
  private startX = 0;
  private startY = 0;
  private lastY: number | null = null;
  private falling = false;
  private quiet = 0;
  private lastMatch = -Infinity;

  reset(): void {
    this.step = 0; this.candidate = 0; this.hits = 0; this.startX = 0; this.startY = 0;
    this.lastY = null; this.falling = false; this.quiet = 0; this.lastMatch = -Infinity;
  }

  decide(snap: WramSnapshot, vision: VisionData | null, now: number): Decision | null {
    if (snap.gameState !== 8 || !vision || vision.isBlackScreen || !vision.framePixels || !vision.playerPositionReliable) {
      this.candidate = 0; this.hits = 0;
      if (this.step && now - this.lastMatch > 10000) this.reset();
      if (this.step) return { step: this.step, direction: null, reason: 'aguardando imagem e posição confiáveis' };
      return null;
    }
    const player = { x: vision.playerX, y: vision.playerY };
    // Só admite o início, ou a próxima imagem após progresso no estágio atual.
    let candidates: number[] = this.step === 0 ? [12, 19] : [this.step];
    if (this.step === 13) candidates = [12, 13, 14];
    else if (this.step >= 14 && this.step < 18 && snap.samusY >= this.startY + 32) candidates.push(this.step + 1);
    else if (this.step >= 18 && this.step < 28) candidates.push(this.step + 1);
    const scored = candidates.map((step) => ({ step, distance: referenceDistance(vision.framePixels!, step, player) }))
      .sort((a, b) => a.distance - b.distance);
    const best = scored[0];
    // As imagens 15 e 17 são semelhantes: nunca salta etapas nem decide apenas pela semelhança.
    const match = best && best.distance < 9.5 ? best.step : 0;
    if (match) {
      this.lastMatch = now;
      if (match === this.candidate) this.hits++; else { this.candidate = match; this.hits = 1; }
      if (this.hits >= 2 && (this.step === 0 || match > this.step)) {
        this.step = match; this.startX = snap.samusX; this.startY = snap.samusY;
        this.falling = false; this.quiet = 0; this.lastY = snap.samusY;
      }
    } else { this.candidate = 0; this.hits = 0; }
    if (!this.step) return null;
    if (now - this.lastMatch > 10000) { this.reset(); return null; }
    if (now - this.lastMatch > 1500) return { step: this.step, direction: null, reason: 'imagem diferente; aguardando reconhecimento' };

    // Passo 12: o usuário confirmou que começa para a esquerda. Depois,
    // passa ao retorno à direita mostrado na imagem seguinte.
    if (this.step === 12 && (snap.samusX <= this.startX - 64 || vision.playerX <= 7)) {
      this.step = 13; this.startX = snap.samusX; this.startY = snap.samusY;
      this.candidate = 0; this.hits = 0;
    }
    if (this.step >= 14 && this.step <= 17) {
      if (this.lastY !== null && snap.samusY > this.lastY + 1) { this.falling = true; this.quiet = 0; }
      else if (this.falling && ++this.quiet >= 3) this.falling = false;
      this.lastY = snap.samusY;
      if (this.falling) return { step: this.step, direction: null, reason: 'soltando direção durante a queda' };
    }
    const direction: WalkDirection = this.step === 12 || this.step === 14 || this.step === 16 || this.step === 22 ? 'LEFT' : 'RIGHT';
    return { step: this.step, direction, reason: 'seguindo referência visual' };
  }
}
