# Aplicação da leva P0 (E1–E3) — RetroPlay (Emulator-VGA)

Data: 2026-12-06 · Base: `harahelkrama-droid/Emulator-VGA` · Leva: apenas os 3 bloqueadores do `relatorio-playtest-10min.md`.

## 1. Resumo

Os três erros P0 foram corrigidos e validados: **lint 0 erros**, `check:all` verde (agora com a suíte nova de catálogo), build e bundle standalone válidos, espelhos do loader com 200, e o playtest de 10 minutos após a correção repetiu o **GATE: PASS** com as mesmas métricas do antes (mudança só na camada de UI/exportação; lógica da IA não foi alterada).

## 2. Mudanças por item

### E1 — Tratamento de falha de boot do núcleo
- `src/lib/emulatorBridge.ts`
  - Novo tipo `BootErrorKind = 'webgl' | 'cdn' | 'timeout' | 'format' | 'unknown'`.
  - `onError(message, kind?)`; o gate de WebGL emite `'webgl'`, formato inválido `'format'`, espelhos todos sem resposta `'cdn'`, watchdog de 45 s `'timeout'`.
- `src/components/EmulatorPlayer.tsx`
  - `bootError` agora é `{ message, kind }`.
  - O botão **Tentar novamente** só aparece quando a falha **não é** `webgl` (retry em navegador sem WebGL era inútil).
  - Painel novo em caso de `webgl`: passo a passo para Chrome/Edge PC e celular, observação sobre VPN/economia de energia, e botão **Testar suporte a WebGL (get.webgl.org)** abrindo `https://get.webgl.org/` em nova aba.

### E2 — ZIP exportado não pode referenciar ROM ausente
- `src/lib/exportCatalog.ts` (novo)
  - `buildExportCatalog(games, { romBundled })`: com ROM fora da embalagem, `bundled = []` e `external = jogos`; a decisão vem da embalagem, não do HEAD/GET do host atual.
- `src/App.tsx` (`handleDownloadGitHubZip`)
  - Remove a checagem de ROM por HTTP e o `confirm` bloqueante; o ZIP sai com `games.json = []` no fluxo padrão (`romBundled: false`).
  - Capas só são anexadas para entradas do catálogo exportado (hoje nenhuma).
  - Toast informa quantos jogos ficaram de fora e que a ROM deve ser publicada em `games/` separadamente ou aberta por “Abrir ROM”.
- `scripts/exportCatalogCheck.ts` (novo, 7 verificações) — válida catálogo vazio sem ROM, catálogo mantido com ROM, descarte de entrada inválida e catálogo vazio; incorporado ao `check:all`.

### E3 — Espelhos mortos do EmulatorJS removidos
- `src/lib/emulatorBridge.ts`
  - Espelhos vivos: `cdn.emulatorjs.org/stable/data/loader.js` e `cdn.jsdelivr.net/gh/EmulatorJS/EmulatorJS@main/data/loader.js`.
  - Removidos os que respondiam 404 (`cdnjs …/emulatorjs/3.1.0/loader.js`, `jsdelivr …/emulatorjs@4.2.3/data/loader.js`).
- `scripts/checkMirrors.mjs` (novo) — aviso **não bloqueante** (`npm run check:mirrors`); hoje os dois espelhos retornam 200.

## 3. Validação executada

| Comando | Resultado |
|---|---|
| `npm run lint` (`tsc --noEmit`) | **EXIT 0**, 0 erros |
| `npm run check:export` | **EXPORT CATALOG OK · 7 verificações** |
| `npm run check:mirrors` | **MIRRORS OK** · 200 no primário e no espelho jsDelivr |
| `npm run check:all` | **EXIT 0** (10 suítes originais + `exportCatalogCheck`) |
| `npm run build` | **BUILD EXIT 0**; standalone 567.716 bytes |
| `npm run check:standalone` | Bundle válido e idêntico em `dist/` e `public/` |
| Playtest 10 min (pós-correção) | **GATE: PASS** — 11 salas; 107 ticks preso; 0,44 ms/decisão |

### Evidência no navegador (dev server local `:3000`)
- Erro de WebGL: **botão “Tentar novamente” ausente**; painel “Como ativar o WebGL neste navegador” exibido; link `get.webgl.org` presente (screenshot `evidencia-10min/p0-guia-webgl.png`).
- ZIP novo baixado: **579.339 bytes** (antes 1.508.589 — saíram os 931 KB da capa e a referência de ROM); entradas: `index.html`, `atualizacoes.html`, `manifest.webmanifest`, `service-worker.js`, `app-icon.svg`, `games.json`; conteúdo de `games.json`: **`[]`**; nenhuma `.sfc/.smc` no pacote.
- Console sem erros de aplicação (apenas logs de Vite/DevTools).

### Playtest comparado (antes → depois)

| métrica | v1 (antes) | v2 (após P0) |
|---|---|---|
| GATE | PASS | PASS |
| decisões | 5.244 | 5.244 |
| salas visitadas | 11 | 11 |
| trecho preso máximo | 107 ticks | 107 ticks |
| custo médio/decisão | 0,453 ms | 0,443 ms (ruído) |
| mortes / danos | 4 / 12 | 4 / 12 (P1 ainda não tratado) |

Os eventos de morte, `SELECT 0,2%` e tiros com dano 0 pertencem à leva P1 (E4–E7) e seguem registrados no relatório original.

## 4. Arquivos entregues

- `correcoes-P0.patch` — diff aplicável (`git apply correcoes-P0.patch`); exclui o artefato gerado `public/standalone-export/index.html`, que é reconstruído pelo `npm run build`.
- `evidencia-10min/p0-validacao/` — `gate.md`, `metrics.md`, `summary.json`, `events.jsonl` do run pós-P0.
- `evidencia-10min/p0-guia-webgl.png` — UI do erro WebGL corrigida.

## 5. Aplicando o patch num clone limpo

```bash
git clone https://github.com/harahelkrama-droid/Emulator-VGA.git
cd Emulator-VGA
git apply /caminho/correcoes-P0.patch
npm ci
npm run check:export && npm run check:all && npm run build && npm run check:standalone
```

## 6. Próximas levadas (não incluídas nesta leva)

- **P1:** E4 (tiro sem dano sem orçamento), E5 (célula/perigo e causa de morte), E6 (SELECT/munição), E7 (cobertura do modo fuga no gate).
- **P2:** E8 (cache de ROM no SW), E9 (ícones PNG do PWA), E10 (`externalAI.ts` morto), E11 (flag de mount), E12 (estados vazios), E13 (tecla presa no touch), E14 (dependências do harness), E15 (observabilidade), E16 (chave de saves).
- **P3:** E17 (ROM versionada/publica), E18 (shell do SW), E19 (testes de UI).

O roteiro técnico completo por item está em `prompt-correcao-ia.md`.
