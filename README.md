# RetroPlay (`harahelkrama-droid/Emulator-VGA`)

## Saves locais no navegador

Os save states ficam armazenados localmente no IndexedDB do navegador, sem conta Firebase, cobrança ou sincronização automática. Eles ficam disponíveis no mesmo perfil e endereço do site; limpar os dados do navegador ou trocar de dispositivo pode removê-los.


Biblioteca web responsiva para jogos de **Game Boy Advance** e **Super Nintendo**, com emulador no navegador, save states locais e controles de teclado, gamepad e toque.

## Agente de IA que joga (`ai-agent/`)

O agente lê a tela do emulador com um modelo multimodal e pressiona os botões sozinho. Roda no seu computador, com a chave da API no `.env` local, e não faz parte do site publicado. Escolhemos automação externa com Playwright porque a página é estática e qualquer chave no navegador fica exposta a scripts de terceiros. Detalhes, provedores, salvaguardas e limitações estão em [`ai-agent/README.md`](ai-agent/README.md).

```bash
cd ai-agent && npm install && npx playwright install chromium
cp .env.example .env   # preencha a chave e o modelo
npm start              # com o app rodando em outro terminal (npm run dev)
```

## Estrutura do projeto

- `index.html` / `src/` — aplicação React + Vite (biblioteca, player EmulatorJS, save states locais no IndexedDB e exportador de `index.html` único para GitHub Pages).
- `ai-agent/` — agente externo de IA que joga pelo navegador (ver seção abaixo).
- `memoria-do-projeto.json` — memória persistente do projeto (jogos, arquivos importantes, modificações e decisões).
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
npm run check:all          # suítes puras (catálogo exportado, caminhos de save)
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
   standalone de verdade. A ordem é `standalone-export/index.html` → `dist-standalone/index.html`.
   Se nenhum deles existir, o app avisa: rode `npm run build` antes de exportar.
   `scripts/embedStandalone.mjs` grava a mesma cópia em `dist/standalone-export/` (o que o Pages
   publica) e em `public/standalone-export/` (o que o dev server serve), e
   `scripts/checkStandaloneBundle.mjs` falha se as duas divergirem.

4. ROMs com header de copier de 512 bytes (`.smc`/`.fig`) são aceitas: a detecção do cabeçalho
   SNES testa os offsets `0x7FC0/0x81C0/0xFFC0/0x101C0` com e sem o header de 512 bytes.

## Saves no navegador

Os 2 slots de save state por jogo ficam armazenados no `IndexedDB` (`RetroPlaySaves`) separados por chave de jogo (ROMs abertas localmente via **Abrir ROM** usam o próprio nome de arquivo sem sobrescrever jogos da biblioteca).
