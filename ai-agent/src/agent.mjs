/**
 * RetroPlay — agente de IA que joga pelo navegador.
 *
 * Fluxo: abre o jogo no Chromium (Playwright), tira foto do canvas do emulador,
 * envia a imagem a um modelo multimodal, recebe botões e os pressiona pelo teclado.
 * Repete até MAX_STEPS, erros demais ou Ctrl+C. Roda fora do site: a chave da API
 * fica no seu computador (.env), nunca no bundle publicado no GitHub Pages.
 */
import { chromium } from 'playwright';
import { KEY_FOR_BUTTON } from './keys.mjs';
import { askModel, ModelError } from './modelClient.mjs';
import { RunBudget, parseModelReply, retryDelayMs } from './policy.mjs';
import { readConfig } from './config.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const config = readConfig();
  const budget = new RunBudget({
    maxSteps: config.maxSteps,
    maxConsecutiveErrors: config.maxConsecutiveErrors,
  });

  let stopRequested = false;
  const onSignal = () => {
    stopRequested = true;
    console.log('\nParando após o passo atual…');
  };
  process.on('SIGINT', onSignal);

  const browser = await chromium.launch({ headless: config.headless });
  const pressed = new Set();
  let page = null;
  try {
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(config.gameUrl, { waitUntil: 'domcontentloaded' });

    const canvas = page.locator(config.gameSelector).first();
    console.log('Escolha um jogo na janela aberta. O agente assume assim que a tela do jogo aparecer.');
    await canvas.waitFor({ state: 'visible', timeout: 10 * 60_000 });
    // Foca o emulador: as teclas só chegam ao jogo com o canvas em foco.
    await canvas.click({ position: { x: 4, y: 4 } });
    console.log(`Agente conectado ao jogo em ${config.gameUrl}. Ctrl+C para parar.`);

    while (!stopRequested && budget.canContinue()) {
      budget.startStep();
      const step = budget.steps;

      let reply;
      try {
        const png = await canvas.screenshot({ type: 'png' });
        reply = await askModel({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.model,
          imageBase64: png.toString('base64'),
          gameTitle: config.gameTitle,
        });
        budget.recordSuccess();
      } catch (err) {
        budget.recordError();
        const msg = err instanceof ModelError ? err.message : `erro: ${err?.message ?? err}`;
        console.log(`[passo ${step}] ${msg}`);
        if (err instanceof ModelError && err.retryable && budget.canContinue()) {
          await sleep(retryDelayMs(budget.consecutiveErrors - 1));
        }
        continue;
      }

      let parsed;
      try {
        parsed = parseModelReply(reply, config.maxActionsPerStep);
      } catch (err) {
        budget.recordError();
        console.log(`[passo ${step}] resposta descartada: ${err.message}`);
        await sleep(config.cooldownMs);
        continue;
      }
      if (parsed.dropped.length) {
        console.log(`[passo ${step}] botões fora da lista ignorados: ${parsed.dropped.join(', ')}`);
      }

      console.log(
        `[passo ${step}] ${parsed.reason || '(sem explicação)'} → ${
          parsed.actions.map((a) => `${a.button} ${a.holdMs}ms`).join(', ') || 'esperar'
        }`,
      );

      for (const action of parsed.actions) {
        if (stopRequested) break;
        const key = KEY_FOR_BUTTON[action.button];
        pressed.add(key);
        await page.keyboard.down(key);
        await sleep(action.holdMs);
        await page.keyboard.up(key);
        pressed.delete(key);
      }

      await sleep(config.cooldownMs);
    }

    const reason = stopRequested ? 'parado pelo usuário' : budget.stopReason() ?? 'fim';
    console.log(`Encerrado: ${reason} (${budget.steps} leituras).`);
  } finally {
    // Solta qualquer tecla presa antes de fechar, para o jogo não ficar andando sozinho.
    for (const key of pressed) {
      await page?.keyboard.up(key).catch(() => {});
    }
    process.off('SIGINT', onSignal);
    await browser.close();
  }
}

main().catch((err) => {
  console.error(`Falha: ${err.message}`);
  process.exitCode = 1;
});

