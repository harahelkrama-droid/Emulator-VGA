## Portão de regressão (§12)

- PASS · R1 salas visitadas: 11 (mínimo 5 em 20 min)
- PASS · R2 maior trecho preso (mesma sala, sem 20 px de ganho horizontal, fora de luta de chefe): 127 ticks · limite 200 @tick 9151 sala 36081 x=1575
- contexto · maior período na mesma sala (em movimento conta): 660 ticks @sala 36081
- contexto · SELECT pressionado em 0.2% dos ticks (porta verde/amarela exige girar o slot)
- contexto · decisões por segundo de jogo: 8.68 · custo médio 0.31 ms/decisão
- contexto · travamento declarado pelo agente: máx 346 ticks, ≥240 em 216 ticks
- contexto · ticks com contagem regressiva da área (modo fuga): 0 · a janela nunca entrou em fuga — o portão NÃO cobre o modo fuga (ver mapAgentSim §M)
- contexto · correções de si mesma registradas: 1
- contexto · ticks com aperto curto (≤3 frames): 99 de 10402 (1.0%)

## Modo fuga sob contador (R3–R5)

- n/d · nenhum tick de contador nesta sessão — rode com `FORCE_COUNTDOWN_AFTER` para cobrir

**GATE: PASS**
