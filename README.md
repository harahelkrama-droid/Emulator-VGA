# RetroPlay — Emulador SNES e GBA com IA Jogadora

Biblioteca web responsiva para jogar **Super Nintendo** e **Game Boy Advance** direto no
navegador, no celular, notebook ou PC. Além do controle humano (teclado, controle de
toque e save states locais), o player tem o botão **IA Jogar**: a máquina atravessa o
menu, explora o cenário, coleta itens, reage com HP baixo, usa Morfosfera/SELECT/mapa e
mantém direções seguradas entre decisões. O núcleo snes9x do EmulatorJS é servido localmente
em `public/data/` (não depende mais de CDN para os `.data` dos núcleos).

## Como rodar

```bash
npm install
npm run dev            # desenvolvimento em http://localhost:3000
npm run build          # build de produção em dist/
npm run preview        # serve o build de produção localmente
npm run lint           # tsc --noEmit (checagem de tipos)
```

## Testes e validação

```bash
npm run check:sensor       # 7 suítes do sensor WRAM puro (playtest/wramSensor.test.mjs)
npm run check:controller   # 9 cenários comportamentais do botão IA (DOM sintético)
npm run check:e2e:browser  # E2E CDP do Chromium (assets locais + boot do runtime)

# Jogatina headless no núcleo snes9x WASM (ROM real, medição com a WRAM):
MINUTES=1 npm run play:ai      # partida greedy sobre a política Q
MINUTES=1 npm run session:ai  # sessão heurística com a mesma filosofia da IA do navegador
npm run train:ai              # treino com reward shaping → playtest/policy.json
```

Evidências dos testes atuais: `playtest/TESTE-BOTAO-IA.md`.

## Estrutura

- `src/App.tsx` — biblioteca de jogos, carregamento de ROM local e abertura do player;
  deep link `#active-player` abre o player direto para teste.
- `src/components/EmulatorPlayer.tsx` — núcleo EmulatorJS, botão **IA Jogar**, estatísticas
  vivas no rodapé, save states (2 slots, IndexedDB), controle de toque e reinício.
- `src/components/TouchControls.tsx` — D-pad e botões A/B/X/Y/L/R/START/SELECT na tela.
- `src/lib/aiController.ts` — cérebro da IA no navegador: máquina de fases `boot → play`,
  Q-learning online sobre a grade do framebuffer, heurística humana com precedência, hold
  de teclas entre decisões e persistência periódica da tabela Q no IndexedDB.
- `src/lib/aiQDb.ts` — carga/gravação da tabela Q da IA no IndexedDB (degrada sem armazenamento).
- `src/lib/emulatorBridge.ts` — ponte com o EmulatorJS (mapa do teclado, simulação de
  entrada, boot por `data/` local com fallbacks de CDN e desmontagem segura).
- `src/lib/saveDb.ts` — save states de jogo por slot no IndexedDB.
- `src/types/emulator.ts` — tipos compartilhados (`GameItem`, `GameKey`, `SaveSlotSummary`).
- `public/data/` — runtime EmulatorJS 4.2.3 e núcleos snes9x vendorados (loader,
  `emulator.min.js/css`, `src/*`, `cores/snes9x-*.data`).
- `public/games.json` — catálogo exibido na biblioteca; `public/games/` recebe as ROMs
  (ROMs locais não entram no Git por licença; use **Abrir ROM** para carregar um arquivo).
- `playtest/` — agente headless (`ai.mjs`), sensor WRAM (`wramSensor.mjs`), treino e
  partidas (`train-ai.mjs`, `play-ai.mjs`, `session-10min.mjs`), política `policy.json`,
  testes (`wramSensor.test.mjs`, `controllerCheck.mjs`) e E2E de navegador (`browser/`).
- `public/service-worker.js`, `public/manifest.webmanifest`, `public/app-icon.svg` — PWA e cache offline.

## Controles humanos

| Ação | Teclado |
| --- | --- |
| Direcional | Setas |
| A / B | Z / X |
| X / Y | A / S |
| START / SELECT | Enter / V |
| L / R | Q / E |

No celular, use o botão **Controle Touch** no cabeçalho do player.

## Publicação no GitHub Pages

O workflow `pages.yml` faz o build e publica o `dist/` ao enviar para `main`.
O `games.json` do repositório público deve listar apenas ROMs que também estejam
enviadas em `public/games/`; fora isso, use **Abrir ROM** para carregar um arquivo local
do aparelho (`.gba`, `.sfc` ou `.smc`).
