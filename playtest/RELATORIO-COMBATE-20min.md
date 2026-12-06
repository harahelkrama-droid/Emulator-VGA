# Relatório · Playtest de 20 minutos — Combate, Boss e Coleta de Itens/Habilidades

Data: 2026-12-06 · Repo: `harahelkrama-droid/Emulator-VGA` · Branch: `fix/combat-boss-items-20min`

## 1. Como foi jogado

- Headless harness `playtest/aiPlaytest.ts` com o mesmo `LocalVisionAgent.decide()` da IA do site (nada stubeado).
- 20 minutos de jogo = 10.396–10.402 decisões / 72.000–72.005 frames, ~96–99 s de parede (emulador ~10×).
- Jogo: único da lista, Super Metroid (prologue Ceres) · perfil `action` · dificuldade Super Fácil.
- Runs: `out-20min` (baseline), `out-20min-v2` (ajuste parcial), `out-20min-v3` (versão corrigida).

## 2. Comparativo das execuções

| Métrica | Baseline `out-20min` | Corrigido `out-20min-v3` |
|---|---:|---:|
| Decisões (ticks) | 10.402 | 10.396 |
| Ticks COMBAT | 2.810 (27,0%) | 2.645 (25,4%) |
| Ticks EXPLORE | 6.652 | 6.869 |
| Boss com tecla de disparo no `dano 0` | 38 ticks | 1.317 ticks (feixe leve segurado) |
| Ticks com motivo de esquiva do boss | 0 | 17 |
| Mortes (game over) | 8 | 8 (ver §5) |
| Eventos de dano | 27 | 27 (mesma sequência 99→91→83→1) |
| Ticks com contador de fuga | 0 | 0 |
| Mísseis / Super / PB máximos | 5 / 0 / 0 | 5 / 0 / 0 |
| Habilidades detectadas | 1 | 1 |
| Salas visitadas | 11 | 11 (gate R1 PASS) |
| Maior trecho preso fora de boss | 127 ticks (limite 200) | 127 ticks (gate PASS) |

Gate de regressão: **PASS** nas duas versões (`R1 salas`, `R2 travamento`); `lint`, `check:all` (agora com `check:combat`), `build` e bundle standalone verdes.

## 3. Erros encontrados no baseline

- **C1 · Boss parado tomando dano (principal).** 2.708 ticks em `Ridley/ATTACK/Feixe básico/WIN/dmg0` na célula (36081, x≈1557); teclas quase todas `UP` puro. O plano do codex pedia "atirar desviando da cauda e das bolas de fogo", mas a diretiva não gerava movimento de esquiva nem corrida para saída.
- **C2 · `doNotKill` proibia qualquer fogo.** `wantShoot = mayFire && !doNotKill` desligava até o feixe básico/carregado; o Ridley do prólogo nunca recebia dano e a retirada scriptada demorava ainda mais.
- **C3 · Inimigos voadores acima da Samus fora de 136 px eram descartados** pelo filtro de alvo, mesmo animados (`aiHandler ≠ 0`) e vivos; o agente só atirava no que estava no chão/na faixa curta.
- **C4 · Coleta sem progressão.** `maxMis=5`, `maxSup=0`, `maxPB=0`, 1 habilidade em toda a run: o agente nunca sai do prólogo, então não chega aos primeiros tanques de míssil/itens de Brinstar. A coleta depende de desbloquear a saída (ver §5).
- **C5 · Dano ambiental/stall remanescente.** A queda 83→1 ocorre em modo EXPLORE/MENU travado em salas 36081/36151, não na luta; a porta `LEFT@0:24-27` aparece bloqueada por ~2.900 ticks. É a família de erros da fuga/contador já relatada (`F1–F8`), fora desta leva.

## 4. Correções aplicadas (branch `fix/combat-boss-items-20min`)

1. **Novo módulo `src/lib/ai/combatTactics.ts`**
   - `planBossDodge(...)`: chefe não-fatal/retirada (`doNotKill` ou `DO_NOT_CHASE`) anda até a porta aberta mais próxima; sem porta, shuffle para longe do corpo do chefe; corre (`dash`) e dá hop quando o alvo está acima. Chefe fatal faz apenas hop curto sob dano ou HP ≤30%; `FINISHER` nunca é interrompido.
   - `isAirborneThreat(...)`: entidade viva, animada, acima da Samus (`y < samusY − 14`) e até 220 px vira alvo, mesmo fora do raio curto.
2. **`src/lib/ai/localVisionAgentCore.ts`**
   - `applyBossDirective` consome o plano de esquiva com HP da Samus, posição do alvo e portas da sala; o motivo da esquiva entra no `reason` da ação.
   - Chefe não-fatal agora permite feixe leve (`BASIC_BEAM`, `CHARGE_BEAM`, `SPAZER_BEAM`) para acumular dano de retirada; mísseis pesados continuam proibidos pelo codex.
   - Filtro de alvos usa `isAirborneThreat`; combate genérico pula na direção de alvo aéreo próximo (`airborneNear`).
3. **`scripts/combatTacticsCheck.ts`** — 12 asserções puras; script `check:combat` adicionado ao `check:all`.

Validação local: `check:combat=0`, `lint=0`, `check:all=0`, `build=0`, bundle standalone 569.228 bytes idêntico.

## 5. O que NÃO resolveu ainda (honesto)

- Mortes continuam 8 e a sequência de dano 99→91→83→1 se repete: os golpes fatais vêm do stall ambiental em EXPLORE/MENU (C5), não da troca de tiros.
- Zero ticks de contador e nenhum item novo: a saída do prólogo depende do roteiro do Ridley/fuga, tratado nos prompts `prompt-corrigir-fuga.md` (F1–F8) e na próxima leva.
- O medidor `dano 0` do boss continua no rótulo porque o contador do codex só credita queda de HP lida na WRAM; o feixe agora é segurado (1.235 ticks com `UP+B`), mas o HP do Ridley nesta fase não expõe queda utilizável no harness.

## 6. Prompt sugerido para a próxima leva (fuga + itens)

> No branch `fix/combat-boss-items-20min`, estenda as correções para a saída do prólogo:
> (1) quando `doNotKill` e a porta aberta existe, priorizar caminhar até ela em vez de trocar dano na arena;
> (2) eliminar o stall 83→1 nas salas 36081/36151: não ficar em `EXPLORE` parado com HP ≤ 20%, aplicar o plano de fuga F1–F8 já documentado em `playtest/RELATORIO-FUGA-CONTADOR.md`;
> (3) ao atravessar para Brinstar, priorizar `roomItems`/PLMs (tanque de míssil, primeiro traje) no modo COLLECT antes de combates não obrigatórios;
> (4) estender `combatTacticsCheck.ts` com asserções de rota até porta aberta e de prioridade de item sobre mob comum;
> (5) rodar `GAME_MINUTES=20` e comparar mortes, ticks de contador, `maxMis/maxSup/maxPB` e número de habilidades.

## 7. Evidência nos arquivos do repositório

- `playtest/resultados-20min/` — gate/summary do baseline e da versão corrigida.
- Execuções locais (não versionadas): `playtest/out-20min`, `out-20min-v2`, `out-20min-v3`.
