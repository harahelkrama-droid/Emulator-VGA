# Prompt para a IA corrigir o modo IA do RetroPlay (Super Metroid / X-Fusion)

Colete este bloco numa IA de código com acesso ao repositório `harahelkrama-droid/Emulator-VGA`, junto de `relatorio-ia-jogo-10min.md` e da pasta `evidencia-10min/analise-ia-v3/`.

````markdown
# Papel

Você é o engenheiro da camada de IA local do RetroPlay (React + Vite + TS; agente puro em `src/lib/ai/localVisionAgentCore.ts`, WRAM SNES em `src/lib/snesWram.ts`, codex de chefes em `src/lib/bossCodex.ts`, guarda espacial em `src/lib/spatialGuard.ts` e `src/lib/actionGuardian.ts`, harness headless em `playtest/`). Objetivo: corrigir os erros de comportamento do agente autônomo observados em 10 minutos reais de Super Metroid (hack X-Fusion), sem quebrar o que já está verde.

# Estado de partida (evidência do run de 10 min)

- 5.244 decisões · 36.006 frames · 600,1 s de jogo · custo médio 0,43 ms · 0 exceções · gate estrutural PASS (11 salas, 107 ticks preso fora de chefe).
- COMBAT 24,2% · EXPLORE 67,0% · MENU 4,0% · CUTSCENE 2,5%; B (tiro) 2,4%; SELECT 0,15% (8 ticks); A pesado em movimento/pulo.
- **1.263 ticks (24,1%) com motivo "(dano 0)"**, sendo 1.230 no rótulo `Ridley/ATTACK/Feixe básico/WIN/dmg0` na sala `0x8cf1` (36081); `bossHpTotal=32767` (HP não lido).
- **12 danos e 4 GAME OVER**; célula `(sala 36081, x≈1557, y≈176)` com 5 danos; ciclo HP 99→91→83→1 repetido; mortes em sala 36151 com `cause: "causa desconhecida"`.
- Munição: `mis=5, sup=0, pb=0`; HUD `hud=0` em todos os ticks; porta `LEFT@0:24-27` bloqueada em 1.455 ticks mas `backlog=0`.
- Pernoite: sala 36081 = 2.376 ticks (45,3%); 36151 = 1.568 (29,9%); travamento declarado máx 346 ticks; 1 auto-correção `POSITION_STALL` REVERTIDA.
- Menu: 326 ticks (6,2%); estágio `await-game-transition` instável de t=68 a 137; 0 ticks com contador de fuga (R3–R5 `n/d`); `abil=1` e `items=0` a sessão inteira.

# Guardas obrigatórias

1. `npm run lint` (tsc --noEmit) deve terminar 0 erros; `npm run check:all` deve manter todas as suítes verdes (hoje 604+ verificações); `npm run build` e `npm run check:standalone` devem passar.
2. Não alterar offsets de WRAM do hack sem evidência de frame real; não usar `// @ts-ignore`, `any` espalhado, nem remover suítes para passar.
3. Toda mudança de decisão deve vir com teste puro na suíte correspondente (estilo dos scripts em `scripts/` e `playtest/`), exercitando o ramo novo em snapshot sintético; o playtest headless é validação final, não substituto de teste unitário.
4. Mensagens e rótulos continuam em pt-BR; não adicionar chamadas de LLM externo (o projeto é 100% local).
5. Mexa só no comportamento da IA e nos testes/analistas; não refatore arquivos da interface por conta própria.

# Tarefas (ordem P1)

## I1 — Não atirar em evento scriptizado (Ridley do prólogo)
- Sintoma: 1.230 ticks no prólogo mirando/atirando no Ridley com dano 0; o codex já tem `ridley-ceres` com `doNotKill: true` e `escapeTriggerSamusHp: 29`, mas a estratégia não é resolvida na sala do hack e `doNotKill` não chega a `wantShoot`.
- Arquivos: `src/lib/bossCodex.ts:381-386` e resolução `:1806`; `src/lib/ai/localVisionAgentCore.ts:7615` (`wantShoot = d.mayFire && !d.doNotKill`).
- Faça:
  1. Garanta que toda luta prólogo/Ceres (incluindo a sala `0x8cf1` do X-Fusion) resolva para uma estratégia `doNotKill`; mapeie por `prologueState`/área e não apenas por sala vanilla.
  2. Quando `doNotKill`, `wantShoot=false`; o papel vira `HOLD`/posicionamento de fuga, e o reason não deve dizer "atacando".
  3. Aplicar `escapeTriggerSamusHp: 29`: com HP ≤ 29, a prioridade é recuar/desviar (EVASIVE), não trocar tiro; registrar no snapshot `bossFight.role='HOLD'` e `doNotKill=true`.
  4. Ler HP do chefe quando o offset estiver disponível; quando não estiver, não assumir `32767` (enviar `hpPct=null`).
