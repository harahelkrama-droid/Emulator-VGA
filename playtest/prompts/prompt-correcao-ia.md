# Prompt pronto para corrigir os erros do RetroPlay (Emulator-VGA)

Colete o bloco abaixo em uma IA de código (Codex, Claude Code, Gemini CLI, etc.) com acesso ao repositório `harahelkrama-droid/Emulator-VGA`. O relatório `relatorio-playtest-10min.md` e a pasta `evidencia-10min/` devem estar disponíveis junto como anexo/contexto.

````markdown
# Papel

Você é um engenheiro full-stack trabalhando no repositório React + Vite + TypeScript "RetroPlay" (emulador SNES/GBA com IA local, sem API externa). Objetivo: corrigir os erros do playtest de 10 minutos, em ordem de prioridade, SEM quebrar o que já está verde.

# Contexto do projeto

- Stack: React 19, Vite 8, TypeScript 7, Tailwind 4; núcleo do emulador via EmulatorJS (CDN), IA local em `src/lib/ai/localVisionAgentCore.ts` (puro) + loop em `src/ai-player.js`; saves em IndexedDB (`src/lib/saveDb.ts`); exportador standalone/ZIP em `src/App.tsx` + `src/lib/githubExport.ts` + `src/lib/zipBuilder.ts`.
- Comandos de qualidade (todos devem continuar verdes no fim):
  - `npm ci`
  - `npm run lint` (= `tsc --noEmit`, deve ser 0 erros)
  - `npm run check:all` (9 suítes, hoje 604 verificações OK; não reduza cobertura nem mute testes)
  - `npm run build` (app + standalone; `scripts/checkStandaloneBundle.mjs` deve confirmar bundle válido e idêntico)
  - `npm run check:standalone`
  - O canário `npm run check:playtest` usa `romdev-core-host@0.14.1` e `romdev-platform-snes@0.12.2` (ver item E14).
- Regras que não podem mudar: o agente não deve depender de chave de API; os suítes puras não podem receber stubs; não commitar ROM real (`.sfc/.smc/.gba`) no git; mensagens de UI em português (pt-BR).
- Evidência dos erros: `relatorio-playtest-10min.md` e `evidencia-10min/` (gate.md, metrics.md, summary.json, events.jsonl e screenshots).

# Restrições de trabalho

1. Antes de editar, leia os arquivos citados em cada item e preserve comentários explicativos do estilo do repo (há muitos comentários que documentam decisões); não apague contexto histórico sem motivo.
2. Faça mudanças mínimas e circuladas; um commit/lote por item (P0 → P1 → P2 → P3), com mensagem no padrão do repo (`fix: ...`).
3. Não "conserte" adicionando `// @ts-ignore`, `any` espalhado, `console.log` de debug, nem desativando suíte de teste.
4. Toda mudança de comportamento de navegação/IA precisa de verificação: se já há suíte pura correspondente, amplifique-a; se não houver, crie teste puro ao invés de depender de playtest manual.
5. Mantenha `tsc --noEmit` limpo e o bundle standalone > 20 KB de inline (validação em `src/lib/githubExport.ts`).

# Tarefas (na ordem)

## P0 — bloqueadores

