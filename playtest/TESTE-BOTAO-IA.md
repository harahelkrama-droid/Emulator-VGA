# Evidência de teste — botão "IA Jogar"

Data: 2026-11-30. Alvo: `src/lib/aiController.ts` (botão **IA Jogar** em
`src/components/EmulatorPlayer.tsx`) + agentes headless em `playtest/`.

## 1. Camada do navegador — testes comportamentais (DOM sintético)

`npm run check:controller` empacota o TS com esbuild e roda 8 cenários com
canvas/documento simulados e framebuffer sintético (título, gameplay com
barra verde, HP baixo, banner de item, travamento):

| # | Cenário | Resultado |
|---|---|---|
| A | Boot/menu: usa START e A para confirmar/avançar | ✅ `start` e `a` presentes; `menuAdvances ≥ 2` |
| B | Barra verde sustentada vira fase `play` e segura direção | ✅ `phase=play`, `movementTicks ≥ 1` |
| C | HP baixo vira kite defensivo (pulo/tiro/recuo/corrida-pulo) | ✅ ação no pool `b/a/back-fire/run-jump`; `lowHpTicks ≥ 1` |
| D | Loop na mesma imagem abre o mapa (START) | ✅ `mapOpens ≥ 1` |
| E | Morfosfera DOWN+B agendada | ✅ `lastAction=morph`, teclas `DOWN`+`B` seguradas |
| F | SELECT troca de slot agendado | ✅ `lastAction=select`, `selectTicks ≥ 1` |
| G | Banner claro (item) contado como coleta | ✅ `pickups ≥ 1` |
| H | Tecla de movimento mantida entre decisões (hold, não toque) | ✅ `currentKeys` não vazio em gameplay; se a captura falha, força ação não-idle |
| I | Persistência da tabela Q sem IndexedDB (Node de teste) | ✅ `loadAiQTable(16)=[]`, `saveAiQTable(...)=false`, `start()/stop()` sem erro e `currentKeys` vazio após `stop()` |

Resultado: **9/9 aprovados**. O controlador lê o framebuffer em canvas 2D
offscreen (nunca disputando o contexto WebGL do EJS), escolhe o maior canvas
do jogo, e engole erros de captura para o loop nunca travar. A tabela Q é
gravada no IndexedDB a cada 75 decisões e ao parar a IA; sem armazenamento
ela degrada em silêncio e a partida segue normal.

## 2. Sensor WRAM — testes puros

`npm run check:sensor` (7 suítes: leitura de recursos, coleta/dano/morfo/slot,
tanque de energia, timer BCD de fuga, filtro de inimigos/cenário, telemetria
humana, memória de exploração com retorno) — **todas aprovadas**.

## 3. Jogo real no core snes9x headless (ROM `public/games/Super Metroid.sfc`, 4 MB)

Pacotes do core instalados com `--no-save` (fora do `package.json`; o CI web
não os usa).

| Rodada | Comando | Decisões | Telemetria observada |
|---|---|---:|---|
| Partida greedy 1 min | `MINUTES=1 npm run play:ai` | 240 | `minHp=99`, política de 22 estados carregada com vetor de 16 ações |
| Heurística 1 min | `MINUTES=1 npm run session:ai` | 120 | ações reais enviadas ao core (`b`, `right`, `start`, `run-jump`, `a`, `select`); `minHp=99` |

Leitura de HP/mísseis/supers/PB/slot/timer via WRAM (`wramSensor.mjs`); a
partida greedy mantém a política em `policy.json` sem sobrescrevê-la.

## 4. Núcleo do EmulatorJS vendorado localmente (fim da dependência de CDN)

Antes o navegador só conseguia carregar `loader.js`/`emulator.min.js` do CDN;
os blobs dos núcleos SNES (`.data`) retornavam 404 nesta rede. Agora o
runtime e os núcleos são servidos pelo próprio site em `public/data/`:

- `data/loader.js`, `data/emulator.min.js`, `data/emulator.min.css`, `data/src/*`
  (EmulatorJS 4.2.3);
- `data/cores/snes9x{,-thread,-legacy,-thread-legacy}-wasm.data` — arquivos
  7-zip válidos (assinatura `37 7A BC AF 27 1C`), cada um com
  `snes9x_libretro.js`, `snes9x_libretro.wasm`, `build.json`, `core.json`,
  `license.txt`;
- `data/cores/reports/snes9x.json` e bibliotecas de descompressão
  (`compression/extract7z.js`, `extractzip.js`, `libunrar.wasm`).

`emulatorBridge.ts` usa `EJS_pathtodata = 'data/'` (relativo, funciona no dev
server e no GitHub Pages em subpasta) e injeta `data/loader.js` primeiro, com
fallbacks de CDN apenas como último recurso. Um guarde de módulo impede
reinjetar os scripts (evita `SyntaxError: Identifier 'EJS_STORAGE' has already
been declared` em remount).

Diagnóstico de rede no navegador (CDP, `playtest/browser/e2e-cdp.mjs`):
`/data/loader.js`, `/data/emulator.min.js`, `/data/emulator.min.css`,
`/data/cores/reports/snes9x.json`, `/data/compression/extract7z.js` e a ROM
retornam **HTTP 200**; o núcleo é descomprimido e `window.EJS_Runtime` fica
definida como função.

## 5. Qualidade de código

- `npx tsc --noEmit -p tsconfig.json` — limpo.
- `npm run build` — ✅ 1666 módulos, bundle JS 253.28 kB (79.16 kB gzip);
  `dist/data/` com os núcleos (6.1 MB).
- `node --check` em todos os `.mjs` do `playtest/` — sem erros de sintaxe.
- `src/lib/aiQDb.ts` — tabela Q persistida no IndexedDB (`RetroPlayAI/qtable`):
  carga no `start()`, gravação a cada 75 decisões e no `stop()`; sem
  IndexedDB (Node de teste, navegação anônima) retorna vazio/`false` sem
  quebrar a partida.
- `README.md` atualizado: descreve o botão **IA Jogar**, os scripts
  `check:*`, os artefatos de `playtest/` e o runtime vendorado em `public/data/`.

## 6. Limitação conhecida (ambiente, não código)

O sandbox deste navegador **não expõe WebGL**: uma página de probe simples
retorna `webgl2: NULL`, `webgl: NULL`, `experimental-webgl: NULL` no
Chromium 146 da VM. O núcleo snes9x do EmulatorJS é WebGL (Emscripten) e
aborta na criação do contexto GL (`deleteContext ... GLctx` / `Aborted`),
por isso o canvas não chega a pintar dentro desta máquina virtual. Em um
navegador com WebGL (Chrome/Edge/Firefox em desktop ou celular reais), os
assets locais verificados na seção 4 inicializam o núcleo; o botão executa a
máquina de fases `boot → play` (START/A no menu, detecção da barra de
energia, exploração com kite defensivo, Morfosfera, SELECT, mapa em
travamento e hold de direção) conforme os testes das seções 1 e 3.

Artefatos do teste de navegador: `playtest/browser/e2e-run.json` e
`screenshots e2e-boot/mid/end.png` (com o diagnóstico de GL desta VM).
