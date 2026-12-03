/** Reconhecimento local das palavras do menu; nenhuma imagem é enviada a serviços. */
import type Tesseract from 'tesseract.js';

export type TargetWord = 'PORTUGUES' | 'FACIL';
export interface WordMatch {
  word: TargetWord;
  /** Coordenadas normalizadas na imagem completa (0..1). */
  centerY: number;
  height: number;
  confidence: number;
}

export function normalizeMenuWord(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z]/g, '');
}

/** Usa apenas palavras inteiras e únicas; não confunde cabeçalhos ou substrings. */
export function parseOcrWords(tsv: string, imageHeight: number): WordMatch[] {
  if (imageHeight <= 0) return [];
  const byWord = new Map<TargetWord, WordMatch[]>();
  for (const line of tsv.split(/\r?\n/).slice(1)) {
    const fields = line.split('\t');
    if (fields.length < 12 || fields[0] !== '5') continue;
    const word = normalizeMenuWord(fields.slice(11).join('\t').trim());
    if (word !== 'PORTUGUES' && word !== 'FACIL') continue;
    const top = Number(fields[7]);
    const height = Number(fields[9]);
    const confidence = Number(fields[10]);
    if (!Number.isFinite(top) || !Number.isFinite(height) || !Number.isFinite(confidence) ||
        height <= 0 || top < 0 || top + height > imageHeight || confidence < 45) continue;
    const match: WordMatch = { word, centerY: (top + height / 2) / imageHeight, height: height / imageHeight, confidence };
    const matches = byWord.get(word) ?? [];
    matches.push(match);
    byWord.set(word, matches);
  }
  // Duas ocorrências da mesma palavra podem incluir cabeçalhos; não adivinha.
  return [...byWord.values()].filter((matches) => matches.length === 1).map((matches) => matches[0]);
}

/** Detecta o pequeno marcador vermelho à esquerda das opções nas telas fornecidas. */
export function detectMenuCursor(data: Uint8ClampedArray | Uint8Array, width: number, height: number): number | null {
  if (width < 50 || height < 50 || data.length !== width * height * 4) return null;
  const rows: Array<{ y: number; count: number }> = [];
  for (let y = Math.floor(height * 0.18); y < Math.floor(height * 0.95); y++) {
    let count = 0;
    for (let x = Math.floor(width * 0.03); x < Math.floor(width * 0.14); x++) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r > 150 && r > g * 1.5 && r > b * 1.5) count++;
    }
    if (count > 0) rows.push({ y, count });
  }
  const groups: Array<typeof rows> = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (!last || row.y - last[last.length - 1].y > Math.max(2, Math.round(height / 110))) groups.push([row]);
    else last.push(row);
  }
  const valid = groups.filter((group) => group.length >= 2 &&
    group[group.length - 1].y - group[0].y < height * 0.08 &&
    group.reduce((sum, row) => sum + row.count, 0) >= Math.max(5, width * height / 10000));
  if (valid.length !== 1) return null;
  const group = valid[0];
  const total = group.reduce((sum, row) => sum + row.count, 0);
  return group.reduce((sum, row) => sum + row.y * row.count, 0) / total / height;
}

/** Identifica menus específicos pelas palavras do título e opções vizinhas. */
export function parseMenuContext(tsv: string, imageHeight: number): TargetWord | null {
  const tokens = tsv.split(/\r?\n/).slice(1).map((line) => line.split('\t')).filter((f) => f.length >= 12 && f[0] === '5')
    .map((f) => ({ text: normalizeMenuWord(f.slice(11).join('\t')), y: (Number(f[7]) + Number(f[9]) / 2) / imageHeight, conf: Number(f[10]) }));
  const has = (text: string, lo: number, hi: number, confidence = 30) => tokens.some((t) => t.text === text && t.y >= lo && t.y <= hi && t.conf >= confidence);
  const language = has('LANGUAGE', 0.10, 0.22) && has('SETTING', 0.10, 0.22) &&
    (has('ENGLISH', 0.20, 0.33, 30) || has('ENGLIZH', 0.20, 0.33, 0) || has('ITALIANO', 0.45, 0.58, 40)) &&
    has('PORTUGUES', 0.60, 0.78, 45);
  const mode = has('GAME', 0.10, 0.23, 0) && (has('MODE', 0.10, 0.23) || has('MUDE', 0.10, 0.23)) &&
    has('SUPER', 0.18, 0.30, 45) && has('FACIL', 0.27, 0.38, 45) && (has('NORMAL', 0.35, 0.45, 35) || has('HNORMAL', 0.35, 0.45, 0));
  return language === mode ? null : language ? 'PORTUGUES' : 'FACIL';
}

/** Comparação do centro da palavra OCR com o centro da faixa do cursor. */
export function directionToWord(word: WordMatch, cursorY: number | null): 'UP' | 'DOWN' | 'SELECT' | null {
  if (cursorY === null || !Number.isFinite(cursorY) || cursorY < 0 || cursorY > 1) return null;
  const delta = word.centerY - cursorY;
  const tolerance = Math.max(0.025, word.height * 0.65);
  return Math.abs(delta) <= tolerance ? 'SELECT' : delta > 0 ? 'DOWN' : 'UP';
}

