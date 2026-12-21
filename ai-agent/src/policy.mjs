/**
 * Regras de segurança do agente. Funções puras: não usam rede nem navegador.
 *
 * Tudo que vem do modelo é tratado como dado não confiável: só botões da lista
 * `BUTTONS` passam, a duração é limitada e o número de ações por leitura tem teto.
 */
import { BUTTONS } from './keys.mjs';

export const MIN_HOLD_MS = 50;
export const MAX_HOLD_MS = 1000;
export const DEFAULT_HOLD_MS = 250;

/**
 * Lê a resposta do modelo. Espera JSON no formato:
 *   {"reason": "...", "actions": [{"button": "RIGHT", "hold_ms": 300}]}
 * Aceita o JSON dentro de cerca ```json. Lança erro se não for JSON válido.
 *
 * @param {string} text
 * @param {number} maxActions
 * @returns {{ reason: string, actions: { button: string, holdMs: number }[], dropped: string[] }}
 */
export function parseModelReply(text, maxActions) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('resposta vazia do modelo');
  }
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

  let data;
  try {
    data = JSON.parse(cleaned);
  } catch {
    throw new Error('resposta do modelo não é JSON');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.actions)) {
    throw new Error('JSON sem a lista "actions"');
  }

  const actions = [];
  const dropped = [];
  for (const raw of data.actions) {
    if (actions.length >= maxActions) break;
    const button = typeof raw?.button === 'string' ? raw.button.toUpperCase() : '';
    if (!BUTTONS.includes(button)) {
      dropped.push(String(raw?.button ?? '?'));
      continue;
    }
    const requested = Number.isFinite(raw.hold_ms) ? raw.hold_ms : DEFAULT_HOLD_MS;
    actions.push({ button, holdMs: clamp(Math.round(requested), MIN_HOLD_MS, MAX_HOLD_MS) });
  }

  const reason = typeof data.reason === 'string' ? data.reason.slice(0, 200) : '';
  return { reason, actions, dropped };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Controle de orçamento: para depois de `maxSteps` leituras ou de `maxConsecutiveErrors`
 * erros seguidos da API. Um sucesso zera a contagem de erros.
 */
export class RunBudget {
  constructor({ maxSteps, maxConsecutiveErrors }) {
    if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('MAX_STEPS inválido');
    if (!Number.isInteger(maxConsecutiveErrors) || maxConsecutiveErrors < 1) {
      throw new Error('MAX_CONSECUTIVE_ERRORS inválido');
    }
    this.maxSteps = maxSteps;
    this.maxConsecutiveErrors = maxConsecutiveErrors;
    this.steps = 0;
    this.consecutiveErrors = 0;
  }

  canContinue() {
    return this.steps < this.maxSteps && this.consecutiveErrors < this.maxConsecutiveErrors;
  }

  /** Conta uma leitura de tela. */
  startStep() {
    this.steps += 1;
  }

  recordSuccess() {
    this.consecutiveErrors = 0;
  }

  recordError() {
    this.consecutiveErrors += 1;
  }

  stopReason() {
    if (this.steps >= this.maxSteps) return `limite de ${this.maxSteps} leituras atingido`;
    if (this.consecutiveErrors >= this.maxConsecutiveErrors) {
      return `${this.consecutiveErrors} erros seguidos da API`;
    }
    return null;
  }
}

/** Espera antes de tentar a API de novo: 1s, 2s, 4s… com teto de 16s. */
export function retryDelayMs(attempt) {
  return clamp(1000 * 2 ** Math.max(0, attempt), 1000, 16000);
}

/** Erros que valem nova tentativa: limite de taxa (429), servidor (5xx) e falha de rede. */
export function isRetryableStatus(status) {
  return status === 429 || (typeof status === 'number' && status >= 500);
}