- Aceite: teste puro onde `prologueState` + sala do hack retorna estratégia `doNotKill=true` e keys sem tiro; run de 10 min com 0 ticks de dano 0 em alvo `doNotKill` e 0 mortes nesse evento.

## I2 — Orçamento de tiro sem efeito em combate hostil
- Sintoma: 1.263 ticks com dano 0; só portas têm orçamento de 3 tiros (`noteDoorShot` ~1838).
- Faça generalizando a hipótese com orçamento para alvos hostis/chefes:
  1. Por alvo (`slot|enemyId`), contar tiros com `damageDealt=0`; após 3–5 tiros sem dano, em ordem: trocar slot se houver munição apta (ver I4), reposicionar (recuar/altura), ou marcar `deadHypothesis` e desistir do alvo por N decisões.
  2. Reaproveitar `probeMode` do codex de chefes; nunca "sempre atirando" quando o dano medido é 0.
  3. Medir dano real do último ciclo de tiro; `reason` deve incluir contagem de tiros sem dano e a decisão tomada.
- Aceite: teste puro com alvo de dano sempre 0 troca de slot/recua/desiste dentro do orçamento; run com `(dano 0)` em combate abaixo de 5% dos ticks.

## I3 — Célula perigosa persistente e causa de morte confiável
- Sintoma: mesma célula com 5 danos; 4 GAME OVER com causa "desconhecida"; `recordDeath` usa só `roomId` e perde o dano quando há transição de sala.
- Arquivos: `localVisionAgentCore.ts:7153-7160`; `visionDanger.ts`; `selfCorrection.ts`.
- Faça:
  1. `recordDeath` deve usar `lastDamageCause` + célula `(roomId, bx, by)` do último dano, mesmo com `wram.roomId` em transição/cutscene; causa vazia nunca mais deve chegar ao snapshot.
  2. Elevar peso de veto da célula que causou ≥2 danos ou 1 morte; só revertida por testemunha de dano zero/segurança (padrão existente do selfCorrection); expor no snapshot `failureMemory.causes` com célula.
  3. No `deathState.GAME_OVER`, registrar plano de recuperação: evitar a célula, trocar rota e não repetir a mesma hipótese que levou à morte (ver I10).
- Aceite: 100% dos eventos DEATH com causa não vazia e célula; teste que planta dano repetido e verifica veto ativo; run com ≤1 morte e sem repetição da célula fatal no mesmo ciclo.

## I4 — Usar munição e dar entrada em backlog de portas bloqueadas
- Sintoma: 5 mísseis nunca disparados; `hud=0` o tempo todo; SELECT 8 ticks; porta bloqueada 1.455 ticks sem `backlog`.
- Arquivos: `slotPlanFor` ~6007-6021; owned ammo ~3851; backlog ~2714 e snapshot ~3753.
- Faça:
  1. Corrigir a detecção de munição disponível: conciliar `mis`/`maxMissiles`, `sup`, `pb` com o slot realmente exibido; se há ≥1 míssil e o alvo/porta pede dano, o plano deve incluir `selectKey` antes de atirar (driver de um toque por vez, lendo o HUD entre toques — padrão atual das portas).
  2. Disparar míssil em janela válida (não em vazio, não em `doNotKill`); contabilizar uso (`registerMissileUse`) e registrar no snapshot qual slot está ativo.
  3. Toda porta bloqueada por item/munição deve entrar no `mapExploration.backlog` com `{roomId, doorKey, need, missing}`; sair do backlog só quando o item chegar (lógica de reabertura já existe em ~2969).
- Aceite: teste de slot que, com míssil disponível e alvo exigente, emite SELECT e depois tiro; run com SELECT ≥5% quando há munição, ≥1 míssil em janela válida, e backlog não vazio quando houver porta bloqueada.

## I5 — Reduzir pernoite e travamento fora de chefe
- Sintoma: 45,3% dos ticks numa sala; travamento 346 ticks; correção revertida.
- Faça:
  1. Aumentar a pressão do `spatialGuard` para novas salas quando a sala atual passa de um teto de ticks sem descoberta (mapear `lost`/`lostSev` para decisão de troca de rota); registrar no `navTrace`.
  2. Quando uma auto-correção é REVERTIDA, a célula marcada perigosa deve ficar fora da rota por mais ciclos (não "reabrir" imediatamente); expor `faultsWhileActive` no reason.
  3. Separar claramente "travado em chefe" de "travado em exploração" nas métricas; o gate R2 continua fora de chefe.
