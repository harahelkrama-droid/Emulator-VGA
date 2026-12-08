# RetroPlay (`harahelkrama-droid/Emulator-VGA`)

## Saves na nuvem por conta

Save states podem ser sincronizados entre dispositivos usando contas protegidas por email e senha. Configure Firebase Authentication e Cloud Storage seguindo [o guia de saves na nuvem](docs/cloud-saves.md). Sem a configuração do serviço, os saves online ficam desativados.

Biblioteca web responsiva para jogos de **Game Boy Advance** e **Super Nintendo** com **IA local integrada sem necessidade de API**, leitura de memória WRAM em tempo real, filtragem de objetos estáticos do cenário, análise de peças de armadura/habilidades e controle de reset de energia.

## Estrutura do projeto

- `index.html` / `src/` — aplicação React + Vite completa (biblioteca, player EmulatorJS, saves privados na nuvem, IA local e exportador de `index.html` único para GitHub Pages).
- `public/atualizacoes.html` — notas de versão e roadmap.
- `public/games.json` — catálogo lido pela biblioteca.
- `public/games/` — ROMs autorizadas incluídas no repositório, quando permitido.
- `public/assets/` — capas em PNG/JPG/JPEG/WEBP.
- `public/manifest.webmanifest`, `public/service-worker.js`, `public/app-icon.svg` — suporte PWA e cache offline resiliente.

## Como rodar e testar

```bash
npm ci                     # lockfile oficial (bun.lock foi removido: dessincronizava versões)
npm run dev                # http://localhost:3000
npm run lint               # tsc --noEmit
npm run check:all          # 7 suítes puras (guardião, codex, mapa, agente, espacial, autônomo)
npm run build              # app + standalone + cópia publicável + validação do bundle
```

Node **22** (ou ≥ 20.19): o Vite 8 e o `@vitejs/plugin-react` 6 exigem `^20.19.0 || >=22.12.0`.
O CI (`.github/workflows/checks.yml`) roda `tsc`, `check:all`, `build` e `check:standalone`; o
`pages.yml` publica a pasta `dist/` com `npm ci`.

## Segurança e reputação do domínio

O repositório mantém cabeçalhos de segurança HTTP (`Strict-Transport-Security`,
`X-Content-Type-Options`, `X-Frame-Options`, `Content-Security-Policy`,
`Referrer-Policy`, `Permissions-Policy`) em `vercel.json`, `netlify.toml` e
`public/_headers`, com CSP via `<meta>` no `index.html` como cobertura no GitHub
Pages (que não suporta headers customizados). Há também `robots.txt`, `sitemap.xml`
e páginas institucionais visíveis — Política de Privacidade, Termos de Uso e
Contato — além de `SECURITY.md` para divulgação responsável de vulnerabilidades.
A auditoria completa está em [`docs/auditoria-seguranca.md`](docs/auditoria-seguranca.md).

## Cuidado importante ao publicar no GitHub Pages

1. Arquivos `*.gba`, `*.sfc` e `*.smc` não são ignorados pelo `.gitignore`; verifique seus direitos antes de incluí-los no repositório.
2. **Atenção ao `games.json`**: se o seu repositório no GitHub não incluir os arquivos em `games/`, mantenha `games.json` como `[]` no GitHub Pages (caso contrário, clicar em um cartão gerará erro 404 ao carregar a ROM) e use o botão **Abrir ROM** para jogar arquivos locais, ou envie ROMs autorizadas junto com o `games.json` correspondente.
3. Para publicar o site estático, use o job `pages.yml` (publica `dist/`) **ou** clique em **Baixar .zip p/ GitHub** dentro do app e envie o conteúdo para a raiz do repositório. O ZIP exportado atualiza `games.json` para listar apenas jogos cuja ROM existe em `games/`; se não encontrar ROMs, pede confirmação e exporta um catálogo vazio. O ZIP não inclui os arquivos de ROM: envie-os separadamente se houver autorização.

   O exportador **valida** o que baixa: recusa o shell do dev server (aquele que responde `200`
   com `<script src="/src/main.tsx">` em qualquer rota desconhecida) e só aceita o bundle
   standalone de verdade. A ordem é `standalone-export/index.html` → `dist-standalone/index.html`
   → `standalone.html` (cópia leve). Se o único candidato válido for a cópia leve, o app avisa:
   rode `npm run build` antes de exportar para publicar o app completo.
   `scripts/embedStandalone.mjs` grava a mesma cópia em `dist/standalone-export/` (o que o Pages
   publica) e em `public/standalone-export/` (o que o dev server serve), e
   `scripts/checkStandaloneBundle.mjs` falha se as duas divergirem.

