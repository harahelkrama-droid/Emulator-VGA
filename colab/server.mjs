import { GameEnv, loadPolicySafe, configureMenu, ACTIONS, chooseTacticalAction } from './ai.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
// Tunings de treino/emulação (preservados): SKIP=15, TICK_MS=33,
// FRAMES_PER_TICK=2 → núcleo rodando a ~60 FPS.
const SKIP = Number(process.env.SKIP || 15);
const TICK_MS = Number(process.env.TICK_MS || 33);
const FRAMES_PER_TICK = Number(process.env.FRAMES_PER_TICK || 2);
// Conta um screenshot a cada N frames do núcleo. 2 → stream a 30 FPS (suave,
// leve em CPU/banda); 1 → stream a 60 FPS (mais custoso).
const STREAM_INTERVAL_FRAMES = Number(process.env.STREAM_INTERVAL_FRAMES || 2);
const BOUNDARY = 'retroplayframe';

const env = new GameEnv();
await env.boot();

const agent = loadPolicySafe(path.join(__dirname, 'policy.json'));

// O servidor é criado e começa a ouvir IMEDIATAMENTE (antes do configureMenu),
// para que /health e /state respondam logo. O loop da IA só inicia depois do menu.

let running = false;
let actionIdx = 3; // right
let prevPos = null;
let lastMovedPos = null;
let stuckTicks = 0;
let frameCount = 0;
let fps = 0;
let fpsWindowFrames = 0;
let fpsWindowStart = Date.now();
let lastShot = null;
let lastShotTs = 0;
let lastFrameHttpAccess = 0;
let menuWaitTicks = 0;
const startedAt = Date.now();
let prevCpu = process.cpuUsage();
let prevCpuTs = Date.now();
let cpuPct = 0;

// Assinantes ativos do /stream.png com controle de backpressure.
const streamClients = new Set();

// CRITICAL FIX: env.screenshot() returns { width, height, pngBase64 } (base64
// STRING). Decode para Buffer PNG antes de enviar.
function pngBuf(shot) {
  if (!shot || typeof shot !== 'object') return null;
  const b64 = shot.pngBase64 || shot.png || shot.base64 || shot.data;
  if (typeof b64 !== 'string' || !b64) return null;
  return Buffer.from(b64, 'base64');
}

// Envia o frame para todos os clientes conectados, com backpressure: se o
// socket ainda não drenou o frame anterior, PULA este frame em vez de empilhar
// atraso e estourar a memória (acaba com os travamentos de 2s e as rajadas).
function broadcastFrame(buf) {
  if (!buf || streamClients.size === 0) return;
  const header = Buffer.from(
    `--${BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: ${buf.length}\r\n\r\n`,
  );
  const footer = Buffer.from('\r\n');
  const packet = Buffer.concat([header, buf, footer]);

  for (const client of streamClients) {
    if (client.res.writableEnded || client.res.destroyed) {
      streamClients.delete(client);
      continue;
    }
    if (client.waitingDrain) continue; // não empilhar atraso
    const ok = client.res.write(packet);
    if (!ok) {
      client.waitingDrain = true;
      client.res.once('drain', () => {
        client.waitingDrain = false;
      });
    }
  }
}

// Gera screenshot SOMENTE se há cliente no stream ou uma requisição recente
// em /frame — evita codificar 60 PNG/s com ninguém assistindo (reduzindo
// drasticamente CPU/RAM/GC).
function shouldCaptureScreenshot() {
  return streamClients.size > 0 || Date.now() - lastFrameHttpAccess < 3000;
}

