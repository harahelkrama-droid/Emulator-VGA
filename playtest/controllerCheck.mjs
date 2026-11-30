// Teste comportamental do botão "IA Jogar" (src/lib/aiController.ts) sem
// depender do boot do EmulatorJS: stub de canvas/DOM e framebuffer sintético
// (título, gameplay com barra verde, HP baixo, banner de item, travamento).
// Execução: npm run check:controller (empacota o TS com esbuild antes).
import assert from "node:assert/strict";

let mode = "title";

function makeData(w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  const px = (i, r, g, b) => {
    d[i * 4] = r;
    d[i * 4 + 1] = g;
    d[i * 4 + 2] = b;
    d[i * 4 + 3] = 255;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mode === "gameplay" && y < 12) px(i, 20, 150, 30); // barra de energia verde
      else if (mode === "lowhp" && y < 3) px(i, 20, 120, 30); // pouca energia
      else if (mode === "damage") px(i, 150, 20, 20);
      else if (mode === "banner" && y < 8) px(i, 220, 220, 220); // banner claro
      else px(i, 12, 14, 26);
    }
  }
  return d;
}

function makeCanvas(width, height) {
  return {
    width,
    height,
    getContext() {
      return {
        drawImage() {},
        getImageData: (x, y, w, h) => ({ data: makeData(w, h) }),
      };
    },
  };
}
const mainCanvas = makeCanvas(256, 224);
const offCanvas = makeCanvas(12, 10);

globalThis.window = { setInterval: () => 0, clearInterval: () => {}, EJS_emulator: undefined };
globalThis.document = {
  querySelector: () => mainCanvas,
  querySelectorAll: () => [mainCanvas],
  createElement: () => offCanvas,
  dispatchEvent: () => {},
};
globalThis.KeyboardEvent = class {};

const { AiController, loadAiQTable, saveAiQTable } = await import("./.tmp/ai-controller.mjs");

function makeController() {
  let snap = null;
  const controller = new AiController((s) => {
    snap = s;
  });
  return { controller, snap: () => snap };
}

// A) Boot/menu: aperta START e A para confirmar como o humano faz no título
{
  const { controller, snap } = makeController();
  const names = [];
  for (let i = 0; i < 6; i++) {
    controller.decide();
    names.push(snap().lastAction);
  }
  assert.equal(snap().phase, "boot");
  assert.ok(names.includes("start"), "boot deve usar START");
  assert.ok(names.includes("a"), "boot deve usar A para confirmar/avançar");
  assert.ok(snap().menuAdvances >= 2, "deve registrar avanços de menu");
}

// B) Gameplay detectado pela barra verde: vira fase play e anda de verdade
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 5; i++) controller.decide();
  assert.equal(snap().phase, "play");
  assert.ok(snap().movementTicks >= 1, "em gameplay a IA deve segurar direção");
  assert.ok(snap().decisions >= 5);
}

// C) HP baixo entra no kite defensivo (pulo/tiro/recuo)
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 5; i++) controller.decide();
  controller.maxGreen = 4000; // força ratio baixo com a barra pequena
  mode = "lowhp";
  controller.decide();
  const defensive = ["b", "a", "back-fire", "run-jump"];
  assert.ok(defensive.includes(snap().lastAction), `ação defensiva, veio ${snap().lastAction}`);
  assert.ok(snap().lowHpTicks >= 1, "deve contar ticks de HP baixo");
}

// D) Travamento na mesma imagem → abre o mapa (START)
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 5; i++) controller.decide();
  controller.repeatGrid = 6;
  controller.decide();
  assert.ok(snap().mapOpens >= 1, "loop deve abrir o mapa");
}

// E) Morfosfera (DOWN+B) agendada
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 5; i++) controller.decide();
  controller.decisions = 38;
  controller.decide();
  assert.equal(snap().lastAction, "morph");
  assert.ok(snap().morphTicks >= 1);
  assert.ok(controller.currentKeys.includes("DOWN") && controller.currentKeys.includes("B"));
}

// F) SELECT troca de slot agendado
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 5; i++) controller.decide();
  controller.decisions = 44;
  controller.decide();
  assert.equal(snap().lastAction, "select");
  assert.ok(snap().selectTicks >= 1);
}

// G) Banner claro conta item coletado e segue explorando
{
  const { controller, snap } = makeController();
  controller.prevHud = { green: 10, red: 0, brightTop: 30, greenRatio: 0.1 };
  mode = "banner";
  controller.decide();
  assert.ok(snap().pickups >= 1, "banner de item deve ser contado como coleta");
}

// H) Tecla de movimento é mantida (hold) entre decisões, não tocada a cada 300ms
{
  const { controller, snap } = makeController();
  mode = "gameplay";
  for (let i = 0; i < 8; i++) controller.decide();
  assert.ok(snap().movementTicks >= 1, "deve haver decisões com direção segurada");
  assert.ok(controller.currentKeys.length > 0, "deve manter pelo menos uma entrada segurada em gameplay");
}

// I) Persistência da tabela Q: sem IndexedDB (Node dos testes) degrada sem
//    quebrar; stop() não falha e a gravação periódica é fire-and-forget.
{
  const loaded = await loadAiQTable(16);
  assert.ok(Array.isArray(loaded) && loaded.length === 0, "sem IndexedDB a carga deve vir vazia");
  const saved = await saveAiQTable([["estado-teste", new Float32Array(16)]]);
  assert.equal(saved, false, "sem IndexedDB a gravação deve resolver false");
  const { controller } = makeController();
  controller.start(); // stub de setInterval no Node; não deve lançar
  controller.decide();
  controller.stop(); // persiste no melhor esforço e solta teclas; sem erro
  assert.ok(controller.currentKeys.length === 0, "stop() deve soltar todas as teclas");
}

console.log("aiController: todos os testes comportamentais passaram ✅");
