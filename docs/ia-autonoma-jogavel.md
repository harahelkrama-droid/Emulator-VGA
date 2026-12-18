# IA autônoma jogável — Super Metroid / X-Fusion

Este documento descreve a IA local que joga de verdade dentro do player: lê a WRAM e o
quadro do SNES, decide teclas reais, escolhe por onde entrar em cada sala e só espera
por uma porta quando falta a habilidade/munição certa. Não há API externa e não há
modelo na nuvem; toda a decisão roda no navegador (`src/lib/ai/localVisionAgentCore.ts`).

## 1. Banco de dados que a IA consulta

| Arquivo | Dados que mantém | Como usa na decisão |
| --- | --- | --- |
| `src/lib/mapStrategy.ts` | Regra de abertura de porta por cor; grafo de salas visitadas; rota BFS; checklist dos 100% (vanilla e X-Fusion); detector de "perdido" | Diz qual porta dá para abrir **agora**, qual fica no backlog e por qual rota ir |
| `src/lib/bossCodex.ts` | 11+ chefes (Ridley, Torizo, Spore Spawn, Kraid, Crocomire, Phantoon, Botwoon, Draygon, Golden Torizo, Mother Brain) e entidades do mod (SA-X, Core-X, Metroid, Omega, Metroid Grande): assinatura, ponto fraco, munição, janela de vulnerabilidade, faseamento | `planBossFight` vira diretiva de teclas (slot de arma, carga, mira, distância) |
| `src/lib/missionSystem.ts` | Setores (SRX/NOC/CRT/NOR/WST/EAS/MET), terminais A/N/D/S, itens e chefes por setor; persistência em IndexedDB | Ordem de campanha: energizar, coletar, chefiar, e só então avançar |
| `src/lib/profiles/superMetroidProfile.ts` | Assinatura do cabeçalho do ROM (vanilla vs X-Fusion) e totais do checklist por perfil | Troca os totais do checklist e os pesos de dano conforme a ROM |
| `src/lib/snesWram.ts` | Leitor estruturado da WRAM do SNES: HP/reserva, munições, máscara de itens/armaduras, posição da Samus, inimigos, PLMs (itens), portas, tipos de bloco e BTS, menu e contador de fuga | Alimenta todos os módulos acima com o estado real a cada decisão |
| `src/lib/metroidEscort.ts` | Regra de escolta do Metroid Grande/Omega (FOLLOW / CHASE_DOOR / HOLD / FIGHT) | Não atira sem gelo+míssil e segue o bicho que abre o caminho |
| `src/lib/selfCorrection.ts` + `spatialGuard.ts` + `actionGuardian.ts` | Caderno de autocorreção (lava, cor de porta, parede quebrável, dano) e guarda espacial anti-travamento | Corrige detectores com prova real e reverte correções que não ajudam |
| IndexedDB `RetroPlaySaves` / loja `ai_knowledge` | Memória persistente: chefe vencido e tática que funcionou, calibres de paleta por ROM | Sobrevive a recarga de página e a load de save state |

## 2. Habilidade exigida para passar em cada sala (gate da porta)

`gateForDoor()` + `checkGate()` respondem as duas perguntas certas: **abre agora?** e
**um dia abre?** A cor é lida do quadro (`classifyDoorColor`) e cruzada com a munição e
os itens da WRAM:

| Cor da porta | Exigência | Falta o quê quando bloqueia |
| --- | --- | --- |
| Azul | Feixe (beam) ou bomba | — |
| Vermelha | Missile Launcher + 5 mísseis | Sem o lançador, ou míssis insuficientes |
| Verde | Super Missiles + 1 super | Sem o super míssil, ou sem munição |
| Amarela | Power Bombs + 1 power bomb | Sem power bombs, ou sem munição |
| Rosa | Já aberta | — |
| Enferrujada / bloco fechado | Sem volta / bloco quebrável exige Morph Ball + Bombs | Faltam morph ball e bombas |
| Desconhecida | Teste curto, nunca assume que é azul | — |

Se a porta não abre agora, `planNextTarget()` a coloca no **backlog** com o motivo
exato ("faltam X mísseis") e a sala do outro lado continua como alvo futuro. Quando a
munição/habilidade aparece, `reopenBacklog()` reabre a entrada e o grafo desmarca a
porta como trancada — o agente volta lá em vez de bater na porta para sempre.