async function runLoop() {
  let nextTick = Date.now();
  while (running) {
    const t0 = Date.now();
    for (let i = 0; i < FRAMES_PER_TICK; i++) {
      if (frameCount % SKIP === 0) {
        const res = env.readResources();
        // Watchdog: se ainda estiver na tela de título/menu/cutscene/pause
        // (roomId === 0 ou gameState fora do estado de jogo), tenta sair.
        if (res.roomId === 0 || res.gameState < 0x08 || res.gameState === 0x0f) {
          menuWaitTicks++;
          // Alterna Start / A / idle / B para sair do título, selecionar slot
          // e pular intro/cutscene.
          const phase = menuWaitTicks % 4;
          const menuAct =
            phase === 0 ? { start: true } : phase === 1 ? { a: true } : phase === 2 ? {} : { b: true };
          env.host.setInput({ ports: [menuAct] });
          prevPos = null;
          stuckTicks = 0;
        } else {
          const pos = env.readPlayer();
          if (lastMovedPos && Math.abs(pos.x - lastMovedPos.x) + Math.abs(pos.y - lastMovedPos.y) >= 4) {
            lastMovedPos = pos;
            stuckTicks = 0;
          } else {
            if (!lastMovedPos) lastMovedPos = pos;
            stuckTicks++;
          }
          const enemy = env.nearestEnemy(pos.x, pos.y);
          actionIdx = chooseTacticalAction({ agent, pos, prevPos, res, enemy, stuckTicks });
          prevPos = pos;
          env.host.setInput({ ports: [ACTIONS[actionIdx]] });
        }
      }

      env.stepFrames(1);
      frameCount++;
      fpsWindowFrames++;

      if (frameCount % STREAM_INTERVAL_FRAMES === 0 && shouldCaptureScreenshot()) {
        const shot = pngBuf(env.screenshot());
        if (shot) {
          lastShot = shot;
          lastShotTs = Date.now();
          broadcastFrame(shot);
        }
      }
    }

    // FPS real em janela de 1s (não a média desde o boot).
    const now = Date.now();
    if (now - fpsWindowStart >= 1000) {
      fps = (fpsWindowFrames * 1000) / (now - fpsWindowStart);
      fpsWindowFrames = 0;
      fpsWindowStart = now;

      const curCpu = process.cpuUsage(prevCpu);
      const dtMs = Math.max(1, now - prevCpuTs);
      cpuPct = Math.min(100, (((curCpu.user + curCpu.system) / 1000) / dtMs) * 100);
      prevCpu = process.cpuUsage();
      prevCpuTs = now;
    }

    nextTick += TICK_MS;
    const delay = nextTick - Date.now();
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    } else if (delay < -TICK_MS * 3) {
      // Evita "espiral da morte" se um tick atrasar muito.
      nextTick = Date.now();
    }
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
    clients: streamClients.size,
    shotBytes: lastShot ? lastShot.length : 0,
    health: res.health,
    maxHealth: res.maxHealth,
    missiles: res.missiles,
    itemsMask: res.itemsMask,
    roomId: res.roomId,
    gameState: res.gameState,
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
    return sendJSON(res, {
      ok: true,
      fps: Math.round(fps),
      running,
      uptime: Math.round((Date.now() - startedAt) / 1000),
      cpu: Math.round(cpuPct),
      rss: process.memoryUsage().rss,
      heap: process.memoryUsage().heapUsed,
    });
  }

  if (p === '/state') return sendJSON(res, state());

  if (p === '/frame') {
    lastFrameHttpAccess = Date.now();
    // Usa o último frame recente; senão captura sob demanda.
    const shot = Date.now() - lastShotTs < 200 && lastShot ? lastShot : pngBuf(env.screenshot());
    if (!shot) {
      res.writeHead(503);
      res.end('no frame');
      return;
    }
    lastShot = shot;
    lastShotTs = Date.now();
    return sendJSON(res, { frame: shot.toString('base64'), ts: lastShotTs, bytes: shot.length });
  }

  if (p === '/stream.png') {
    req.socket?.setNoDelay?.(true);
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-store, no-cache',
      'X-Accel-Buffering': 'no',
    });
    const client = { res, waitingDrain: false };
    streamClients.add(client);

    const cleanup = () => streamClients.delete(client);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    // Frame inicial imediato (útil durante menu/pausa).
    const initial = lastShot || pngBuf(env.screenshot());
    if (initial) {
      const hdr = Buffer.from(
        `--${BOUNDARY}\r\nContent-Type: image/png\r\nContent-Length: ${initial.length}\r\n\r\n`,
      );
      res.write(Buffer.concat([hdr, initial, Buffer.from('\r\n')]));
    }
    return;
  }

  if (p === '/control' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { action } = JSON.parse(body || '{}');
        if (action === 'start') {
          if (!running) {
            running = true;
            runLoop().catch((e) => console.error('loop error', e));
          }
        } else if (action === 'stop') {
          running = false;
        } else if (action === 'reset') {
          await env.resetEpisode();
          await configureMenu(env);
          prevPos = null;
          lastMovedPos = null;
          stuckTicks = 0;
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
// configureMenu, para que /health e /state respondam logo.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor em http://0.0.0.0:${PORT}; skip=${SKIP}; aguardando menu...`);
});

// Menu automático: tenta configurar PT-BR + Super. Se falhar, o Menu Watchdog
// no runLoop garante que o jogo saia da tela de título/cutscene/pause.
const menuResult = await configureMenu(env);
console.log(
  `Menu: ${menuResult.started ? 'jogo iniciado' : 'watchdog ativo em runtime'} (ok=${menuResult.ok})`,
);
running = true;
runLoop().catch((e) => console.error('loop error', e));
