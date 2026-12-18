## Portão de regressão (§12)

- PASS · R1 salas visitadas: 11 (mínimo 6 em 25 min)
- PASS · R2 maior trecho preso (mesma sala, sem 20 px de ganho horizontal, fora de luta de chefe): 232 ticks · limite 250 @tick 877 sala 35833 x=117
- contexto · maior período na mesma sala (em movimento conta): 735 ticks @sala 36081
- contexto · SELECT pressionado em 0.1% dos ticks (porta verde/amarela exige girar o slot)
- contexto · decisões por segundo de jogo: 8.18 · custo médio 1.95 ms/decisão
- contexto · travamento declarado pelo agente: máx 491 ticks, ≥240 em 1788 ticks
- contexto · ticks com contagem regressiva da área (modo fuga): 0 · a janela nunca entrou em fuga — o portão NÃO cobre o modo fuga (ver mapAgentSim §M)
- contexto · correções de si mesma registradas: 4
- contexto · ticks com aperto curto (≤3 frames): 0 de 12264 (0.0%)

## Modo fuga sob contador (R3–R5)

- n/d · nenhum tick de contador nesta sessão — rode com `FORCE_COUNTDOWN_AFTER` para cobrir

**GATE: PASS**