4. ROMs com header de copier de 512 bytes (`.smc`/`.fig`) são aceitas: a detecção do cabeçalho
   SNES testa os offsets `0x7FC0/0x81C0/0xFFC0/0x101C0` com e sem o header de 512 bytes.

## Codex de Chefes (guia estratégico consultável)

`src/lib/bossCodex.ts` é uma base de conhecimento declarativa com **como vencer** cada chefe de Super Metroid / *X-Fusion*: Ridley (Ceres e Norfair), Torizo, Spore Spawn, Kraid, Crocomire, Phantoon, Botwoon, Draygon, Golden Torizo, Mother Brain e as entidades do mod (SA-X, Core-X, Metroid, Omega, Metroid Grande).

Cada entrada do codex declara:

- **assinatura** de reconhecimento (HP, tamanho da hitbox, mobilidade, paleta do sprite, rótulo do classificador de entidades);
- **ponto fraco** e **fila de munição** preferida, com **proibições** do guia (Phantoon nunca recebe Super Míssil — liga o modo fúria; o Golden Torizo agarra míssil normal no ar quando está parado);
- **janela de vulnerabilidade** medida por sensores reais (nível/queda de cor no sprite, crescimento da hitbox, HP caindo) com tolerância de fogo às cegas (`blindFireAfterTicks`);
- **posição e movimentação** exigidas pela luta (canto seguro no Spore Spawn, plataformas no Kraid, Space Jump no Ridley, empurrar o Crocomire para a parede de espinhos, emboscar o buraco do Botwoon);
- **faseamento** (Mother Brain em 3 fases, Ridley descarrega Super Mísseis e depois sustenta) e **eventos roteirizados** (deixar o Metroid Grande drenar; no prólogo o Ridley não morre — ele foge).

Três princípios de projeto:

1. **Prior + verificação.** O guia é um *prior*; o agente mede o dano real por tipo de munição e, se o prior não estiver ferindo, rotaciona para a alternativa. Se ~30 s de plano não tiraram 1 HP, ele abandona o plano e entra em modo de sondagem (`probeMode`).
2. **Identidade pegajosa.** O rótulo do chefe não pisca a cada tick: só muda quando outro candidato vence com folga. Após a primeira vitória, a sala fica vinculada à estratégia (`bossRoomBindings`) e o registro vai para o IndexedDB (`ai_knowledge`) com o nome do chefe e a tática vencedora.
3. **Converte em teclas, não em sugestão.** A diretiva vira `keys[]` reais: seleciona o slot de munição no HUD com SELECT antes de atirar, segura o gatilho por 3 ticks para carregar, mira no ponto fraco e respeita a distância de segurança do chefe.

Durante a luta o player mostra o painel **“Plano do Chefe”** com fase, arma escolhida, ponto fraco, estado da janela, dano acumulado, fonte do conhecimento e avisos de rotação/sondagem.

### Verificação (sem precisar do emulador)

```bash
npm run check:bosses   # 89 checagens do codex puro (reconhecimento, janelas, proibições, faseamento, custo < 0,02 ms/tick)
npm run check:agent    # 23 checagens do agente inteiro contra uma WRAM sintética com física de brinquedo
```

`check:agent` usa `scripts/bossAgentSim.ts`, que simula a sala (Samus anda/pula, SELECT cicla o item do HUD, o HP do chefe só cai com a janela aberta — cor pintada no frame). Para inspecionar um tick a tick: `DUMP=torizo-kill npx tsx scripts/bossAgentSim.ts` (ou `DUMP=all`).

## Exploração com o mapa do jogo e checklist de objetivo

O pedido do projeto é: **reativar as energias, pegar todos os bônus (mísseis, bombas, tanques de
energia), derrotar os chefes e depois voltar onde não dava para passar** quando a habilidade
necessária existir. `src/lib/mapStrategy.ts` (puro) implementa isso em três peças:

**1. Detector de "estou perdido" (`detectLost`).** Não é "ficou parado": são três sinais
diferentes, cada um com recuperação própria — `OSCILLATION` (vai e volta entre as mesmas salas),
`STALL` (empurrando a mesma parede), `NO_PROGRESS` (anda, anda e não descobre sala nem item
novos). Severidade ≥ 2 libera a consulta do mapa; durante luta de chefe ou cutscene, nada
interrompe (severidade 3 ainda assim espera o refratário).

