import type { SceneAnalysis } from './sceneAnalyzer';
import type { VisionData } from './visionSensor';
import type { WramSnapshot } from './wramReader';
import type { GameKey } from '../types/emulator';

export type WalkDirection = 'LEFT' | 'RIGHT';

/** Escolhe uma direção livre; uma porta cinza só bloqueia seu próprio lado. */
export function chooseWalkDirection(
  scene: SceneAnalysis | null,
  vision: VisionData | null,
  fallback: WalkDirection,
  learned: WalkDirection | null = null,
  visual: WalkDirection | null = null,
  avoided: readonly WalkDirection[] = [],
): WalkDirection | null {
  if (vision?.isBlackScreen) return null;
  const available = (direction: WalkDirection): boolean => !avoided.includes(direction) &&
    !(direction === 'LEFT' ? scene?.walkLeftBlocked : scene?.walkRightBlocked);
  const path = scene?.hasPath && scene.pathDirX !== 0 ? (scene.pathDirX > 0 ? 'RIGHT' : 'LEFT') : null;
  const visualFallback = vision && vision.openRight > vision.openLeft + 0.02 ? 'RIGHT'
    : vision && vision.openLeft > vision.openRight + 0.02 ? 'LEFT' : null;
  // Sem objetivo alcançável, uma abertura inferior é uma opção de exploração.
  const drop = scene && (!scene.hasPath || scene.pathDirY > 0) ? scene.dropDirection : null;
  const openDoorPath = scene?.nearestDoor?.state === 'open' ? path : null;
  const candidates: Array<WalkDirection | null> = [drop, openDoorPath, learned, path, visual, visualFallback, fallback,
    fallback === 'LEFT' ? 'RIGHT' : 'LEFT'];
  return candidates.find((direction): direction is WalkDirection => direction !== null && available(direction)) ?? null;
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
