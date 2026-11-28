/**
 * Checagens da gravação de tela da sessão da IA (`Gravar tela da IA` no player):
 *
 *   npm run check:recorder        (também dentro de `npm run check:all`)
 *
 * O que está em jogo aqui é a parte que pode quebrar sozinha: qual codec escolher, quanto tempo
 * ainda dá para gravar, como o arquivo se chama, e o ciclo de vida do `MediaRecorder` (parar,
 * salvar, descartar). A gravação em si é DOM/navegador — por isso o módulo separou as funções puras
 * e o `startScreenRecording` recebe o canvas por parâmetro: dá para dirigir um gravador falso aqui,
 * sem navegador, sem `document`. Os cenários dos testes são as falhas reais que esse código previne:
 * salvar um arquivo de 0 B, gravar para sempre e estourar a RAM da aba, nome de arquivo com
 * acento/espaço vindo do catálogo.
 */
import { readFileSync } from 'node:fs';
import {
  RECORD_MIME_CANDIDATES,
  MAX_RECORDING_MS,
  decideCaptureToggle,
  RECORD_FPS,
  buildRecordingFileName,
  describeRecordingLength,
  extensionForMime,
  formatRecordingClock,
  formatRecordingSize,
  negotiateRecordingMime,
  shouldAutoStop,
  startScreenRecording,
  sumChunkBytes,
} from '../src/lib/screenRecorder';

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function section(title: string): void {
  console.log(`\n\x1b[1m${title}\x1b[0m`);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('A. negociação de formato (o navegador manda, a lista é ordem de preferência)');
{
  check('vp9/opus quando suportado', negotiateRecordingMime((m) => m === 'video/webm;codecs=vp9,opus') === 'video/webm;codecs=vp9,opus');
  check(
    'cai para vp8/opus quando o codec de cima não existe',
    negotiateRecordingMime((m) => m === 'video/webm;codecs=vp8,opus') === 'video/webm;codecs=vp8,opus',
  );
  check('aceita webm cru se nada com codec for suportado', negotiateRecordingMime((m) => m === 'video/webm') === 'video/webm');
  check('aceita mp4 (Safari) quando webm não existe', negotiateRecordingMime((m) => m === 'video/mp4') === 'video/mp4');
  check('devolve null quando o navegador não tem nenhum', negotiateRecordingMime(() => false) === null);
  // navegadores que LANÇAM em `isTypeSupported` para string desconhecida não podem derrubar a UI
  check('engole isTypeSupported que lança', negotiateRecordingMime(() => { throw new Error('nope'); }) === null);
  check('extensão segue o mime', extensionForMime('video/mp4') === 'mp4' && extensionForMime('video/webm;codecs=vp9,opus') === 'webm' && extensionForMime(null) === 'webm');
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('B. relógio e tamanho exibidos no botão enquanto grava');
{
  check('0 ms → 00:00', formatRecordingClock(0) === '00:00');
  check('65 s → 01:05', formatRecordingClock(65_000) === '01:05');
  check('uma hora → 1:00:00 (não 60:00)', formatRecordingClock(3_600_000) === '1:00:00');
  check('1:02:03', formatRecordingClock(3_723_000) === '1:02:03');
  check('negativo não quebra', formatRecordingClock(-9_000) === '00:00');
  check('bytes crus aparecem em B', formatRecordingSize(512) === '512 B');
  check('KB arredondado', formatRecordingSize(84_000) === '82 KB');
  check('MB com vírgula (UI pt-BR)', formatRecordingSize(Math.round(4.2 * 1024 * 1024)) === '4,2 MB');
  check('a frase do banner: 4 min 12 s', describeRecordingLength(252_000) === '4 min 12 s');
  check('minutos cheios sem segundos solto', describeRecordingLength(120_000) === '2 min');
  check('menor que um minuto fala em segundos', describeRecordingLength(45_500) === '45 s');
  check('soma dos chunks', sumChunkBytes([{ size: 12 }, { size: 30 }, { size: 0 }]) === 42);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('C. limite de memória da aba (o blob vive na RAM, não no disco)');
{
  check('antes do limite continua gravando', shouldAutoStop(MAX_RECORDING_MS - 1) === false);
  check('no limite para sozinho', shouldAutoStop(MAX_RECORDING_MS) === true);
  check('o teto é de 15 min', MAX_RECORDING_MS === 15 * 60 * 1000);
  check('e o fps pedido ao captureStream é 30', RECORD_FPS === 30);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('D. nome do arquivo (vem do catálogo, com acento e espaço)');
{
  const at = new Date(2026, 10, 28, 9, 7, 5);
  const name = buildRecordingFileName({ gameTitle: 'Super Metroid (Europa)  ', engineLabel: 'local-vision', at, mime: 'video/webm;codecs=vp9,opus' });
  check('slug sem espaço, sem parêntese, sem ponto', name === 'ia-super-metroid-europa-local-vision-2026-11-28-090705.webm', name);
  check('acento vira letra simples', buildRecordingFileName({ gameTitle: 'Castlevania: SotN — Exército da Treva', at, mime: 'video/webm' }).startsWith('ia-castlevania-sotn-exercito-da-treva-'));
  check('mp4 quando o mime é mp4', buildRecordingFileName({ gameTitle: 'X', at, mime: 'video/mp4' }).endsWith('.mp4'));
  check('sem título utilizável ainda tem nome', buildRecordingFileName({ gameTitle: '???', at, mime: null }).startsWith('ia-jogo-'));
  check('nada de caminho em nome de arquivo', !/[/\\]|\.\./.test(name), name);
  check('carimbo com hora de dois dígitos', /-2026-11-28-090705\./.test(name));
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('E. ciclo de vida do gravador, com um MediaRecorder falso');
{
  type Listener = ((ev: { data?: { size: number } }) => void) | null;
  class FakeRecorder {
    static supported = new Set<string>(['video/webm;codecs=vp9,opus', 'video/webm']);
    static isTypeSupported(m: string) {
      return FakeRecorder.supported.has(m);
    }
    state: 'inactive' | 'recording' | 'stopped' = 'inactive';
    onStart = 0;
    ondataavailable: Listener = null;
    onstop: Listener = null;
    stoppedWith: number[] = [];
    constructor(public stream: { tracks: Array<{ stopped: boolean }> }, public opts: { mimeType: string }) {
      this.stoppedWith = [];
    }
    start(timeslice: number) {
      this.onStart = timeslice;
      this.state = 'recording';
      FakeRecorder.last = this;
    }
    emitChunk(size: number) {
      this.ondataavailable?.({ data: { size } });
      this.stoppedWith.push(size);
    }
    stop() {
      this.state = 'stopped';
      this.onstop?.({});
    }
    static last: FakeRecorder | null = null;
  }
  const g = globalThis as unknown as { MediaRecorder?: unknown };
  g.MediaRecorder = FakeRecorder;

  type FakeTrack = { stopped: boolean; stop(): void };
  let capturedFps = 0;
  const makeTracks = (): FakeTrack[] => [{ stopped: false, stop() { this.stopped = true; } }];
  const makeCanvas = (tracks: FakeTrack[], withStream = true) =>
    withStream
      ? ({
          width: 512,
          height: 448,
          captureStream: (fps: number) => {
            capturedFps = fps;
            return { getTracks: () => tracks };
          },
        } as unknown as HTMLCanvasElement)
      : ({ width: 512, height: 448 } as unknown as HTMLCanvasElement);
  const tracks = makeTracks();

  // 1) canvas sem captureStream → erro amigável, não TypeError cru
  let err = '';
  try {
    startScreenRecording(makeCanvas(tracks, false));
  } catch (e) {
    err = (e as Error).message;
  }
  check('canvas sem captureStream: erro legível', /captura|canvas/i.test(err) && !/undefined is not/.test(err), err);

  // 2) sem MediaRecorder nenhum
  g.MediaRecorder = undefined;
  err = '';
  try {
    startScreenRecording(makeCanvas(tracks));
  } catch (e) {
    err = (e as Error).message;
  }
  check('sem MediaRecorder: erro legível', /MediaRecorder/.test(err), err);
  g.MediaRecorder = FakeRecorder;

  // 3) nenhum mime aceito
  FakeRecorder.supported = new Set<string>();
  err = '';
  try {
    startScreenRecording(makeCanvas(tracks));
  } catch (e) {
    err = (e as Error).message;
  }
  check('nenhum formato suportado: erro legível', /formato/i.test(err), err);
  FakeRecorder.supported = new Set<string>(['video/webm;codecs=vp9,opus', 'video/webm']);

  // 4) fluxo normal: timeslice, fps, contagem de bytes, stop entrega o blob e fecha as trilhas
  const session = startScreenRecording(makeCanvas(tracks), {
    fps: RECORD_FPS,
    timesliceMs: 250,
    // relógio injetado: uma chamada no start, outra no stop → duração de 1 s
    now: (() => {
      let t = 0;
      return () => (t += 1000);
    })(),
  });
  check('o timeslice vai para o recorder (senão o tamanho nunca aparece)', FakeRecorder.last?.onStart === 250, String(FakeRecorder.last?.onStart));
  check('captureStream recebeu o fps pedido', capturedFps === RECORD_FPS, String(capturedFps));
  check('mime escolhido é o de topo da lista', session.mime === 'video/webm;codecs=vp9,opus', String(session.mime));
  FakeRecorder.last?.emitChunk(1000);
  FakeRecorder.last?.emitChunk(250);
  check('bytesSoFar acompanha os chunks', session.bytesSoFar() === 1250, String(session.bytesSoFar()));
  check('a sessão não terminou ainda', session.finished() === false);

  const rec = await session.stop();
  check('stop devolve os bytes acumulados', rec.bytes === 1250, String(rec.bytes));
  check('stop marca a duração pelo relógio injetado', rec.ms === 1000, String(rec.ms));
  check('trilhas do stream são paradas no stop (senão o canvas fica preso)', tracks[0]!.stopped);
  check('stop automático reportado como tal', (await session.stop(true)).autoStopped === true);
  check('stop duas vezes não duplica nem explode', session.finished() === true);

  // 5) cancel: nada de blob, mas as trilhas param igual
  const tracks2 = makeTracks();
  const s2 = startScreenRecording(makeCanvas(tracks2));
  FakeRecorder.last?.emitChunk(40);
  s2.cancel();
  check('cancel não produz arquivo', s2.finished() === true && tracks2[0]!.stopped);
  const rec2 = await s2.stop();
  check('parar depois de cancelar devolve vazio (a UI não pergunta nada)', rec2.blob.size === 0);

  // 6) stop num recorder que já parou sozinho (o navegador fez `onstop` sem nosso pedido)
  const s3 = startScreenRecording(makeCanvas(makeTracks()));
  FakeRecorder.last!.stop();
  const rec3 = await s3.stop();
  check('parar um recorder já inativo ainda resolve (não fica esperando onstop)', rec3.ms >= 0 && s3.finished());

  delete g.MediaRecorder;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('F. botão único "Gravar IA jogando" (um clique grava+liga a IA, o próximo para o vídeo)');
{
  const idle = decideCaptureToggle({ ready: true, recording: false, aiActive: false });
  check('parado + jogo pronto → começa os dois', idle.action === 'start' && idle.startAi === true, JSON.stringify(idle));
  check('com a IA já jogando → só entra a tomada, sem ligar de novo', (() => {
    const d = decideCaptureToggle({ ready: true, recording: false, aiActive: true });
    return d.action === 'start' && d.startAi === false && /já estava/.test(d.reason);
  })());
  check('gravando → o clique PARA o vídeo', decideCaptureToggle({ ready: true, recording: true, aiActive: true }).action === 'stop');
  check('parar a gravação NÃO pausa a IA (quem pausa é o botão da IA)', (() => {
    const d = decideCaptureToggle({ ready: true, recording: true, aiActive: true });
    return d.startAi === false && /continua/.test(d.reason);
  })());
  check('sem jogo pronto → bloqueia e avisa, sem gravar nada', (() => {
    const d = decideCaptureToggle({ ready: false, recording: false, aiActive: false });
    return d.action === 'blocked' && d.startAi === false && /Aguarde/.test(d.reason);
  })());
  check('bloqueado não liga a IA por fora (senão ela joga sem gravação)', decideCaptureToggle({ ready: false, recording: false, aiActive: false }).startAi === false);
  check('durante a gravação o ready não importa (parar sempre funciona)', decideCaptureToggle({ ready: false, recording: true, aiActive: false }).action === 'stop');
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('G. o módulo é importável fora do navegador (a UI e o teste compartilham o mesmo código)');
{
  check('sem window/document no import', typeof (globalThis as unknown as { window?: unknown }).window === 'undefined');
  check('as puras não dependem de MediaRecorder', negotiateRecordingMime(() => true) === 'video/webm;codecs=vp9,opus');
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
section('H. a cópia leve (public/standalone.html) tem de obedecer às mesmas regras');
{
  // `public/standalone.html` é a página que o fallback servia no GitHub Pages — e hoje ela carrega o
  // próprio botão de gravação, injetado por `scripts/syncStandaloneRecorder.mjs` a partir de
  // `scripts/standaloneRecorder.snippet.js`. Duas cópias de uma regra divergem, então aqui as duas
  // implementações rodam lado a lado: se o snippet discordar do módulo do app em qualquer linha da
  // tabela, ou se o HTML estiver mais velho que o snippet, o `npm run check:all` quebra.
  const snippetSrc = readFileSync(new URL('../scripts/standaloneRecorder.snippet.js', import.meta.url), 'utf8');
  const standaloneHtml = readFileSync(new URL('../public/standalone.html', import.meta.url), 'utf8');
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

  type LiteRules = {
    RECORD_MIME_CANDIDATES: string[];
    RECORD_FPS: number;
    MAX_RECORDING_MS: number;
    TIMESLICE_MS: number;
    pickMime: (ok: (m: string) => boolean) => string | null;
    extensionForMime: (m: string | null) => string;
    formatRecordingClock: (ms: number) => string;
    formatRecordingSize: (b: number) => string;
    buildRecordingFileName: (title: string, engine: string, at: Date, mime: string | null) => string;
    decideCaptureToggle: (s: { ready: boolean; recording: boolean; aiActive: boolean }) => {
      action: string;
      startAi: boolean;
      reason: string;
    };
  };
  // o snippet é código de navegador: sem `document` ele exporta só as puras e para antes do DOM
  const g = globalThis as unknown as { document?: unknown; __rpRecRules?: LiteRules };
  const hadDocument = g.document;
  delete g.document;
  const runInGlobal = eval as unknown as (src: string) => unknown;
  runInGlobal(snippetSrc);
  if (hadDocument !== undefined) g.document = hadDocument;
  const lite = g.__rpRecRules as LiteRules;
  check('o snippet expõe as regras por dentro (dá para testar sem DOM)', !!lite && typeof lite.decideCaptureToggle === 'function');

  const at = new Date(2026, 0, 2, 3, 4, 5);
  const states = [
    { ready: true, recording: false, aiActive: false },
    { ready: true, recording: false, aiActive: true },
    { ready: true, recording: true, aiActive: true },
    { ready: true, recording: true, aiActive: false },
    { ready: false, recording: false, aiActive: false },
    { ready: false, recording: false, aiActive: true },
    { ready: false, recording: true, aiActive: true },
    { ready: false, recording: true, aiActive: false },
  ];
  check(
    'a ordem dos codecs é a mesma das duas páginas',
    JSON.stringify(lite.RECORD_MIME_CANDIDATES) === JSON.stringify(RECORD_MIME_CANDIDATES),
    JSON.stringify(lite.RECORD_MIME_CANDIDATES),
  );
  check(
    'mesmo fps, mesmo teto de 15 min e mesmo timeslice',
    lite.RECORD_FPS === RECORD_FPS && lite.MAX_RECORDING_MS === MAX_RECORDING_MS && lite.TIMESLICE_MS === 1000,
    `fps=${lite.RECORD_FPS} max=${lite.MAX_RECORDING_MS} slice=${lite.TIMESLICE_MS}`,
  );
  check(
    'mesmo cronômetro para todas as durações',
    [0, 999, 1000, 21_500, 59_000, 60_000, 3_723_000, 900_000].every(
      (ms) => lite.formatRecordingClock(ms) === formatRecordingClock(ms),
    ),
  );
  check(
    'mesmo tamanho humano (KB e MB com vírgula)',
    [0, 1, 1023, 1024, 2048, 3_600_000, 256 * 1024 * 1024].every(
      (b) => lite.formatRecordingSize(b) === formatRecordingSize(b),
    ),
  );
  check(
    'mesma extensão por codec',
    ['video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4', 'video/x-matroska', null].every(
      (m) => lite.extensionForMime(m as string | null) === extensionForMime(m as string | null),
    ),
  );
  check(
    'mesmo nome de arquivo até para título com acento ou barra',
    ['Metroid: Zero Mission', 'Pokémon Emerald (USA)', '../../etc/passwd', 'F-Zero'].every((title) => {
      const a = lite.buildRecordingFileName(title, 'SNES', at, 'video/webm;codecs=vp9,opus');
      const b = buildRecordingFileName({ gameTitle: title, engineLabel: 'SNES', at, mime: 'video/webm;codecs=vp9,opus' });
      return a === b;
    }),
  );
  check(
    'a tabela do botão único é idêntica nas duas cópias',
    states.every((s) => {
      const x = lite.decideCaptureToggle(s);
      const y = decideCaptureToggle(s);
      return x.action === y.action && x.startAi === y.startAi && x.reason === y.reason;
    }),
    JSON.stringify(states.map((s) => lite.decideCaptureToggle(s))),
  );
  check(
    'negociação de codec ignora navegador que lança em vez de responder false',
    lite.pickMime((m) => {
      if (/vp9/.test(m)) throw new Error('bug de navegador');
      return /vp8/.test(m);
    }) ===
      negotiateRecordingMime((m) => {
        if (/vp9/.test(m)) throw new Error('bug de navegador');
        return /vp8/.test(m);
      }),
  );
  const liteCode = standaloneHtml.replace(/\/\*[\s\S]*?\*\//g, '');
  check('nada de seletor de tela: a cópia leve não chama getDisplayMedia', !/getDisplayMedia\s*\(/.test(liteCode));
  check('nada de showSaveFilePicker (nem todo navegador tem)', !/showSaveFilePicker/.test(standaloneHtml));
  check('o botão está na barra de ações da cópia leve', /id="recAiBtn"[^>]*>Gravar IA jogando</.test(standaloneHtml));
  check(
    'e ele PERGUNTA antes de salvar, em vez de baixar sozinho',
    /Deseja salvar o v/i.test(standaloneHtml) && /Salvar v/.test(standaloneHtml) && /Descartar/.test(standaloneHtml),
  );
  check('o cronômetro ● REC existe na cópia leve', /id="recChip"/.test(standaloneHtml));
  check('gravar pela cópia leve não empurra ninguém para a tela cheia', standaloneHtml.includes('if(!window.__rpNoFs)await enterLandscapeFs();'));
  // o bloco injetado no HTML é o snippet atual? (sem essa, alguém edita um lado só e o CI deixa passar)
  const mark = 'RETROPLAY · gravador da cópia leve';
  const markAt = standaloneHtml.indexOf(mark);
  let embeddedBody = '';
  if (markAt >= 0) {
    const open = standaloneHtml.lastIndexOf('<script>', markAt);
    const close = standaloneHtml.indexOf('</script>', markAt);
    if (open >= 0 && close > open) {
      const embedded = standaloneHtml.slice(open + '<script>'.length, close).trim();
      embeddedBody = embedded.slice(embedded.indexOf('\n') + 1).trim();
    }
  }
  check(
    'o HTML está em dia com o snippet (senão: rode scripts/syncStandaloneRecorder.mjs)',
    !!embeddedBody && embeddedBody === snippetSrc.trim(),
    `bloco no html=${embeddedBody.length} chars · snippet=${snippetSrc.trim().length} chars`,
  );

  check(
    'o index.html espera o app montar antes de pensar em trocar de página',
    /__RETROPLAY_VITE_MOUNTED/.test(indexHtml) && /getElementById\('root'\)/.test(indexHtml),
  );
  check(
    'não há mais troca automática só porque o host é *.github.io',
    !/hostname\.endsWith\('\.github\.io'\)/.test(indexHtml),
  );
  check(
    'o fallback aponta para o standalone.html que o Vite copia para a raiz',
    /'\.\/standalone\.html'/.test(indexHtml) && !/location\.replace\('\.\/public\/standalone\.html'\)/.test(indexHtml),
  );
}

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mGRAVAÇÃO OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
