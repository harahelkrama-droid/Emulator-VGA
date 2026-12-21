import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { BUTTONS, KEY_FOR_BUTTON } from '../src/keys.mjs';
import {
  parseModelReply,
  RunBudget,
  retryDelayMs,
  isRetryableStatus,
  MAX_HOLD_MS,
  MIN_HOLD_MS,
} from '../src/policy.mjs';
import { askModel, ModelError } from '../src/modelClient.mjs';
import { readConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('parseModelReply aceita JSON puro e cerca ```json', () => {
  const plain = parseModelReply('{"reason":"ok","actions":[{"button":"RIGHT","hold_ms":300}]}', 3);
  assert.deepEqual(plain.actions, [{ button: 'RIGHT', holdMs: 300 }]);
  const fenced = parseModelReply('```json\n{"actions":[{"button":"a","hold_ms":200}]}\n```', 3);
  assert.deepEqual(fenced.actions, [{ button: 'A', holdMs: 200 }]);
});

test('parseModelReply descarta botões fora da lista e registra o que caiu', () => {
  const r = parseModelReply('{"actions":[{"button":"TURBO"},{"button":"B","hold_ms":100}]}', 3);
  assert.deepEqual(r.actions, [{ button: 'B', holdMs: 100 }]);
  assert.deepEqual(r.dropped, ['TURBO']);
});

test('parseModelReply limita duração e número de ações', () => {
  const r = parseModelReply(
    '{"actions":[{"button":"A","hold_ms":99999},{"button":"B","hold_ms":1},{"button":"X"},{"button":"Y"}]}',
    3,
  );
  assert.equal(r.actions.length, 3);
  assert.equal(r.actions[0].holdMs, MAX_HOLD_MS);
  assert.equal(r.actions[1].holdMs, MIN_HOLD_MS);
  assert.equal(r.actions[2].holdMs, 250); // padrão quando hold_ms falta
});

test('parseModelReply rejeita resposta vazia, não-JSON e sem "actions"', () => {
  assert.throws(() => parseModelReply('   ', 3), /vazia/);
  assert.throws(() => parseModelReply('claro, vou pular!', 3), /não é JSON/);
  assert.throws(() => parseModelReply('{"reason":"x"}', 3), /actions/);
});

test('actions vazia é válida (o agente espera)', () => {
  const r = parseModelReply('{"reason":"esperar","actions":[]}', 3);
  assert.deepEqual(r.actions, []);
});

test('RunBudget para no limite de leituras', () => {
  const b = new RunBudget({ maxSteps: 2, maxConsecutiveErrors: 3 });
  b.startStep(); b.recordSuccess();
  assert.equal(b.canContinue(), true);
  b.startStep(); b.recordSuccess();
  assert.equal(b.canContinue(), false);
  assert.match(b.stopReason(), /limite de 2/);
});

test('RunBudget para após erros seguidos e zera com sucesso', () => {
  const b = new RunBudget({ maxSteps: 100, maxConsecutiveErrors: 2 });
  b.startStep(); b.recordError();
  b.startStep(); b.recordSuccess();
  b.startStep(); b.recordError();
  assert.equal(b.canContinue(), true);
  b.startStep(); b.recordError();
  assert.equal(b.canContinue(), false);
  assert.match(b.stopReason(), /erros seguidos/);
});

test('retryDelayMs cresce e tem teto; 429 e 5xx são re-tentáveis', () => {
  assert.equal(retryDelayMs(0), 1000);
  assert.equal(retryDelayMs(2), 4000);
  assert.equal(retryDelayMs(30), 16000);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(400), false);
});

test('askModel monta a requisição com imagem e chave no cabeçalho', async () => {
  let captured;
  const fake = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"actions":[]}' } }] }), { status: 200 });
  };
  const out = await askModel({
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'sk-teste',
    model: 'modelo-x',
    imageBase64: 'AAAA',
    gameTitle: 'Super Metroid',
    fetchImpl: fake,
  });
  assert.equal(out, '{"actions":[]}');
  assert.equal(captured.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(captured.init.headers.Authorization, 'Bearer sk-teste');
  assert.equal(captured.body.model, 'modelo-x');
  const img = captured.body.messages[1].content.find((c) => c.type === 'image_url');
  assert.equal(img.image_url.url, 'data:image/png;base64,AAAA');
});

test('askModel sem chave (Ollama local) não envia Authorization', async () => {
  let headers;
  const fake = async (_u, init) => {
    headers = init.headers;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  await askModel({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'm', imageBase64: 'x', fetchImpl: fake });
  assert.equal(headers.Authorization, undefined);
});

test('askModel classifica erros HTTP e de rede', async () => {
  const status = (code) => async () => new Response('corpo que não deve vazar', { status: code });
  await assert.rejects(askModel({ baseUrl: 'https://a', apiKey: 'k', model: 'm', imageBase64: 'x', fetchImpl: status(429) }),
    (e) => e instanceof ModelError && e.retryable === true && e.status === 429 && !/corpo/.test(e.message));
  await assert.rejects(askModel({ baseUrl: 'https://a', apiKey: 'k', model: 'm', imageBase64: 'x', fetchImpl: status(401) }),
    (e) => e instanceof ModelError && e.retryable === false);
  await assert.rejects(askModel({ baseUrl: 'https://a', apiKey: 'k', model: 'm', imageBase64: 'x',
    fetchImpl: async () => { throw new TypeError('fetch failed'); } }),
    (e) => e instanceof ModelError && e.retryable === true);
});

test('readConfig exige chave para API na nuvem, mas não para Ollama local', () => {
  const base = { GAME_URL: 'http://localhost:3000', AI_MODEL: 'm' };
  assert.throws(() => readConfig({ ...base, AI_API_BASE_URL: 'https://api.openai.com/v1' }), /AI_API_KEY/);
  const local = readConfig({ ...base, AI_API_BASE_URL: 'http://127.0.0.1:11434/v1' });
  assert.equal(local.apiKey, '');
  assert.equal(local.maxSteps, 60);
  assert.equal(local.cooldownMs, 1200);
  assert.throws(() => readConfig({ ...base, AI_API_BASE_URL: 'http://127.0.0.1:11434/v1', MAX_STEPS: '0' }), /MAX_STEPS/);
});

test('tabela de teclas do agente bate com KEYBOARD_MAP em src/lib/emulatorBridge.ts', () => {
  const ts = readFileSync(resolve(here, '../../src/lib/emulatorBridge.ts'), 'utf8');
  const block = ts.slice(ts.indexOf('KEYBOARD_MAP'), ts.indexOf('};', ts.indexOf('KEYBOARD_MAP')));
  const fromApp = Object.fromEntries([...block.matchAll(/(\w+): \{ key: '([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(fromApp).sort(), [...BUTTONS].sort());
  for (const button of BUTTONS) {
    assert.equal(KEY_FOR_BUTTON[button], fromApp[button], `tecla de ${button} diverge do app`);
  }
});
