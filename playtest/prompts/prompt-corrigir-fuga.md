# Prompt para corrigir o modo fuga/contador do RetroPlay

Colete com `relatorio-fuga-contador.md` e a pasta `evidencia-10min/modo-fuga-contador/` (gate, métricas, eventos e análise de ping-pong) ao lado do repositório `harahelkrama-droid/Emulator-VGA`.

````markdown
# Papel

Você corrige o **modo fuga com contador** (auto-destruição) do agente local do RetroPlay (`src/lib/ai/localVisionAgentCore.ts`, runner `playtest/aiPlaytest.ts`, análise `playtest/analyze.mjs`, cenários `playtest/runScenarios.ts`). O gate atual passa R3–R5 por critérios fracos; a fuga real ainda oscila e nunca registra chegada. Não mexa em suítes verdes nem em offsets de WRAM sem frame de prova.

# Evidência do run com timer (270 ticks, 45 s)

- R3 PASS (11 ticks preso, limite 90) · R4 PASS (0 START) · R5 PASS (alvo rotulado em 100%) · GATE PASS · 0 mortes na janela, HP 99.
- Mas: 6–7 cruzamentos `35771 ⇄ 35709`; 0 ticks com “sala de origem alcançada”; alvo `fuga do contador · voltar à sala 0x8b5a` repetido os 270 ticks; B em 66 ticks; R2 subiu 107→117 (limite 120); danos totais 12→14.
- Arquivos de prova: `events.jsonl`, `metrics.md`, `analise-ping-pong.txt` em `evidencia-10min/modo-fuga-contador/`.

# Guardas

1. `npm run lint`, `npm run check:all`, `npm run build`, `npm run check:standalone` devem continuar verdes; não apague suíte nem use `@ts-ignore`/`any`.
2. Toda correção de decisão recebe teste puro (estilo `scripts/*.ts`/`playtest/`); o run com timer é validação final, não substituto de teste.
3. Mensagens em pt-BR; sem API externa; não versionar ROM/save states binários no Git.

# Tarefas

## F1 — Acabar com o ping-pong A⇄B sob o contador
- Evidência: 6–7 idas e voltas pela mesma porta em 270 ticks; `registerRoomBounce`/`applyBounceBan` não inibiram a rota com `countdownActive`.
- Faça: quando o timer está ativo, a aresta usada em duas idas e voltas (A→B→A→B) entra no veto da fuga imediatamente; o alvo não deve reabrir a porta de retorno enquanto `wasTimedEscape`; registrar no `navTrace` cada veto de bounce e a rota escolhida no lugar.
- Aceite: teste puro que, após dois pares pela mesma porta sob `countdownActive`, o alvo de fuga não usa aquela aresta; run com timer com ≤1 cruzamento de retorno à sala de origem após a saída.

## F2 — Registrar e expor a “fuga cumprida”
- Evidência: `escapeFulfilled` nunca true; nenhum tick com rótulo de chegada; `escapeHoldTicks` não subiu.
- Faça: (1) revisar `escapeFulfilled` (2648): porta com destino ainda não mapeado não deve reprovar a saída quando não há outro caminho; (2) quando fora da sala de origem com rota válida, marcar `escapeReachedHome`, preencher `escapeHoldTicks` no snapshot e usar o rótulo “fuga do contador · sala de origem alcançada”; (3) diferenciar “alcançou a casa” de “segurando posição a caminho” no `deathState`/`mapExploration`.
- Aceite: teste sintético fora da origem retorna fulfilled e emite hold; run com timer com ≥60% dos ticks fora da origem com sinal de chegada quando o grafo permite.

## F3 — Endurecer R3–R5 no analisador
- Evidência: R3 ignora oscilação entre salas (zera ao atravessar); R5 só confere o rótulo; não há medida de progresso.
- Faça em `playtest/analyze.mjs` (e em `aiPlaytest.ts` se faltar dado):
  1. R3 ampliado: contar também “ida e volta pela mesma porta” como travamento; limite para cruzamentos repetidos sob timer (ex.: ≤1 retorno não-produtivo).
  2. R5: além do rótulo, exigir progresso — pelo menos uma mudança de sala em direção não retrógrada e % de ticks com tecla direcional; registrar `escapeHoldTicks` e `escapeReachedHome` no resumo.
  3. Nova R6 (não bloqueante primeiro, depois gate): chegada à sala segura quando `navStartRoomId` existe; ticks parados na porta de retorno sob contador.
- Aceite: `metrics.md` da fuga com seção de oscilação e chegada; run anterior (falho em F1/F2) reprovado nos critérios novos.