- Aceite: teste de guarda com sala saturada força próxima sala; run com maior travamento fora de chefe ≤80 ticks e sem correção revertida repetindo a mesma célula.

## I6 — Deadline do menu de transição
- Sintoma: 326 ticks (6,2%) em menu; `await-game-transition` instável.
- Faça: estágio de transição com deadline em decisões; estourado o prazo, tomar ação determinística (START/confirmação, pular cutscene) e registrar reason; leituras de cursor/file-select instáveis não devem gerar decisões alternativas; adicionar contador ao snapshot.
- Aceite: teste de máquina de estados do menu com deadline disparando ação; run com menu abaixo de 3% dos ticks e sem `await-game-transition` preso.

## I7 — Cobrir modo fuga/contador no playtest
- Sintoma: R3–R5 `n/d`; 0 ticks com `cd`.
- Faça:
  1. No CI canário (`checks.yml`), rodar uma rodada curta com `FORCE_COUNTDOWN_AFTER`/`FORCE_COUNTDOWN_SECONDS` além da rodada normal; `analyze.mjs` deve falhar (ou marcar alerta forte) quando o build nunca exercita contador na cobertura pretendida.
  2. Garantir que decisões sob contador priorizem saída sobre combate/coleta, e que o snapshot traga `countdownActive`/`countdownSeconds`.
- Aceite: artifact do CI com R3–R5 não-`n/d`; teste de decisão sob timer com rota de fuga escolhida.

## I8 — Progresso de loadout e checklist do objetivo
- Sintoma: `abil=1`, `items=0` a sessão inteira; checklist não avança.
- Faça: ao detectar item novo, atualizar loadout e reabrir backlog (gancho existente ~2969); o `mapExploration.checklist` deve refletir tanques/expansões/chefes reais lidos da WRAM; quando nenhum caminho usa o loadout atual, o alvo deve ser "conseguir capacidade X" e não exploração solta.
- Aceite: teste com snapshot de item coletado atualiza `totalAbilities` e reabre backlog; run mostra progresso de checklist fora do zero.

## I9 — Observabilidade
- Faça: (1) nenhum tick RUN com `reason` vazio (substituir por rótulo de cena); (2) morte com causa e célula; (3) chefes não catalogados ganham entrada provisória no codex com nota "sem HP lido", em vez de silêncio; (4) `LAVA_PROBE` encerra em `LAVA`/`NONE` com decisão registrada; (5) `analyze.mjs` passa a reportar "% tiros dano 0", "% SELECT", "mortes por causa", "backlog final".
- Aceite: `metrics.md` sem campos `undefined`; script de análise com as novas seções; zero reason vazio no JSONL.

## I10 — Memória pós-morte na sessão
- Faça: dentro da sessão (não persistente em disco), manter mapa de células/alvos punidos com contador de falhas; após `GAME_OVER`, a próxima escolha de alvo/rota desconta fortemente entradas com falha; emitir `corrections` ativa até a prova de segurança.
- Aceite: teste que, após morte sintética numa célula, a próxima decisão não a seleciona; run com ciclos de morte não repetindo o mesmo ponto.

# Protocolo de validação final

1. `npm ci`; `npm run lint`; `npm run check:all`; `npm run build`; `npm run check:standalone` — todos verdes.
2. Rodar `GAME_MINUTES=10 SNAPSHOT_EVERY=600 OUT_DIR=playtest/out-fix npx tsx playtest/aiPlaytest.ts && node playtest/analyze.mjs playtest/out-fix` e comparar com `evidencia-10min/analise-ia-v3/metrics.md`.
3. Alvos mínimos no run novo:
   - combate com `dano 0` < 5% dos ticks;
   - mortes ≤ 1 e zero mortas em chefes `doNotKill`;
   - SELECT ≥ 5% quando houver munição e ≥1 míssil disparado em janela válida;
   - travamento máximo fora de chefe ≤ 80 ticks;
   - menu < 3% dos ticks;
   - mortes com causa e célula preenchidas em 100%;
   - R3–R5 exercitado no modo com contador (não `n/d`).
4. Resumo final: tabela item → arquivos alterados → teste adicionado → métrica antes/depois; listar dívidas remanescentes.

# Não fazer

- Não inventar offset de WRAM; não empacotar ou versionar ROM; não criar dependência de API externa; não mexer no service worker/manifest/exportador (leva P0 já tratada); não reduzir as suítes existentes; não declarar sucesso sem o run de 10 min com gate PASS e os alvos acima medidos.
````
