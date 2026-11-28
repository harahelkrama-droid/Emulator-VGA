/**
 * Gravação de tela da sessão da IA (`Gravar tela` no player).
 *
 * Por que não `getDisplayMedia`: a API de "compartilhar tela" abre um seletor do navegador e,
 * na prática, empurra o usuário para a tela cheia para o vídeo ficar aproveitable. Aqui o que se
 * quer gravar JÁ é um `<canvas>` nosso (o do jogo, dentro de `#emulator-mount`), então
 * `canvas.captureStream(fps)` + `MediaRecorder` grava a janela tal como ela está — 256×224
 * escalado, em modo janela, sem seletor, sem permissão, sem fullscreen.
 *
 * O áudio não entra de propósito: o EmulatorJS toca num AudioContext próprio, e capturar aquilo
 * exigiria injetar um `MediaStreamAudioDestinationNode` no grafo do núcleo (fragil, e o núcleo é
 * de CDN). Vídeo basta para o objetivo: registrar o que a IA fez.
 *
 * Um detalhe que faz a gravação funcionar: o núcleo desenha em WebGL, e um canvas WebGL sem
 * `preserveDrawingBuffer` entrega buffer vazio para quem lê por fora — tanto o `drawImage` da IA
 * quanto o `captureStream` do gravador dependem do patch `ensureWebGLPreserveBuffer()` aplicado antes
 * do `mountEmulator()` (`src/lib/emulatorBridge.ts`). É por isso que a fonte é pedida por parâmetro e
 * não há um segundo caminho de captura aqui: se o quadro da IA existe, o quadro gravado existe.
 *
 * Este módulo é importável fora do navegador: as funções puras (negociação de codec, nome do
 * arquivo, relógio, tamanho, limite) não tocam em `document`/`window`, então
 * `scripts/recorderCheck.ts` roda as regras no Node. Só `startScreenRecording` encosta no DOM —
 * e ele devolve erro amigável em vez de estourar quando o navegador não tem a API.
 */

/** ordem de preferência: VP9/Opus (melhor qualidade por byte em 256×224) → VP8 → container cru */
export const RECORD_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
] as const;

/** 30 fps é o teto honesto: o núcleo entrega 60 Hz de um jogo de SNES e a IA decide ~8 Hz */
export const RECORD_FPS = 30;

/**
 * Teto de gravação. O `MediaRecorder` acumula os chunks na memória da aba (blob), então uma
 * gravação esquecida ligada consome RAM do usuário — 15 min de 256×224 dá poucos MB, e é o
 * momento de parar sozinho e perguntar se quer salvar, não de estourar a aba.
 */
export const MAX_RECORDING_MS = 15 * 60 * 1000;

/** escolhe o primeiro mime que o navegador aceita (a lista é ordem de preferência) */
export function negotiateRecordingMime(isSupported: (mime: string) => boolean): string | null {
  for (const mime of RECORD_MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      // navegadores que lançam em vez de devolver false para codecs desconhecidos
      continue;
    }
  }
  return null;
}

export function extensionForMime(mime: string | null): 'webm' | 'mp4' {
  return mime && mime.includes('mp4') ? 'mp4' : 'webm';
}

