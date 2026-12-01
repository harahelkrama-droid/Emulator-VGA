import { GameEnv, QLearningAgent, loadPolicy, configureMenu, ACTIONS } from './ai.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
const SKIP = Number(process.env.SKIP || 15);
const TICK_MS = Number(process.env.TICK_MS || 33);
const FRAMES_PER_TICK = Number(process.env.FRAMES_PER_TICK || 2);
// Taxa de envio do stream para o cliente (60 fps). O loop interno já rodaa
// 60 fps (2 frames por tick de 33ms); enviamos um screenshot por frame para
// o cliente mostrar 60 fps. STREAM_MS ajusta a frequência de envio.
const STREAM_MS = Number(process.env.STREAM_MS || Math.round(1000 / 60));
const BOUNDARY = 'retroplayframe';

const env = new GameEnv();
await env.boot();

const agent = loadPolicy(path.join(__dirname, 'policy.json'));

// O servidor é criado e começa a ouvir IMEDIATAMENTE (antes do configureMenu),
// para que /health e /state respondam logo. O loop da IA só inicia depois do menu.
// NB: o listen MUST acontecer AFTER `const server = http.createServer(...)`.

let running = false;
let actionIdx = 13;
let prevPos = null;
let frameCount = 0;
let fps = 0;
let lastShot = null;
let lastShotTs = 0;
const startedAt = Date.now();
const startCpu = process.cpuUsage(); // para calcular % de CPU do processo

// CRITICAL FIX: env.screenshot() returns { width, height, pngBase64 } (a base64
// STRING), NOT raw bytes. Decode it to a PNG Buffer before sending.
function pngBuf(shot) {
  if (!shot || typeof shot !== 'object') return null;
  const b64 = shot.pngBase64 || shot.png || shot.base64 || shot.data;
  if (typeof b64 !== 'string' || !b64) return null;
  return Buffer.from(b64, 'base64');
}

async function runLoop() {
  while (running) {
    const t0 = Date.now();
    for (let i = 0; i < FRAMES_PER_TICK; i++) {
      if (frameCount % SKIP === 0) {
        const pos = env.readPlayer();
        actionIdx = agent.act(agent.discretize(pos, prevPos), false);
        prevPos = pos;
      }
      env.host.setInput({ ports: [ACTIONS[actionIdx]] });
      env.stepFrames(1);
      frameCount++;
      // Captura screenshot por frame (2 por tick) → o stream vai a 60 fps.
      lastShot = pngBuf(env.screenshot());
      lastShotTs = Date.now();
    }
    fps = frameCount / Math.max(0.001, (Date.now() - startedAt) / 1000);
    const elapsed = Date.now() - t0;
    if (elapsed < TICK_MS) await new Promise((r) => setTimeout(r, TICK_MS - elapsed));
  }
}

const state = () => {
  const res = env.readResources();
  return {
    ok: true,
    fps: Math.round(fps),
    frameCount,
    running,
    skip: SKIP,
    shotBytes: lastShot ? lastShot.length : 0,
    health: res.health,
    maxHealth: res.maxHealth,
    missiles: res.missiles,
    itemsMask: res.itemsMask,
    roomId: res.roomId,
  };
};

const cors = (res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
};

const sendJSON = (res, obj, code = 200) => {
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const server = http.createServer((req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const p = new URL(req.url, `http://localhost:${PORT}`).pathname;

  if (p === '/health') {
    // % de CPU do processo (usa a amostra inicial; exibida no painel do site).
    const cpuUs = process.cpuUsage(startCpu);
    const cpuMs = (cpuUs.user + cpuUs.system) / 1000;
    const uptimeMs = Date.now() - startedAt;
    const cpu = uptimeMs > 0 ? Math.min(100, (cpuMs / uptimeMs) * 100) : 0;
    return sendJSON(res, {
      ok: true,
      fps: Math.round(fps),
      running,
      uptime: Math.round(uptimeMs / 1000),
      cpu: Math.round(cpu),
      rss: process.memoryUsage().rss,
      heap: process.memoryUsage().heapUsed,
    });
  }
  if (p === '/state') return sendJSON(res, state());

  if (p === '/frame') {
    // Envia o último frame; se o loop da IA ainda não rodou (menu configurando),
    // captura um frame sob demanda para o cliente nunca ficar sem imagem.
    const shot = lastShot || pngBuf(env.screenshot());
    if (!shot) {
      res.writeHead(503);
      res.end('no frame');
      return;
    }
    return sendJSON(res, { frame: shot.toString('base64'), ts: Date.now(), bytes: shot.length });
  }

  if (p === '/stream.png') {
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-store',
    });
    const send = () => {
      if (res.writableEnded) return;
      // Envia frames mesmo durante a configuração do menu (loop ainda não rodou),
      // capturando sob demanda quando não há último frame disponível.
      const shot = lastShot || pngBuf(env.screenshot());
      if (shot) {
        res.write(Buffer.from(`--${BOUNDARY}\r\nContent-Type: image/png\r\n\r\n`));
        res.write(shot);
        res.write(Buffer.from('\r\n'));
      }
      setTimeout(send, STREAM_MS);
    };
    send();
    return;
  }

  if (p === '/control' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { action } = JSON.parse(body || '{}');
        if (action === 'start') running = true;
        else if (action === 'stop') running = false;
        else if (action === 'reset') {
          await env.resetEpisode();
          prevPos = null;
          frameCount = 0;
        }
        sendJSON(res, { ok: true, running });
      } catch (e) {
        sendJSON(res, { ok: false, error: String(e) }, 400);
      }
    });
    return;
  }

  sendJSON(res, { ok: false, error: 'not found' }, 404);
});

// O servidor começa a ouvir IMEDIATAMENTE (após ser criado), antes do
// configureMenu, para que /health e /state respondam logo. O loop da IA
// só inicia depois do menu.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor em http://0.0.0.0:${PORT}; skip=${SKIP}; aguardando configuração do menu...`);
});

// Menu automático: define Language=PT-BR e Mode=Super (NG+) no menu do jogo
// antes de começar a jogar. Verifica via WRAM e faz retry com candidatos.
// Assíncrono: yield o loop de eventos, para o servidor continuar atendendo
// /health, /frame, /control e /stream.png durante a configuração do menu.
const menuResult = await configureMenu(env);
if (!menuResult.ok) {
  console.warn('Aviso: configuração do menu não confirmou Super — a IA seguirá, mas verifique o menu.');
}

// Após o menu estar configurado, inicia o loop da IA.
running = true;
console.log(`Menu: ${menuResult.ok ? 'configurado (PT-BR + Super)' : 'não confirmado'}. Iniciando loop da IA.`);
runLoop().catch((e) => console.error('loop error', e));
