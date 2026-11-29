# Estado de produção — IA do emulador

Nota de handoff **enxuta** (fonte de verdade para retomar o trabalho sem reler o histórico).
Regra de manutenção: este arquivo é **reescrito**, não anexado; se passar de ~90 linhas, podar. Relatório completo com números e causas: `playtest/RELATORIO-IA-25min.md`.
Logs de 25 min e frames não entram aqui nem no índice — só as tabelas (`*/metrics.md`, `*/gate.md`).

## Onde está (2026-11-29)

- Branch `arena/10d1216f-emulator-vga` (etapa 1 da guarda espacial — ver abaixo). Base: `main` em `3cb82a6`.
- `npm run check:all` = **669 verificações / 11 suítes**, todas verdes. `tsc --noEmit` limpo, `vite build` limpo.

### Etapa 1 — guarda espacial (RF01–RF06)

O problema: o vídeo do X-Fusion 1.3 (02:40–03:23) mostrou a agente **40 s (≈350 ticks) pulando e atirando no canto superior esquerdo da sala pós-túnel sem nunca ficar parada**. O sentinela de travamento mede *parada*; ela estava em movimento contínuo, então nenhuma escada de escape engatava.

- `src/lib/spatialGuard.ts` — módulo **puro** (sem DOM/emulador/WRAM): detector de ciclo espacial (célula revisitada em janela deslizante, sem ganho líquido, com eixo vertical), penalidade regional com cooldown, degrau (pulo curto → inversão), sonda de aberturas no piso, orçamento de pulo/tiro, classificação de fase (MENU/CUTSCENE/EXPLORE/ESCAPE).
- `src/lib/localVisionAI.ts` — integração: alimenta o detector, abre a **recuperação** (fase DESCEND desce ao piso, fase SWEEP varre o piso na direção da abertura — **sem pulo e sem tiro**), detecta o poço vertical e respeita o veto de lava.
- `scripts/spatialGuardCheck.ts` — 69 verificações puras sobre RF01–RF06 e contra-exemplos. `scripts/spatialSim.ts` — simulação da sala pós-túnel com grade em blocos e o `LocalVisionAgent` real: **10 verificações** (alcança o poço em <15 s, sem ciclo vertical, sem tiro contínuo).
- **Cópias leves**: `scripts/standaloneSpatialGuard.snippet.js` + `scripts/syncStandaloneSpatialGuard.mjs` injetam a MESMA regra em `public/standalone.html` e no template de `src/lib/githubExport.ts`; `scripts/standaloneGuardCheck.ts` (25 verificações) confere que o texto é idêntico, que o JS compila e que a guarda está ligada no laço. CI roda `syncStandaloneSpatialGuard.mjs --check`.
- **Observabilidade**: painel "Guarda espacial" na UI (`EmulatorPlayer.tsx`) com estado, sala, modo normal/recuperação, direções penalizadas e as últimas trocas de estratégia (`navTrace`).
- **RF02 (porta esquecida na virada de fase)**: `forgetLockedDoors()` roda em qualquer virada de fase global — na fuga com contador a porta trancada na exploração azul é a rota de saída.
- Recurso novo na UI: **`Gravar IA jogando`** (`src/lib/screenRecorder.ts`) — um clique abre o `MediaRecorder` sobre o canvas do jogo **e** liga a IA; o clique seguinte para o vídeo e a UI **pergunta** se deseja salvar (`Salvar vídeo` / `Descartar`, com preview). Grava **na janela** (sem seletor de tela, sem fullscreen); a IA não é pausada ao parar o vídeo; teto de 15 min porque o blob vive na RAM da aba.
- **Por que o botão "não aparecia" no Chrome** (relato do usuário, 2 achados): o `index.html` trocava a página pela cópia leve por temporizador em qualquer host `*.github.io` (e, em carga fria do Vite, também no dev) — e a cópia leve não tinha gravador nenhum. Agora (a) o fallback só roda se o React **não** montou depois de até 2,5 s, só quando a página ainda é o `index.html` de origem, e escolhe por `fetch` entre `./standalone.html` (deploy) e `./public/standalone.html` (servidor do repositório bruto — o caminho antigo dava 404 no Pages); (b) a cópia leve ganhou o mesmo botão: `public/standalone.html` é gerado de `scripts/standaloneRecorder.snippet.js` por `npm run sync:standalone`, e `recorderCheck.ts` §H roda as puras das **duas** implementações lado a lado (73 verificações).
- Portão §12 na sessão de 25 min: **PASS** (11 salas · 232 ticks presos · 1,95 ms/decisão). Sessão-base (código antigo): **FAIL** (3 salas · 9.221 ticks).
- Portão **R3–R5 (modo fuga) com prova de ROM**: **PASS** nas duas janelas forçadas — timer de 45 s: 25 ticks presos máx.; timer de 150 s: 72. Antes da regra atual: **228 ticks apertando LEFT em x=37**, o print do usuário reproduzido na ROM.

