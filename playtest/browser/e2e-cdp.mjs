// E2E real do botão "IA Jogar" no navegador (Chromium via CDP).
// Liga o núcleo snes9x vendorizado localmente, clica no botão, amostra o
// framebuffer real do canvas (pixels não-pretos + hash) e a linha de stats
// da IA a cada 5s, e guarda evidência em playtest/browser/.
//
// Execução: node playtest/browser/e2e-cdp.mjs
// Requer: dev server em http://localhost:3000 (npm run dev) e chromium no PATH.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = HERE;
const BASE = process.env.E2E_BASE || 'http://localhost:3000/#active-player';
const PORT = 9222;
const SAMPLE_MS = 5000;
const TOTAL_MS = 65000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

const chrome = spawn('chromium', [
  '--headless=new',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--enable-webgl',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

process.on('exit', () => chrome.kill('SIGKILL'));

// Aguarda o CDP responder
let targets = null;
for (let i = 0; i < 40; i++) {
  try {
    targets = await getJson(`http://127.0.0.1:${PORT}/json/list`);
    break;
  } catch {
    await sleep(500);
  }
}
if (!targets) throw new Error('CDP do Chromium não subiu');

// Cria aba em branco e navega explicitamente via CDP (mais confiável que
// /json/new?url no headless=new)
let tab = null;
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
  tab = await r.json();
} catch {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`);
  tab = await r.json();
}

const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
const consoleErrors = [];
const netFailures = [];
const netResponses = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    consoleErrors.push(`[${msg.params.type}] ` + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const ex = msg.params.exceptionDetails;
    consoleErrors.push(`[exception] ` + (ex.exception?.description || ex.text || ''));
  } else if (msg.method === 'Log.entryAdded') {
    consoleErrors.push(`[log:${msg.params.entry.level}] ` + msg.params.entry.text);
  } else if (msg.method === 'Network.responseReceived') {
    const u = msg.params.response.url;
    if (u.includes('/data/') || u.includes('.sfc') || u.includes('games.json')) {
      netResponses.push({ url: u.replace('http://localhost:3000', ''), status: msg.params.response.status });
    }
  } else if (msg.method === 'Network.loadingFailed') {
    netFailures.push({ url: msg.params.requestId, error: msg.params.errorText, type: msg.params.type });
  }
};

function send(method, params = {}) {
  return new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Page.navigate', { url: BASE });
await sleep(6000);

const JS_SAMPLE = `(() => {
  const canvases = [];
  document.querySelectorAll('#emulator canvas').forEach((c, i) => {
    const off = document.createElement('canvas');
    off.width = Math.max(1, c.width); off.height = Math.max(1, c.height);
    const ctx = off.getContext('2d');
    let nonblack = 0, hash = 0;
    try {
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, off.width, off.height).data;
      for (let k = 0; k < d.length; k += 4) {
        const v = d[k] + d[k + 1] + d[k + 2];
        if (v > 24) nonblack++;
        hash = (hash * 31 + v) | 0;
      }
    } catch (e) { canvases.push({ i, w: c.width, h: c.height, error: String(e) }); return; }
    canvases.push({ i, w: c.width, h: c.height, nonblack, hash });
  });
  const btn = [...document.querySelectorAll('button')].find(b => /IA Jogar|Parar IA/.test(b.textContent));
  const statsEl = [...document.querySelectorAll('span')].find(s => s.textContent.includes('IA ['));
  const bodyText = document.body.innerText;
  return {
    url: location.href,
    title: document.title,
    canvases,
    button: btn ? { text: btn.textContent.trim(), disabled: btn.disabled } : null,
    statsText: statsEl ? statsEl.textContent.trim() : null,
    coreActive: bodyText.includes('Núcleo ativo'),
    loadingCore: bodyText.includes('Carregando núcleo'),
    failureVisible: bodyText.includes('Falha'),
    emulatorText: document.querySelector('#emulator')?.innerText?.slice(0, 300) ?? null,
    bodySnippet: bodyText.slice(0, 900),
  };
})()`;

async function sample() {
  const r = await send('Runtime.evaluate', { expression: JS_SAMPLE, returnByValue: true });
  return r.result?.result?.value ?? null;
}

async function clickAiButton() {
  const r = await send('Runtime.evaluate', {
    expression: `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('IA Jogar'));
      if (!b) return { ok: false, reason: 'botão não encontrado' };
      if (b.disabled) return { ok: false, reason: 'desabilitado' };
      b.click();
      return { ok: true, text: b.textContent.trim() };
    })()`,
    returnByValue: true,
  });
  return r.result?.result?.value;
}

async function screenshot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) {
    writeFileSync(join(OUT_DIR, name), Buffer.from(r.result.data, 'base64'));
  }
}

// Fase 1: agarda o núcleo ficar pronto (botão habilitado)
const samples = [];
let bootReady = false;
let clickResult = null;
const bootDeadline = Date.now() + 45000;
while (Date.now() < bootDeadline) {
  const s = await sample();
  if (s) {
    s.t = 0;
    samples.push(s);
    if (s.button && !s.button.disabled) { bootReady = true; break; }
  }
  await sleep(2000);
}

await screenshot('e2e-boot.png');

// Fase 2: clica na IA e amostra framebuffer + stats
if (bootReady) {
  clickResult = await clickAiButton();
}
const start = Date.now();
let lastDecisions = 0;
const decisionsSeries = [];
while (Date.now() - start < TOTAL_MS) {
  await sleep(SAMPLE_MS);
  const s = await sample();
  if (!s) continue;
  s.t = Math.round((Date.now() - start) / 1000);
  const m = s.statsText && s.statsText.match(/decisões (\d+)/);
  s.decisions = m ? Number(m[1]) : null;
  if (s.decisions !== null) decisionsSeries.push(s.decisions);
  samples.push(s);
  if (s.t >= 28 && s.t < 32) await screenshot('e2e-mid.png');
}
await screenshot('e2e-end.png');

const nonblackMax = Math.max(0, ...samples.flatMap((s) => s.canvases.map((c) => c.nonblack ?? 0)));
const nonblackMin = Math.min(...samples.flatMap((s) => s.canvases.map((c) => c.nonblack ?? 0)).concat([0]));
const hashes = new Set(samples.flatMap((s) => s.canvases.map((c) => c.hash)));
const bestCanvas = samples.flatMap((s) => s.canvases).sort((a, b) => (b.w * b.h) - (a.w * a.h))[0] ?? {};

// Diagnóstico extra: bancos IndexedDB e globais do EJS
const diag = await send('Runtime.evaluate', {
  expression: `(async () => {
    const dbs = await indexedDB.databases();
    const c = document.createElement('canvas');
    const gl2 = c.getContext('webgl2');
    const gl1 = !gl2 ? c.getContext('webgl') : null;
    return {
      ejsRuntime: typeof window.EJS_Runtime,
      ejsEmulator: typeof window.EJS_emulator,
      dbNames: dbs.map((d) => d.name),
      canvasCount: document.querySelectorAll('#emulator canvas').length,
      webgl2: !!gl2,
      webgl1: !!gl1,
      glVendor: (gl2 || gl1)?.getParameter?.((gl2 || gl1).VENDOR) ?? null,
      glRenderer: (gl2 || gl1)?.getParameter?.((gl2 || gl1).RENDERER) ?? null,
    };
  })()`,
  awaitPromise: true,
  returnByValue: true,
});

const summary = {
  boot_ready: bootReady,
  button_clicked: clickResult,
  diagnostics: {
    url: samples[0]?.url ?? null,
    title: samples[0]?.title ?? null,
    firstBodySnippet: samples[0]?.bodySnippet ?? null,
    runtime: diag.result?.result?.value ?? null,
  },
  samples: samples.map((s) => ({
    t: s.t,
    stats: s.statsText,
    decisions: s.decisions,
    coreActive: s.coreActive,
    loadingCore: s.loadingCore,
    failureVisible: s.failureVisible,
    emulatorText: s.emulatorText,
    bodySnippet: s.bodySnippet,
    button: s.button,
    canvas: s.canvases.map((c) => ({ w: c.w, h: c.h, nonblack: c.nonblack ?? 0, hash: c.hash ?? 0, error: c.error ?? null })),
  })),
  decisions_series: decisionsSeries,
  distinct_canvas_hashes: hashes.size,
  nonblack_min: nonblackMin,
  nonblack_max: nonblackMax,
  best_canvas: { w: bestCanvas.w, h: bestCanvas.h },
  relevant_events: consoleErrors.slice(0, 10).map((text) => ({ kind: 'exception', text })),
  network_responses: netResponses,
  network_failures: netFailures.slice(0, 20),
};
writeFileSync(join(OUT_DIR, 'e2e-run.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  boot_ready: summary.boot_ready,
  button_clicked: clickResult,
  nonblack_max: summary.nonblack_max,
  distinct_hashes: summary.distinct_canvas_hashes,
  decisions_last: decisionsSeries.at(-1) ?? null,
  errors: consoleErrors.length,
}, null, 2));

chrome.kill('SIGKILL');
process.exit(0);