### E1 — Tratamento de falha de boot do núcleo
- Arquivos: `src/lib/emulatorBridge.ts` (`webglSupported` ~93-101; gate em `mountEmulator` ~306-311; mirrors ~379-385), `src/components/EmulatorPlayer.tsx` (`retryBoot` ~276-281; botão "Tentar novamente" ~450-458; banner do rodapé ~517-520).
- Problema: hoje todo erro de boot vira a mesma mensagem genérica e "Tentar novamente" reexecuta o mesmo caminho. No caso de WebGL ausente o retry é inútil e a mensagem não ensina como ativar aceleração de hardware.
- Faça:
  1. `mountEmulator` deve classificar o erro em códigos: `webgl-missing`, `cdn-load-failed` (mirrors todos com onerror), `core-timeout` (watchdog de 45 s), `bad-format`.
  2. `webgl-missing`: NÃO mostrar "Tentar novamente"; exibir instruções práticas por plataforma (Chrome/Edge desktop: Configurações → Sistema → ativar "Usar aceleração de hardware"; Android/iOS: atualizar Chrome/Edge; WebView antigo: trocar de navegador) e um botão que abre uma checagem pública de WebGL (ex.: https://get.webgl.org/) em nova aba.
  3. `cdn-load-failed`/`core-timeout`: manter "Tentar novamente"; incluir último espelho que falhou no `onError` para o toast.
  4. Manter o watchdog e o polling existentes; não alterar o `preserveDrawingBuffer`.
- Aceite: em navegador sem WebGL, botão de retry some e a mensagem traz instrução; com WebGL presente e CDN simulado em falha, retry aparece e re-tenta; `npm run lint` e build verdes.

### E2 — Exportador ZIP não pode apontar ROM que não embala
- Arquivos: `src/App.tsx` (`handleDownloadGitHubZip` ~108-207), referência em `README.md` seção de publicação.
- Problema: `romChecks` usa HEAD/GET contra o site atual; a ROM dá 200 e entra em `gamesForZip`, mas o ZIP nunca contém `games/*.sfc`. Publicar esse ZIP em repo novo gera 404 ao clicar no cartão.
- Faça:
  1. Como o ZIP deliberadamente não inclui ROMs, o `gamesForZip` exportado deve vir vazio por padrão; se o usuário marcar/confirmar manter entradas, grave-as com campo `external: true` e a biblioteca (`src/App.tsx` leitura de `games.json`) deve tratar `external` como "ROM não presente neste pacote": esconde o cartão da biblioteca local ou desabilita "Jogar" com aviso "ROM enviada separadamente; use Abrir ROM".
  2. O toast de sucesso deve dizer explicitamente quantas entradas são externas e que os arquivos `games/` devem ser enviados fora do ZIP.
  3. Mantenha a capa baixada apenas para entradas que serão exibidas localmente; não referencie capa de entrada externa sem arquivo.
  4. Adicione um teste puro (novo arquivo em `src/lib/` ou `scripts/`) que valide: ZIP sem bytes de ROM nunca produz `games.json` jogável sem ROM; função que decide `gamesForZip` recebe o booleano "ROM embalada?" e não o status HTTP do host atual.
- Aceite: baixar o ZIP no Pages atual resulta em `games.json` vazio (ou entradas `external`) e nenhuma entrada aponta arquivo inexistente; `check:all` verde.

### E3 — Espelhos do EmulatorJS: só 1 de 3 funciona
- Arquivo: `src/lib/emulatorBridge.ts:379-385`; considere `public/vendor/` para hospedar localmente.
- Problema verificado: `https://cdn.emulatorjs.org/stable/data/loader.js` → 200; `https://cdnjs.cloudflare.com/ajax/libs/emulatorjs/3.1.0/loader.js` → 404; `https://cdn.jsdelivr.net/npm/emulatorjs@4.2.3/data/loader.js` → 404.
- Faça:
  1. Remover/substituir apenas URLs com resposta 200 real (valide com curl antes de fixar).
  2. Adicionar um teste de rede leve em CI (script em `scripts/`) que faz HEAD dos espelhos e avisa (não bloqueia) quando cair.
  3. Avaliar empacotar `loader.js` + dados do core SNES/GBA em `public/vendor/emulatorjs/` para eliminar dependência de terceiro no primeiro boot e melhorar o modo offline (ver E8); se não fizer agora, registre no README como dívida.
- Aceite: lista de espelhos sem 404; boot offline parcialmente preservado; lint/build verdes.

## P1 — qualidade da IA e da publicação

### E4 — Orçamento de tiro sem dano em alvo hostil (hoje só existe para portas)
- Arquivo: `src/lib/ai/localVisionAgentCore.ts` (veja `noteDoorShot` ~1838-1846 como padrão); dados: 1.263 ticks com "Feixe básico no head · sempre atirando · (dano 0)" na sala 36081.
- Faça: generalize a hipótese com orçamento para entidades hostis e chefes: medir dano real no alvo a cada N tiros; com dano 0 em 3+ tiros, na seguinte ordem: (a) se houver munição especial e slot trocável, pressionar SELECT e tentar o próximo slot; (b) reposicionar (recuar/altura); (c) desistir do alvo e marcar `deadHypothesis` no guarda. Reaproveite a lógica de `probeMode` do codex de chefes.
- Aceite: teste puro que, em alvo com dano sempre 0, o agente troca de slot/desiste após o orçamento em vez de atirar indefinidamente; `check:agent`/`check:bosses` verdes.

### E5 — Dano/morte repetida na mesma célula e causa "desconhecida"
- Arquivo: `src/lib/ai/localVisionAgentCore.ts` (`recordDeath` ~7153-7160); perigo em `src/lib/visionDanger.ts`, `src/lib/selfCorrection.ts`, `src/lib/spatialGuard.ts`.
- Problema: 4 GAME OVERs; HP 99→91→83→1 repetido na região x≈1557 da sala 36081; `recordDeath` usa só o `roomId`, e quando a sala muda entre o dano e o game over a causa fica "causa desconhecida".
- Faça: (1) registrar célula `(roomId, bx, by)` do último dano junto da causa; (2) veto/peso crescente na célula que causou ≥2 danos ou 1 morte, só revertido por testemunha de dano zero (padrão existente do selfCorrection); (3) `recordDeath` deve usar a célula e `lastDamageRoomId` mesmo se `wram.roomId` vier 0/transição; (4) expor causa e célula no snapshot do painel.
- Aceite: suíte que planta dano repetido numa célula e verifica veto persistente; eventos de morte passam a ter causa não-vazia em transição de sala.

### E6 — SELECT/munição nunca usados
- Arquivos: fluxo de combate e de portas em `src/lib/ai/localVisionAgentCore.ts`; `src/ai-player.js`; snapshot em `src/components/EmulatorPlayer.tsx`.
- Dados: SELECT 0,2% (8 ticks); mísseis coletados 0→5; supers/PB 0; HUD no slot 0 o tempo todo.
- Faça: decisão de troca de slot quando (a) porta exige cor vermelha/verde/amarela e slot atual é feixe, (b) feixe causa 0 dano em alvo hostil por orçamento (E4); indicar no painel "slot ativo"; não gastar míssil sem janela válida (respeitar proibições do codex de chefes).
- Aceite: cenário de simulação com porta verde e 1 super dispara SELECT antes; porta vermelha com 5+ mísseis escolhe míssil; sem gasto de munição em vazio.

### E7 — Cobertura do modo fuga/contador no portão
- Arquivos: `playtest/analyze.mjs` (R3–R5 condicionais), `playtest/aiPlaytest.ts` (`FORCE_COUNTDOWN_AFTER/SECONDS`), `.github/workflows/checks.yml`.
- Faça: o canário de CI deve rodar uma rodada curta com `FORCE_COUNTDOWN_AFTER` (ex.: 4 min + timer) além da rodada normal; `analyze.mjs` deve reportar falha se o build nunca exercitar o modo fuga na cobertura pretendida (não apenas `n/d`); manter `continue-on-error` no canário, mas registrar resultado como artifact obrigatório.
- Aceite: artifact com R3/R4/R5 não-`n/d` em pelo menos uma rodada do CI.

## P2 — robustez, offline, código morto e UI

### E8 — Service worker: não cachear ROM grande; pré-cachear assets com hash
- Arquivo: `public/service-worker.js` (`saveResponse`, `APP_SHELL`).
- Faça: pular cache de runtime para extensões `.sfc/.smc/.gba/.fig` e respostas acima de ~1 MB; estender APP_SHELL com os hashes atuais (ou injetar a lista durante o build em `scripts/embedStandalone.mjs`); cachear também os espelhos de CDN utilizados (hoje só `cdn.emulatorjs.org` está na política).
- Aceite: cache após boot não contém a ROM; navegação offline abre shell + app; `checkStandaloneBundle` intacto.

### E9 — Ícones PNG do PWA
- Arquivo: `public/manifest.webmanifest`; gerar `public/icon-192.png`, `public/icon-512.png` (e máscara segura) a partir de `app-icon.svg`.
- Aceite: manifest válido com `purpose: any` e `maskable` em PNG 192/512; Lighthouse installable sem erro de ícone.

### E10 — Remover/isolamento de `src/lib/externalAI.ts`
- Problema: 114 linhas mortas (zero imports) que citam Ollama local e Gemini externo, contrariando o "sem API".
- Faça: excluir do bundle de produção (remover arquivo, ou mover para `experiments/` fora dos `exports` e atrás de flag desativada por padrão); atualizar README se houver menção a IA externa.
- Aceite: grep não encontra referência em código de produção; bundle não inclui strings de URL externa de LLM.

### E11 — Flag de montagem do `main.tsx` só após commit do React
- Arquivo: `src/main.tsx:3-6`; fallback em `index.html`.
- Faça: setar `__RETROPLAY_VITE_MOUNTED` dentro de `useEffect` de um componente raiz (ou após `render()` com tratamento de erro), nunca antes; garantir que um throw na renderização ainda aciona o fallback standalone e a recuperação de SW/cache.
- Aceite: teste manual/simulado de bundle quebrado continua caindo no standalone; build limpo.

### E12 — Estados vazios e erro de catálogo
- Arquivo: `src/App.tsx:39-51` (fetch), `:250-260` (nav Emulador), `:322-359` (grade).
- Faça: banner de erro com "Tentar novamente" quando `games.json` falha; estado vazio explicando "Use Abrir ROM" e desabilitando nav "Emulador" sem jogos; tratar `cover` ausente sem quebrar layout.
- Aceite: catálogo vazio/falhante não mostra tela morta; navegação dá feedback visível.

### E13 — Controle touch sem vazar tecla
- Arquivo: `src/components/TouchControls.tsx`.
- Faça: `onLostPointerCapture` e `onPointerLeave` soltando a tecla; `onContextMenu={e => e.preventDefault()}`; estados `:active`/`aria-pressed`; manter mapeamento atual (A=z pulo, B=x tiro, X=a correr, Y=s, L/Q, R/e, SELECT=v, START=Enter).
- Aceite: arrancar o dedo fora do botão não deixa tecla presa; long-press não abre menu nativo.

### E14 — Dependências do harness no `package.json`
- Arquivos: `package.json`, `.github/workflows/checks.yml:40`.
- Faça: mover `romdev-core-host@0.14.1` e `romdev-platform-snes@0.12.2` para `devDependencies`; no workflow usar só `npm ci` + `npm run check:playtest`; manter README de reprodução coerente.
- Aceite: `npm ci` limpo permite rodar `check:playtest` sem `--no-save` manual.

### E15 — Observabilidade do playtest
- Arquivos: `playtest/analyze.mjs`, `playtest/aiPlaytest.ts`, `src/lib/ai/localVisionAgentCore.ts`.
- Faça: garantir `mode`/`reason` sempre preenchidos (hoje 116 ticks vazios viram `undefined`); eventos de morte carregam causa e célula; `metrics.md` ganha seções "% tiros com dano 0", "% SELECT", "mortes por causa".
- Aceite: nenhum campo `undefined` nas tabelas do analyze; gate.md inclui as novas métricas de contexto.

### E16 — Chave e validação de saves
- Arquivos: `src/lib/saveDb.ts` (`makeSaveGameKey` ~34-40), `src/hooks/useSaveStates.ts`.
- Faça: chave local usar hash curto dos primeiros bytes da ROM + nome + tamanho; registro guardar extensão/core; `loadSlot` recusa estado de core diferente com toast claro.
- Aceite: duas ROMs mesmo nome/tamanho não compartilham slots; estado SNES não carrega em slot GBA.

## P3 — legal, higiene e cobertura

### E17 — ROM fora do repositório público
- Manter `*.sfc/*.smc/*.gba` ignorados; `games.json` do Pages público vazio; README orientar "Abrir ROM" local; se for manter demo, documentar autorização de redistribuição.
### E18 — `public/service-worker.js` sem referência 404
- Remover `./public/standalone.html` do APP_SHELL (no Pages essa rota é 404); manter apenas existentes no build.
### E19 — Cobertura de UI
- Adicionar testes de componente (Vitest + Testing Library) para `App.tsx` (fetch de jogos, ZIP), `useSaveStates.ts` (overwrite slot, erro de núcleo) e `EmulatorPlayer` (classificação de erro E1); anexar ao `check:all` sem fragilizar o build.

# Protocolo de verificação final (entregar no resumo)

1. `npm ci` limpo.
2. `npm run lint` → 0 erros.
3. `npm run check:all` → número de verificações igual ou maior que o atual (604), 0 falhas.
4. `npm run build` e `npm run check:standalone` → bundle standalone válido.
5. Para itens com playtest: rodar `GAME_MINUTES=10 npx tsx playtest/aiPlaytest.ts` e anexar `gate.md`; comparar métricas-chave (salas, ticks presos, mortes, % SELECT, tiros dano 0) com `evidencia-10min/metrics.md`.
6. Resumo final: tabela item → arquivos alterados → verificação executada → resultado; listar o que ficou como dívida técnica e por quê.

# Não fazer

- Não publicar/versionar a ROM; não adicionar chave de API nem serviço externo de LLM; não remover os espelhos sem substituir por URL 200 real; não reduzir as suítes de teste para passar; não alterar offsets do WRAM do hack sem evidência de frame real (o relatório anterior já documenta calibração por paleta).
````