## Como re-verificar (4 comandos, ~1 min)

```bash
npm run check:all                                    # suítes puras + simulações
npm run check:recorder                               # só as regras da gravação (73 verificações, sem navegador)
npm run check:standalone                             # cópia leve em dia com o snippet? (npm run sync:standalone se falhar)
npm run check:spatial                                # a guarda espacial pura (69 verificações)
npm run check:spatial-sim                            # a simulação da sala pós-túnel (10 verificações)
npm run check:standalone-guard                       # a guarda espacial nas cópias leves (25 verificações)
npm run check:playtest                               # 5 min de jogo real + portão (exit != 0 se regredir)
node playtest/analyze.mjs playtest/out2              # re-genera métricas/portão de uma sessão salva
GAME_MINUTES=4 SNAPSHOT_EVERY=0 OUT_DIR=playtest/out4 FORCE_COUNTDOWN_AFTER=400 FORCE_COUNTDOWN_SECONDS=45 \
  npx tsx playtest/aiPlaytest.ts && node playtest/analyze.mjs playtest/out4   # modo fuga no ROM real
```

Playtest completo (25 min, ~170 s de relógio): `OUT_DIR=playtest/out2 GAME_MINUTES=25 SNAPSHOT_EVERY=1800 npx tsx playtest/aiPlaytest.ts`.
Precisa de `npm i --no-save romdev-core-host@0.14.1 romdev-platform-snes@0.12.2` (não são dependência do app).
**Não rode os 25 min para checar um reparo pontual** — o probe de 5 min usa o mesmo portão com limiar escalado.

## As 12 causas, uma linha cada (mecanismo → onde vive)

| # | causa do travamento / do mau comportamento | mecanismo | casa |
|---|---|---|---|
| 1 | detector se anulava (re-ancorava em qualquer Δy; fuga zerava a própria evidência) | `StuckSentinel` (ganho só horizontal; pouso novo exige corredor; **parada no ar conta**) | `src/lib/actionGuardian.ts` |
| 2 | inversão de direção sem memória, e o estado de veto nunca decaía | `EscapeLadder` de 5 degraus **em ciclo** (`NUDGE→REVERSE_PUSH→SWEEP→MAP_READ→BLOCK_ROOM`) | idem |
| 3 | nenhuma aposta tinha orçamento; `secretPaths.clear()` apagava o `tested` | `HypothesisLedger` (3 vidas, escopo de sala) + `sealCurrentRoom`/`unbreakableGates` | idem + `localVisionAI` |
| 4 | um tamanho de pulo só + piso de 90 ms na UI | `JumpModulator` (frames por vão, corta em `neededPx`) + `AI_TICK_MIN_MS=17` | idem + `emulatorBridge` |
| 5 | munição na porta era chute (SELECT aleatório eterno) | `SlotDriver` (teto por casa do HUD, gira até bater, `gaveUp`) | idem |
| 6 | parasita X absorvido sem prova de abate | `PreyChaser` (lock-on, abate provado no ponto, `SWEEP_LOOT` limitado) | idem |
| 7 | custo de FPS: `getState()` + PNG + varredura rw×rh por quadro | cache de RAM 90 ms, `drawImage`, bordas só, bomba de rAF com trava/backoff | `emulatorBridge.ts`, `localVisionAI.ts` |
| 8 | inventário do prólogo de Ceres lido como "todas as habilidades" ligava rotas falsas | `inventoryTrusted`/`inventoryIssue` (inclui "14/16 hab. com 99 HP") | `snesWram.ts` |
| 9 | spawn na sala nova empurrando o batente de entrada → re-disparava a porta (240 flips) | `entryCalm` (veto de chegada) + ban do **par** de salas no alvo **e** nas portas da sala | `localVisionAI.ts` |
| 10 | ida-e-volta pela sala contava como progresso (amplitude ≠ saldo) | `oscillating`: 8+ inversões vs amostra atrasada, latch do corredor (`roomXMin/roomXMax`) | `actionGuardian.ts` |
| 11 | prazo da porta nunca vencia (`=== 120` + reset ao piscar o sensor) | `DoorAttemptBudget` (`>=` com trava por porta, janela de tolerância de 8 ticks) | idem, usado em `localVisionAI` |
| 12 | **fuga com contador**: sem objetivo ela ia para dentro; `locked` apagava a rota de saída; as defesas anti-vaivém viravam o vaivém; e \"sair da sala que explode já basta, pare\" (regra errada) parou ela 228 ticks no batente | `escapeOriginRoom` + rota BFS em grafo permissivo (`ignoreLockedDoors`) + `escapeFulfilled` (parar só em casa **ou** sem porta legal) + flag reavaliada todo tick com replano na transição + `blastDoorKeys` filtrando a porta na camada de movimento + `capStep=2` e mapa fechado sob `TIME` | `localVisionAI.ts` + `EscapeLadder` |

