import type { DoorInfo, EnemyInfo } from '../snesWram';

/**
 * Táticas de combate puras (sem estado do agente), para teste direto.
 *
 * Evidência do playtest de 20 min (playtest/out-20min):
 * - 2.708 ticks mirando o Ridley do prólogo parado na mesma célula (x≈1557),
 *   27 eventos de dano e 8 mortes; o plano `doNotKill` só dizia "atirar
 *   desviando" mas não implementava esquiva nem dano leve com feixe.
 * - Drones/ameaças aéreos acima da Samus fora de 136 px eram descartados pelo
 *   filtro de alvo, mesmo quando animados e vivos.
 */

export interface BossDodgeInput {
  doNotKill: boolean;
  role: string;
  movement: string;
  rangeState: string;
  /** HP do CHEFE em 0..1 (mantido para compatibilidade do plano) */
  hpPct: number;
  /** HP da Samus em 0..1; 0 = sem dado */
  samusHpPct: number;
  damagedThisTick: boolean;
  stepIndex: number;
  targetX: number;
  targetY: number;
  samusX: number;
  samusY: number;
  roomWidthPx: number;
  doors: DoorInfo[];
}

export interface BossDodgePlan {
  active: boolean;
  step: 'LEFT' | 'RIGHT' | null;
  dash: boolean;
  jump: boolean;
  reason: string;
}

const NO_DODGE: BossDodgePlan = { active: false, step: null, dash: false, jump: false, reason: '' };

/**
 * Esquiva durante luta de chefe.
 *
 * - Chefe não-fatal (Ridley do prólogo): o objetivo é SOBREVIVER até ele
 *   retirar — dano leve de feixe é permitido fora deste módulo; aqui a Samus
 *   evita a linha de projéteis e, quando possível, caminha para a porta aberta.
 * - Chefe fatal: só um hop curto de esquiva sob dano / HP crítico, sem fugir da mira.
 */
export function planBossDodge(i: BossDodgeInput): BossDodgePlan {
  if (i.role === 'FINISHER') return NO_DODGE;

  const samusCritical = i.samusHpPct > 0 && i.samusHpPct <= 0.3;
  const retiring = i.doNotKill || i.movement === 'DO_NOT_CHASE';

  if (retiring) {
    const evade = i.doNotKill
      ? i.damagedThisTick || (i.samusHpPct > 0 && i.samusHpPct <= 0.55)
      : i.damagedThisTick || samusCritical;
    if (!evade) return NO_DODGE;

    const open = i.doors
      .filter((d) => !d.blockedByWall)
      .sort((a, b) => Math.abs(a.x - i.samusX) - Math.abs(b.x - i.samusX));
    let step: 'LEFT' | 'RIGHT' | null = null;
    if (open.length > 0) {
      step = open[0].x >= i.samusX ? 'RIGHT' : 'LEFT';
    } else {
      // Sem porta aberta na sala: shuffle para longe do corpo do chefe, fora da
      // linha direta da bola de fogo.
      step = i.targetX >= i.samusX ? 'LEFT' : 'RIGHT';
    }
    const jump = hop(i.stepIndex, 4) && i.targetY < i.samusY - 10;
    return {
      active: true,
      step,
      dash: true,
      jump,
      reason: i.doNotKill
        ? i.damagedThisTick
          ? 'Chefe não fatal: esquivando projéteis e mantendo o feixe no ponto fraco'
          : 'Chefe não fatal: mantendo distância segura até a retirada do chefe'
        : 'Retirada do chefe: correndo para a porta aberta',
    };
  }

  const threatened = i.damagedThisTick || samusCritical;
  if (!threatened) return NO_DODGE;

  // Chefe fatal ameaçando: hop curto para sair da linha do projétil sem largar a mira.
  return {
    active: true,
    step: null,
    dash: false,
    jump: hop(i.stepIndex, 3),
    reason: 'Esquiva sob dano · salto curto mantendo a mira',
  };
}

function hop(stepIndex: number, every: number): boolean {
  return stepIndex % every === 0;
}

/**
 * Ameaça aérea comum: entidade animada (aiHandler ≠ 0), viva, acima da Samus e
 * ainda dentro de 220 px. Usa o mesmo critério do gate de fuga (countdownAirThreat)
 * mas fora do contador, para o varrido aéreo não virar alvo ignorado na sala normal.
 */
export function isAirborneThreat(
  e: Pick<EnemyInfo, 'hp' | 'aiHandler' | 'y'>,
  samusY: number,
  dist: number,
): boolean {
  return e.hp > 0 && e.aiHandler !== 0 && dist <= 220 && e.y < samusY - 14;
}
