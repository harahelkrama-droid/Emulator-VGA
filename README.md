# RetroPlay — Emulador SNES + GBA

Emulador de jogos **Super Nintendo (SNES)** e **Game Boy Advance (GBA)** rodando 100% no navegador.
Feito para jogar **por um jogador humano**: digitar com as teclas do computador, tele-controle de vídeo,
save states guardados no próprio navegador e controles de toque. Inclui também uma **IA autônoma
100% interna**, que treina e joga diretamente sobre o EmulatorJS, sem backend e sem API externa.

## Funcionalidades

- 🎮 **Joga no navegador** — núcleo SNES (snes9x) e GBA (mgba) executado localmente no cliente.
- 🔒 **100% auto-hospedado / sem CDN** — runtime, núcleos, traduções e fontes vêm do próprio site.
  Nenhuma requisição a domínios externos: funciona em redes com webfilter, offline (service worker)
  e no GitHub Pages.
- 🤖 **IA autônoma interna** — DQN (Double DQN + replay priorizado) + Q-table por tile + viés
  tático; treina e joga em cima do EmulatorJS, com visão 64×48, radar de tilemap, **reconhecimento
  de tela** no auto-menu (não é roteiro fixo de teclas) e aprendizado persistido no navegador.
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

A lista de jogos é definida em `public/games.json`. Um jogo já incluso serve como exemplo:
`public/games/Super Metroid.sfc` (ignorado pelo Git por direitos autorais).

## IA autônoma interna

A IA roda **100% no navegador**, sobre o EmulatorJS — não há backend nem chamada a API externa. Ela é
disponibilizada no player pelo botão **"Jogar com IA (Tela Cheia)"** (o jogo manual com teclado e
Controle Visual continua funcionando normalmente).

- **Visão** (`visionSensor.ts`): captura o canvas em 64×48 na proporção real do núcleo (4:3 no SNES,
  3:2 no GBA), ignorando o HUD. Ancora o personagem pela **posição da WRAM (mundo − câmera)**, então
  piso/obstáculo são medidos na coluna certa mesmo com a Samus parada. O **mapa de sólidos tem memória
  temporal** (só vira parede o que fica estático por vários frames), evitando que inimigos parados,
  água animada e HUD contaminem a colisão. Também calcula movimento, bordas, ameaças, espaço de pulo e
  saliências — é o que permite a navegação sem WRAM (GBA).
- **Cena** (`sceneAnalyzer.ts`): lê o tilemap da WRAM e calcula um **caminho BFS com predecessores**
  até a porta/passagem mais próxima, entregando o **próximo passo** do trajeto (não só o sinal da
  direção) — a IA contorna paredes e sobe degraus. Ao entrar numa sala, a porta de entrada fica
  temporariamente fora dos objetivos para evitar ping-pong entre duas salas. Inclui radar 15×11 e
  guarda contra tilemaps corrompidos.
- **Memória** (`wramReader.ts`): decodifica a WRAM real do save-state do snes9x com parser binário por
  tamanho de bloco (`RAM:131072:`), com fallback para base64/gzip. Entrega estado do jogo, posição,
  câmera, itens, vida, inimigos/chefes e identificadores de sala/área, além de eventos de dano a
  inimigos e de munição desperdiçada.
- **Agente** (`neuralAgent.ts`): MLP **32→48→17** com **Double DQN**, **retornos n-step (γ^n)**,
  **replay priorizado** (amostragem proporcional por soma cumulativa) e **rede-alvo com atualização
  Polyak**. Otimizador **Adam** com perda **Huber** (gradiente clipado) para estabilidade, e features
  **estacionárias** (sem epsilon/recompensa no estado, que quebravam a consistência do replay).
  Q-table por tile, bônus de novidade por sala e `computeTacticalBias` (combate, passagens secretas,
  fraqueza de chefes com mira na barriga do Omega Metroid e recuo das garras) como **prior suave** —
  a rede decide, o viés só desempata nos primeiros treinos.
  Pesos + Q-table persistidos no IndexedDB `RetroPlayBrains`, com autosave.
