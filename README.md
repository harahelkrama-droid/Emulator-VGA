# RetroPlay — Emulador SNES + GBA

Emulador de jogos **Super Nintendo (SNES)** e **Game Boy Advance (GBA)** rodando 100% no navegador.
Feito para jogar **por um jogador humano**: digitar com as teclas do computador, controle de vídeo,
save states guardados no próprio navegador e controles de toque. Inclui também uma **IA autônoma
100% interna**, que treina e joga diretamente sobre o EmulatorJS, sem backend e sem API externa.

## Funcionalidades

- 🎮 **Joga no navegador** — núcleo SNES (snes9x) e GBA (mgba) executado localmente no cliente.
- 🔒 **100% auto-hospedado / sem CDN** — runtime, núcleos, traduções e fontes vêm do próprio site.
  Nenhuma requisição a domínios externos: funciona em redes com webfilter, offline (service worker)
  e no GitHub Pages.
- 🤖 **IA autônoma interna** — DQN (Double DQN + replay priorizado) + Q-table por tile + viés
  de navegação; nesta etapa a jogatina está limitada a andar, com visão 64×48, radar de tilemap, **reconhecimento
  de tela** para seleção de idioma/dificuldade, e aprendizado persistido no navegador.
  Sem backend, sem API externa.
- 🕹️ **Tele-controle completo** — teclas de direção, A/B/X/Y, Start/Select.
- 💾 **Save States** — salva/carrega dois slots de estado do jogo, guardados no navegador (IndexedDB).
- 📱 **Controles de toque** — botões redondos para direções, A/B/X/Y, L/R e Start/Select. O botão **Controle Touch** mostra o controle abaixo do jogo; em tela cheia, controles maiores e semitransparentes aparecem nas bordas e podem ser ocultados pela barra superior.
- 🖥️ **Tela cheia** — jogo centralizado em paisagem; quando a orientação nativa não puder ser bloqueada, a tela gira por CSS. Os controles aparecem tanto no modo manual quanto no modo IA e podem ser ocultados; o botão **Sair da tela cheia** permanece disponível. Se usar a tela cheia do próprio EmulatorJS, os controles são apresentados dentro dela.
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
| **L / R** | Q / E |

## Como rodar em desenvolvimento

Requer Node.js (v20+ recomendado).

```bash
npm install
npm run dev      # servidor de desenvolvimento em http://localhost:3000
npm run lint     # verificação de tipos (tsc --noEmit)
npm test         # testes de formatos e persistência dos saves
npm run build    # build de produção em dist/
npm run preview  # pré-visualiza o build de produção
```

## Jogos e ROMs

Para jogar um arquivo do seu aparelho, clique em **Abrir ROM**:

- `.gba`: Game Boy Advance (núcleo mGBA).
- `.sfc`, `.smc`, `.fig`, `.swc`, `.bs`: Super Nintendo (núcleo Snes9x).
- `.zip`: identifica automaticamente uma única ROM SNES ou GBA pelo nome do arquivo
  dentro do ZIP e a extrai no navegador. ZIPs sem ROM reconhecida ou com mais de uma
  ROM são recusados. Arquivos compactados e ROMs estão limitados a 64 MB.
- `.7z`: selecione **Game Boy Advance** ou **Super Nintendo** na janela exibida; a
  extração é feita pelo EmulatorJS. Use um arquivo com apenas uma ROM. O sistema
  não é detectado automaticamente dentro de 7z.

Para adicionar jogos à biblioteca do site, coloque os arquivos em `public/games/`
e edite `public/games.json`. ROMs `.gba` são reconhecidas pelo nome. Para arquivos
`.zip` e `.7z` do catálogo, informe explicitamente `"system": "gba"` ou
`"system": "snes"` e inclua apenas uma ROM compatível no arquivo. Por exemplo:

```json
{ "title": "Meu jogo GBA", "file": "games/meu-jogo.zip", "system": "gba" }
```

O repositório atualmente inclui `public/games/Super Metroid.sfc`; ele está
**versionado no Git**, não ignorado. O projeto pode incluir conteúdo feito por fãs,
mas isso não garante autorização para distribuir ou usar conteúdo protegido de
terceiros. Verifique os direitos aplicáveis antes de publicar ou compartilhar ROMs.

## Onde ficam os saves

