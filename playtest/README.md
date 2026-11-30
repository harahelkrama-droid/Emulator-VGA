# IA headless — Super Metroid (RetroPlay)

Agente de Q-learning com recompensas moldadas a partir da jogada humana de
referência (vídeo X-Fusion): detecta e coleta itens (mísseis, super, power
bomb, tanque de energia, Morfosfera), mantém a exploração em direção à
fronteira, recua e pula com HP baixo no chefe, usa MORFOSFERA (DOWN+B),
troca de slot (SELECT), consulta o mapa (START) em travamentos e foge
pelo contador.

## Arquivos

| Arquivo | Papel |
|---|---|
| `ai.mjs` | Ambiente `GameEnv` (core snes9x headless), agente `QLearningAgent`, 15 ações, carga/salvamento da política |
| `wramSensor.mjs` | Sensor puro de WRAM: recursos do HUD, deltas de coleta, inimigos, telemetria humana e memória de exploração |
| `train-ai.mjs` | Treino com reward shaping (itens, HP baixo, chefe/kite, fuga, morfo, slot, anti-loop, retorno ao objetivo) → `policy.json` |
| `play-ai.mjs` | Partida greedy (`eps=0`) com telemetria completa → `out/ai-summary.json` + `out/ai-events.jsonl` |
| `session-10min.mjs` | Jogatina heurística (não aprendizado) com a mesma política de comportamento → `out/session-summary.json` |
| `probe-memory.mjs` | Probe de offsets de posição no WRAM |
| `boot-test.mjs` | Sanidade do core + screenshot |
| `wramSensor.test.mjs` | Teste unitário puro do sensor (não precisa do core) |

## Uso

Os scripts headless usam os pacotes do core (não listados em `package.json`
para não interferir no CI web). Instale por fora do manifesto:

```bash
npm i --no-save romdev-core-host@0.14.1 romdev-platform-snes@0.12.2
```

Depois:

```bash
npm run check:sensor          # teste puro do sensor WRAM
npm run check:controller     # testes comportamentais do botão "IA Jogar"
EPISODES=40 FRAMES_PER_EP=120 npm run train:ai
MINUTES=3 npm run play:ai
MINUTES=10 npm run session:ai
```

O controlador da aba do navegador (`src/lib/aiController.ts`) usa a mesma
estratégia por framebuffer/HUD e não depende destes pacotes; seus testes
comportamentais rodam com `check:controller` (ver `TESTE-BOTAO-IA.md`).