**2. Ler o mapa do jogo (`readMapScreen`).** No Super Metroid o mapa é **START** (o SELECT só
cicla item especial — manual, seções 1 e 6), e a tela pinta sala descoberta em rosa, sala
ainda não mapeada em azul, com o ponto de Samus piscando em branco. O agente abre o mapa, lê a
tela de verdade e fecha em ~4 ticks (~0,5 s):

- **cobertura** (quanto do que o mapa revela já está rosa) — a partir de 92% o mapa é
  considerado esgotado e a consulta para de acontecer;
- **direção do desconhecido**: o centróide da massa azul em relação ao ponto de Samus vira um
  viés (`RIGHT`/`LEFT` também ajusta `preferredDirection`, porque metade da heurística do
  agente só pensa em esquerda/direita).

O classificador rejeita tela que não é mapa (pouca tinta ou texto concentrado demais), então
uma leitura errada não engana o plano — e há refratário adaptativo: se uma leitura não rendeu
sala nova, a próxima espera 3× mais (até o teto do ciclo periódico), porque reler o mesmo mapa
sem ter aprendido nada é só tempo parado.

**3. Objetivo e rota (`planNextTarget`, `buildChecklist`).** O grafo de salas ganha valor por
sala (item pendente, painel de energia a acionar, chefe não vencido, sala nova, perigo já
sofrido ali) e a rota é BFS **só por portas que dá para abrir agora**. A cor de cada porta é
reconhecida do frame (`classifyDoorColor`) e mapeada nas regras do manual:

| Cor da porta | Abre com | Falta o quê? |
|---|---|---|
| Azul | feixe ou bomba | — |
| Vermelha | 5 mísseis | Missile Launcher + munição |
| Verde | 1 super míssil | Super Missiles + munição |
| Amarela | 1 power bomb | Power Bombs + munição |
| Rosa | já aberta | — |

Daí o comportamento pedido: com 4 mísseis, a comporta vermelha **não recebe tiro nem tempo** —
ela entra no backlog com o motivo exato ("faltam 1 míssel(is)") e a sala do outro lado continua
como alvo futuro. Quando a munição aparece, `reopenBacklog()` reabre a entrada, o grafo
desmarca a porta como trancada (`refreshLockedDoors`) e o agente volta lá. Sem isso o grafo
guardaria um "não" para sempre.

O checklist compara com os totais do vanilla (14 tanques de energia, 4 reservas, 46 expansões de
míssil = 230, 10 de super = 50, 10 de power bomb = 50) mais as 14 habilidades, chefes e
painéis. Quando nada mais está pendente, entra no modo retorno: rota BFS de volta à primeira
sala da sessão — não é só uma mudança de rótulo.

Sala com lava (o print clássico de Norfair): no Super Metroid a lava **não é um tipo de bloco**
— o mapa de sala mostra "chão sólido" — então a superfície é detectada pela **cor do pixel**
(`senseMoltenLake`) e vira veto de piso, com varredura de queda e commit de rota pela beirada.
**Dois tiers de cor**, porque o hack não usa a paleta do vanilla: o `orange` (#f87828, o lago
clássico) é o primeiro; se ele não vê nada, o `red-hot` varre a banda inferior procurando a lava
carmim do X-Fusion, medida frame a frame no print real do usuário: corpo `#d22b30`/`#d01010`
(r≈210, g≈16-43) e bolha incandescente `#f8c860`. Os dois cortes que separaram a lava da
plataforma foram `r > 185` (a laca quente do tijolo é `#b11014`, r=177) e exigir **≥2 pixels
incandescentes** + **≥3 linhas de profundidade** — assim painel vermelho decorativo não vira lago
e sala de Norfair sem lava continua andando no chão. O `red-hot` marca célula a célula e preenche
só dentro da corrida da superfície: a plataforma onde a Samus está continua firme (no print,
superfície na linha 22, colunas 12-19, plataforma (23,4) intacta).

Se a saída é uma comporta fechada no teto, a jogada é a humana: andar até embaixo, SELECT no
míssil, **atirar para cima e pular**. Com **Gravity Suit**, a lava deixa de vetar e a travessia
usa os pulos em cadeia do Space Jump. O menu/mapa obedece ao relógio da sessão: abre **3
minutos depois do load** (reancora ao voltar do título) ou **logo após carregar um save-state**,
e com o mapa na tela um toque para a direita e dois para a esquerda varrem as áreas vizinhas
procurando a sala da habilidade pendente.

