# Sessão de playtest — métricas

Fonte: `playtest/out-escape/session.jsonl` (5247 decisões)

## Cobertura

| métrica | valor |
|---|---|
| frames emulados | 36006 |
| tempo de jogo | 600.1 s (10.00 min) |
| ticks dentro do jogo (gameState=8) | 4442 (84.7%) |
| decisões por segundo de jogo | 7.40 |
| frames entre decisões (média) | 7.08 → 118 ms de latência |
| custo da decisão | média 0.433 ms · p95 1 ms · máx 17 ms |
| frame novo vs reaproveitado | 50.0% fresco |

## Progresso

| métrica | valor |
|---|---|
| salas visitadas | 10 |
| sala 36081 | 2325 ticks (44.3%), ticks 967–5247, 387 posições-x |
| sala 36151 | 1241 ticks (23.7%), ticks 714–4650, 156 posições-x |
| sala 36019 | 682 ticks (13.0%), ticks 888–4826, 151 posições-x |
| sala 35709 | 251 ticks (4.8%), ticks 205–579, 79 posições-x |
| sala 35771 | 182 ticks (3.5%), ticks 284–637, 96 posições-x |
| sala 35833 | 127 ticks (2.4%), ticks 638–804, 94 posições-x |
| sala 0 | 114 ticks (2.2%), ticks 1–114, 1 posições-x |
| sala 35674 | 90 ticks (1.7%), ticks 115–204, 35 posições-x |
| sala 35957 | 89 ticks (1.7%), ticks 863–4774, 58 posições-x |
| sala 36116 | 88 ticks (1.7%), ticks 1957–4277, 58 posições-x |
| sala 35895 | 58 ticks (1.1%), ticks 805–862, 51 posições-x |
| maior período congelado (mesma sala + mesmo x) | 333 ticks ≈ 39 s |
| |Δx| por decisão dentro da sala | média 4.59 px · p95 15 px · máx 35 px |
| estados (sala,x,y) distintos | 1554 em 4442 |
| cobertura do mapa | 92% |
| backlog de portas trancadas | 0 |
| deaths / dano | 4 mortes, 14 eventos de dano |

## Teclas

| tecla | ticks | % da sessão |
|---|---|---|
| LEFT | 1924 | 36.7% |
| RIGHT | 1459 | 27.8% |
| UP | 1434 | 27.3% |
| DOWN | 20 | 0.4% |
| A | 795 | 15.2% |
| B | 168 | 3.2% |
| X | 2768 | 52.8% |
| Y | 0 | 0.0% |
| SELECT | 12 | 0.2% |
| START | 78 | 1.5% |
| NONE | 422 | 8.0% |

## Modos / decisões

| modo | ticks | % |
|---|---|---|
| EXPLORE | 3373 | 64.3% |
| COMBAT | 1461 | 27.8% |
| MENU | 163 | 3.1% |
| CUTSCENE | 134 | 2.6% |
| undefined | 116 | 2.2% |

| motivo (top 12) | ticks | % |
|---|---|---|
| Contornando obstáculo com segurança | 753 | 14.4% |
| Entrando na próxima sala | 555 | 10.6% |
| Feixe básico no head · sempre atirando · 190px (dano 0) | 142 | 2.7% |
| undefined | 116 | 2.2% |
| Feixe básico no head · sempre atirando · 95px (dano 0) | 98 | 1.9% |
| Feixe básico no head · sempre atirando · 86px (dano 0) | 95 | 1.8% |
| Contornando obstáculo por cima em busca de passagem | 94 | 1.8% |
| Feixe básico no head · sempre atirando · 158px (dano 0) | 67 | 1.3% |
| Avançando páginas (A) e pulando a cena (X) | 67 | 1.3% |
| Recuando do bloqueio para iniciar contorno em U | 66 | 1.3% |
| Feixe básico no head · sempre atirando · 73px (dano 0) | 58 | 1.1% |
| Acelerando diálogo inicial da missão | 46 | 0.9% |

## Detector de "estou perdido"

| severidade | ticks |
|---|---|
| 0 | 3594 |
| 1 | 1622 |
| 2 | 2 |
| 3 | 29 |
| lost=true | 31 ticks |
| causas reportadas | NO_PROGRESS, STALL, CORNER |

## Munição / inventário observado

- mísseis: 0→5 · supers: 0 · power bombs: 0
- item do HUD selecionado: 0 (0 = feixe)
- nº de habilidades declaradas pelo WRAM: 0,1
- energia: 0–99 / 99
- inimigos na tela: 0,1 · PLMs: 0,1,2,3,8,15,14,7 · portas: 0,1,3,2,4

## Eventos

- MENU_PROGRESS: 45
- ROOM: 37
- DAMAGE: 14
- MENU_OPTION_ON: 8
- DEATH: 4
- RUN_START: 1
- PHASE: 1
- COUNTDOWN: 1
- contador de travamento da sala: máx 264 ticks; ≥100 em 767 ticks (14.6%)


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
