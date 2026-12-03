/** Extrai posições aproximadas da imagem; não reconhece semanticamente objetos. */
import type { VisionData } from './visionSensor';
import type { WalkDirection } from './walkingPolicy';

export interface SpatialObservation {
  player: { x: number; y: number; reliable: boolean; source: 'memory' | 'motion' | 'center' };
  leftObstacle: { x: number; y: number } | null;
  rightObstacle: { x: number; y: number } | null;
  preferredDirection: WalkDirection | null;
}

/** Usa o mapa bruto de sólidos, não as cores do preview de diagnóstico. */
export function analyzeImagePositions(vision: VisionData | null): SpatialObservation | null {
  if (!vision || vision.isBlackScreen || !vision.solidPixels ||
      !Number.isFinite(vision.playerX) || !Number.isFinite(vision.playerY) ||
      !vision.width || !vision.height || vision.solidPixels.length !== vision.width * vision.height) return null;
  const x = Math.max(0, Math.min(vision.width - 1, Math.round(vision.playerX)));
  const y = Math.max(0, Math.min(vision.height - 1, Math.round(vision.playerY)));
  const find = (dx: -1 | 1): { x: number; y: number } | null => {
    // Ignora os pixels do próprio personagem; busca obstáculos na faixa do corpo.
    for (let col = x + dx * 4; col >= 0 && col < vision.width; col += dx) {
      let hits = 0;
      for (let row = Math.max(8, y - 3); row <= Math.min(vision.height - 1, y + 1); row++) {
        if (vision.solidPixels[row * vision.width + col]) hits++;
      }
      if (hits >= 3) return { x: col, y };
    }
    return null;
  };
  const leftObstacle = find(-1), rightObstacle = find(1);
  const leftSpace = leftObstacle ? x - leftObstacle.x : x;
  const rightSpace = rightObstacle ? rightObstacle.x - x : vision.width - 1 - x;
  // A posição pelo movimento é apenas uma estimativa. Exige uma diferença
  // maior entre os lados; a posição central sem evidência não orienta a IA.
  const source = vision.playerPositionSource ?? (vision.playerPositionReliable ? 'memory' : 'center');
  const difference = Math.abs(leftSpace - rightSpace);
  const usable = source === 'memory' ? difference >= 5 : source === 'motion' && difference >= 12;
  const preferredDirection = usable ? leftSpace > rightSpace ? 'LEFT' : 'RIGHT' : null;
  return { player: { x, y, reliable: Boolean(vision.playerPositionReliable), source }, leftObstacle, rightObstacle, preferredDirection };
}