Autocorreção (`src/lib/selfCorrection.ts`) — o laço que faltava. Toda vez que a IA apanha
num lugar que o detector dela chamou de seguro, o WRAM rotula o pixel („aqui doeu‟ / „aqui era
firme‟) e `deriveMoltenCalib` pergunta ao próprio frame se as duas classes separam: se sim, o
corte da lava é derivado e adotado **no tick seguinte** (no print real a regra ancorada dá
r>199 contra o r>185 que foi fixado à mão — a mesma conta); se não separam, nada é inventado e
ela só marca a célula como perigosa. Outras falhas com causa viram correção do mesmo jeito:
cor de porta contradita pelo estado real da hoja (corrige a cor e encolhe o raio da amostra,
que era o que comia a pulga de fogo), três tiros sem efeito numa comporta (a célula para de ser
tratada como quebrável), dano onde o perigo era conhecido (custo de pouso sobe em degraus de +2,
teto +6) e „perdido‟ por oscilação. Cada correção nasce `ACTIVE`, vira `HELPED` se sobreviver
900 ticks sem repetir, e é **revertida** na terceira repetição — errar é permitido, insistir no
erro não. O caderno aparece no painel „Mapa & Objetivos‟ com as cores medidas e persiste em
`localStorage` por ROM, então a paleta do hack não é reaprendida a cada sessão (nem vazada para
uma partida vanilla).

Perfil da ROM: o header é farejado ao montar (`SNESFOREVER.COM.BR` = X-Fusion) e aí o checklist
troca os totais vanilla pelos do hack — **47 mísseis e 7 Reserve-X em 7 setores** (SRX/MDK/TRO/
PYR/AQA/ARC/NOC, conferidos no zerado 100% do GebirgeBR, youtube.com/watch?v=7I3R3Rfv-3k) —, o
espinho passa a custar o dobro no pathfinding ("dano desgraçado, não tome dano de espinho não")
e cutscene longa é pulada com X, como o hack manda.

O painel **“Mapa & Objetivos”** mostra alvo e rota, barra de cobertura, portas da sala atual com
a cor reconhecida, o backlog ("voltar quando tiver o item") e o que falta do checklist.

Para calibrar os detectores com material real, `scripts/videoFrames.py` amostra um vídeo de
gameplay (frame a cada N segundos) e imprime as paletas dominantes do chão/HUD — é como se
confere, por exemplo, se a lava do hack bate com os thresholds do `senseMoltenLake`. A mesma
receita vale para um print/PDF: recortar o canvas 256×224 e rodar `senseMoltenLake` no frame —
é assim que o tier `red-hot` foi calibrado e é assim que ele é regressado em
`npm run check:map` (seção E):

```bash
python3 -m venv /tmp/vid && /tmp/vid/bin/pip install av pillow numpy
/tmp/vid/bin/python scripts/videoFrames.py gameplay.mp4 --every 1 --out video-analysis
```

```bash
npm run check:map    # 49 checagens do módulo (portas, tela de mapa pintada, rota, backlog, checklist)
npm run check:selffix # 43 checagens do laço erro→diagnóstico→parâmetro→reversão
npm run check:nav    # 59 checagens do agente num mundo de várias salas: mapa, lava e a
                     # autocorreção fechada (paleta desconhecida descoberta apanhando, seção J)
npm run check:all    # tudo: codex de chefes + mapa + autocorreção + escolta + as duas simulações (306)
```

## Escolta de Metroid (seguir o bicho em vez de brigar com ele)

No Super Metroid — e no hack X-Fusion em particular — o Metroid Grande / Ômega não é um inimigo
a matar: ele é o **roteiro**. É ele que abre a rota, e é atrás dele que a Samus tem que ir. Os
prints da corrida mostraram os dois modos de errar isso, e os dois custam o `TIME`:

| erro | o que acontecia | o que vale agora |
| --- | --- | --- |
| atirar no bicho | Metroid só morre **congelado + míssil**; sem isso, é tiro no nada com o relógio correndo | `metroidKillReady(beamsMask, missiles)` é a única fonte da verdade: sem Ice Beam + míssil a IA **não** atira nem no ômega nem na escolta |
| ficar paradinha "no ritmo" | ela entrava na zona do bicho, não precisava andar, e passava segundos ali até perder o tempo | "estar na zona" não é plano: ela avança para a **saída na direção do bicho**, e o objetivo real da sala (item, porta) continua valendo |

