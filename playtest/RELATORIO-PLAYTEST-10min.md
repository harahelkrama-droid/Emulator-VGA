# Relatório de playtest — RetroPlay (Emulator-VGA) · 10 minutos

Data: 2026-12-06 · Alvo: `harahelkrama-droid/Emulator-VGA` (Pages: `https://harahelkrama-droid.github.io/Emulator-VGA/`)
ROM testada: `public/games/Super Metroid.sfc` (4.194.304 bytes, header `SNESFOREVER.COM.BR` — hack X-Fusion)

## 1. Método (duas camadas)

1. **Jogo real de 10 minutos (headless, sem atalho)**: harness `playtest/aiPlaytest.ts` com o mesmo `LocalVisionAgent.decide()` e o mesmo `readMetroidWram()` do app, sobre núcleo snes9x WASM: `GAME_MINUTES=10 SNAPSHOT_EVERY=0 OUT_DIR=playtest/out-10min npx tsx playtest/aiPlaytest.ts` + `node playtest/analyze.mjs playtest/out-10min`. Foram 600,1 s de jogo (36.006 frames, 5.244 decisões, ~60 s de relógio).
2. **Walkthrough do site publicado no navegador**: biblioteca, modal de detalhes, boot do player, exportador ZIP/HTML, página de atualizações, service worker/cache, painéis de save e controle touch, além de rede (status HTTP de cada asset/CDN) e código-fonte (lint, suítes e build).
3. **Verificação estática**: `npm ci`; `npm run lint` (`tsc --noEmit`) OK; `npm run check:all` — **604 verificações em 9 suítes, todas OK**; `npm run build` OK (bundle principal + standalone de 565.638 bytes idêntico entre `dist/` e `public/`).

## 2. Resultado dos 10 minutos de jogo

O portão de regressão (`gate.md`) passou: **GATE: PASS**.

| métrica | valor |
|---|---|
| salas visitadas (R1, mínimo 3 em 10 min) | **11 ✓** |
| maior trecho preso fora de chefe (R2, limite 120 ticks) | **107 ticks ✓** (sala 36081, x=1576) |
| decisões / custo | 5.244 decisões · média **0,45 ms** · p95 1 ms · máx 18 ms |
| cobertura do mapa | 93% |
| modos | EXPLORE 67,0% · COMBAT 24,2% · MENU 4,0% · CUTSCENE 2,5% |
| teclas dominantes | X (correr) 57,9% · LEFT 39,1% · RIGHT 27,7% · UP 24,1% · B (tiro) 2,4% · **SELECT 0,2%** · START 1,7% |
| mortes / dano | **4 GAME OVER · 12 eventos de dano** |
| munição | mísseis 0→5 · supers 0 · power bombs 0 · item do HUD **permaneceu no feixe (slot 0)** |
| auto-correções | 1 registrada (`POSITION_STALL`) e **REVERTIDA** (não resolveu) |
| modo fuga/contador | 0 ticks com contador — R3–R5 **não cobertos** nesta janela |

Pontos fortes da sessão: saiu do título, escolheu idioma, ligou as 8 opções especiais, entrou em dificuldade Fácil sozinha; navegou por 11 salas com 93% de cobertura; zero exceções (`AGENT_THROW`) no agente; decisão barata (0,45 ms); o travamento clássico de 22 min da versão antiga não voltou.

## 3. Catálogo de erros

Severidade: **P0** impede uso/entrega · **P1** degrada a IA ou a publicação · **P2** robustez/qualidade · **P3** legal/manutenção.

### P0