/** Copia o canvas antes do trabalho assíncrono; recorta a mesma área da visão. */
export function captureOcrImage(source: HTMLCanvasElement, core: { width: number; height: number } | null): HTMLCanvasElement | null {
  if (source.width < 2 || source.height < 2) return null;
  const aspect = core && core.width > 0 && core.height > 0 ? core.width / core.height : source.width / source.height;
  const sourceAspect = source.width / source.height;
  const sw = sourceAspect > aspect ? source.height * aspect : source.width;
  const sh = sourceAspect > aspect ? source.height : source.width / aspect;
  const sx = (source.width - sw) / 2;
  const sy = (source.height - sh) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = Math.round(canvas.width / aspect);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const raw = ctx.getImageData(0, 0, canvas.width, canvas.height);
  (canvas as HTMLCanvasElement & { cursorY?: number | null }).cursorY = detectMenuCursor(raw.data, canvas.width, canvas.height);
  // Texto claro sobre fundo escuro → texto escuro em fundo claro para OCR.
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < img.data.length; i += 4) {
    const luminance = img.data[i] * 0.299 + img.data[i + 1] * 0.587 + img.data[i + 2] * 0.114;
    const value = luminance >= 155 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = value;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export class MenuOcr {
  private workerPromise: Promise<Tesseract.Worker> | null = null;
  private epoch = 0;
  private pending = false;
  private lastRequest = 0;
  private result: { words: WordMatch[]; context: TargetWord | null; cursorY: number | null; at: number;
    image: HTMLCanvasElement; } | null = null;
  private error = false;

  private getWorker(): Promise<Tesseract.Worker> {
    if (!this.workerPromise) {
      this.workerPromise = import('tesseract.js').then(async ({ createWorker, PSM }) => {
        const base = new URL('./ocr/', document.baseURI).href;
        const worker = await createWorker('por', 1, {
          workerPath: `${base}worker.min.js`, corePath: base, langPath: base,
          workerBlobURL: false, gzip: true,
        });
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
        return worker;
      }).catch((error) => { this.workerPromise = null; throw error; });
    }
    return this.workerPromise;
  }

  getReading(now: number, source: HTMLCanvasElement | null, core: { width: number; height: number } | null):
    { words: WordMatch[]; context: TargetWord; cursorY: number } | null {
    const result = this.result;
    if (!result || !source || !result.context || result.cursorY === null || now - result.at > 4000) return null;
    let current: HTMLCanvasElement | null;
    try { current = captureOcrImage(source, core); } catch { this.error = true; return null; }
    if (!current || current.width !== result.image.width || current.height !== result.image.height) return null;
    const cursor = (current as HTMLCanvasElement & { cursorY?: number | null }).cursorY;
    if (cursor == null || Math.abs(cursor - result.cursorY) > 0.012) return null;
    // Compara a área de texto do alvo e do título com a imagem reconhecida.
    const target = result.words.find((word) => word.word === result.context);
    if (!target) return null;
    const oldCtx = result.image.getContext('2d'), newCtx = current.getContext('2d');
    if (!oldCtx || !newCtx) return null;
    const w = current.width, h = current.height;
    const oldData = oldCtx.getImageData(0, 0, w, h).data;
    const newData = newCtx.getImageData(0, 0, w, h).data;
    let diff = 0, total = 0;
    for (const [lo, hi] of [[0.10, 0.20], [target.centerY - target.height, target.centerY + target.height]]) {
      for (let y = Math.max(0, Math.floor(lo * h)); y < Math.min(h, Math.ceil(hi * h)); y += 2) {
        for (let x = Math.floor(w * 0.22); x < Math.floor(w * 0.75); x += 2) {
          const i = (y * w + x) * 4;
          if (oldData[i] !== newData[i]) diff++;
          total++;
        }
      }
    }
    if (!total || diff / total > 0.05) { this.invalidate(); return null; }
    return { words: result.words, context: result.context, cursorY: cursor };
  }

  get hasError(): boolean { return this.error; }

  request(source: HTMLCanvasElement | null, core: { width: number; height: number } | null, now: number): void {
    if (!source || this.pending || now - this.lastRequest < 800) return;
    let image: HTMLCanvasElement | null;
    try { image = captureOcrImage(source, core); } catch { this.error = true; return; }
    if (!image) return;
    this.pending = true;
    this.lastRequest = now;
    const epoch = this.epoch;
    void this.getWorker().then(async (worker) => {
      const { data } = await worker.recognize(image, {}, { text: true, tsv: true });
      if (epoch === this.epoch) {
        this.result = { words: parseOcrWords(data.tsv ?? '', image.height), context: parseMenuContext(data.tsv ?? '', image.height), cursorY: (image as HTMLCanvasElement & { cursorY?: number | null }).cursorY ?? null, at: performance.now(), image };
        this.error = false;
      }
    }).catch(() => { if (epoch === this.epoch) this.error = true; })
      .finally(() => { this.pending = false; });
  }

  invalidate(): void { this.epoch++; this.result = null; this.lastRequest = 0; }

  dispose(): void {
    this.invalidate();
    // Se ainda estiver inicializando, termina assim que o worker for criado.
    const promise = this.workerPromise;
    this.workerPromise = null;
    if (promise) void promise.then((worker) => worker.terminate()).catch(() => {});
  }
}
