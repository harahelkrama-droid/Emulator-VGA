/**
 * Modo SKYDIVE — lógica pura (sem DOM), usada pela tela `SkydiveMode` e pelos testes.
 *
 * Regras (espelhadas em memoria-do-projeto.json → regras_do_skydive):
 * - Começa em queda livre a 2500 m, parado no eixo horizontal.
 * - Em queda livre o personagem acelera até a velocidade terminal (~55 m/s ≈ 198 km/h).
 * - Pode mover para esquerda/direita durante a queda (mais rápido que sob o paraquedas).
 * - O paraquedas abre automaticamente abaixo de 400 m; entre 1200 m e 400 m pode ser aberto
 *   manualmente. Sob o paraquedas a descida desacelera para ~8 m/s (mais rápido que um paraquedas
 *   real, para o trecho final não ficar arrastado).
 * - Ao chegar a 0 m o personagem pousa e o jogo sorteado começa.
 */

export const SKYDIVE_START_ALTITUDE_M = 2500;
export const SKYDIVE_TERMINAL_SPEED_MS = 55;
export const SKYDIVE_CANOPY_SPEED_MS = 8;
export const SKYDIVE_AUTO_OPEN_M = 400;
export const SKYDIVE_MANUAL_OPEN_M = 1200;
export const SKYDIVE_FREEFALL_DRIFT_MS = 35;
export const SKYDIVE_CANOPY_DRIFT_MS = 8;
export const SKYDIVE_WORLD_LIMIT_M = 1500;
const GRAVITY_MS2 = 9.81;

export type SkydivePhase = 'freefall' | 'canopy' | 'landed';

export interface SkydiveState {
  phase: SkydivePhase;
  /** altitude em metros acima do chão */
  altitude: number;
  /** velocidade vertical em m/s (positiva = descendo) */
  verticalSpeed: number;
  /** velocidade horizontal em m/s (positiva = direita) */
  horizontalSpeed: number;
  /** posição horizontal em metros em relação ao centro da zona de pouso */
  x: number;
  /** tempo decorrido em segundos */
  elapsed: number;
}

export interface SkydiveInput {
  left: boolean;
  right: boolean;
  /** pedido manual para abrir o paraquedas (só vale entre 1200 m e 400 m) */
  openCanopy: boolean;
}

export const NO_SKYDIVE_INPUT: SkydiveInput = { left: false, right: false, openCanopy: false };

export function createSkydiveState(): SkydiveState {
  return {
    phase: 'freefall',
    altitude: SKYDIVE_START_ALTITUDE_M,
    verticalSpeed: 0,
    horizontalSpeed: 0,
    x: 0,
    elapsed: 0,
  };
}

export function speedKmh(speedMs: number): number {
  return Math.round(Math.abs(speedMs) * 3.6);
}

/**
 * Avança a simulação em `dt` segundos. Função pura: devolve um novo estado.
 * `dt` é limitado para que um frame longo (aba em segundo plano) não "teleporte" o personagem.
 */
export function stepSkydive(state: SkydiveState, input: SkydiveInput, dt: number): SkydiveState {
  if (state.phase === 'landed') return state;
  const step = Math.min(Math.max(dt, 0), 0.05);
  if (step === 0) return state;

  let { phase, verticalSpeed, horizontalSpeed } = state;
  const direction = (input.right ? 1 : 0) - (input.left ? 1 : 0);

  if (phase === 'freefall' && input.openCanopy && state.altitude <= SKYDIVE_MANUAL_OPEN_M && state.altitude > SKYDIVE_AUTO_OPEN_M) {
    phase = 'canopy';
  }

  // vertical: arrasto quadrático converge para a velocidade terminal; paraquedas desacelera para ~5 m/s
  if (phase === 'freefall') {
    const ratio = verticalSpeed / SKYDIVE_TERMINAL_SPEED_MS;
    verticalSpeed += GRAVITY_MS2 * (1 - ratio * ratio) * step;
    verticalSpeed = Math.min(verticalSpeed, SKYDIVE_TERMINAL_SPEED_MS);
  } else {
    verticalSpeed += (SKYDIVE_CANOPY_SPEED_MS - verticalSpeed) * 1.5 * step;
  }

  // horizontal: a velocidade alvo depende do estágio (queda livre é mais "controlável" em deriva)
  const driftTarget = direction * (phase === 'freefall' ? SKYDIVE_FREEFALL_DRIFT_MS : SKYDIVE_CANOPY_DRIFT_MS);
  const responsiveness = phase === 'freefall' ? 3 : 2;
  horizontalSpeed += (driftTarget - horizontalSpeed) * Math.min(responsiveness * step, 1);

  const x = clamp(state.x + horizontalSpeed * step, -SKYDIVE_WORLD_LIMIT_M, SKYDIVE_WORLD_LIMIT_M);
  let altitude = state.altitude - verticalSpeed * step;

  // abertura automática perto do chão
  if (phase === 'freefall' && altitude <= SKYDIVE_AUTO_OPEN_M) {
    phase = 'canopy';
  }

  if (altitude <= 0) {
    return {
      phase: 'landed',
      altitude: 0,
      verticalSpeed,
      horizontalSpeed,
      x,
      elapsed: state.elapsed + step,
    };
  }

  return {
    phase,
    altitude,
    verticalSpeed,
    horizontalSpeed,
    x,
    elapsed: state.elapsed + step,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Sorteia 1 jogo da lista. Nunca repete `ultimoJogo` quando há outra opção.
 * `rng` é injetável para tornar o sorteio testável.
 */
export function escolher_jogo_aleatorio(
  jogos: readonly string[],
  ultimoJogo?: string | null,
  rng: () => number = Math.random,
): string {
  const disponiveis = jogos.filter((jogo) => typeof jogo === 'string' && jogo.trim() !== '');
  if (disponiveis.length === 0) {
    throw new Error('Nenhum jogo disponível para sortear.');
  }
  const candidatos =
    ultimoJogo && disponiveis.length > 1 ? disponiveis.filter((jogo) => jogo !== ultimoJogo) : disponiveis;
  const indice = Math.min(candidatos.length - 1, Math.floor(rng() * candidatos.length));
  return candidatos[indice];
}