| ID | Erro | Evidência | Local | Sugestão |
|---|---|---|---|---|
| E1 | Falha de boot não tem tratamento diferenciado: "Tentar novamente" reexecuta o mesmo caminho e falha de novo quando o navegador não tem WebGL; a mensagem não ensina a ligar aceleração gráfica; não há separação entre "sem WebGL" e "CDN/núcleo indisponível". No teste (Chrome headless sem WebGL) o player abriu em estado "Falha ao iniciar o núcleo" com todos os botões desabilitados. | `tela-erro-boot.png`; banner: "Este navegador não suporta WebGL…"; clique em "Tentar novamente" → mesma falha em ~6 s. | `src/lib/emulatorBridge.ts:306-311` (gate `webglSupported`), `src/components/EmulatorPlayer.tsx:276-281` (retry), `:450-458` (botão) | Classificar o erro em `webgl-missing` / `core-load-failed` / `timeout`. No caso `webgl-missing`: esconder "Tentar novamente", exibir passo a passo (Chrome: Configurações → Sistema → "Usar aceleração de hardware"; Edge igual; celular: atualizar o Chrome), e oferecer link de teste `webglreport`/detecção. Só o erro de rede/CDN mantém retry. |
| E2 | ZIP exportado traz `games.json` apontando para ROM que **não vem no arquivo**. O exportador marca a ROM como existente por HEAD/GET no site atual (200), mas o ZIP nunca emboca `.sfc/.smc/.gba`; ao publicar esse ZIP num repositório novo, o cartão do jogo abre em 404. | ZIP `Emulator-VGA-atualizado.zip` = 1.508.589 bytes; dentro: `games.json` (172 B) com entrada `games/Super Metroid.sfc`, **sem** o arquivo da ROM; README avisa que o catálogo deve vir vazio nesse caso. | `src/App.tsx:130-179` (`romChecks` por HTTP; `gamesForZip` mantém a entrada), `:193-203` (aviso incompleto) | Decidir a existência pela **embalagem do ZIP**, não pela URL atual: como a ZIP nunca inclui ROM, `gamesForZip` deve vir `[]` por padrão (ou marcar entrada como `external: true` e a UI ignorá-la no player local), com toast explícito "ROM não inclusa; envie `games/` separadamente". Manter a validação de capa existente. |
| E3 | Dois dos três espelhos do EmulatorJS estão mortos (404); só o primário funciona. Se o `cdn.emulatorjs.org` cair, não há fallback vivo e o boot termina em "falha em todos os espelhos". | HTTP: `cdn.emulatorjs.org/stable/data/loader.js` → 200; `cdnjs…/emulatorjs/3.1.0/loader.js` → **404**; `jsdelivr…/emulatorjs@4.2.3/data/loader.js` → **404**. | `src/lib/emulatorBridge.ts:379-385` | Remover espelhos 404 ou substituí-los por URLs reais validadas em CI; considerar empacotar `loader.js` + dados do SNES em `public/vendor/` (também fortalece a promessa offline, hoje quebrada porque o core vem de CDN). |

### P1

| ID | Erro | Evidência | Local | Sugestão |
|---|---|---|---|---|
| E4 | Tiro de feixe sem dano sem orçamento: 1.263 ticks (~24% da sessão) com motivo "Feixe básico no head · sempre atirando · (dano 0)" na sala 36081. Existe orçamento de 3 tiros só para portas; para inimigos/chefes não. | `evidencia-10min/metrics.md`; `events.jsonl`; 1263 ticks em `session.jsonl` com "dano 0". | `src/lib/ai/localVisionAgentCore.ts` (`noteDoorShot` ~1838-1846 tem a regra; combate não tem equivalente) | Generalizar o "hipótese com orçamento" para alvos hostis: medir dano real por N tiros; com dano 0, alternar slot (SELECT) se houver munição, recuar/reposicionar, ou desistir do alvo — mesmo princípio do `probeMode` do codex de chefes. |
| E5 | Ciclo de dano e morte sem fuga efetiva: HP 99→91→83→1 repetido 4 vezes na mesma região da sala 36081 (x≈1557), com 4 GAME OVER em 36151; a célula perigosa aprendida não impede o retorno; causa da morte fica "causa desconhecida" quando a sala muda entre o dano e o game over. | `events.jsonl` (DAMAGE em t=227/250/266/365/368/384/505/512/531/631/640/656; DEATH em t=342/460/607/732); `summary.json` deaths=4. | `src/lib/ai/localVisionAgentCore.ts:7153-7160` (`recordDeath`); células de perigo em `visionDanger.ts`/`selfCorrection.ts` | Associar a causa ao último dano com célula (x,y) e não só à sala; elevar peso de veto da célula que matou 2+ vezes; reavaliar só por prova de dano zero (testemunha), não por tempo. |
| E6 | SELECT praticamente não usado (8 ticks, 0,2%) e mísseis nunca disparados: 5 mísseis coletados mas o slot de munição nunca trocou; portas verdes/amarelas e alvos que pedem outro armamento ficam sem resposta. | metrics: SELECT 0,2% · mísseis 0→5 · supers 0 · HUD slot 0 o tempo todo. | fluxo de combate/porta em `localVisionAgentCore.ts`; `ai-player.js` | Exigir troca de slot quando feixe comum causa 0 dano em alvo hostil ou porta exige munição; registrar no painel qual slot está ativo. |
| E7 | Modo fuga/contador sem prova nesta janela: 0 ticks com contador (R3–R5 `n/d`); a regra de fuga só cobre simulações e injeções isoladas. O portão não reprova por falta de cobertura. | `gate.md` seção R3–R5; `summary.json` `forcedCountdown: null`. | `playtest/analyze.mjs` (R3–R5 condicionais); `playtest/aiPlaytest.ts` | Rodar um run 10 min com `FORCE_COUNTDOWN_AFTER` no CI canário e exigir R3–R5 quando houver ticks de contador; adicionar asserção que falhe se a sessão nunca injetar contador na cobertura de fuga. |