- **Controlador** (`aiController.ts`): loop ~30 Hz, pulsos de tecla sincronizados aos frames do
  núcleo, retomada automática do loop (o core nasce "pausado"), turbo 4×, arcos de pulo/corrida,
  anti-travamento e telemetria. A recompensa usa **shaping por potencial** (γΦ(s')−Φ(s) sobre a
  distância do caminho, sem premiar ir e voltar), dano a inimigos/chefe e penalidade de munição
  desperdiçada. No modo **Treino** (padrão), a morte restaura automaticamente um **save-state
  determinístico** capturado no início da jogatina, reiniciando o episódio do mesmo ponto.
- **Auto-menu por reconhecimento** (`menuNavigator.ts`): a cada tick a tela é classificada
  (boot, título, menu, cutscene, jogo) e o layout do menu é medido em alta resolução
  (`visionSensor.ts`) para decidir *o que fazer*: tela de título → START; cutscene/intro → alternar
  A/START; lista de menus → agenda de teclas da fase (slot → idioma → opções → iniciar), com
  varredura de resgate se o menu não responder. Funciona no Metroid X-Fusion como em outros
  hacks, porque não depende de nomes de itens nem de um roteiro fixo. O idioma é sempre PT-BR e a
  dificuldade pode ser escolhida no painel entre **2º Fácil** e **3º Normal**; **Hard nunca é
  selecionado**.
- **Painel** (`InternalAiPanel.tsx`): status, modos (Treino/Jogo), turbo, menu automático, seletor
  de dificuldade (2º Fácil / 3º Normal), reset, canvas de visão, radar, telemetria (movimento,
  ticks travado, memória, tiles, salas, treinos), sliders e export/import de pesos.

## Funcionamento sem internet / em rede filtrada

O app foi feito para não depender de nenhum domínio externo:

| Recurso | Antes | Agora |
| ------- | ----- | ----- |
| Runtime do EmulatorJS | CDN + espelhos | `public/data/loader.js` |
| Núcleos SNES/GBA | só snes9x | `public/data/cores/` (snes9x + mgba, 4 variantes cada) |
| Tradução pt-BR | faltava (caía em inglês) | `public/data/localization/pt-BR.json` |
| Fontes (Jakarta/Mono) | Google Fonts | `public/fonts/*.woff2` |
| Áudio/webgl bloqueios | — | sem threads (não exige COOP/COEP) |

O `service-worker.js` guarda runtime, núcleos, traduções e fontes no primeiro acesso, então depois
disso o emulador abre mesmo offline.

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
│   ├── visionSensor.ts      # Visão 64×48 do canvas + layout de menu em alta resolução
│   ├── neuralAgent.ts       # MLP + Q-table + viés tático + persistência
│   ├── menuNavigator.ts     # Classificação de tela + agenda do auto-menu
│   ├── aiController.ts      # Loop da IA + auto-menu adaptativo
│   └── saveDb.ts            # CRUD dos save states no IndexedDB
├── data/games.ts            # Catálogo de jogos da biblioteca
└── types/emulator.ts        # Tipos compartilhados
public/
├── games/                   # Roms incluídas
├── fonts/                   # Fontes self-hosted (sem Google Fonts)
└── data/                    # Runtime EmulatorJS + núcleos snes9x/mgba + traduções
```

## Detalhes técnicos

- **Stack:** React 19 + Vite 8 + Tailwind CSS v4.
- **Runtime:** EmulatorJS 4.2.3 com os núcleos **snes9x** (SNES) e **mgba** (GBA), 100% on-client,
  servidos localmente a partir de `public/data/cores`.
- **Input:** a ponte `emulatorBridge` converte teclas e botões (teclado, gamepad e toque) em
  `gameInput` e envia para o núcleo ativo.
- **Save States:** o estado do jogo é codificado em bytes (`Uint8Array`) via `EmulatorJS.getState()`
  e persistido no IndexedDB — dois slots por ROM, sem necessidade de servidor.

## Licença

RetroPlay é uma interface de front-end para núcleos emuladores que funcionam inteiramente no navegador.
Os núcleos e o runtime são projetos de terceiros (snes9x, vba_mjs, EmulatorJS). Você é responsável por
ter autorização para os jogos (ROMs) que carregar.
