# Evidência de teste — botão "IA Jogar"

Data: 2026-11-29. Alvo: `src/lib/aiController.ts` (botão **IA Jogar** em
`src/components/EmulatorPlayer.tsx`) + agentes headless em `playtest/`.

## 1. Camada do navegador — testes comportamentais (DOM sintético)

`npm run check:controller` empacota o TS com esbuild e roda 8 cenários com
canvas/documento simulados e framebuffer sintético (título, gameplay com
barra verde, HP baixo, banner de item, travamento):

| # | Cenário | Resultado |
|---|---|---|
| A | Boot/menu: usa START e A para confirmar/avançar | ✅ `start` e `a` presentes; `menuAdvances ≥ 2` |
| B | Barra verde sustentada vira fase `play` e segura direção | ✅ `phase=play`, `movementTicks ≥ 1` |
| C | HP baixo vira kite defensivo (pulo/tiro/recuo/corrida-pulo) | ✅ ação no pool defensivo; `lowHpTicks ≥ 1` |
| D | Loop na mesma imagem abre o mapa (START) | ✅ `mapOpens ≥ 1` |
| E | Morfosfera DOWN+B agendada | ✅ `lastAction=morph`, teclas `DOWN`+`B` seguradas |
| F | SELECT troca de slot agendado | ✅ `lastAction=select`, `selectTicks ≥ 1` |
| G | Banner claro (item) contado como coleta | ✅ `pickups ≥ 1` |
| H | Tecla de movimento mantida entre decisões (hold, não toque) | ✅ `currentKeys` não vazio em gameplay |

Resultado: **8/8 aprovados**.

## 2. Sensor WRAM — testes puros

`npm run check:sensor` (7 suítes: leitura de recursos, coleta/dano/morfo/slot,
tanque de energia, timer BCD de fuga, filtro de inimigos/cenário, telemetria
humana, memória de exploração com retorno) — **todas aprovadas**.

## 3. Jogo real no core snes9x headless (ROM `public/games/Super Metroid.sfc`, 4 MB)

Pacotes do core instalados com `--no-save` (fora do `package.json`; o CI web
não os usa).

| Rodada | Comando | Decisões | Telemetria observada |
|---|---|---:|---|
| Partida greedy 1 min | `MINUTES=1 npm run play:ai` | 240 | `minHealth=99`, `fireTicks=1`, política de 22 estados carregada com vetor de 15 ações |
| Heurística 1 min | `MINUTES=1 npm run session:ai` | 120 | histograma: `b` 81, `right` 17, `start` 16, `run-jump` 3, `a` 2, `select` 1; `minHealth=99` |
| Treino smoke | `EPISODES=1 FRAMES_PER_EP=30 npm run train:ai` | 2 | reward shaping executa (itens, HP, kite, fuga, morfo, anti-loop, retorno) |

Leitura de HP/mísseis/supers/PB/slot/timer via WRAM (`wramSensor.mjs`); a
partida greedy mantém a política em `policy.json` sem sobrescrevê-la.

## 4. Qualidade de código

- `npx tsc --noEmit -p tsconfig.json` — limpo.
- `npm run build` — ✅ 1666 módulos, bundle JS 251.64 kB (78.65 kB gzip).
- `node --check` em todos os `.mjs` do `playtest/` — sem erros de sintaxe.

## 5. Limitação conhecida (ambiente, não código)

O EmulatorJS busca os núcleos em `cdn.emulatorjs.org/stable/data/cores/*`;
nesta rede os assets de core retornam 404, então o boot visual da página não
conclui no navegador deste ambiente (o overlay mostra falha de inicialização
do núcleo). A lógica do botão foi validada com DOM/canvas sintético (seção 1)
e o jogo real no core headless (seção 3). Em rede com os núcleos carregados,
o botão executa a máquina de fases `boot → play`: confirma o menu com
START/A, detecta a barra de energia, e então aplica o ciclo de exploração
com kite defensivo, Morfosfera, SELECT, mapa em travamento e hold de direção.