### P2

| ID | Erro | Evidência | Local | Sugestão |
|---|---|---|---|---|
| E8 | Service worker cacheia a ROM inteira (4.194.304 bytes) no Cache Storage: `saveResponse` guarda todo GET same-origin; em celular isso consome cota e pode despejar o shell. O APP_SHELL também não lista os assets com hash. | Cache `retroplay-offline-v9` contém `games/Super Metroid.sfc`; `curl` da ROM = 4.194.304 B. | `public/service-worker.js` (`saveResponse`, `APP_SHELL`) | Ignorar no cache de runtime `*.sfc/*.smc/*.gba/*.fig` e respostas grandes (>1 MB); pré-cachear os hashes `./assets/*.js|css` em build (injetar lista no SW) ou aceitar cache-first sem expirar. |
| E9 | Manifesto PWA só tem ícone SVG (`any`/`maskable`); faltam PNG 192×192 e 512×512 para instalação confiável no Android/Chrome. | `public/manifest.webmanifest` lido (614 B, dois icons SVG). | `public/manifest.webmanifest`, `public/app-icon.svg` | Gerar `icon-192.png`, `icon-512.png` (e maskable) e declarar no manifest; manter SVG como `any`. |
| E10 | Código morto contradiz o slogan "IA local sem API": `src/lib/externalAI.ts` (114 linhas) não é importado em nenhum lugar e ainda referencia Ollama `127.0.0.1:11434` e Gemini externo. | `grep -rn externalAI src` → nenhuma referência. | `src/lib/externalAI.ts` | Remover do repositório, ou movê-lo para trás de uma flag explícita desativada por padrão e documentada; nunca em bundle de produção se não usado. |
| E11 | `main.tsx` marca `__RETROPLAY_VITE_MOUNTED = true` **antes** do commit do render; se o React throw durante a renderização, o fallback de tela preta (standalone) não dispara. | `src/main.tsx:3-6` vs lógica de fallback em `index.html:42-78`. | `src/main.tsx` | Mudar o flag para um `useEffect` do `<App/>` (após commit) ou setar em `createRoot(...).render(...)` then/`.catch`; manter a recuperação do SW/cache como está. |
| E12 | UX silenciosa em catálogo vazio/falha: (a) `fetch('./games.json')` quebra → `setGames([])` sem aviso nem tentativa; (b) nav "Emulador" sem jogos não abre nada (`games[0]` undefined) e não dá feedback. | `src/App.tsx:39-51`, `:250-260`. | `src/App.tsx` | Exibir estado de erro com botão "Tentar novamente"; desabilitar/indicar "Biblioteca vazia" no nav e no card; mensagem sugerindo "Abrir ROM". |
| E13 | Controle touch pode vazar tecla: handlers usam `setPointerCapture` mas não há `onLostPointerCapture`; falta `onContextMenu` prevention (long-press no celular abre menu nativo e congela o toque); nenhum estado visual de pressão nos botões grandes. | `src/components/TouchControls.tsx:13-25`; `controle-touch.png`. | `src/components/TouchControls.tsx` | Adicionar `onLostPointerCapture`/`onPointerLeave` soltando a tecla, `onContextMenu={e=>e.preventDefault()}`, e aria-pressed visual. |
| E14 | Dependências do harness de playtest não estão no `package.json`: `npm ci` limpo + `npm run check:playtest` falha até o `npm i --no-save` manual; o CI repete o workaround à mão. | `package.json` sem `romdev-*`; `.github/workflows/checks.yml:40`; `README` seção de reprodução. | `package.json`, `checks.yml` | Promover `romdev-core-host@0.14.1` e `romdev-platform-snes@0.12.2` a `devDependencies` e remover o `--no-save` do workflow. |
| E15 | Observabilidade do jogo: 116 ticks com `reason` vazio aparecem como `undefined` no `metrics.md`; mortes com causa "desconhecida" (ver E5); gate não exige cobertura mínima de COMBAT/munição. | `metrics.md` (motivo `undefined` 2,2%; modo/razão faltantes); `events.jsonl`. | `playtest/analyze.mjs`, `playtest/aiPlaytest.ts`, `localVisionAgentCore.ts` | Preencher `reason`/`mode` em todo tick; exportar causa e célula da morte; somar ao gate uma métrica de "tiros com dano 0 %" e "SELECT %". |
| E16 | Saves locais podem colidir e trocar de core: chave de ROM local = `título::tamanho` (duas ROMs diferentes com mesmo nome/tamanho dividem slots); `loadSlot` não valida se o estado é do core atual (SNES vs GBA). | `src/lib/saveDb.ts:34-40`; `src/hooks/useSaveStates.ts` (save/load). | `src/lib/saveDb.ts`, `useSaveStates.ts` | Incluir hash curto dos primeiros bytes da ROM na chave; guardar `core`/extensão no registro e recusar `loadState` com incompatibilidade. |

