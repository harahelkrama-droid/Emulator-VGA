# RetroPlay — Emulador SNES e GBA

Biblioteca web responsiva para jogar **Super Nintendo** e **Game Boy Advance** direto no
navegador, no celular, notebook ou PC. O projeto é somente controle humano: teclado,
controle de toque na tela e save states locais — não há jogador automático nem chamadas de API.

## Como rodar

```bash
npm install
npm run dev        # desenvolvimento em http://localhost:3000
npm run build      # build de produção em dist/
npm run preview    # serve o build de produção localmente
npm run lint       # tsc --noEmit (checagem de tipos)
```

## Estrutura

- `src/App.tsx` — biblioteca de jogos, carregamento de ROM local e abertura do player.
- `src/components/EmulatorPlayer.tsx` — monta o núcleo EmulatorJS, tela cheia, controle de
  toque, save states (2 slots, IndexedDB) e reinício do jogo.
- `src/components/TouchControls.tsx` — D-pad e botões A/B/X/Y/L/R/START/SELECT na tela.
- `src/lib/emulatorBridge.ts` — ponte com o EmulatorJS (mapa do teclado, simulação de
  entrada, boot por espelhos do CDN e desmontagem segura).
- `src/lib/saveDb.ts` — save states por slot no IndexedDB.
- `src/types/emulator.ts` — tipos compartilhados (`GameItem`, `GameKey`, `SaveSlotSummary`).
- `public/games.json` — catálogo exibido na biblioteca; `public/games/` recebe as ROMs.
- `public/service-worker.js`, `public/manifest.webmanifest`, `public/app-icon.svg` — PWA e cache offline.

## Controles

| Ação | Teclado |
| --- | --- |
| Direcional | Setas |
| A / B | Z / X |
| X / Y | A / S |
| START / SELECT | Enter / V |
| L / R | Q / E |

No celular, use o botão **Controle Touch** no cabeçalho do player.

## Publicação no GitHub Pages

O workflow `pages.yml` faz o build e publica o `dist/` ao enviar para `main`.
O `games.json` do repositório público deve listar apenas ROMs que também estejam
enviadas em `public/games/`; fora isso, use **Abrir ROM** para carregar um arquivo local
do aparelho (`.gba`, `.sfc` ou `.smc`).