/** `01:05`, `12:30`, `1:02:03` — sem casa decimal, é o que se lê num relógio de gravação */
export function formatRecordingClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** `842 KB`, `4,2 MB` — vírgula porque a UI toda é pt-BR */
export function formatRecordingSize(bytes: number): string {
  const n = Math.max(0, bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** `4 min 12 s` — a frase do banner de "deseja salvar?", onde `01:05` sozinho parece código */
export function describeRecordingLength(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m <= 0) return `${s} s`;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

/** soma dos chunks já recebidos (é o que a UI mostra crescendo enquanto grava) */
export function sumChunkBytes(chunks: Array<{ size: number }>): number {
  let total = 0;
  for (const c of chunks) total += c.size;
  return total;
}

/** chegou a hora de parar sozinho (limite de memória da aba) */
export function shouldAutoStop(elapsedMs: number, limitMs: number = MAX_RECORDING_MS): boolean {
  return elapsedMs >= limitMs;
}

/**
 * Nome do arquivo: `ia-<jogo>-<motor>-<AAAA-MM-DD-HHMMSS>.<ext>`.
 * Sanitizar é obrigatório porque o título vem do catálogo (espaços, acento, ponto) e um `..` ou
 * `/` ali viraria presente para quem salva na área de trabalho.
 */
export function buildRecordingFileName(opts: {
  gameTitle: string;
  engineLabel?: string;
  at: Date;
  mime: string | null;
}): string {
  const slug = (v: string) =>
    v
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'jogo';
  const d = opts.at;
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes(),
  )}${pad(d.getSeconds())}`;
  const engine = opts.engineLabel ? `-${slug(opts.engineLabel)}` : '';
  return `ia-${slug(opts.gameTitle)}${engine}-${stamp}.${extensionForMime(opts.mime)}`;
}

/**
 * Regra do botão único **`Gravar IA jogando`**: um clique liga a tomada e a IA, o clique seguinte
 * para a gravação. Mora aqui (e não dentro do JSX) porque é decisão com estados que dão dor de
 * cabeça no navegador — gravar sem núcleo pronto, ligar a IA quando a gravação nem começou, pausar
 * a IA "por engano" ao parar o vídeo — e é isto que `scripts/recorderCheck.ts` §G verifica.
 */
export interface CaptureToggleState {
  /** jogo montado e rodando (`ready`) — sem isto não há quadro a gravar */
  ready: boolean;
  recording: boolean;
  aiActive: boolean;
}

export interface CaptureToggleDecision {
  action: 'start' | 'stop' | 'blocked';
  /** ligar/pausar a IA junto? NUNCA pausar: parar o vídeo não é "parar a sessão" */
  startAi: boolean;
  /** uma frase para o usuário, porque os três casos têm o mesmo clique */
  reason: string;
}

export function decideCaptureToggle(s: CaptureToggleState): CaptureToggleDecision {
  if (s.recording) {
    return {
      action: 'stop',
      startAi: false,
      // parar a gravação é "chega de gravar", não "chega de jogar": quem quiser pausar a IA tem o
      // botão dela (e o vídeo salvo mostra exatamente o trecho gravado)
      reason: 'Gravação parada; a IA continua jogando.',
    };
  }
  if (!s.ready) {
    return { action: 'blocked', startAi: false, reason: 'Aguarde o jogo iniciar antes de gravar.' };
  }
  return {
    action: 'start',
    startAi: !s.aiActive,
    reason: s.aiActive
      ? 'A IA já estava jogando — começou só a tomada.'
      : 'Gravando e jogando, na janela (sem tela cheia).',
  };
}

export interface RecordedVideo {
  blob: Blob;
  /** quantos bytes o `MediaRecorder` entregou no total */
  bytes: number;
  /** duração medida pelo relógio do próprio módulo (não pelo `Date.now`, que pula com o sistema) */
  ms: number;
  mime: string | null;
  /** `true` quando o limite de 15 min cortou a gravação antes do usuário */
  autoStopped: boolean;
}

export interface RecordingSession {
  readonly mime: string | null;
  readonly startedAt: number;
  bytesSoFar(): number;
  /** finaliza e devolve o blob (é isto que abre a pergunta "deseja salvar?") */
  stop(autoStopped?: boolean): Promise<RecordedVideo>;
  /** descarta sem montar blob (troca de ROM, fechar o player, aba morrendo) */
  cancel(): void;
  /** `true` depois de stop/cancel — protege contra duplo clique e contra o timer do limite */
  finished(): boolean;
}

type Now = () => number;

/**
 * Grava o canvas do jogo. Lança `Error` com mensagem pronta para a UI (pt-BR) quando o navegador
 * não tem a API — o chamador só precisa mostrar a string.
 */
export function startScreenRecording(
  canvas: HTMLCanvasElement | null,
  opts: { fps?: number; now?: Now; timesliceMs?: number } = {},
): RecordingSession {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Este navegador não tem MediaRecorder — a gravação de tela não está disponível.');
  }
  if (!canvas || typeof canvas.captureStream !== 'function') {
    throw new Error('A tela do emulador ainda não expõe um canvas gravável (carregue o jogo primeiro).');
  }
  const mime = negotiateRecordingMime((m) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
  if (!mime) {
    throw new Error('Nenhum formato de vídeo suportado por este navegador (webm/mp4).');
  }

  const fps = opts.fps ?? RECORD_FPS;
  const now = opts.now ?? (() => performance.now());
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000 });
  const chunks: Blob[] = [];
  const startedAt = now();
  let closed = false;
  let settle: ((v: RecordedVideo) => void) | null = null;

  recorder.ondataavailable = (ev: BlobEvent) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  recorder.onstop = () => {
    // o stream do captureStream continua "vivo" se não for parado: ele segura o canvas
    // acordado e, em alguns navegadores, impede o GC do recorder seguinte
    for (const t of stream.getTracks()) t.stop();
    const blob = new Blob(chunks, { type: mime });
    const s = settle;
    settle = null;
    if (s) s({ blob, bytes: sumChunkBytes(chunks), ms: Math.max(0, now() - startedAt), mime, autoStopped: false });
  };

  // `timeslice` é o que faz `bytesSoFar()` crescer: sem ele o `ondataavailable` só dispara no stop
  recorder.start(opts.timesliceMs ?? 1000);

  const finish = (consume: boolean): Promise<RecordedVideo> => {
    if (closed) return Promise.resolve({ blob: new Blob(), bytes: 0, ms: 0, mime, autoStopped: false });
    closed = true;
    return new Promise<RecordedVideo>((resolve) => {
      if (!consume) {
        // `onerror` ainda pode chegar depois; sem isto o `onstop` ficaria órfão
        settle = null;
        recorder.onstop = null;
        try {
          if (recorder.state !== 'inactive') recorder.stop();
        } catch {
          /* já parado */
        }
        for (const t of stream.getTracks()) t.stop();
        resolve({ blob: new Blob(), bytes: 0, ms: Math.max(0, now() - startedAt), mime, autoStopped: false });
        return;
      }
      settle = resolve;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
        else {
          const s = settle;
          settle = null;
          s?.({ blob: new Blob(chunks, { type: mime }), bytes: sumChunkBytes(chunks), ms: Math.max(0, now() - startedAt), mime, autoStopped: false });
        }
      } catch {
        const s = settle;
        settle = null;
        s?.({ blob: new Blob(chunks, { type: mime }), bytes: sumChunkBytes(chunks), ms: Math.max(0, now() - startedAt), mime, autoStopped: false });
      }
    });
  };

  return {
    mime,
    startedAt,
    bytesSoFar: () => sumChunkBytes(chunks),
    stop: async (autoStopped = false) => {
      const v = await finish(true);
      return { ...v, autoStopped };
    },
    cancel: () => {
      finish(false);
    },
    finished: () => closed,
  };
}

/**
 * Salva o blob no disco. `URL.createObjectURL` + `<a download>` é o caminho que não pede
 * permissão nenhuma (diferente de `showSaveFilePicker`, que nem todo navegador tem); a chamada de
 * `revokeObjectURL` é adiada porque cancelar a URL antes do clique engolir o download quebra o
 * salvamento no Safari/Firefox.
 */
export function downloadRecordedVideo(blob: Blob, fileName: string, revokeAfterMs = 60_000): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  const revoke = () => URL.revokeObjectURL(url);
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    window.setTimeout(revoke, revokeAfterMs);
  } else {
    revoke();
  }
}
