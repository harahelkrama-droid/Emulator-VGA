# Agente de IA que joga o RetroPlay

Um modelo multimodal lê a tela do emulador e envia os botões pelo teclado, sem você
apertar nada depois do início. Roda **no seu computador**, fora do site publicado.

## Por que esta abordagem

- **Chave fora do site.** O RetroPlay é estático (GitHub Pages). Uma chave no bundle ou no
  navegador fica exposta. Além disso, a página carrega scripts de terceiros (EmulatorJS em
  `cdn.emulatorjs.org` e `cdn.jsdelivr.net`) que rodam na mesma origem e poderiam ler uma
  chave guardada no `localStorage`. Aqui a chave fica só no seu `.env`, que o git ignora.
- **Não altera o site.** Nenhuma dependência nova entra no app. A pasta tem `package.json` próprio.
- **Testável.** A lógica de segurança (`src/policy.mjs`) e o cliente da API (`src/modelClient.mjs`)
  são funções puras, cobertas por `npm test`.

Descartadas:
- **Agentes de desktop (UI-TARS Desktop, Agent S):** controlam a tela inteira por pixels, pedem
  ambiente gráfico próprio e não se integram ao repositório nem rodam em CI. Exagero para um canvas de navegador.
- **Chave no navegador (captura do canvas + API no frontend):** funciona, mas expõe a chave aos
  scripts de terceiros da página, pelo motivo acima.

## Como usar

Requisitos: Node 22.9 ou superior.

```bash
cd ai-agent
npm install
npx playwright install chromium     # baixa o navegador de teste (uma vez)
cp .env.example .env                # e preencha AI_API_BASE_URL, AI_API_KEY e AI_MODEL
```

Em outro terminal, na raiz do projeto, rode o app (`npm run dev`, porta 3000). Depois:

```bash
cd ai-agent
npm start
```

Abre uma janela do Chromium em `GAME_URL`. **Escolha um jogo nela uma vez.** Quando a tela do
jogo aparecer, o agente assume sozinho e mostra cada decisão no terminal. `Ctrl+C` para parar;
as teclas são soltas antes de fechar.

### Provedores de modelo

Qualquer API de chat com imagem compatível com OpenAI serve. Exemplos de `AI_API_BASE_URL`:

| Provedor | Base URL | Chave |
|---|---|---|
| OpenAI (paga por uso) | `https://api.openai.com/v1` | sim |
| Google Gemini (endpoint OpenAI-compatível) | `https://generativelanguage.googleapis.com/v1beta/openai` | sim |
| Ollama local | `http://127.0.0.1:11434/v1` | não |

Os nomes de modelo e os limites gratuitos mudam com o tempo: confira na documentação do provedor.
Não usamos assinatura do ChatGPT: ela não dá acesso programático.

## Salvaguardas

- `MAX_STEPS` (padrão 60): limite de leituras de tela por execução.
- `MAX_CONSECUTIVE_ERRORS` (padrão 3): para depois de erros seguidos da API.
- `ACTION_COOLDOWN_MS` (padrão 1200): pausa entre leituras.
- Erros 429 e 5xx são repetidos com espera crescente (1s, 2s, 4s…, teto de 16s).
- Só os 12 botões do console são aceitos; qualquer outro é descartado. Cada botão fica pressionado de 50 a 1000 ms.
- No máximo `MAX_ACTIONS_PER_STEP` botões por leitura.
- Só a imagem do canvas do jogo vai ao provedor. Cookies e `localStorage` não são enviados.
- Respostas de erro da API não são impressas, porque podem ecoar a requisição.

## Limitações

- Modelos com visão são lentos (segundos por resposta) e erram. O agente é uma demonstração,
  não um jogador forte. Em jogos de ação rápida, espere falhas.
- Cada leitura custa uma chamada à API. Ajuste `MAX_STEPS` antes de deixar rodando.
- O jogo precisa estar na tela de jogo (não na biblioteca). A escolha do jogo ainda é manual.
- Não há teste de navegador real neste repositório: `npm test` cobre regras, cliente e configuração,
  mas não abre o emulador. Teste primeiro com `MAX_STEPS=3`.