## F4 — Não gastar ação de ataque sob contador sem alvo iminente
- Evidência: B em 66 ticks durante EXPLORE na fuga; confirmar no mapeamento se B é tiro ou pulo pelo `wram.controls`; se for tiro, a cadência de combate deve ceder à fuga (já existe `suppressRedDuringAlarm`, mas não cobre todos os ramos).
- Faça: sob `countdownActive`, somente disparar com alvo hostil que bloqueia a rota (inimigo na soleira) ou no `doNotKill` permitido pelo codex; caso contrário priorizar movimento/pulo; adicionar ao snapshot qual tecla foi emitida e por quê (campo curto `keysReason`).
- Aceite: teste com alvo fora da rota não emite tiro sob timer; run com B/tiro ≤5% dos ticks de fuga e somente sobre inimigo na trajetória.

## F5 — Cobrir o timer em contexto real (save state de fuga)
- Evidência: injetar no prólogo (tick 300) deixa o grafo vazio; `playtest/scenarios/README.md` prevê `escape_*.state`, mas não há estados.
- Faça: (1) adicionar ao runner um cenário `escape_*.state` que carrega uma sala já explorada com saída conhecida e aplica o timer; (2) a validação exige mudança de sala para fora da origem e sobrevivência, além do que o README já pede; (3) documentar como exportar o `.state` (passo já existe no README) sem versionar o binário.
- Aceite: `npm run check:scenarios` executa o cenário de fuga e o artifact R3–R5 não fica `n/d`.

## F6 — Comportamento no fim do contador (explosão/continue)
- Evidência: após os 270 ticks o timer some; nada exercita a chegada a zero ou a rotina de continue/explosão.
- Faça: estender a injeção com `FORCE_COUNTDOWN_TO_ZERO=1` (contagem até 0 e flag de explosão no snapshot); agentes sob zero devem priorizar continue/seguro, não combate; analisador registra eventos `DEATH/EXPLOSION` separados de morte comum.
- Aceite: teste da transição timer→zero com decisão de continue; `events.jsonl` distingue causa de explosão de dano comum.

## F7 — Não deixar o R2 na marcação durante runs com timer
- Evidência: R2 107→117 (limite 120) e travamento declarado 346→264 com a injeção.
- Faça: separar no analisador o travamento normal e o travamento sob timer (não misturar no R2 geral); ajustar cadência/planning para que a fuga não consuma a cota de travamento da exploração; garantir margem (R2 ≤100 em run com timer).
- Aceite: run com timer com R2 ≤100 e travamento declarado medido separado.

## F8 — Alvo de fuga com orçamento e progresso
- Evidência: “voltar à sala 0x8b5a” repetido 270 ticks; fallback sem BFS não atualiza porta nem desiste.
- Faça: todo alvo de fuga sem progresso (sem nova sala por N ticks) troca de porta candidata e marca a tentativa no ledger; sem candidata, registra `blockedByBlast` e escolhe a saída geométrica mais distante da origem; nunca repetir a mesma porta-candidata em sequência sob timer.
- Aceite: teste de alvo sem progresso troca de candidato e registra tentativas; run com timer sem alvo idêntico por mais de ~60 ticks consecutivos sem mudança de sala.

# Protocolo de validação final

1. `npm ci`; `npm run lint`; `npm run check:all`; `npm run build`; `npm run check:standalone` verdes.
2. Run normal: `GAME_MINUTES=10 npx tsx playtest/aiPlaytest.ts` → GATE PASS sem regressão (mortes, dano 0, SELECT conforme o prompt geral da IA).
3. Run de fuga: `FORCE_COUNTDOWN_AFTER=300 FORCE_COUNTDOWN_SECONDS=45 GAME_MINUTES=10 npx tsx playtest/aiPlaytest.ts && node playtest/analyze.mjs playtest/out-escape`, comparando com `evidencia-10min/modo-fuga-contador/`.
4. Alvos mínimos: ≤1 retorno não-produtivo à origem; chegada sinalizada quando rota existe; tiros sob timer ≤5% e só em alvo da rota; R2 ≤100; novo R6/oscilação presente no relatório; cenário `escape_*.state` executando no `check:scenarios`.
5. Resumo: item → arquivo/função alterados → teste adicionado → métrica antes/depois; liste dívidas remanescentes.

# Não fazer

Não criar LLM externo; não versionar ROM/`.state`; não enfraquecer os critérios anteriores para passar; não alterar offsets de WRAM do hack sem prova de frame; não misturar correção de UI (leva P0) nesta leva.
````
