/**
 * Cliente mínimo para uma API de chat com imagem compatível com OpenAI
 * (`POST {base}/chat/completions`). Não fixa provedor: vale para OpenAI, Gemini
 * (endpoint OpenAI-compatível) ou Ollama local, conforme AI_API_BASE_URL.
 */

export class ModelError extends Error {
  constructor(message, { status = null, retryable = false } = {}) {
    super(message);
    this.name = 'ModelError';
    this.status = status;
    this.retryable = retryable;
  }
}

export const SYSTEM_PROMPT = [
  'Você está jogando um jogo de Super Nintendo ou Game Boy Advance vendo a imagem da tela.',
  'Responda APENAS com JSON, sem texto fora dele, neste formato:',
  '{"reason": "frase curta do que você vê e vai fazer", "actions": [{"button": "RIGHT", "hold_ms": 300}]}',
  'Botões válidos: UP, DOWN, LEFT, RIGHT, A, B, X, Y, L, R, START, SELECT.',
  'hold_ms entre 50 e 1000. Use no máximo 3 ações por resposta.',
  'Se não der para decidir com segurança, responda {"reason": "...", "actions": []} e espere.',
  'Não invente botões fora da lista.',
].join('\n');

/**
 * @param {object} opts
 * @param {string} opts.baseUrl  ex.: https://api.openai.com/v1
 * @param {string} opts.apiKey   pode ser vazio para Ollama local
 * @param {string} opts.model
 * @param {string} opts.imageBase64  PNG em base64 (sem prefixo data:)
 * @param {string} [opts.gameTitle]
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {Promise<string>} texto da resposta
 */
export async function askModel({ baseUrl, apiKey, model, imageBase64, gameTitle = '', fetchImpl = fetch }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const userText = gameTitle
    ? `Jogo: ${gameTitle}. Qual é o próximo passo? Responda só com o JSON.`
    : 'Qual é o próximo passo? Responda só com o JSON.';

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 300,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: userText },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (err) {
    // Falha de rede ou timeout: vale nova tentativa.
    throw new ModelError(`falha de rede ao chamar a API (${err?.name ?? 'erro'})`, { retryable: true });
  }

  if (!response.ok) {
    // Não inclui o corpo da resposta: pode ecoar parte da requisição.
    throw new ModelError(`API respondeu HTTP ${response.status}`, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }

  const data = await response.json().catch(() => null);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new ModelError('resposta da API sem texto', { retryable: false });
  }
  return content;
}
