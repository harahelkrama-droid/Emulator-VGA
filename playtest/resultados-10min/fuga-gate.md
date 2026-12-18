## Portão de regressão (§12)

- PASS · R1 salas visitadas: 11 (mínimo 3 em 10 min)
- PASS · R2 maior trecho preso (mesma sala, sem 20 px de ganho horizontal, fora de luta de chefe): 117 ticks · limite 120 @tick 4097 sala 36081 x=1576
- contexto · maior período na mesma sala (em movimento conta): 548 ticks @sala 36081
- contexto · SELECT pressionado em 0.2% dos ticks (porta verde/amarela exige girar o slot)
- contexto · decisões por segundo de jogo: 8.76 · custo médio 0.43 ms/decisão
- contexto · travamento declarado pelo agente: máx 264 ticks, ≥240 em 30 ticks
- contexto · ticks com contagem regressiva da área (modo fuga): 270
- contexto · correções de si mesma registradas: 1
- contexto · ticks com aperto curto (≤3 frames): 99 de 5247 (1.9%)

## Modo fuga sob contador (R3–R5)

- PASS · R3 maior trecho preso sob o contador: 11 ticks · limite 90 @tick 569 sala 35709 x=174 (270 ticks de fuga)
- PASS · R4 START pressionado sob o contador: 0 ticks (mapa não se abre com a área explodindo)
- PASS · R5 alvo de fuga em 100% dos ticks (270/270) · sem tecla direcional em 0.7%

**GATE: PASS**
