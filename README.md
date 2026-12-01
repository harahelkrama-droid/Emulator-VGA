# RetroPlay — Emulador SNES + GBA

Emulador de jogos **Super Nintendo (SNES)** e **Game Boy Advance (GBA)** rodando 100% no navegador.
Feito para jogar **por um jogador humano**: digitar com as teclas do computador, tele-controle de vídeo,
save states guardados no próprio navegador e controles de toque.

## Funcionalidades

- 🎮 **Joga no navegador** — núcleo SNES/GBA executado localmente no cliente.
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

## Modo IA (Colab)

O player tem um modo **"IA Jogar (Colab)"** que conecta a um servidor de IA rodando num
**Google Colab** (ou qualquer túnel público). Nesse modo o núcleo local é pausado e os frames
do jogo são renderizados a partir do stream do servidor, enquanto a IA dirige o jogo.

**No Colab:** rode `node playtest/server.mjs` (porta 8000) e exponha publicamente com um túnel:

```bash
!ngrok http 8000            # ou: cloudflared tunnel --url http://localhost:8000
```

Anote a **URL pública** do túnel. No player do site, clique em **"IA Jogar (Colab)"**, cole a
URL no campo abaixo, clique em **"Salvar URL"** (ela fica salva no navegador via `localStorage`) e
confirme. O componente `ColabAiPlayer`:

- consume o stream `/stream.png` (multipart) com fallback de polling em `/frame`;
- renderiza frames no `<canvas>` via `requestAnimationFrame`, limitado a ~30 FPS;
- exibe telemetria (`/state`: HP, itens, FPS da IA) e métricas do servidor (`/health`: CPU, RSS);
- envia `start`, `stop` e `reset` via `POST /control`.

> O servidor do Colab precisa permitir CORS (`Access-Control-Allow-Origin: *`) para o site do
> navegador consumir os endpoints.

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

## Estrutura do projeto

```
src/
├── App.tsx                  # Interface: listagem de jogos + modal do player
├── main.tsx                 # Ponto de entrada do React
├── index.css                # Reset + utilitários Tailwind v4
├── components/
│   ├── EmulatorPlayer.tsx   # Player: montagem do emulator, tela cheia, save states, restart, modo IA
│   ├── ColabAiPlayer.tsx    # Cliente do modo IA: stream de frames + telemetria + controles
│   ├── TouchControls.tsx    # Controle virtual por toque (seta/A/B/X/Y/Start/Select)
│   └── GameDetailModal.tsx  # Detalhe do jogo (comentário, sistema, size)
├── lib/
│   ├── emulatorBridge.ts    # Ponte: monta o EmulatorJS, input de teclas, pause/resume do loop
│   ├── multipartStream.ts   # Parser incremental de stream multipart (/stream.png)
│   └── saveDb.ts            # CRUD dos save states no IndexedDB
├── data/games.ts            # Catálogo de jogos da biblioteca
└── types/emulator.ts        # Tipos compartilhados
public/
├── games/                   # Roms incluídas
└── data/                    # Núcleos (snes9x, gba) e runtime EmulatorJS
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