Os dois slots de save state são guardados no IndexedDB **deste navegador e deste
site**, não em uma conta ou servidor. Reabra a mesma ROM no mesmo navegador e
perfil para recuperar seus slots: em ROMs locais a identificação usa SHA-256 do
conteúdo, não o nome nem o endereço temporário. Uma ROM extraída de ZIP usa o
conteúdo descompactado; para 7z usa-se o arquivo compactado. Alterar o conteúdo
ou recomprimir um 7z pode criar outra identificação. Saves de jogos do catálogo
continuam associados ao caminho do arquivo, preservando os slots existentes.

Os saves não sincronizam entre aparelhos ou perfis, e outros usuários do mesmo
perfil do navegador podem acessá-los. Limpar os dados do site, usar navegação
privada ou perder o armazenamento pode apagá-los. Saves antigos de ROMs locais
que foram associados a URLs temporárias não podem ser recuperados automaticamente.
As gravações normais do jogo (quando suportadas pelo núcleo) também usam um nome
estável para ROMs locais. Abra o site em HTTPS para identificar ROMs locais.

## Gravação de vídeo do jogo

Com o jogo iniciado, toque em **Gravar vídeo** na página ou na barra de tela cheia.
Toque em **Parar gravação** e depois em **Baixar vídeo** antes de fechar o jogo.
O vídeo contém somente a imagem do jogo, sem áudio, controles sobrepostos ou painel
da IA. É criado localmente no navegador e não é enviado automaticamente. Envie o
arquivo baixado na conversa se quiser compartilhá-lo. Prefira trechos curtos: a
captura fica na memória até o download e é perdida ao fechar ou trocar de jogo.
O formato é WebM ou MP4 conforme o suporte do navegador; caso a gravação não seja
suportada, o player informa o erro. Confira o arquivo no aparelho antes de enviá-lo.
A taxa de bits acompanha o tamanho da tela (até ~8 Mbps) para o texto do HUD continuar legível.

Para o momento exato, use **Print**: ele baixa um PNG da imagem do jogo sem controles
nem painel, útil para conferir alvos, portas e saltos. **Baixar print** fica ao lado de
**Baixar vídeo**. Arquivos grandes podem ser enviados por link (Drive, YouTube não listado)
em vez de anexo; a conversa aceita o link, mas não consegue abrir arquivos que ficam só
no aparelho.

## IA autônoma interna

A IA roda **100% no navegador**, sobre o EmulatorJS — não há backend nem chamada a API externa. Ela é
disponibilizada no player pelo botão **"Jogar com IA (Tela Cheia)"** (o jogo manual com teclado e
Controle Visual continua funcionando normalmente). A IA caminha e tem ações experimentais
restritas de salto e tiro em bloco durante a fuga temporizada.
Na sala 36019 a IA usa o salto na rota de retorno após confirmar o temporizador decrescente.
Em outras salas durante uma fuga temporizada, uma heurística experimental tenta saltar pequenos
degraus quando há chão estável e espaço acima. Ela exige confirmação do temporizador, posição
confiável e dados de cenário; não identifica todas as cenas nem garante completar a fuga.
A tecla de salto é lida da configuração do jogo e deve ser distinta da tecla de tiro; se não
puder identificá-la, o salto não ocorre. O tiro comum experimental só é enviado quando a fuga
está comprovadamente temporizada, um bloco de tiro é detectado e confirmado em linha reta,
não há inimigo na trajetória, a arma comum está selecionada e a configuração identifica A
como tiro (distinto do salto). São até três pulsos; a detecção usa o tilemap de Super Metroid
e pode não funcionar nesta ROM. Não dispara mísseis nem combate, e pode precisar de ajuda
manual. O menu automático tenta selecionar PORTUGUÊS e FÁCIL
por reconhecimento visual; se a leitura da tela ou da memória falhar, selecione manualmente.
Ao iniciar a IA, os botões pendentes são liberados uma vez.

A sequência de referência fornecida pelo usuário também pede **Controles GBA: ON** e
**Corrida Autom.: ON** antes de iniciar no modo Fácil. Essas duas configurações e a
entrada nos demais menus ainda devem ser feitas manualmente: o auto-menu atual não
as reconhece nem altera.

Para os passos **12–28**, a IA compara localmente o quadro atual do jogo com versões
reduzidas das imagens de referência, ignorando o HUD, linhas turquesa, avisos e a
personagem nas referências. Reconhece o início do passo 12 ou 19 após duas observações
compatíveis e segue as direções em ordem; no passo 12 começa à esquerda e no passo 22
vai à esquerda. O roteiro usa apenas caminhada e solta a direção durante as quedas
detectadas nos passos 14–17. A posição da personagem precisa ser obtida com segurança
da WRAM, mas não exige números de sala pré-cadastrados. Ao perder semelhança, aguarda;
após dez segundos sem reconhecimento volta à navegação geral.