A regra fica num módulo puro, `src/lib/metroidEscort.ts` (`decideEscort`), com cinco ações
(`FOLLOW`, `CHASE_DOOR`, `HOLD`, `FIGHT`, `NONE`):

- **`FOLLOW`** — zona de 56..150 px do bicho, com `ignoreMobs` (mobilha no caminho não puxa a
  Samus para uma briga que não leva a lugar nenhum) e alinhamento vertical de ±14 px.
- **`CHASE_DOOR`** — o bicho saiu da tela (ou está encostado no batente): corre para a mesma porta
  e a memória de 260 ticks segura o rumo entre um quadro e outro.
- **`HOLD`** — só no prólogo, onde o dreno **resolve** alguma coisa (vida baixa, sem itens do
  evento, SA-X/contagem ativa): ela deixa drenar, e mesmo assim **chega no contato** (o dreno é
  por toque), não espera de longe. `HOLD` tem paciência de 420 ticks; passou disso, volta a navegar.
- **`FIGHT`** — só com gelo + míssil na mão e ele a menos de 96 px.

### O falso-positivo de perigo (por que "sala vermelha" não pode travar a sala)

Um de prints tinha chão **carmim de cenário** — mesma paleta da lava, sem fazer nada. O detector
de lava é por cor, então vetava o caminho inteiro: a IA dançava na beira com o countdown comendo
a run. Agora o detector tem contraditório:

1. **testemunha** — cada tick com ela dentro de uma célula marcada sem perder um ponto de vida é
   prova de que ali não há lago (o dano é lido da variação de HP do próprio tick, antes de ser
   rotulado, senão um lago verdadeiro seria apagado pela testemunha);
2. **prova de sala** — 4 células firmes, ou o lago encolher abaixo de 55%, derrubam o veto da sala
   inteira e registram `HAZARD_FALSE_POSITIVE` no caderno de autocorreção, com o efeito
   `vetoRoomOff` (a sala sai do veto de forma permanente — mas dano real re-liga o detector: prova
   positiva tem precedência);
3. **sonda deliberada** — se o veto a deixa presa mais de 90 ticks sem progresso, ela **atravessa**
   o chão marcado por até 150 ticks para medir. Errar custa alguns pontos de vida; não arriscar
   custa a corrida. Se doeu durante a sonda, o veto volta e ela não insiste (2 falhas = trava de
   900 ticks).

### Verificação

`npm run check:escort` roda o contrato da escolta (25 verificações, sem emulador), e
`scripts/mapAgentSim.ts` cobre os três cenários de quadro real: `K0` (dreno do prólogo ≠ esperar
para sempre), `K` (chão carmim que não machuca: o veto cai em segundos e o item é pego) e `L`
(Metroid atravessando a sala: ela vai atrás dele pela porta, sem gastar munição). Tudo dentro de
`npm run check:all`.

## Recursos da IA Local (Sem API)

- **Visão + WRAM SNES**: captura o quadro real sem tela preta (`preserveDrawingBuffer`) e lê posição, portas, blocos quebráveis, itens, munição e reserva de energia.
- **Filtro de cenário estático**: ignora objetos de fundo sem hitbox (`xRadius/yRadius === 0`), flags intangíveis (`$7E:0F86`) e alvos imóveis que não recebem dano após tentativas de ataque.
- **Análise de armadura e peças**: acompanha em tempo real todas as 16 peças principais (Varia Suit, Gravity Suit, Morph Ball, Bombs, Spring Ball, Hi-Jump, Speed Booster, Space Jump, Screw Attack, Charge, Ice, Wave, Spazer, Plasma, Grapple Beam e X-Ray Scope) além de Tanques de Energia, Reserva de Energia e Mísseis.
- **Reset de energia**: botão dedicado no player e detecção automática quando o jogador reinicia o jogo, carrega save ou recupera a barra de energia após derrota.
- **Chefes pelo método certo**: ver **Codex de Chefes** acima — munição, ponto fraco, timing e posicionamento por chefe, com verificação do dano real.
- **Sala limpa primeiro**: a conferência periódica de inventário não abre o menu com inimigo vivo na tela, e a luta de chefe não é interrompida por ela.

## Saves no navegador

Os 2 slots de save state por jogo ficam armazenados no `IndexedDB` (`RetroPlaySaves`) separados por chave de jogo (ROMs abertas localmente via **Abrir ROM** usam o próprio nome de arquivo sem sobrescrever jogos da biblioteca).