### P3

| ID | Erro | Evidência | Sugestão |
|---|---|---|---|
| E17 | Risco legal: a ROM `Super Metroid.sfc` (4 MB) está versionada no repositório e servida publicamente no Pages (HTTP 200, 4.194.304 B); redistribuição de ROM sem autorização. O próprio README exige autorização. | `public/games/Super Metroid.sfc` no git ls-files; `curl` da URL no Pages → 200. | Remover a ROM do histórico/índice (manter fora do git; `.gitignore` já cobre `*.sfc`), servir catálogo vazio no Pages público e orientar carregamento local via "Abrir ROM". |
| E18 | `APP_SHELL` lista `./public/standalone.html`, que dá 404 no Pages (só não quebra por `Promise.allSettled`); confusão inócua mas que desperdiça uma tentativa de cache. | `public/service-worker.js:9-10`. | Manter apenas candidatos existentes no deploy (`./standalone.html`). |
| E19 | Sem testes da camada React/UI: exportadores, toasts, confirmação de overwrite de slot, caminho de ROM 404 e boot error não têm cobertura; as 604 verificações cobrem apenas lógica pura e simulações. | `npm run check:all` não inclui UI. | Adicionar testes de componente (ex.: Vitest + Testing Library) para `App.tsx`, `useSaveStates.ts` e `EmulatorPlayer` nos caminhos de erro/export. |

## 4. Arquivos e evidências neste diretório

- `evidencia-10min/gate.md` — portão de regressão dos 10 min (PASS).
- `evidencia-10min/metrics.md` — métricas completas da sessão.
- `evidencia-10min/summary.json` — resumo do harness ( decisões, mortes, auto-correção).
- `evidencia-10min/events.jsonl` — eventos ROOM/DAMAGE/DEATH/MENU.
- `evidencia-10min/tela-home.png`, `tela-erro-boot.png`, `controle-touch.png` — walkthrough no Pages.

## 5. Reprodução rápida

```bash
git clone https://github.com/harahelkrama-droid/Emulator-VGA.git
cd Emulator-VGA
npm ci
npm run lint            # tsc --noEmit
npm run check:all      # 604 verificações
npm run build
# 10 min de jogo autônomo (precisa dos pacotes do core; ver E14)
npm i --no-save romdev-core-host@0.14.1 romdev-platform-snes@0.12.2
GAME_MINUTES=10 SNAPSHOT_EVERY=0 OUT_DIR=playtest/out-10min npx tsx playtest/aiPlaytest.ts
node playtest/analyze.mjs playtest/out-10min
```
