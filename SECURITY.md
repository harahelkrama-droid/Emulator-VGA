# Política de Segurança — RetroPlay (Emulator-VGA)

## Escopo

O RetroPlay é uma aplicação **100% client-side**: roda inteiramente no navegador do
usuário, sem servidor próprio, sem contas e sem coleta de dados pessoais. Os ativos
deste projeto são:

- o código-fonte do app (React + Vite + TypeScript) e o bundle standalone exportado;
- os arquivos estáticos servidos via GitHub Pages (`index.html`, `standalone.html`,
  páginas institucionais, service worker, manifesto PWA);
- as integrações opcionais de IA (Ollama em `127.0.0.1` e Google Gemini com chave do
  próprio usuário).

Estão **fora de escopo**: vulnerabilidades em terceiros (EmulatorJS, jsDelivr,
Google Fonts, GitHub Pages), engenharia social contra mantenedores e problemas que
exigem acesso físico ao aparelho do usuário.

## Como relatar uma vulnerabilidade

Use o **[relato privado de vulnerabilidade do GitHub](https://github.com/harahelkrama-droid/Emulator-VGA/security/advisories/new)**
(Security Advisories). É o canal preferencial: permite corrigir antes da divulgação
pública. Se indisponível, abra uma issue em
[github.com/harahelkrama-droid/Emulator-VGA/issues](https://github.com/harahelkrama-droid/Emulator-VGA/issues)
**sem detalhar o exploit publicamente** — descreva apenas o impacto e peça contato.

Inclua no relato:

1. descrição da vulnerabilidade e do cenário de ataque;
2. passos de reprodução ou proof-of-concept;
3. versão/commit afetado e, se possível, a correção sugerida.

## Compromissos

- Confirmamos o recebimento em até **5 dias úteis**;
- Relatos de segurança têm prioridade sobre bugs funcionais;
- Divulgação coordenada: combinamos o prazo com o relator antes de tornar público;
- Creditamos quem relata (se desejar) nas notas de atualização.

## Boas práticas já adotadas

- Deploy via GitHub Actions com `npm ci` respeitando o `package-lock.json`;
- Token dos workflows com `permissions: contents: read` (menor privilégio);
- Cabeçalhos de segurança HTTP (HSTS, CSP, X-Frame-Options, nosniff,
  Referrer-Policy, Permissions-Policy) em `vercel.json`, `netlify.toml` e
  `public/_headers`, com CSP via `<meta>` como cobertura no GitHub Pages;
- Nenhuma chave de API, segredo ou credencial no código-fonte;
- Sem scripts de terceiros de publicidade/analytics.

Consulte também: [docs/auditoria-seguranca.md](docs/auditoria-seguranca.md).