## 3. Por que não fica preso nas fases

1. **Rota só por portas abríveis agora** (`bfsRoute`): BFS no grafo de salas, arestas
   filtradas por `checkGate`; sem rota, o alvo vira fronteira desconhecida com viés do
   mapa lido na tela (`readMapScreen`).
2. **Detector de perda** (`detectLost`): oscilação entre salas, empurrão de parede
   (stall) e sem progresso são sinais separados; severidade ≥ 2 consulta o mapa.
3. **Guarda espacial** (`spatialGuard.ts` / `actionGuardian.ts): orçamento de ação,
   escape por degrau, hipóteses descartadas e recuperação orientada para uma região
   aberta quando a sala trava.
4. **Autocorreção** (`selfCorrection.ts`): dano real rotula o pixel; se as duas classes
   (dor × firme) se separam, o corte da lava/porta é derivado no tick seguinte;
   correção que repete o erro é revertida após 3 ocorrências.
5. **Chefes por método, no por atirar à toa** (`bossCodex.ts`): munição, ponto fraco,
   janela e fase; ~30 s sem dano trocam o plano para sondagem.
6. **Metroid como roteiro** (`metroidEscort.ts`): segue ou espera o dreno quando é
   parte do roteiro; só atira com gelo + míssil.
7. **Cutscene/menu não gastam a IA**: fast-forward nas cenas, controlador dedicado de
   menu (arquivo, Fácil, opções Especial), e refratário de leitura de mapa para não
   reler a mesma tela sem aprendizado.

## 4. Como rodar

```bash
npm ci
npm run dev            # http://localhost:3000 — abre Super Metroid, escolha Teclado e "Ativar IA Autônoma"
npm run lint           # tsc --noEmit
npm run check:all      # 13 suítes puras (chefes, mapa, autocorreção, escolta, navegação, combate, export, saves)
npm run build          # app + standalone + validação do bundle
```

Canário headless (joga no snes9x WASM sem navegador; usa pacotes de core instalados
sem salvar no `package.json`, como no workflow `checks.yml`):

```bash
npm i --no-save romdev-core-host@0.14.2 romdev-platform-snes@0.12.2
GAME_MINUTES=1 SNAPSHOT_EVERY=0 OUT_DIR=playtest/out-node npx tsx playtest/aiPlaytest.ts
```

O harness usa o mesmo `LocalVisionAgent.decide()` e o mesmo `readMetroidWram()` do
app; a única diferença é que o input vai direto no RetroPad do core headless.

### Evidência local (run de 1 minuto, ROM Super Metroid, core snes9x WASM)

- Menu concluído: 8/8 opções Especial ON, fase `RUN`; saída do harness com código 0.
- 3 600 frames de jogo (60 s), 8 salas atravessadas, **0 dano, 0 morte**, 0 ticks de
  "perdido"; decisão média 0,45 ms.
- Alvo dominante: `FRONTIER` (salas novas) com mensagens "Entrando na próxima sala",
  "Contornando obstáculo com segurança" e inversões de empurrão em bloqueios.

## 5. Estado de confiabilidade (auditoria contra os relatórios antigos)

A remoção anterior da IA teve base em erros reais abaixo. Os números seguintes vêm de
`GAME_MINUTES=10 ... playtest/aiPlaytest.ts` no snes9x WASM headless, após a restauração
dos módulos e dos dois ajustes desta branch.

### O que já vem tratado no código atual

| Relatório | Item | Estado |
| --- | --- | --- |
| E1 | Erro genérico no boot (WebGL/CDN) | Mitigado: mensagem específica para WebGL ausente e para falha nos espelhos CDN |
| E3 | Espelhos de CDN mortos (404) | Corrigido: só 2 espelhos vivos; falha tenta o próximo antes do `failBoot` |
| E8 | Service Worker cacheava ROMs grandes | Corrigido: extensões de ROM e respostas > 2,5 MB não entram no Cache Storage |
| F1 | Bate-e-volta entre duas salas | `registerRoomBounce` + `applyBounceBan` remove o alvo do ciclo |
| F2/F8 | Fuga sem saída clara / segurar input na fuga | `escapeFulfilled`, `escapeHoldTicks` e escada BFS de fuga presentes |
| C3 | Atirar sem munição no chefe | `bossDirective.dryFireRetreat` bloqueia o tiro e troca o plano |
| E2 | ZIP sem ROM gerava catálogo inválido | `check:export` verde (7 verificações) exige vazio sem ROM |

### O que ainda está aberto (não tratado como resolvido)

| Item | Sintoma medido no run de 10 min | Próximo gate mensurável |
| --- | --- | --- |
| E5/C1 — morte no prólogo (Ridley/Ceres do hack) | ainda 5 mortes / 15–18 danos, todos na sala `0x8CF1` (e um em `0x8D37`); a memória de zona agora grava causa, célula e mortes por sala, e a retirada crítica foge da zona, mas os golpes do roteiro do prólogo continuam determinísticos | `deaths=0` no prólogo exige save state já pós-Ceres ou leitor do timer real do Ceres; com o ROM atual o gate de travamento passa, o de vidas não |
| E4 — feixe seco em hostis genéricos | ~13% dos ticks em "feixe no head · dano 0" | reduzir ticks sem dano em combate; recuar ou esquivar antes de 30 s |
| E6 — mísseis nunca usados | SELECT 0,1%; 5 mísseis obtidos mas sem porta vermelha no prólogo | rodar com save state que chega a uma porta vermelha/Kraid e contar disparos |
| E7 — modo fuga com contador | o harness nunca entrou em contador; gate não cobre | cenário headless que força `countdownActive` e exige `escapeFulfilled` |
| I1–I10 — UX da IA no player | itens menores (atalho de velocidade, botão de reinício, rotulagem) | checklist de UI no `EmulatorPlayer` |

Métricas do run de 10 min desta branch (`playtest/fixed-10e`, snes9x WASM headless):
gate R1/R2/R6 **PASS**, 10–11 salas visitadas, maior trecho congelado 114–117 ticks
(limite 120), backlog de portas trancadas 0, custo médio ~0,25 ms/decisão; o run com
contador forçado (`fixed-cd4`) passa também R3–R5 (270 ticks de fuga com alvo em 100%).

### Ajustes desta branch sobre os relatórios

1. **Atribuição de morte (E5)**: a evidência do último dano (causa, sala, x/y) sobrevive
   ao GAME OVER até o respawn com vida; antes uma janela de 180 ticks deixava a morte
   como "causa desconhecida" sem coordenada.
2. **Célula perigosa em estalos pequenos (E5)**: 3+ danos pequenos ou 8 HP somados na
   mesma célula de 16 px viram `dangerCells`; os danos antigos vinham de pancadas de
   1–8 HP repetidas no mesmo ponto, não de um golpe grande.
3. **Service Worker (E8)**: ROMs e respostas grandes não são mais cacheados.

### Ajustes P1 anti-travamento (medidos no harness headless de 5 min)

| item | antes (código restaurado, `out5`) | depois (gate oficial, `out3`) |
| --- | --- | --- |
| R6 — sequência de tiros sem dano no chefe | **FAIL**, 437 ticks de fogo seco (Ridley prólogo) | **PASS**, 0 ticks |
| R2 — maior trecho preso na mesma sala | 331 ticks de stall declarado; 660 ticks na mesma sala | **PASS**, stall declarado máx 90; trecho congelado 107 ticks (limite 120) |
| R1 — salas visitadas em 5 min | abaixo da cobertura útil | 11 salas (mínimo 3) |
| decisões / custo | — | 2 671 decisões, 8,93/s, 0,37 ms/decisão |

Mudanças aplicadas:

1. **`mapStrategy.ts` `planNextTarget`**: portas bloqueadas da sala atual que falham no `checkGate` mas são `reachableEventually` agora entram no backlog de navegação; antes o backlog só vinha de salas do grafo já conhecidas, e o agente repetia a porta sem saída.
2. **`bossCodex.ts`**: novo campo `nonKillDrift` na diretiva; com `doNotKill`, `mayFire=false` depois de `DRY_FIRE_SHOTS` (4) tiros sem dano e sem míssil forçado, eliminando o fogo seco no Ridley do Ceres.
3. **`localVisionAgentCore.ts` `applyBossDirective`**: rama de recuo antecipado em `nonKillDrift`/`lowNonKill`, usando `planBossDodge()` (passo/pulo/dash); ao recuar os dois pontos de chamada (SA-X e codex genérico) voltam ao modo `EXPLORE` e não marcam combate ativo.
4. **Bloqueio de porta pesada (`pathStep`)**: quando a porta exige munição pesada e o HUD está no feixe, o agente chama `slotPlanFor()` e aperta SELECT antes de atirar.
5. **Toque (E13)**: solta o botão em `onPointerLeave`/`onLostPointerCapture` e bloqueia o menu de contexto, evitando teclas presas em tela tátil.
6. **Higiene**: removido `src/lib/externalAI.ts` (sem importadores); `romdev-core-host`/`romdev-platform-snes` viraram `devDependencies` e o CI canário usa só `npm ci`.
7. **Memória de zona perigosa (E5/I3)**: novo módulo puro `src/lib/hazardMemory.ts` — envelope x/y por sala com pancadas, HP perdido, mortes e causa; o Dijkstra paga custo extra dentro da zona e a escolha de porta desempata pelo afastamento. Coberto por `npm run check:hazard` (11 grupos de asserções) e enganchado no `check:all`.
8. **Retirada crítica no EXPLORE**: com HP ≤25% (fora de chefe, contador e lago de lava), a exploração para de perseguir porta e foge para a porta lateral aberta mais afastada da zona; sem porta, anda para longe do centro da zona em vez de parar dentro do dano. Orçamento próprio de 40 ticks: depois o StuckSentinel/EscapeLadder reassumem, evitando travamento longo.
9. **Observabilidade do dano**: os eventos `DAMAGE`/`DEATH` do harness carregam HP atual, HP máximo, célula 16×16 e coordenadas; `playtest/analyze.mjs` imprime a lista de mortes (causa, célula, `mortesNaSala`) e os maiores focos de dano.
10. **Correções de estabilidade**: `makeSaveGameKey` codifica core (`snes`/`gba`), extensão e tamanho na chave do slot (E16); a bandeira de mount do player só é posta dentro do `requestAnimationFrame` (E11); `externalAI.ts` morto removido (E10).
11. **Anti-travamento fino**: o orçamento da recuperação espacial caiu de 60 para 40 ticks; medido no run normal, o pior trecho congelado ficou em 114–117 ticks contra o limite 120 do gate R2.

Saldo restante (não bloqueia o gate): 5 mortes e 15–18 danos concentrados no prólogo Ceres/X-Fusion (salas `0x8CF1` e `0x8D37`), em golpes de roteiro determinísticos que a memória de zona agora registra e evita ao se recuperar, mas que um save state pós-Ceres ou suporte ao timer real do Ceres ainda precisaria eliminar por completo; mísseis coletados não são disparados nesse prólogo curto (não há porta vermelha/verde/amarela fechada antes de Zebes) e `abil=1` — a progressão de habilidades precisa de partida longa ou save state avançado para ser exercida.

## 6. Limitações conhecidas

- **Metroid — Zero Mission (GBA)** não tem leitor estruturado de WRAM: `readMetroidWram`
  exige `EJS_core === 'snes'`. No GBA o player continua jogável manualmente (teclado,
  touch, Bluetooth), e a IA cai para o macro de visão pixel a pixel, sem o banco de
  salas/portas. A navegação guiada por DB é focada no SNES (Super Metroid vanilla e o
  hack X-Fusion).
- O núcleo do EmulatorJS exige **WebGL** (aceleração de hardware); navegadores headless
  sem GPU mostram a tela de erro própria do app e não boots o jogo.
- Os arquivos de ROM em `public/games/` são apenas material local de teste; publique
  o site somente com ROMs autorizadas (ver README, seção de publicação no GitHub Pages).
- **Prólogo Ceres do ROM testado (hack X-Fusion)**: os danos e game overs das salas
  `0x8CF1`/`0x8D37` são scriptados e determinísticos (mesmos ticks em runs repetidas);
  o leitor atual do contador real do Ceres (`$7E:0943–$7E:0947`) não dispara em
  condições headless, e a fuga só é exercida com `FORCE_COUNTDOWN_AFTER`. Para validar
  a IA de Zebes (portas de cor, mísseis, trajes, chefes), use um save state que comece
  depois do Ceres; a navegação guiada pelo banco de salas/habilidades não cobre ainda a
  fase de introdução automática.