Os passos **29–74** ainda não têm roteiro visual individual. O salto temporizado adicional
é genérico e não interpreta os desenhos dessas imagens; pode não funcionar em paredes altas,
vãos ou cenas que exijam outro movimento. O combate, o desvio do ataque do olho e a coleta
dirigida de fragmentos ainda **não estão implementados**. A imagem 45 mostra o bloco já
aberto; o tiro nele não foi validado e depende da detecção de bloco no tilemap. As imagens
do olho seguro e da animação de ataque têm frames amarelos semelhantes: não é seguro presumir
o estado a partir de um quadro isolado. Quando a heurística não reconhecer um obstáculo ou
for necessário outro tipo de tiro, é preciso ajudar manualmente.
A rota anterior da sala 36019 tem prioridade e continua com a exceção de salto
somente no retorno com temporizador confirmado. O painel mostra a ação, a sala e
X, Y quando a WRAM está disponível.

Esse reconhecimento é **experimental**, sensível ao enquadramento, animação, câmera
e semelhança entre plataformas. Os testes usam as imagens fornecidas e quadros
simulados; não comprovam o percurso na ROM real. Pode ser necessário ajudar
manualmente ou calibrar a comparação e as distâncias após teste na partida.

- **Visão** (`visionSensor.ts`): captura o canvas em 64×48 na proporção real do núcleo (4:3 no SNES,
  3:2 no GBA), ignorando o HUD. Ancora o personagem pela **posição da WRAM (mundo − câmera)**, então
  piso/obstáculo são medidos na coluna certa mesmo com a Samus parada. O **mapa de sólidos tem memória
  temporal** (só vira parede o que fica estático por vários frames), evitando que inimigos parados,
  água animada e HUD contaminem a colisão. Também calcula movimento, bordas, ameaças, espaço de pulo e
  saliências — é o que permite a navegação sem WRAM (GBA).
- **Cena** (`sceneAnalyzer.ts`): lê o tilemap da WRAM e calcula um **caminho BFS com predecessores**
  até a porta/passagem mais próxima, entregando o **próximo passo** do trajeto (não só o sinal da
  direção). O radar pode representar caminhos verticais, mas a IA não sobe degraus sem pular.
  Ao entrar numa sala, a porta de entrada fica
  temporariamente fora dos objetivos para evitar ping-pong entre duas salas. Inclui radar 15×11 e
  guarda contra tilemaps corrompidos. Para Super Metroid, usa informações de PLMs para reconhecer
  tampas de portas: cinzas próximas bloqueiam apenas o lado em que estão, a menos que uma
  transição próxima e os blocos da tampa indiquem passagem livre; nesse caso, tenta atravessar.
  Se estiver bloqueada, tenta o outro lado quando disponível. Azuis, vermelhas, verdes e amarelas são tratadas como portas que
  abrem com tiro comum, conforme a regra desta versão do jogo. Contudo,
  nesta etapa a IA não atira e portanto não abre portas fechadas. Outros jogos ou hacks
  podem exigir armas diferentes ou alterar os PLMs, e podem não ser reconhecidos corretamente.
  Quando não há alvo horizontal claro, procura uma abertura para descer no tilemap e pode
  caminhar até ela; isso é uma heurística, não uma garantia de aterrissagem segura. Na sala
  36019, tenta seguir à direita e cair na primeira passagem; com contagem regressiva confirmada,
  tenta subir pela rota de retorno. Os pontos são aproximados e precisam de validação na ROM real.
- **Memória** (`wramReader.ts`): decodifica a WRAM real do save-state do snes9x com parser binário por
  tamanho de bloco (`RAM:131072:`), com fallback para base64/gzip. Entrega estado do jogo, posição,
  câmera, itens, vida, inimigos/chefes e identificadores de sala/área, além de eventos de dano a
  inimigos e de munição desperdiçada.
- **Agente** (`neuralAgent.ts`): MLP **32→48→17** com **Double DQN**, **retornos n-step (γ^n)**,
  **replay priorizado** (amostragem proporcional por soma cumulativa) e **rede-alvo com atualização
  Polyak**. Otimizador **Adam** com perda **Huber** (gradiente clipado) para estabilidade, e features
  **estacionárias** (sem epsilon/recompensa no estado, que quebravam a consistência do replay).
  Q-table por tile e bônus de novidade por sala. Em **Treino**, a memória de navegação associa
  a recompensa da ação anterior à região e à direção percorrida; a política prefere a direção
  com melhor retorno conhecido e pode tentar a alternativa após travamento ou perda. Em **Jogo**
  usa o que já foi aprendido sem atualizar essa memória. A rede treina em paralelo, mas não
  escolhe ações de combate. As 17 saídas antigas continuam para compatibilidade. Pesos, Q-table
  e memória de navegação são persistidos no IndexedDB `RetroPlayBrains`, com autosave.
