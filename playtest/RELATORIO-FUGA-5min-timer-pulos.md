# Relatório de 5 min com temporizador ativo — mortes registradas e diagnóstico do pulo na plataforma alta

Data da rodada: branch `feat/ia-jogavel-restauracao`, harness headless snes9x WASM
(`GAME_MINUTES=5 FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45`).
Rodadas comparadas: `playtest/cd5-a` (antes da leva) e `playtest/cd5-c` (depois).
Saída crua: `playtest/cd5-c/report-cd.md` (gerado por `playtest/cdReport.mjs`).

## 1. Mortes depois que o temporizador ativou

A janela do contador injetado é os ticks **300–569** (270 decisões com `cd != null`).

| tick | na fuga? | sala | causa | x,y | célula | tecla no GAME OVER |
| --- | --- | --- | --- | --- | --- | --- |
| 1604 | **não** (fora da janela) | 0x8D37 | perigo ambiental | 1625,176 | 101,11 | START |
| 2474 | **não** (fora da janela) | 0x8D37 | perigo ambiental | 1557,134 | 97,8 | A |

**Mortes dentro da janela do temporizador: 0. Eventos DAMAGE com o timer ativo: 0.**
As duas mortes do run ocorrem depois que a janela sintética de 45 s termina (o timer
real do Ceres não é escrito pelo ROM neste hack; só a injeção do harness ativa a fuga).
Na versão anterior (`cd5-a`) as mortes eram nos ticks 1719 e 2620, mesma sala 0x8D37.

## 2. Por que ela não pulava para a porta alta (diagnóstico em três causas)

No print do usuário, a comporta alta à direita fica longe e acima da Samus no chão.
A leitura dos decisions da `cd5-a` mostrou três vazios no motor:

1. **Alvo escolhia porta de piso.** O plano de fuga (`replan`) preferia a rota BFS de
   volta à sala de origem; a porta inexplorada só competia por distância euclidiana,
   então a porta baixa e perto vencia a porta alta e longa.
2. **O executor segurava o pulo perto da porta lateral.** A zona de aproximação
   (`doorApproachZone`) zerava `jumpHoldRemaining`; o ramo sem Space Jump exigia
   `!doorApproachZone`, e o fallback só pulava para porta `UP`, nunca para porta
   `LEFT/RIGHT` elevada. Resultado: A = 17/270 ticks (6,3%), UP = 0.
3. **Tiro de fuga sem alvo.** `wantShoot` incluía `isTimedEscape` puro, então X saía
   56,7% dos ticks mesmo sem inimigo/porta na mira, disputando cadência com o pulo.

## 3. Correções aplicadas nesta leva

- `escapeUnexploredDoorTarget`: com timer ativo, porta com `y` menor (mais alta)
  vence a de mesmo nível; `escapeHome` deixa a fronteira alta vencer quando a porta
  alta está ≥28 px acima da Samus.
- Executor: novo ramo `highSideDoor` (sem Space/Hi Jump) que emite pulo curto
  prioritário junto à porta lateral elevada; fallback sem `pathStep` também reconhece
  porta lateral alta (`highSideFallback`).
- Tiro de fuga restrito a alvo real (porta da rota / soleira / bloco quebrável);
  hostis continuam no modo COMBAT, fora deste ramo.
- Orçamento anti-travamento da recuperação espacial em 40 ticks (leva anterior).

## 4. Métricas antes vs depois (janela de 270 ticks)

| métrica | cd5-a antes | cd5-c depois |
| --- | --- | --- |
| mortes na janela | 0 | 0 |
| dano na janela | 0 | 0 |
| transições de sala na fuga | 7 (pingue-pongue 0x8BBB ⇄ 0x8B7D) | 2 (0x8BBB → 0x8BF9 → 0x8C37) |
| salas diferentes visitadas na fuga | 2 | 4 |
| tecla A (pulo) na janela | 17 (6,3%) | 14 (5,2%) |
| gate R1–R6 | PASS | PASS (R3 9 ticks preso; R5 alvo 100%) |

## 5. O que ainda não foi resolvido (honesto)

- **Sem Hi Jump/Space Jump o motor não escala plataformas encadeadas.** `planPathInRoom`
  gera waypoints horizontais e de descida; a porta observada `RIGHT@111:3-3` está em
  x≈1768, y≈56, contra a Samus a ≈100,160. O pulo normal único não cobre ~90 px de
  altura e ~1600 px de distância, e não há sequência de waypoints sobre plataformas
  sem as habilidades de salto. Próxima etapa: roteiro vertical por plataformas para
  loadout básico (waypoint em cada plataforma, pulo curto ao aterrissar).
- As mortes fora da janela (0x8D37) continuam do perigo roteirizado do prólogo;
  precisam de save state pós-Ceres para serem eliminadas de vez.
- O timer real do Ceres (`$7E:0943–$7E:0947`) não é escrito pelo ROM neste hack;
  a prova da fuga continua via `FORCE_COUNTDOWN_AFTER`.

## 6. Reprodução

```bash
GAME_MINUTES=5 FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45 \
  SNAPSHOT_EVERY=0 OUT_DIR=playtest/cd5-c npx tsx playtest/aiPlaytest.ts
node playtest/cdReport.mjs playtest/cd5-c
node playtest/analyze.mjs playtest/cd5-c   # gate R1–R6
```
