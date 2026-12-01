// Parser incremental de stream multipart (RFC 2046) para consumo de
// `/stream.png` do servidor Colab. Processa chunks binários chegando via
// ReadableStream sem decodificar os dados PNG como texto (o que corromperia
// a imagem). Em cada parte completa entrega headers + bytes crus.
//
// Implementado como máquina de estados (idle -> headers -> data -> idle) com
// um ponteiro de leitura, para suportar chunks de qualquer tamanho sem perder
// partes que chegam divididas entre chunks.

export interface MultipartPart {
  headers: Record<string, string>;
  data: Uint8Array;
}

type Phase = 'idle' | 'headers' | 'data';

export class MultipartStreamParser {
  private buf: Uint8Array = new Uint8Array(0);
  private scan = 0;
  private phase: Phase = 'idle';
  private pendingHeaders: Record<string, string> = {};
  private readonly delim: Uint8Array;
  private readonly nextBoundaryMarker: Uint8Array;
  private static readonly CR = 0x0d;
  private static readonly LF = 0x0a;
  private static readonly DASH = 0x2d;
  // TextDecoder estático: não instanciar a cada frame (economiza GC).
  private static readonly DECODER = new TextDecoder('latin1');

  constructor(boundary: string) {
    const enc = new TextEncoder();
    this.delim = enc.encode(`--${boundary}`);
    this.nextBoundaryMarker = enc.encode(`\r\n--${boundary}`);
  }

  private find(hay: Uint8Array, needle: Uint8Array, from: number): number {
    if (needle.length === 0) return from;
    outer: for (let i = from; i <= hay.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (hay[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  private static parseHeaders(text: string): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const raw of text.split('\r\n')) {
      const line = raw.trim();
      if (!line) continue;
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    return headers;
  }

  /** Adiciona um chunk e retorna as partes multipart completas que resultaram. */
  push(chunk: Uint8Array): MultipartPart[] {
    this.buf = concat(this.buf, chunk);
    return this.process();
  }

  private process(): MultipartPart[] {
    const parts: MultipartPart[] = [];
    const buf = this.buf;

    while (this.scan < buf.length) {
      if (this.phase === 'idle') {
        const d = this.find(buf, this.delim, this.scan);
        if (d < 0) break;
        this.scan = d + this.delim.length;
        this.phase = 'headers';
        continue;
      }

      if (this.phase === 'headers') {
        // Delimitação final: `--boundary--`
        if (buf[this.scan] === MultipartStreamParser.DASH && buf[this.scan + 1] === MultipartStreamParser.DASH) {
          this.scan += 2;
          this.phase = 'idle';
          break;
        }
        // Pular CRLF logo após a delimitação.
        if (buf[this.scan] === MultipartStreamParser.CR && buf[this.scan + 1] === MultipartStreamParser.LF) {
          this.scan += 2;
          continue;
        }
        // Fim dos headers: \r\n\r\n
        let headerEnd = -1;
        for (let k = this.scan; k + 3 < buf.length; k++) {
          if (
            buf[k] === MultipartStreamParser.CR &&
            buf[k + 1] === MultipartStreamParser.LF &&
            buf[k + 2] === MultipartStreamParser.CR &&
            buf[k + 3] === MultipartStreamParser.LF
          ) {
            headerEnd = k;
            break;
          }
        }
        if (headerEnd < 0) break;
        this.pendingHeaders = MultipartStreamParser.parseHeaders(
          MultipartStreamParser.DECODER.decode(buf.subarray(this.scan, headerEnd)),
        );
        this.scan = headerEnd + 4;
        this.phase = 'data';
        continue;
      }

      // phase === 'data'
      const nextBoundary = this.find(buf, this.nextBoundaryMarker, this.scan);
      if (nextBoundary < 0) break;
      const data = buf.slice(this.scan, nextBoundary);
      parts.push({ headers: this.pendingHeaders, data });
      this.scan = nextBoundary + this.nextBoundaryMarker.length;
      // Após a delimitação consumida pelo marker, resta `\r\n` + headers da
      // próxima parte (ou `--` de fechamento). Fase 'headers' cuida de ambos.
      this.phase = 'headers';
      continue;
    }

    this.compact();
    return parts;
  }

  /** Remove bytes já consumidos do buffer para evitar crescimento sem limite. */
  private compact(): void {
    if (this.scan > 0 && this.scan < this.buf.length) {
      this.buf = this.buf.slice(this.scan);
      this.scan = 0;
    } else if (this.scan >= this.buf.length) {
      this.buf = new Uint8Array(0);
      this.scan = 0;
    }
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