- **Analisador espacial** (`spatialAnalyzer.ts`): extrai da imagem uma posição estimada do
  personagem e obstáculos laterais e entrega essas coordenadas à política de caminhada. É uma
  heurística local, não um detector de objetos treinado: movimento de câmera, inimigos e fundos
  podem confundir a posição. Sem WRAM, não inventa recompensa ou posição mundial.
- **Controlador** (`aiController.ts`): loop ~30 Hz, retomada do núcleo, turbo e telemetria.
  Na jogatina, a barreira de entrada (`emulatorBridge.ts`) permite esquerda/direita e, na fuga
  com contagem regressiva confirmada, o salto identificado e o tiro comum A para um bloco
  alinhado confirmado. Sem WRAM, permite somente esquerda/direita. Ao detectar troca de sala
  com posição e direção recentes, evita voltar pela entrada enquanto estiver nas proximidades;
  um roteiro visual explícito tem prioridade sobre essa proteção. Com posição disponível na WRAM,
  se uma direção não produzir movimento
  por vários ciclos, tenta a outra. Mantém a direção enquanto ela está disponível para evitar
  inversões rápidas, e solta o controle horizontal ao detectar uma queda planejada. Se detectar
  repetidas inversões nos mesmos pontos, libera os botões e informa que precisa de ajuda. Retoma
  ao mudar de sala, após uma mudança consistente do cenário, ou se o usuário mover a personagem.
  É uma heurística que depende da posição na WRAM e pode não identificar todos os ciclos.
  Enquanto a partida está ativa, ficar sem deslocamento ou repetir o trajeto de ida e volta não
  ganha nem perde pontos de movimento. No treino, uma tentativa sem progresso é registrada como
  retorno zero e pode orientar a escolha da alternativa. Distância já percorrida não gera novamente
  bônus de progresso horizontal. Danos e outros eventos continuam contando; sem WRAM não se inventa
  posição nem progresso. Não usa teclado sintético se o núcleo não está pronto. Ao iniciar a IA
  e após restaurar estados, libera entradas pendentes no núcleo. A IA pode ficar parada diante
  de obstáculos que exigem pulo ou tiro. No modo **Treino**, pode restaurar um estado inicial.
- **Menu automático** (`menuNavigator.ts`, `menuOcr.ts`): usa OCR local nas telas de idioma e
  dificuldade e detecta o marcador vermelho para navegar até PORTUGUÊS e FÁCIL. A sessão de
  menu aceita apenas cima, baixo e confirmar, exige palavras de contexto e imagem atual,
  aguarda o cursor responder e é bloqueada quando a partida começa ou após confirmar FÁCIL.
  A identificação é heurística: em menus desconhecidos, sem WRAM, sem cursor ou com falha de
  OCR, selecione manualmente. Não envia imagens a serviços externos. Essas proteções não foram
  validadas em uma partida real e a identificação pode falhar em outros jogos ou hacks.
- **Painel** (`InternalAiPanel.tsx`): status, modos (Treino/Jogo), turbo, menu automático,
  reset, canvas de visão, radar, telemetria e export/import de pesos.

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
│   ├── neuralAgent.ts       # MLP + Q-table + persistência
│   ├── walkingPolicy.ts     # Política e filtro de comandos de caminhada
│   ├── walkRecovery.ts      # Evita repetir direção sem progresso
│   ├── walkIntent.ts        # Mantém direção e interrompe caminhada na queda
│   ├── movementReward.ts   # Detecta inatividade e trajetos repetidos
│   ├── roomRoute.ts        # Rota indicada e salto restrito durante contagem regressiva
│   ├── spatialAnalyzer.ts   # Posições aproximadas extraídas da imagem
│   ├── navigationMemory.ts  # Recompensas por região e direção
│   ├── menuNavigator.ts     # Classificação de tela + orientação de menu
│   ├── menuOcr.ts           # Reconhecimento local das palavras do menu
│   ├── aiController.ts      # Loop da IA + orientação de menu
│   ├── rom.ts               # Formatos, ZIP e identidade estável das ROMs locais
│   └── saveDb.ts            # CRUD dos save states no IndexedDB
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
Os núcleos e o runtime são projetos de terceiros (snes9x, mGBA, EmulatorJS). Você é responsável por
ter autorização para os jogos (ROMs) que carregar.
