# Sessão de playtest — métricas

Fonte: `playtest/out-10min-v3/session.jsonl` (5244 decisões)

## Cobertura

| métrica | valor |
|---|---|
| frames emulados | 36006 |
| tempo de jogo | 600.1 s (10.00 min) |
| ticks dentro do jogo (gameState=8) | 4591 (87.5%) |
| decisões por segundo de jogo | 7.65 |
| frames entre decisões (média) | 7.08 → 118 ms de latência |
| custo da decisão | média 0.434 ms · p95 1 ms · máx 19 ms |
| frame novo vs reaproveitado | 50.0% fresco |

## Progresso

| métrica | valor |
|---|---|
| salas visitadas | 10 |
| sala 36081 | 2376 ticks (45.3%), ticks 723–4786, 388 posições-x |
| sala 36151 | 1568 ticks (29.9%), ticks 467–5192, 187 posições-x |
| sala 36019 | 542 ticks (10.3%), ticks 640–5244, 133 posições-x |
| sala 35833 | 179 ticks (3.4%), ticks 342–553, 107 posições-x |
| sala 36116 | 118 ticks (2.3%), ticks 1410–4816, 55 posições-x |
| sala 0 | 114 ticks (2.2%), ticks 1–114, 1 posições-x |
| sala 35674 | 90 ticks (1.7%), ticks 115–204, 35 posições-x |
| sala 35709 | 79 ticks (1.5%), ticks 205–283, 37 posições-x |
| sala 35895 | 60 ticks (1.1%), ticks 554–613, 53 posições-x |
| sala 35957 | 60 ticks (1.1%), ticks 614–2986, 41 posições-x |
| sala 35771 | 58 ticks (1.1%), ticks 284–341, 45 posições-x |
| maior período congelado (mesma sala + mesmo x) | 447 ticks ≈ 53 s |
| |Δx| por decisão dentro da sala | média 4.89 px · p95 15 px · máx 39 px |
| estados (sala,x,y) distintos | 1734 em 4591 |
| cobertura do mapa | 93% |
| backlog de portas trancadas | 0 |
| deaths / dano | 4 mortes, 12 eventos de dano |

## Teclas

| tecla | ticks | % da sessão |
|---|---|---|
| LEFT | 2053 | 39.1% |
| RIGHT | 1452 | 27.7% |
| UP | 1264 | 24.1% |
| DOWN | 23 | 0.4% |
| A | 939 | 17.9% |
| B | 126 | 2.4% |
| X | 3034 | 57.9% |
| Y | 0 | 0.0% |
| SELECT | 8 | 0.2% |
| START | 91 | 1.7% |
| NONE | 498 | 9.5% |

## Modos / decisões

| modo | ticks | % |
|---|---|---|
| EXPLORE | 3516 | 67.0% |
| COMBAT | 1271 | 24.2% |
| MENU | 210 | 4.0% |
| CUTSCENE | 131 | 2.5% |
| undefined | 116 | 2.2% |

| motivo (top 12) | ticks | % |
|---|---|---|
| Contornando obstáculo com segurança | 784 | 15.0% |
| Entrando na próxima sala | 406 | 7.7% |
| Contornando obstáculo por cima em busca de passagem | 122 | 2.3% |
| undefined | 116 | 2.2% |
| Feixe básico no head · sempre atirando · 190px (dano 0) | 115 | 2.2% |
| Recuando do bloqueio para iniciar contorno em U | 96 | 1.8% |
| Feixe básico no head · sempre atirando · 158px (dano 0) | 82 | 1.6% |
| Avançando páginas (A) e pulando a cena (X) | 68 | 1.3% |
| Fechando o mapa | 56 | 1.1% |
| Verificando nível inferior e saída alternativa antes de desistir | 53 | 1.0% |
| Feixe básico no head · sempre atirando · 95px (dano 0) | 48 | 0.9% |
| Feixe básico no head · sempre atirando · 73px (dano 0) | 47 | 0.9% |

## Detector de "estou perdido"

| severidade | ticks |
|---|---|
| 0 | 3002 |
| 1 | 2215 |
| 2 | 27 |
| lost=true | 27 ticks |
| causas reportadas | CORNER, STALL, NO_PROGRESS |

## Munição / inventário observado

- mísseis: 0→5 · supers: 0 · power bombs: 0
- item do HUD selecionado: 0 (0 = feixe)
- nº de habilidades declaradas pelo WRAM: 0,1
- energia: 0–99 / 99
- inimigos na tela: 0,1 · PLMs: 0,1,2,3,8,15,14,7 · portas: 0,1,3,2,4

## Eventos

- MENU_PROGRESS: 45
- ROOM: 28
- DAMAGE: 12
- MENU_OPTION_ON: 8
- DEATH: 4
- RUN_START: 1
- PHASE: 1
- contador de travamento da sala: máx 346 ticks; ≥100 em 644 ticks (12.3%)


## Portão de regressão (§12)

- PASS · R1 salas visitadas: 11 (mínimo 3 em 10 min)
- PASS · R2 maior trecho preso (mesma sala, sem 20 px de ganho horizontal, fora de luta de chefe): 107 ticks · limite 120 @tick 3566 sala 36081 x=1576
- contexto · maior período na mesma sala (em movimento conta): 660 ticks @sala 36081
- contexto · SELECT pressionado em 0.2% dos ticks (porta verde/amarela exige girar o slot)
- contexto · decisões por segundo de jogo: 8.75 · custo médio 0.43 ms/decisão
- contexto · travamento declarado pelo agente: máx 346 ticks, ≥240 em 107 ticks
- contexto · ticks com contagem regressiva da área (modo fuga): 0 · a janela nunca entrou em fuga — o portão NÃO cobre o modo fuga (ver mapAgentSim §M)
- contexto · correções de si mesma registradas: 1
- contexto · ticks com aperto curto (≤3 frames): 99 de 5244 (1.9%)

## Modo fuga sob contador (R3–R5)

- n/d · nenhum tick de contador nesta sessão — rode com `FORCE_COUNTDOWN_AFTER` para cobrir

**GATE: PASS**
