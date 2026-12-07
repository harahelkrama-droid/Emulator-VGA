# Auditoria de Segurança Web, DevOps e Reputação de Domínio

**Projeto:** RetroPlay — Emulator-VGA (`harahelkrama-droid/Emulator-VGA`)
**Data:** 07/12/2026 · **Escopo:** todos os arquivos versionados do repositório
**Objetivo:** eliminar falsos positivos em filtros web corporativos (FortiGuard,
Cisco Umbrella, Google Safe Browsing, proxies transparentes) e sinalizar os riscos
reais remanescentes.

---

## 1. Arquivos de configuração de deploy e cabeçalhos de segurança

### Diagnóstico

| Item | Situação antes | Ação |
|---|---|---|
| Deploy | GitHub Actions → GitHub Pages (`.github/workflows/pages.yml`) | mantido |
| Cabeçalhos HTTP de segurança | **ausentes** — o GitHub Pages **não suporta** cabeçalhos customizados | CSP via `<meta>` no HTML + headers completos para Vercel/Netlify/Cloudflare |
| `vercel.json` / `netlify.toml` / `_headers` | **não existiam** | criados |
| `checks.yml` | token sem `permissions` explícitas | endurecido com `contents: read` |

### Correções aplicadas

- **`vercel.json`** (criado) — cabeçalhos em `/(.*)`:
  `Strict-Transport-Security` (63072000 s, includeSubDomains), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Content-Security-Policy` (completa), `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`,
  `X-Permitted-Cross-Domain-Policies: none`.
- **`netlify.toml`** (criado) — mesmos cabeçalhos em `/*` + `Cache-Control: immutable` em `/assets/*`.
- **`public/_headers`** (criado) — formato Netlify/Cloudflare Pages, copiado para `dist/` no build.
- **`index.html`** (editado) — `<meta http-equiv="Content-Security-Policy">` (cobertura no GitHub
  Pages, que ignora `_headers`), `<meta name="referrer">`, `X-Frame-Options` implícita via CSP
  quando o provedor suporta headers, `og:url`, `og:site_name`, `og:locale`, `<meta name="robots">`
  e `<link rel="canonical">`.
- **`.github/workflows/checks.yml`** (editado) — `permissions: contents: read` (menor privilégio).
- **`.github/workflows/pages.yml`** (editado) — comentário documentando a limitação do Pages.

### Política CSP (duas variantes, após o endurecimento)

**Principal — app (`index.html`) e páginas estáticas/institucionais**, com
`script-src` **SEM** `'unsafe-inline'`: os scripts inline de bootstrap/recovery
foram extraídos para `public/boot-guard.js`, e o plugin
`security-meta-csp-tighten` (vite.config.ts) remove o `'unsafe-inline'` da meta
no build. As páginas sem nenhum script (privacidade, termos, contato,
atualizações) fecham ainda mais: `script-src 'none'`.

```
default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self';
script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:
  https://cdn.emulatorjs.org https://cdn.jsdelivr.net;
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src 'self' data: https://fonts.gstatic.com;
img-src 'self' data: blob:; media-src 'self' data: blob:;
connect-src 'self' data: blob: https://cdn.emulatorjs.org https://cdn.jsdelivr.net
  https://generativelanguage.googleapis.com http://127.0.0.1:11434;
worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; manifest-src 'self'
```

**Rotas standalone** (`/standalone.html`, `/standalone-export/*`) — recebem uma
CSP própria (header dedicado em cada provedor + meta no `standalone.html`) que
mantém `'unsafe-inline'` no `script-src`: essas rotas são 100% JS inline por
design (cópia leve e export single-file). O export `standalone-export/index.html`
não carrega meta de CSP nenhuma (o `vite.config.standalone.ts` a remove).

Justificativa das aberturas remanescentes (todas necessárias ao funcionamento):

- `cdn.emulatorjs.org` / `cdn.jsdelivr.net` — núcleo do emulador (WASM) carregado
  em runtime (o espelho jsDelivr está com o commit **fixado em SHA** — cadeia de
  suprimentos determinística);
- `fonts.googleapis.com` / `fonts.gstatic.com` — fontes do site;
- `blob:`/`data:` — ROMs locais via `URL.createObjectURL`, capas e worklets do emulador;
- `generativelanguage.googleapis.com` — IA externa opcional (chave do usuário);
- `http://127.0.0.1:11434` — Ollama local opcional (loopback, nunca sai do aparelho);
- `wasm-unsafe-eval` — instanciação WebAssembly dos núcleos; `unsafe-eval` —
  glue dos núcleos Emscripten (única abertura de script que permanece no app).

> **Limite do GitHub Pages:** sem headers HTTP não há HSTS nem `frame-ancestors` no
> deploy atual. Se a reputação do domínio for crítica, considere apontar o deploy
> para Cloudflare Pages/Netlify (os arquivos de configuração já estão prontos) ou um
> domínio próprio com proxy que injete os headers.

---

## 2. Auditoria de dependências e scripts

### Dependências (`package.json` + `package-lock.json`)

- **Limpo.** Apenas pacotes oficiais do npm com lockfile versionado:
  `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`,
  `tailwindcss`, `lucide-react`, `typescript`, `tsx`, `@types/*`, `vite-plugin-singlefile`.
- Nenhum pacote abandonado/suspeito, nenhum `postinstall` de terceiros, nenhuma
  dependência de git/URL. CI usa `npm ci` (lockfile obrigatório). **`npm audit`:
  0 vulnerabilidades** (produção e dev, em 07/12/2026). Dependabot configurado
  (`.github/dependabot.yml`) para manter npm e actions atualizados.
- **Nenhuma chave de API, token ou segredo no código** (varredura por `api_key`,
  `AIza`, `Bearer`, `sk-` etc. — nenhum achado; a chave do Gemini é informada
  pelo usuário em runtime).

### Scripts externos carregados no navegador

| Origem | Uso | Risco | Mitigação |
|---|---|---|---|
| `fonts.googleapis.com` / `fonts.gstatic.com` | fontes | baixo (Google) | `preconnect` + CSP explícita |
| `cdn.emulatorjs.org` | loader + núcleos EmulatorJS | **médio** (CDN de terceiro pouco conhecido — pode estar em listas de "download de executáveis") | fallback por `cdn.jsdelivr.net` (CDN de alta reputação), CSP restrita aos dois hosts, verificação de saúde em `scripts/checkMirrors.mjs` |
| `cdn.jsdelivr.net` | espelho do loader | baixo | CSP explícita |
| `generativelanguage.googleapis.com` | IA opcional | baixo (Google) | só com chave do usuário |
| `127.0.0.1:11434` | Ollama local | nenhum (loopback) | CSP explícita |

**Recomendação (não bloqueante):** num passo futuro, self-host do `loader.js` e dos
núcleos em `public/` elimina o terceiro de menor reputação da cadeia de execução.

### Código minificado/ofuscado

- Varredura por `eval(`, `new Function`, `document.write`, `atob(`, `fromCharCode`,
  escapes `\xNN`, `javascript:`: **nenhum achado em código de primeira parte**.
- `public/standalone-export/index.html` é um **bundle de exportação minificado**
  (gerado por `vite-plugin-singlefile` via `scripts/embedStandalone.mjs`). É artefato
  legítimo do recurso "exportar para GitHub Pages", ficou **fora do `robots.txt`** e
  só é baixado sob demanda. Heurísticas de "script empacotado" podem estranhar o
  arquivo se ele for inspecionado isoladamente; se um filtro bloquear especificamente
  essa rota, ela pode ser movida para fora de `public/` sem impacto no app.
- Os scripts inline do `index.html` são comentados e legíveis (bootstrap de fallback e
  recuperação de service worker antigo) — padrão comum em SPAs e não característica de malware.

---

## 3. Transparência e categorização (SEO/Compliance)

### Correções aplicadas

| Item | Antes | Depois |
|---|---|---|
| `robots.txt` | ausente | criado (`public/robots.txt`) — libera tudo, bloqueia só binários (`/games/`, `/assets/`, `/standalone-export/`), declara o sitemap |
| `sitemap.xml` | ausente | criado (`public/sitemap.xml`) com as 5 páginas públicas |
| Meta description | só no `index.html` | adicionada em `atualizacoes.html`, `standalone.html` e nas 3 páginas novas |
| Open Graph | parcial | `og:url`, `og:site_name`, `og:locale` + canonical no `index.html` |
| Política de Privacidade | **inexistente** | `public/privacidade.html` (LGPD, IA local, terceiros, service worker) |
| Termos de Uso | **inexistente** | `public/termos.html` (uso aceitável, ROMs, marcas, garantia) |
| Contato | **inexistente** | `public/contato.html` (issues, security advisories, tempo de resposta) |
| `SECURITY.md` | ausente | criado (política de divulgação responsável) |
| Links institucionais visíveis | ausentes | rodapé no app (`src/App.tsx`) + rodapés cruzados em todas as páginas estáticas |
| PWA | ok | `manifest.webmanifest` + service worker (cache v10 inclui as páginas novas) |

As páginas novas usam o mesmo design visual de `atualizacoes.html` e estão no
`sitemap.xml`, no `robots.txt`, no service worker e no ZIP de exportação
(`src/App.tsx` → `staticFiles`).

---

## 4. Links, redirecionamentos e reputação de URLs

### Inventário completo de URLs externas no código

| URL | Onde | Tipo | Reputação |
|---|---|---|---|
| `https://fonts.googleapis.com`, `fonts.gstatic.com` | `index.html` | recurso estático | alta (Google) |
| `https://cdn.emulatorjs.org/stable/data/...` | `emulatorBridge.ts`, `standalone.html` | script dinâmico | média (terceiro) |
| `https://cdn.jsdelivr.net/gh/EmulatorJS/EmulatorJS@...` | `emulatorBridge.ts` (espelho) | script dinâmico | alta (jsDelivr) |
| `https://generativelanguage.googleapis.com/...` | `externalAI.ts` | API opcional | alta (Google) |
| `http://127.0.0.1:11434/...` | `externalAI.ts` | loopback local | n/a |
| `https://github.com/harahelkrama-droid/...` | páginas institucionais | link documental | alta (GitHub) |
| `https://react.dev/errors/`, `get.webgl.org` | mensagens de erro/ajuda | link documental | alta |

### Conclusões

- **Nenhum encurtador de URL** (bit.ly, tinyurl etc.), **nenhum redirect automático
  para domínio externo**, **nenhum iframe de terceiros**, **nenhum popup/intersticial**.
- Os únicos `location.replace()` do código são **fallbacks internos** documentados em
  `index.html` (troca para `standalone.html` quando o bundle React não monta, e reload
  de recuperação quando um service worker antigo serve HTML obsoleto). São same-origin,
  condicionais a falha e não configuram "redirecionamento duvidoso".
- **Ponto de atenção:** o espelho `cdn.jsdelivr.net/gh/EmulatorJS/EmulatorJS@main`
  usa a branch mutável `@main`. Funcionalmente é o fallback do loader; para cadeia de
  suprimentos mais rígida, fixe um commit/tag (`@<sha>`) quando houver release estável.

---

## 5. Arquivos criados e modificados

### Criados

| Arquivo | Propósito |
|---|---|
| `vercel.json` | headers de segurança no deploy Vercel |
| `netlify.toml` | headers de segurança + build no Netlify |
| `public/_headers` | headers no Netlify/Cloudflare Pages (vai para `dist/`) |
| `public/robots.txt` | transparência para crawlers/filtros |
| `public/sitemap.xml` | indexação legítima das páginas públicas |
| `public/privacidade.html` | Política de Privacidade (LGPD) |
| `public/termos.html` | Termos de Uso |
| `public/contato.html` | Contato e divulgação responsável |
| `SECURITY.md` | política de segurança do repositório |
| `docs/auditoria-seguranca.md` | este relatório |
| `public/boot-guard.js` | scripts inline do `index.html` extraídos (fallback + recovery) — permite CSP sem `'unsafe-inline'` |
| `scripts/checkSecurityPosture.mjs` | guard de regressão: valida no build/CI todos os sinais desta auditoria (22 asserções) |
| `.github/dependabot.yml` | atualização automática de dependências npm e GitHub Actions |

### Modificados

| Arquivo | Mudança |
|---|---|
| `index.html` | CSP via meta endurecida no build (sem `'unsafe-inline'` no script-src), referrer, robots, canonical, og:url/site_name/locale; scripts inline → `boot-guard.js` |
| `src/App.tsx` | rodapé com links institucionais; páginas novas no ZIP de exportação |
| `src/lib/emulatorBridge.ts` | espelho jsDelivr do loader com commit fixado em SHA |
| `scripts/checkMirrors.mjs` | espelho jsDelivr espelhado com o mesmo SHA fixado |
| `public/service-worker.js` | cache v11 com as páginas institucionais e o `boot-guard.js` |
| `public/atualizacoes.html` | meta description/referrer/robots + CSP `script-src 'none'` + links no rodapé |
| `public/standalone.html` | meta description/referrer/robots + CSP completa (rota inline) |
| `public/privacidade.html`, `termos.html`, `contato.html` | CSP `script-src 'none'` (páginas sem script) |
| `vite.config.ts` | plugin `security-meta-csp-tighten` (remove `'unsafe-inline'` da meta no build) |
| `vite.config.standalone.ts` | strip do `<link rel="canonical">` e da meta de CSP no export; embute o `boot-guard.js` |
| `package.json` | `check:security` + guard de postura no fim da cadeia de build |
| `.github/workflows/checks.yml` | `permissions: contents: read` |
| `.github/workflows/pages.yml` | nota sobre limitação de headers do Pages |
| `README.md` | seção "Segurança e reputação do domínio" |
| `public/games.json` | descrição do jogo identifica o conteúdo como ROM hack de fãs (transparência de categorização) |
| `public/standalone-export/index.html` | regenerado pelo build (convenção do repo) |

---

## 6. Riscos residuais (recomendações)

1. **ROM incluída (`public/games/Super Metroid.sfc`) — ROM hack de fãs** — o
   mantenedor registrou que se trata de um *ROM hack* criado por fãs, **não** da ROM
   comercial original. Isso reduz o risco de categorização como pirataria, mas dois
   pontos permanecem: (a) filtros automatizados (FortiGuard, Umbrella, AV) não
   diferenciam um hack de uma ROM comercial — o artefato é uma imagem `.sfc` completa
   de SNES; (b) ROM hacks são obras derivadas do jogo base — o padrão mais
   conservador da comunidade de ROM hacking é distribuir apenas o *patch*
   (`.bps`/`.ips`) e gerar a ROM no cliente. Ações recomendadas:
   - manter a identificação "ROM hack de fãs — não é a ROM comercial original"
     visível no catálogo (`games.json`) — **já aplicado** nesta auditoria;
   - documentar no repositório a autorização do autor do hack para redistribuição e
     creditá-lo na descrição do jogo;
   - no cenário mais restritivo (proxy que bloqueie qualquer `.sfc`), remover o
     binário do índice e usar o fluxo "Abrir ROM" local.
2. **GitHub Pages sem headers HTTP** — HSTS e `frame-ancestors` não são aplicados no
   deploy atual (limitação da plataforma). Migração para Cloudflare Pages/Netlify ou
   domínio próprio com proxy resolve com os arquivos já criados.
3. **CDN do EmulatorJS em runtime** — self-host futuro do `loader.js` e dos
   núcleos. Parcialmente mitigado: o espelho de fallback do jsDelivr está com o
   commit fixado em SHA (sem `@main` mutável).
4. **Bundle standalone minificado** — fora do robots.txt; mover para fora de `public/`
   se um filtro inspecionar e bloquear essa rota.
5. **`unsafe-eval` na CSP** — permanece por causa do glue Emscripten dos núcleos;
   o `'unsafe-inline'` do `script-src` já foi **eliminado** do app e das páginas
   estáticas (scripts externos em `boot-guard.js`; rotas standalone com política
   dedicada). Evolução futura: CSP com hashes/não-ces e self-host dos núcleos.
6. ~~**`@main` mutável no espelho jsDelivr**~~ — **resolvido**: SHA
   `2f5a156222ea6d2bbd4b49f4305ee8396a28d65e` fixado em `emulatorBridge.ts` e
   `checkMirrors.mjs`.

Com as correções desta auditoria, o site apresenta o perfil esperado de um projeto
legítimo: headers de segurança (onde o provedor permite), CSP, robots/sitemap,
páginas institucionais visíveis, política de segurança, dependências limpas,
zero ofuscação de primeira parte e zero URLs encurtadas/redirecionamentos externos.
