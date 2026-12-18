# Modo fuga/contador — erros encontrados em 10 minutos

Data: 2026-12-06 · Run extra com timer de auto-destruição injetado: `FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45 GAME_MINUTES=10`.
Janela de fuga: **270 ticks** (45 s de jogo), `countdownSeconds=45`, sala de origem `35771 (0x8CB3)`, alvo permanente “voltar à sala 0x8b5a”.
Evidência: `evidencia-10min/modo-fuga-contador/` (`gate.md`, `metrics.md`, `summary.json`, `events.jsonl`, `analise-ping-pong.txt`).

## 1. O que passou

- **R3 PASS**: maior trecho preso sob o contador 11 ticks (limite 90).
- **R4 PASS**: 0 ticks de START sob o contador (não abre o mapa com a área explodindo).
- **R5 PASS**: alvo de fuga rotulado em 100% dos ticks; tecla direcional ausente em só 0,7%.
- 0 mortes e HP 99 durante toda a janela; estado de fuga não reseta na piscada do byte do timer; GATE geral PASS.

## 2. Erros encontrados na fuga

| # | Erro | Evidência | Arquivo provável |
|---|---|---|---|
| F1 | **Ping-pong entre duas salas sob o timer**: 6–7 cruzamentos `35771 ⇄ 35709` em 270 ticks; a proibição de bounce (`registerRoomBounce`/`applyBounceBan`) não segurou a rota durante o contador. | `events.jsonl` ROOM t=314,358,390,435,466,512,543; `analise-ping-pong.txt` | `localVisionAgentCore.ts` (`registerRoomBounce`, `applyBounceBan`, replan do timer ~2702-2760) |
| F2 | **Fuga nunca “chegada”**: 0 ticks com rótulo “sala de origem alcançada”; `escapeFulfilled` nunca retornou true; não há marca de sucesso no snapshot — o gate passa sem a Samus de fato ter saído da área crítica. | contagem `alvos alcançada = 0`; alvo `fuga do contador · voltar à sala 0x8b5a` nos 270 ticks | `localVisionAgentCore.ts:2648` (`escapeFulfilled`), `:2683-2696` (alvo terminal) |
| F3 | **Métricas do gate cegas à oscilação**: R3 zera o contador de preso ao cruzar a porta (vai-e-volta não conta); R5 exige só o rótulo “fuga do contador”, não a chegada; falta medir salas visitadas sem retorno, distância da origem e ticks de movimento efetivo. | `analyze.mjs:262-308` (R3 compara `x` na mesma sala; R5 só `target`); resultados do run | `playtest/analyze.mjs`; snapshot em `aiPlaytest.ts:545-585` |
| F4 | **Tecla B emitida em 66 ticks (24%) durante a fuga**, em modo EXPLORE com razão de movimento; se for tiro, o combate deveria ceder à fuga; se for pulo, a leitura de controlo precisa vir no snapshot para auditar. | keys do cd: B=66; razões “indo p/ direita/esquerda” | mapeamento em `emulatorBridge.ts`; supressão em `localVisionAgentCore.ts` (`suppressRedDuringAlarm` ~2355) |
| F5 | **Cenário do timer pobre no harness**: o contador arma no prólogo, sem grafo/mapa construído; sem BFS para casa, cai no fallback de “porta sem destino”; no jogo real o timer arma numa área já explorada. Não há save state `escape_*.state` no runner de cenários (README prevê, mas a pasta está sem estados). | `events.jsonl`; `playtest/scenarios/README.md` sem arquivos `.state` | `playtest/aiPlaytest.ts:329-335`; `playtest/runScenarios.ts`; `playtest/scenarios/` |
| F6 | **Sem comportamento pós-timer**: o que a agente faz quando o contador chega a 0 (explosão/continue) não é exercido; o estado de fuga só é limpo após 6 ticks quietos e não há asserção que diferencie morte por explosão de morte comum. | `summary.json`; `localVisionAgentCore.ts:2505-2535` | `localVisionAgentCore.ts`; `playtest/analyze.mjs` |
| F7 | **Timing perturbado pela injeção**: R2 subiu 107→117 ticks (limite 120); travamento declarado máximo 346→264; danos 12→14 no total; o run com timer ficou perto de falhar o R2. | `metrics.md` v3 vs `metrics.md` da fuga; `gate.md` | `playtest/aiPlaytest.ts`; cadência de decisão sob timer |
| F8 | **Alvo preso e sem progresso medido**: “voltar à sala 0x8b5a” repetido 270 vezes; quando o BFS não alcança a casa, o alvo não troca de porta, não registra tentativas e não tem orçamento de desistência; o `escapeHoldTicks` (fuga cumprida) nunca subiu. | contagem de targets; ausência de `escapeHoldTicks>0` no snapshot | `localVisionAgentCore.ts:2836` (`escapeUnexploredDoorTarget`), `:4287` (`escapeHoldTicks`) |

## 3. Comparação com o run normal (sem timer)

| métrica | normal (v3) | com timer |
|---|---|---|
| ticks de contador | 0 | 270 |
| R2 maior preso fora de chefe | 107 | **117** (limite 120) |
| travamento declarado máximo | 346 | 264 |
| mortes / danos totais | 4 / 12 | 4 / **14** |
| R3–R5 | n/d | PASS, mas cego aos itens F1–F3 |

## 4. Reprodução

```bash
cd Emulator-VGA
FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45 GAME_MINUTES=10 \
  SNAPSHOT_EVERY=0 OUT_DIR=playtest/out-escape npx tsx playtest/aiPlaytest.ts
node playtest/analyze.mjs playtest/out-escape
```
