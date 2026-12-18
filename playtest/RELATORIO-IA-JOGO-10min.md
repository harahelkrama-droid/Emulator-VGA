# Modo IA · 10 minutos de Super Metroid (X-Fusion) — erros observados

Data: 2026-12-06 · Jogo único do catálogo: `public/games/Super Metroid.sfc` (4.194.304 bytes)
Como foi jogado: harness autônomo `playtest/aiPlaytest.ts` com o **mesmo `LocalVisionAgent.decide()`** e o mesmo `readMetroidWram()` do botão "IA Autônoma" do site; 36.006 frames / 5.244 decisões / 600,1 s de jogo. Evidência em `evidencia-10min/analise-ia-v3/` (`gate.md`, `metrics.md`, `events.jsonl`, `analise-profunda.txt`, frames).

## 1. O que a IA acertou

- Saiu do título sozinha: idioma, 8 opções especiais ON, dificuldade Fácil; **0 exceções** no agente; 0,43 ms/decisão (p95 1 ms).
- Portão estrutural **GATE: PASS** (11 salas; 107 ticks preso; cobertura de mapa 93%).
- Navegou 11 salas do setor inicial e coletou 5 mísseis.

## 2. Erros encontrados (modo IA)

| # | Erro | Evidência numérica | Arquivo provável |
|---|---|---|---|
| I1 | **Atira no Ridley do prólogo (evento que foge, `doNotKill`) sem nunca causar dano**, por cerca de 23% da sessão; codex `ridley-ceres` existe com `escapeTriggerSamusHp: 29`, mas a luta em sala `0x8cf1` não resolve a estratégia e `doNotKill` não chega ao plano de tiro. | 1.230 ticks em `Ridley/ATTACK/Feixe básico/WIN/dmg0`; `bossHpTotal=32767` (HP não lido); 1.263 ticks (24,1%) com razão "(dano 0)" | `src/lib/bossCodex.ts:381-386,1806`; `localVisionAgentCore.ts:7615` (`wantShoot = mayFire && !doNotKill`) |
| I2 | **Sem orçamento de tiro sem dano em combate**: não troca de munição, não recua, não desiste do alvo quando o feixe dá 0 por vários tiros (o orçamento de 3 tiros só existe para portas). | 1.263 ticks com "dano 0"; B (tiro) em 2,4% dos ticks; `damageDealt=0` persistente | `localVisionAgentCore.ts` (`noteDoorShot` ~1838; sem equivalente hostil) |
| I3 | **Repete a mesma célula que causa dano e morre 4 vezes**; causa da morte fica "causa desconhecida" porque o GAME OVER é registrado em sala diferente do dano; veto da célula perigosa não impede o retorno. | 12 danos; célula `(36081, x=1557, y=176)` com **5 danos**; HP 99→91→83→1 repetido; 4 GAME OVER em 36151; morte nunca usa `lastDamageCause`/célula | `localVisionAgentCore.ts:7153-7160` (`recordDeath`); `visionDanger.ts`; `selfCorrection.ts` |
| I4 | **Munição nunca usada e slot travado no feixe**: 5 mísseis coletados, 0 disparados; HUD `hud=0` em todos os 5.244 ticks; SELECT em 8 ticks (0,15%); porta bloqueada em 1.455 ticks nunca entra no backlog "voltar depois". | `mis=5, sup=0, pb=0` o tempo todo; `backlog=0`; `LEFT@0:24-27 blocked=true` em 1.455 ticks | `localVisionAgentCore.ts:6007-6021` (`slotPlanFor`); `3851` (owned ammo por `maxMissiles`); backlog ~2714/3753 |
| I5 | **Pernoite excessivo em duas salas e travamento com correção revertida**: 45,3% dos ticks em 36081 e 29,9% em 36151; travamento declarado de até 346 ticks; a única auto-correção (`POSITION_STALL`) foi REVERTIDA e marcada perigosa sem resolver. | sala 36081: 2.376 ticks; 36151: 1.568; `stuck=346` @tick 1198 x=1557; 1 correção REVERTED | `spatialGuard.ts`; `actionGuardian.ts`; `localVisionAgentCore.ts` (guardia e correções) |
| I6 | **Menu de transição longo sem prazo**: 326 ticks (6,2%) em menu; leituras de file-select/cursor instáveis entre t=68 e t=137; nenhum deadline próprio para avançar a transição. | eventos `MENU_PROGRESS` estágio `await-game-transition` repetidos; `MENU_OPTION_ON` só no menu de opções | `localVisionAgentCore.ts` (máquina de estados do menu); `playtest/aiPlaytest.ts` |
| I7 | **Modo fuga/contador não exercido nos 10 min**: 0 ticks com `cd`; gate R3–R5 fica `n/d`; regra de escape sem prova em partida real. | `countdownActive=0`; `forcedCountdown: null` em `summary.json` | `playtest/analyze.mjs` (R3–R5); `playtest/aiPlaytest.ts` (`FORCE_COUNTDOWN_AFTER`) |
| I8 | **Sem progresso de loadout nem guia de objetivo**: `abil=1` a sessão inteira; checklist/objetivo do hack X-Fusion não avança; mapa coberto 93% sem marcar próximos bloqueios por item. | `items=0`, `abil=1` em 5.203 ticks; sem registros de nova habilidade | sistema de loadout em `localVisionAgentCore.ts`; `mapExploration.checklist`/`backlog` |
| I9 | **Observabilidade incompleta**: mortes sem causa/célula; boss "não catalogado" sem entrada; 355 ticks de `LAVA_PROBE` nunca confirmados; linhas com razão vazia em análises anteriores. | `target=chefe não catalogado · sala 0x8cf1`; `hazard=LAVA_PROBE` 355 ticks | `bossCodex.ts`; `playtest/analyze.mjs`; snapshot emitido em `aiPlaytest.ts:545-585` |
| I10 | **Pós-morte sem ajuste de plano**: após GAME OVER a rota e a célula perigosa se repetem; não há memória persistente dentro da sessão de "evitar esta célula/alvo até prova em contrário" nem troca de estratégia no `deathState.GAME_OVER`. | 4 mortes com mesma célula/ciclo; `failureMemory` sem weight efetivo na navegação | `visionDanger.ts`; `localVisionAgentCore.ts` (tratamento de `deathState`) |

## 3. Métricas comparativas (antes vs depois da leva P0 da interface)

As correções P0 anteriores não tocam a IA, e a repetição do run foi determinística: 5.244 decisões, 11 salas, 107 ticks preso, 4 mortes, 12 danos, SELECT 0,2%, 1.263 ticks de dano 0. Os itens acima são a fila P1 de comportamento e devem ser medidos novamente depois da correção.

## 4. Evidência

- `evidencia-10min/analise-ia-v3/gate.md` · `metrics.md` · `events.jsonl` · `summary.json`
- `evidencia-10min/analise-ia-v3/analise-profunda.txt` (dano por célula, porta bloqueada, travamentos, rótulos de chefes)
- `evidencia-10min/analise-ia-v3/frame-jogo-230s.png` · `frame-jogo-340s.png` (tela real do prólogo)

## 5. Reprodução

```bash
cd Emulator-VGA
npm ci
GAME_MINUTES=10 SNAPSHOT_EVERY=600 OUT_DIR=playtest/out-10min-v3 npx tsx playtest/aiPlaytest.ts
node playtest/analyze.mjs playtest/out-10min-v3
```
