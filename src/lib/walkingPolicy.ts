import type { SceneAnalysis } from './sceneAnalyzer';
import type { VisionData } from './visionSensor';
import type { WramSnapshot } from './wramReader';
import type { GameKey } from '../types/emulator';

export type WalkDirection = 'LEFT' | 'RIGHT';

/** Caminhada horizontal apenas. Sem movimento se a rota exigir outro comando. */
export function chooseWalkDirection(
  scene: SceneAnalysis | null,
  vision: VisionData | null,
  fallback: WalkDirection,
  learned: WalkDirection | null = null,
  visual: WalkDirection | null = null,
): WalkDirection | null {
  if (vision?.isBlackScreen) return null;
  if (scene?.hasPath && scene.pathDirX === 0) return null;
  if (scene && !scene.hasPath && scene.blockedDoors > 0) return null;
  // Uma direção com retorno melhor pode substituir o palpite do caminho.
  if (learned) return learned;
  if (scene?.hasPath) {
    if (scene.pathDirX > 0) return 'RIGHT';
    if (scene.pathDirX < 0) return 'LEFT';
    return null;
  }
  if (visual) return visual;
  if (vision && vision.openRight > vision.openLeft + 0.02) return 'RIGHT';
  if (vision && vision.openLeft > vision.openRight + 0.02) return 'LEFT';
  return fallback;
}

/** Última barreira na jogatina: nunca envia pulo, tiro ou outro botão. */
export function walkingInputs(keys: readonly GameKey[]): WalkDirection[] {
  const left = keys.includes('LEFT');
  const right = keys.includes('RIGHT');
  return left === right ? [] : [left ? 'LEFT' : 'RIGHT'];
}

/** IDs históricos no modelo preservam compatibilidade com cérebros já salvos. */
export function walkingActionId(direction: WalkDirection): 4 | 5 {
  return direction === 'RIGHT' ? 4 : 5;
}

/** Na dúvida, nunca reativa botões de menu durante uma partida. */
export function shouldLockToWalking(snap: WramSnapshot | null, inMenuState: boolean): boolean {
  if (!snap || !inMenuState) return true;
  // Alguns hacks usam estados diferentes dos esperados. A presença simultânea
  // de sala e energia válida é evidência de partida, não de menu confiável.
  return snap.roomId !== 0 && snap.maxHealth > 0 && snap.health > 0 && snap.health <= snap.maxHealth;
}
