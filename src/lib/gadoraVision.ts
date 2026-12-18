import type { DoorInfo, EnemyInfo } from './snesWram';

export const GADORA_EYE_OPEN_GOLD_MIN = 0.07;

export type GadoraEyeState = 'OPEN' | 'CLOSED' | 'UNKNOWN';

export function classifyGadoraEye(goldRatio: number | null): GadoraEyeState {
  if (goldRatio === null || !Number.isFinite(goldRatio)) return 'UNKNOWN';
  return goldRatio >= GADORA_EYE_OPEN_GOLD_MIN ? 'OPEN' : 'CLOSED';
}

export function findDoorMountedGadora(
  enemy: Pick<EnemyInfo, 'x' | 'y' | 'xRadius' | 'yRadius'>,
  doors: DoorInfo[],
): DoorInfo | null {
  if (enemy.xRadius < 14 || enemy.yRadius < 14) return null;

  let closest: DoorInfo | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const door of doors) {
    const dx = Math.abs(enemy.x - door.x);
    const dy = Math.abs(enemy.y - door.y);
    const verticalDoor = door.side === 'LEFT' || door.side === 'RIGHT';
    const alongDoor = verticalDoor ? dx : dy;
    const acrossDoor = verticalDoor ? dy : dx;
    const alongLimit = Math.max(72, (verticalDoor ? enemy.xRadius : enemy.yRadius) + 32);
    const acrossLimit = Math.max(48, (verticalDoor ? enemy.yRadius : enemy.xRadius) + 20);
    if (alongDoor > alongLimit || acrossDoor > acrossLimit) continue;

    const distance = alongDoor / alongLimit + acrossDoor / acrossLimit;
    if (distance < closestDistance) {
      closest = door;
      closestDistance = distance;
    }
  }
  return closest;
}
