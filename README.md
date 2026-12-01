# RetroPlay — Emulador SNES + GBA

Emulador de jogos **Super Nintendo (SNES)** e **Game Boy Advance (GBA)** rodando 100% no navegador.
Feito para jogar **por um jogador humano**: digitar com as teclas do computador, tele-controle de vídeo,
save states guardados no próprio navegador e controles de toque. Inclui também uma **IA autônoma
100% interna**, que treina e joga diretamente sobre o EmulatorJS, sem backend e sem API externa.

## Funcionalidades

- 🎮 **Joga no navegador** — núcleo SNES/GBA executado localmente no cliente.
- 🤖 **IA autônoma interna** — MLP Q-Network + Q-table por tile + viés tático; joga e treina
  em cima do EmulatorJS, com visão 64×48, radar de tilemap e auto-menu determinístico PT-BR.
  Sem backend, sem API externa.
- 🕹️ **Tele-controle completo** — teclas de direção, A/B/X/Y, Start/Select.
- 💾 **Save States** — salva/carrega dois slots de estado do jogo, guardados no navegador (IndexedDB).
- 📱 **Controles de toque** — controle virtual com setas, A, B, X, Y, Start e Select.
- 🖥️ **Tela cheia** — layout limpo, centralizado e responsivo (rota automático em viewport vertical).
- 🔁 **Reinício rápido** — zera a energia do jogo sem recarregar a página.
- 🕹️ **Suporte a Gamepad** — entra automaticamente com tele-controles USB/Bluetooth.

## Teclas de controle

| Botão | Tecla |
| ------ | ----- |
| **Setas** | Direção (cima/baixo/esquerda/direita) |
| **A** | Z |
| **B** | X |
| **X** | A |
| **Y** | S |
| **Start** | Enter |
| **Select** | V |

## Como rodar em desenvolvimento

Requer Node.js (v20+ recomendado).

```bash
npm install
npm run dev      # servidor de desenvolvimento em http://localhost:3000
npm run lint     # verificação de tipos (tsc --noEmit)
npm run build    # build de produção em dist/
npm run preview  # pré-visualiza o build de produção
```

## Como adicionar uma ROM

Coloque o arquivo da ROM em `public/games/`. O formato é identificado pela extensão:

- `.sfc` / `.smc` → **Super Nintendo (SNES)**
- `.gba` → **Game Boy Advance**

A lista de jogos é definida em `src/data/games.ts`. Um jogo já incluso serve como exemplo:
`public/games/Super Metroid.sfc`.

## IA autônoma interna

A IA roda **100% no navegador**, sobre o EmulatorJS — não há backend nem chamada a API externa. Ela é
disponivelizada no player pelo botão **"Jogar com IA (Tela Cheia)"** (o jogo manual com teclado e
Controle Visual continua funcionando normalmente).

- **Visão** (`visionSensor.ts`): captura o canvas em 64×48 (ignora o HUD), com luminância, movimento,
  bordas, ameaças e hash visual.
- **Cena** (`sceneAnalyzer.ts`): lê o tilemap da WRAM, BFS para portas/passagens secretas e um radar 15×11.
- **Memória** (`wramReader.ts`): decodifica a WRAM do save state (SNES) para estado do jogo, itens,
  vida, inimigos/chefes e identificadores de sala/área.
- **Agente** (`neuralAgent.ts`): MLP 28→36→17 (Experience Replay) + Q-table por tile + `computeTacticalBias`
  (jogatina fluida, passagens secretas, fraqueza de chefes). Pesos persistidos no IndexedDB `RetroPlayBrains`.
- **Controlador** (`aiController.ts`): loop ~30 Hz, auto-menu PT-BR determinístico (Modo 1/2, nunca Hard),
  turbo 4×, arcos de pulo/corrida e telemetria.
- **Painel** (`InternalAiPanel.tsx`): status, modos (Treino/Jogo), turbo, menu automático, reset,
  canvas de visão, radar, telemetria, sliders e export/import de pesos.

## Estrutura do projeto

```
src/
├── App.tsx                  # Interface: listagem de jogos + modal do player
├── main.tsx                 # Ponto de entrada do React
├── index.css                # Reset + utilitários Tailwind v4
├── components/
│   ├── EmulatorPlayer.tsx   # Player: montagem do emulator, tela cheia, save states, IA
│   ├── InternalAiPanel.tsx  # Painel da IA interna (status, visão, radar, pesos)
│   ├── TouchControls.tsx    # Controle virtual por toque (seta/A/B/X/Y/Start/Select)
│   └── GameDetailModal.tsx  # Detalhe do jogo (comentário, sistema, size)
├── lib/
│   ├── emulatorBridge.ts    # Ponte: monta o EmulatorJS, input de teclas, reinício, FF
│   ├── wramReader.ts        # Leitura da WRAM SNES (save state) para a IA
│   ├── sceneAnalyzer.ts     # Tilemap, BFS e radar para navegação da IA
│   ├── visionSensor.ts      # Visão 64×48 do canvas
│   ├── neuralAgent.ts       # MLP + Q-table + viés tático + persistência
│   ├── aiController.ts      # Loop da IA + auto-menu PT-BR
│   └── saveDb.ts            # CRUD dos save states no IndexedDB
├── data/games.ts            # Catálogo de jogos da biblioteca
└── types/emulator.ts        # Tipos compartilhados
public/
├── games/                   # Roms incluídas
└── data/                    # Núcleos (snes9x) e runtime EmulatorJS
```

## Detalhes técnicos

- **Stack:** React 19 + Vite 8 + Tailwind CSS v4.
- **Runtime:** EmulatorJS emcaixando os núcleos **snes9x** (SNES) e **vba_mjs** (GBA), 100% on-client.
- **Input:** a ponte `emulatorBridge` converte teclas e botões (teclado, gamepad e toque) em
  `gameInput` e envia para o núcleo ativo.
- **Save States:** o estado do jogo é codificado em bytes (`Uint8Array`) via `EmulatorJS.getState()`
  e persistido no IndexedDB — dois slots por ROM, sem necessidade de servidor.

## Licença

RetroPlay é uma interface de front-end para núcleos emuladores que funcionam inteiramente no navegador.
Os núcleos e o runtime são projetos de terceiros (snes9x, vba_mjs, EmulatorJS). Você é responsável por
ter autorização para os jogos (ROMs) que carregar.
