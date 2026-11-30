/**
 * Integração com uma IA de visão externa (compatível com a API de chat
 * completions da OpenAI). A IA recebe um print do jogo e responde com a
 * ação que deve ser executada.
 *
 * O provedor é configurado no app (endpoint, chave, modelo) e armazenado em
 * localStorage — nunca em git/chat. Funciona com OpenAI, Groq, OpenRouter,
 * Together, LM Studio local e o endpoint compatível do Gemini.
 */

export interface VisionAiConfig {
  endpoint: string;
  apiKey: string;
  model: string;
}

export const DEFAULT_VISION_CONFIG: VisionAiConfig = {
  endpoint: 'https://api.openai.com/v1/chat/completions',
  apiKey: '',
  model: 'gpt-4o-mini',
};

const STORAGE_KEY = 'retroplay.visionAi.config';

export function loadVisionConfig(): VisionAiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<VisionAiConfig>;
      return { ...DEFAULT_VISION_CONFIG, ...parsed };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_VISION_CONFIG };
}

export function saveVisionConfig(cfg: VisionAiConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

/** Ações que a IA de visão pode retornar (tokens curtos e robustos). */
export type VisionActionToken =
  | 'LEFT'
  | 'RIGHT'
  | 'UP'
  | 'DOWN'
  | 'JUMP'
  | 'SHOOT'
  | 'LEFT_SHOOT'
  | 'RIGHT_SHOOT'
  | 'RUN_LEFT'
  | 'RUN_RIGHT'
  | 'AIM_UP_SHOOT'
  | 'MORPH'
  | 'STOP';

/** Mapeamento token → nome de ação do controlador (`ACTIONS`). */
const TOKEN_TO_ACTION: Record<VisionActionToken, string> = {
  LEFT: 'mover-esquerda',
  RIGHT: 'mover-direita',
  UP: 'mover-cima',
  DOWN: 'mover-baixo',
  JUMP: 'pular',
  SHOOT: 'atirar',
  LEFT_SHOOT: 'mover-esquerda-atirar',
  RIGHT_SHOOT: 'mover-direita-atirar',
  RUN_LEFT: 'correr-esquerda',
  RUN_RIGHT: 'correr-direita',
  AIM_UP_SHOOT: 'mira-cima-atirar',
  MORPH: 'morpho',
  STOP: 'pausa',
};

// Tokens compostos primeiro, para que "LEFT SHOOT" não seja capturado como
// "LEFT" sozinho antes de chegar em "LEFT_SHOOT".
const ALL_TOKENS: VisionActionToken[] = [
  'LEFT_SHOOT',
  'RIGHT_SHOOT',
  'RUN_LEFT',
  'RUN_RIGHT',
  'AIM_UP_SHOOT',
  'LEFT',
  'RIGHT',
  'UP',
  'DOWN',
  'JUMP',
  'SHOOT',
  'MORPH',
  'STOP',
];

/**
 * Converte o texto de resposta da IA em um token de ação. Robustez: compara
 * por keywords (cobre "LEFT", "left", "move left", "LEFT_SHOOT", etc.). Os
 * tokens compostos são verificados antes dos simples.
 */
export function parseVisionAction(text: string): string | null {
  const norm = text.toUpperCase().replace(/[^A-Z0-9_ ]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const token of ALL_TOKENS) {
    // token composto contém "_"; busca por todos os seus segmentos.
    const parts = token.split('_');
    if (parts.every((p) => norm.includes(p))) {
      return TOKEN_TO_ACTION[token];
    }
  }
  return null;
}

const SYSTEM_PROMPT =
  'You control a 16-bit action game (Metroid-like, SNES). You are shown a game screen. ' +
  'Decide the single best next action to survive and progress. ' +
  'Respond with ONLY one token from this list, nothing else: ' +
  'LEFT, RIGHT, UP, DOWN, JUMP, SHOOT, LEFT_SHOOT, RIGHT_SHOOT, RUN_LEFT, RUN_RIGHT, AIM_UP_SHOOT, MORPH, STOP.';

/**
 * Envia o print (data URL JPEG) para a IA de visão e retorna o nome da ação
 * mapeada (string) ou null se a resposta não for válida/falhar.
 */
export async function callVisionAi(
  imageDataUrl: string,
  cfg: VisionAiConfig,
  signal?: AbortSignal,
): Promise<string | null> {
  const body = {
    model: cfg.model,
    temperature: 0,
    max_tokens: 8,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Screen:' },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
  };

  const res = await fetch(cfg.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${detail.slice(0, 120)}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data?.choices?.[0]?.message?.content ?? '';
  return parseVisionAction(content);
}