## Ainda não provado (não vender como pronto)

- **A explosão em si.** O harness injeta o contador (`FORCE_COUNTDOWN_AFTER` → `$7E:0943`/`$0947`/`$0946`) e prova a **reação** do agente; explode a sala é rotina do jogo, que a janela do playtest nunca dispara sozinha.
- **`SlotDriver` numa porta verde/amarela real**: SELECT em 0,1 % dos ticks — nenhuma porta dessas apareceu na janela. Coberto por teste unitário, **não** por prova de ROM.
- **`githubExport.ts`**: embute uma cópia minificada do laço de IA que **não** recebeu o `actionGuardian.ts` e não tem suíte própria. Documentado no cabeçalho do arquivo. A **guarda espacial** foi levada para lá (e para o `standalone.html`) por snippet + script de sync + suíte própria — mas as duas cópias continuam divergindo do app em outras coisas (gravador, `actionGuardian`), então o risco de "funciona no app, sumiu na cópia" NÃO está zerado; está reduzido a uma regra por vez.
- **Três implementações do app** (`src/`, `public/standalone.html`, template em `src/lib/githubExport.ts`). A gravadora foi levada para as duas primeiras; o `githubExport` **não** tem o botão da gravadora. O `standalone.html` já veio atrasado em relação ao template (11 linhas de lógica de IA diferentes: `isG`, `dangerCells` por dano, `grounded`).
- **A guarda espacial no app está integrada, mas a SUA suíte é de geometria, não de ROM**: a simulação `spatialSim.ts` usa uma grade em blocos feita à mão a partir do vídeo, não a sala real do ROM. O portão §12 do playtest real passa, e a recuperação disparou em jogo real, mas **a sala pós-túnel do X-Fusion não foi alcançada nesta sessão de playtest** — o caminho até lá é longo e depende da rota do prólogo.
- **\"X-Fusion\"** é suposição do repositório; o cabeçalho do ROM é `SNESFOREVER.COM.BR`. Constantes de sala/POV vieram da leitura de WRAM desta ROM.
- CI no runner real: nos dois jobs do PR #16 passaram — `suites` (33 s: `tsc`, `check:all`, `build`) e o **canário de playtest** (45 s: `npm i --no-save romdev-*` + `check:playtest`), que até aqui nunca tinha rodado em runner. Continua `continue-on-error` por decisão (dependência não declarada), não por medo.
- **Gravação de tela**: coberta por regra pura + um `MediaRecorder` falso (`scripts/recorderCheck.ts`, §H garante que app e cópia leve decidem igual); o `check:standalone`/§H é checagem **estática** do HTML — ela prova que o botão e o bloco existem e batem com o snippet, não que o clique funciona no navegador; o CI não tem runner de navegador, então o clique real (permissão, codec do Safari, preview do `<video>`) não foi executado. **Áudio não entra** de propósito: o núcleo toca num AudioContext próprio e injetar um `MediaStreamAudioDestinationNode` nele é frágil demais para o ganho.
- 735 ticks na mesma sala na sessão final são a luta do Draygon: isentados no portão e no `EscapeLadder` **só** por chefe (isentaria \"inimigo vivo\" qualquer, escondia o bug original).

## Arquivos que importam

`src/lib/actionGuardian.ts` (puro, ~1.150 linhas, sem import de DOM) · `src/lib/localVisionAI.ts` (~8,1k linhas, o laço; fuga = `escapeFulfilled`/`escapeOriginRoom`/`blastDoorKeys`) · `src/lib/snesWram.ts` (leitura validada) · `src/lib/emulatorBridge.ts` (pump/caches) · `src/components/EmulatorPlayer.tsx` (botões de gravação + painel "Guarda de ação") · `scripts/guardianCheck.ts` (87 verificações, seções A–K) · `scripts/mapAgentSim.ts` (158 verificações, §M = fuga com contador) · `src/lib/spatialGuard.ts` (guarda espacial pura) · `scripts/spatialGuardCheck.ts` (69 verificações, RF01–RF06) · `scripts/spatialSim.ts` (10 verificações, simulação da sala pós-túnel) · `scripts/standaloneSpatialGuard.snippet.js` + `scripts/syncStandaloneSpatialGuard.mjs` + `scripts/standaloneGuardCheck.ts` (25 verificações, a guarda nas cópias leves) · `src/lib/screenRecorder.ts` (regras da gravação + o gravador; a tela vem de `findGameCanvas()` em `emulatorBridge.ts`) · `scripts/standaloneRecorder.snippet.js` + `scripts/syncStandaloneRecorder.mjs` (o mesmo botão na cópia leve: editar o snippet e rodar `npm run sync:standalone`, nunca editar `public/standalone.html` à mão) · `playtest/{aiPlaytest.ts,analyze.mjs,control.ts,probe.ts}` · `playtest/RELATORIO-IA-25min.md` (diagnóstico completo, §1–§15).
