/**
 * Lê e valida a configuração do agente a partir de variáveis de ambiente (.env).
 */
export function readConfig(env = process.env) {
  const required = (name) => {
    const value = (env[name] ?? '').trim();
    if (!value) throw new Error(`variável ${name} não definida (veja ai-agent/.env.example)`);
    return value;
  };
  const int = (name, fallback, min, max) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new Error(`${name} deve ser um inteiro entre ${min} e ${max}`);
    }
    return n;
  };

  const baseUrl = required('AI_API_BASE_URL');
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(baseUrl);
  const apiKey = (env.AI_API_KEY ?? '').trim();
  if (!apiKey && !local) {
    throw new Error('AI_API_KEY é obrigatória para APIs na nuvem (vazia só vale para Ollama local)');
  }

  const gameUrl = required('GAME_URL');
  if (!/^https?:\/\//.test(gameUrl)) throw new Error('GAME_URL precisa começar com http:// ou https://');

  return {
    gameUrl,
    gameSelector: (env.GAME_SELECTOR ?? '').trim() || '#emulator-mount canvas',
    gameTitle: (env.GAME_TITLE ?? '').trim(),
    baseUrl,
    apiKey,
    model: required('AI_MODEL'),
    headless: (env.HEADLESS ?? 'false').toLowerCase() === 'true',
    maxSteps: int('MAX_STEPS', 60, 1, 1000),
    maxActionsPerStep: int('MAX_ACTIONS_PER_STEP', 3, 1, 6),
    cooldownMs: int('ACTION_COOLDOWN_MS', 1200, 200, 60_000),
    maxConsecutiveErrors: int('MAX_CONSECUTIVE_ERRORS', 3, 1, 20),
  };
}
