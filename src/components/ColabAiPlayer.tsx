import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Play, Square, RotateCcw, SignalHigh, Cpu, HardDrive, Clock, SlidersHorizontal, X } from 'lucide-react';
import { MultipartStreamParser } from '../lib/multipartStream';

interface ColabAiPlayerProps {
  url: string;
  onNotify: (msg: string) => void;
  /** Tela cheia: mostra somente o jogo, com controle flutuante mínimo. */
  fullscreen?: boolean;
  /** Tela cheia em retrato: rotaciona o stream da IA para paisagem cheia. */
  landscapeRotated?: boolean;
  /** Callback de status para o player pai atualizar a mensagem de rodapé. */
  onStatus?: (s: Status) => void;
}

type Status = 'connecting' | 'live' | 'idle' | 'error';

interface ServerState {
  fps?: number;
  health?: number;
  maxHealth?: number;
  missiles?: number;
  itemsMask?: number;
  [key: string]: unknown;
}

interface ServerHealth {
  cpu?: number;
  rss?: number;
  heap?: number;
  [key: string]: unknown;
}

const CANVAS_W = 480;
const CANVAS_H = 360;
const FPS_CAP_MS = 1000 / 60; // ~60 FPS de renderização
const MAX_BLOB_AGE_MS = 2500; // descarta frames muito velhos

// Tempos de espera para não travar em "conectando" sem explicar o que falhou.
const STREAM_TIMEOUT_MS = 15000; // estreia: espera máximo pela primeira resposta do stream
const POLL_TIMEOUT_MS = 8000; // timeout de cada fetch no polling
const LIVE_FAILURE_MS = 20000; // sem frame novo por este tempo = servidor inativo
const MAX_STREAM_RETRIES = 5; // reconexões ao stream enquanto o Colab inicializa

function baseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

// Decodifica base64 PNG para um Blob (para createImageBitmap).
function b64ToBlob(b64: string): Blob {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: 'image/png' });
}

export function ColabAiPlayer({ url, onNotify, fullscreen = false, landscapeRotated = false, onStatus }: ColabAiPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Controle flutuante em tela cheia: esconder por padrão para o jogo ficar
  // limpo, mostrar só quando o usuário tocar no botão.
  const [showControls, setShowControls] = useState(false);

  // Frame pendente para desenhar (Blob PNG bruto).
  const pendingRef = useRef<{ blob: Blob; ts: number } | null>(null);
  const lastDrawRef = useRef(0);
  const drawTokenRef = useRef(0);
  const bitmapRef = useRef<ImageBitmap | null>(null);

  const fpsCounterRef = useRef({ count: 0, last: performance.now() });
  const frameTsRef = useRef<number | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);

  const [status, setStatus] = useState<Status>('connecting');
  const [fps, setFps] = useState(0);
  const [frameAge, setFrameAge] = useState<number | null>(null);
  const [state, setState] = useState<ServerState>({});
  const [health, setHealth] = useState<ServerHealth>({});
  const [lastError, setLastError] = useState<string | null>(null);

  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  // Sempre sincroniza o status com o player pai (mensagem de rodapé).
  // Referência via ref: evita reconstroir callbacks e re-triggerar o effect.
  const setSt = useCallback((s: Status) => {
    setStatus(s);
    onStatusRef.current?.(s);
  }, []);
  const base = baseUrl(url);

  // Loop de renderização por rAF: desenha o frame pendente no máximo a 60 FPS.
  // Decode via createImageBitmap (fora da thread principal) — muito mais rápido
  // que Image+onload (que decodifica na thread principal e fica lento a 60fps
  // em dispositivos de entrada). Nunca chama setState aqui — evita re-render.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;

    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const pending = pendingRef.current;
      if (!pending) {
        lastDrawRef.current = now;
        return;
      }
      const sinceLast = now - lastDrawRef.current;
      if (sinceLast < FPS_CAP_MS) return; // limita a 60 fps de desenho
      const age = now - pending.ts;
      // Descarta frames muito velhos para não empilhar atraso.
      if (age > MAX_BLOB_AGE_MS) {
        pendingRef.current = null;
        lastDrawRef.current = now;
        return;
      }
      const token = ++drawTokenRef.current;
      const blob = pending.blob;
      pendingRef.current = null;
      // Decode fora da thread principal; redimensiona para o canvas.
      createImageBitmap(blob, { resizeWidth: CANVAS_W, resizeHeight: CANVAS_H })
        .then((bmp) => {
          if (token !== drawTokenRef.current) {
            // Frame já superado por um novoer: descarta.
            bmp.close();
            return;
          }
          if (bitmapRef.current) bitmapRef.current.close();
          bitmapRef.current = bmp;
          ctx.drawImage(bmp, 0, 0, CANVAS_W, CANVAS_H);
          lastDrawRef.current = performance.now();
          fpsCounterRef.current.count++;
          frameTsRef.current = performance.now();
        })
        .catch(() => {
          // Decode falhou (frame corrompido): ignora.
        });
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (bitmapRef.current) {
        bitmapRef.current.close();
        bitmapRef.current = null;
      }
    };
  }, []);

  // Medição de FPS e idade do frame (atualiza a DOM a uma taxa baixa).
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      const fc = fpsCounterRef.current;
      const dt = now - fc.last;
      if (dt >= 500) {
        setFps(Math.round((fc.count * 1000) / dt));
        fc.count = 0;
        fc.last = now;
      }
      if (frameTsRef.current !== null) {
        setFrameAge(Math.max(0, Math.round(now - frameTsRef.current)));
      }
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  const enqueueFrame = useCallback((blob: Blob) => {
    // Substitui o frame pendente (apenas o mais novo é mantido).
    pendingRef.current = { blob, ts: performance.now() };
  }, []);

  // Verifica se o servidor está vivo (/health). Usada para não errar cedo
  // enquanto o notebook ainda está bootando/configurando o menu.
  const healthCheck = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      try {
        const hc = new AbortController();
        const timer = window.setTimeout(() => hc.abort(), POLL_TIMEOUT_MS);
        const onAbort = () => hc.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const r = await fetch(`${base}/health`, { signal: hc.signal, cache: 'no-store' });
          return r.ok;
        } finally {
          window.clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
      } catch {
        return false;
      }
    },
    [base],
  );

  // Conexão via stream multipart /stream.png (primary).
  const connectStream = useCallback(async (attempt = 0) => {
    const ac = new AbortController();
    streamAbortRef.current?.abort();
    streamAbortRef.current = ac;
    setSt('connecting');
    setLastError(null);
    let timedOut = false;
    try {
      // Timeout para a primeira resposta: se o túnel/Colab não responder em
      // STREAM_TIMEOUT_MS, não fica pendurado em "conectando" sem explicação.
      const timeout = window.setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, STREAM_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(`${base}/stream.png`, { signal: ac.signal, cache: 'no-store' });
      } finally {
        window.clearTimeout(timeout);
      }
      if (!res.ok || !res.body) {
        throw new Error(`stream HTTP ${res.status}`);
      }
      const ct = res.headers.get('content-type') || '';
      const m = ct.match(/boundary=([^;]+)/i);
      if (!m) throw new Error('sem boundary no Content-Type');
      const parser = new MultipartStreamParser(m[1].trim());
      const reader = res.body.getReader();
      while (!ac.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        for (const part of parser.push(value)) {
          const ctype = part.headers['content-type'] || '';
          if (ctype && !ctype.includes('image/png')) continue;
          const blob = new Blob([part.data.slice()], { type: 'image/png' });
          enqueueFrame(blob);
          setSt('live');
        }
      }
      if (!ac.signal.aborted) {
        setSt('idle');
        notifyRef.current('Stream do Colab encerrado pelo servidor.');
      }
    } catch (err) {
      if (ac.signal.aborted && !timedOut) return;
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
      // Se o abort foi o timeout (não o cleanup do unmount): antes de errar,
      // verifica se o servidor está vivo. Se sim, o notebook pode ainda estar
      // bootando/configurando o menu (sem frames por alguns segundos) — reconecta
      // em vez de marcar erro. Só erra se o servidor também não responder.
      if (timedOut || streamAbortRef.current === ac) {
        const alive = await healthCheck(ac.signal);
        // O notebook pode estar bootando/configurando o menu: reconecta com
        // backoff, mas só até MAX_STREAM_RETRIES. Depois disso, erro claro.
        if (alive && !ac.signal.aborted && attempt < MAX_STREAM_RETRIES) {
          notifyRef.current(
            attempt === 0
              ? 'Aguardando o Colab terminar de inicializar (menu/boot)…'
              : `Aguardando o Colab (tentativa ${attempt + 1}/${MAX_STREAM_RETRIES})…`,
          );
          await new Promise((r) => window.setTimeout(r, 3000));
          if (!ac.signal.aborted) {
            void connectStream(attempt + 1);
          }
          return;
        }
        setSt('error');
        notifyRef.current(
          `Não conseguiu se conectar ao Colab (${timedOut ? 'tempo esgotado' : msg}). Verifique se o notebook está ativo e a URL do túnel está correta — o túnel pode ter reiniciado e mudado a URL.`,
        );
      }
    }
  }, [base, enqueueFrame, setSt, healthCheck]);

  // Fallback: polling de /frame (base64 JSON) a ~30 FPS.
  const connectPolling = useCallback(async () => {
    const ac = new AbortController();
    pollAbortRef.current?.abort();
    pollAbortRef.current = ac;
    setSt('connecting');
    let lastFrameTs = performance.now();
    try {
      while (!ac.signal.aborted) {
        try {
          // Timeout por requisição: aborta só essa fetch, não o loop todo.
          const reqAc = new AbortController();
          const timeout = window.setTimeout(() => reqAc.abort(), POLL_TIMEOUT_MS);
          let res: Response;
          try {
            res = await fetch(`${base}/frame`, { signal: reqAc.signal, cache: 'no-store' });
          } finally {
            window.clearTimeout(timeout);
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as { frame?: string; image?: string; data?: string };
          const b64 = json.frame || json.image || json.data || '';
          if (b64) {
            lastFrameTs = performance.now();
            enqueueFrame(b64ToBlob(b64));
            setSt('live');
          }
        } catch (err) {
          if (ac.signal.aborted) break;
          setLastError(err instanceof Error ? err.message : String(err));
        }
        // Se o servidor parou de mandar frames por muito tempo, marca erro
        // (túnel morto) em vez de ficar rodando o polling inutilmente.
        if (performance.now() - lastFrameTs > LIVE_FAILURE_MS) {
          setSt('error');
          notifyRef.current(
            'O servidor da IA parou de mandar frames. O túnel pode ter sido interrompido — reinicie o notebook e cole a nova URL do túnel.',
          );
          break;
        }
        await new Promise((r) => window.setTimeout(r, FPS_CAP_MS));
      }
      if (!ac.signal.aborted) setSt('idle');
    } catch {
      if (!ac.signal.aborted) setSt('error');
    }
  }, [base, enqueueFrame, setSt]);

  // Inicia a conexão quando o URL é definido.
  useEffect(() => {
    if (!base) return;
    void connectStream();
    return () => {
      streamAbortRef.current?.abort();
      pollAbortRef.current?.abort();
      pendingRef.current = null;
    };
  }, [base, connectStream]);

  // Telemetria /state e /health (taxa baixa, 1s).
  useEffect(() => {
    if (!base) return;
    const ac = new AbortController();
    let alive = true;
    const poll = async () => {
      while (alive) {
        try {
          const [s, h] = await Promise.all([
            fetch(`${base}/state`, { signal: ac.signal, cache: 'no-store' })
              .then((r) => (r.ok ? r.json() : {}))
              .catch(() => ({})),
            fetch(`${base}/health`, { signal: ac.signal, cache: 'no-store' })
              .then((r) => (r.ok ? r.json() : {}))
              .catch(() => ({})),
          ]);
          if (alive) {
            setState(s as ServerState);
            const hh = h as ServerHealth;
            if (hh.cpu !== undefined || hh.rss !== undefined || hh.heap !== undefined) {
              setHealth(hh);
            }
          }
        } catch {
          // Ignore transient errors.
        }
        await new Promise((r) => window.setTimeout(r, 1000));
      }
    };
    void poll();
    return () => {
      alive = false;
      ac.abort();
    };
  }, [base]);

  // POST com retry automático: um blip de rede ou túnel reabrindo não derruba o
  // envio do controle. Só falha se todas as tentativas falhar.
  const postControl = useCallback(
    async (action: 'start' | 'stop' | 'reset') => {
      const attempt = async () => {
        const res = await fetch(`${base}/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res;
      };
      let lastErr: unknown;
      for (let i = 0; i < 3; i++) {
        try {
          await attempt();
          notifyRef.current(`IA: ${action === 'start' ? 'iniciada' : action === 'stop' ? 'pausada' : 'reiniciada'}.`);
          return;
        } catch (err) {
          lastErr = err;
          if (i < 2) await new Promise((r) => window.setTimeout(r, 600 * (i + 1)));
        }
      }
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
      notifyRef.current(
        msg.includes('Failed to fetch') || msg.includes('NetworkError')
          ? 'Não conectou ao servidor da IA no Colab. Verifique se o Colab está ativo e a URL do túnel está correta (o túnel pode ter reiniciado e mudado a URL).'
          : `Erro ao enviar controle (${msg}).`,
      );
    },
    [base],
  );

  const control = postControl;

  const statusLabel = {
    connecting: 'Conectando',
    live: 'IA jogando',
    idle: 'Inativo',
    error: 'Erro',
  }[status];

  const hp = typeof state.health === 'number' ? state.health : null;
  const maxHp = typeof state.maxHealth === 'number' ? state.maxHealth : null;
  const hpPct = hp !== null && maxHp ? Math.round((hp / maxHp) * 100) : null;

  return (
    <div className={`flex h-full w-full flex-col ${landscapeRotated ? 'fs-landscape-rotated' : ''}`}>
      {/* Área do jogo: limpa, preenche o espaço disponível. Nenhum botão/mensagem sobreposto. */}
      <div className="relative flex flex-1 items-center justify-center bg-black p-2">
        <canvas
          ref={canvasRef}
          className="max-h-full max-w-full rounded-md bg-black object-contain"
          style={{ aspectRatio: `${CANVAS_W} / ${CANVAS_H}` }}
        />

        {/* Tela cheia: somente o jogo. Botão flutuante mínimo no canto para acessar o controle. */}
        {fullscreen && !showControls && (
          <button
            type="button"
            aria-label="Mostrar controle da IA"
            onClick={() => setShowControls(true)}
            className="absolute bottom-2 right-2 z-10 grid h-9 w-9 place-items-center rounded-full border border-[#24314a]/60 bg-[#0c1322]/70 text-[#94a3bf] backdrop-blur transition-colors hover:text-[#eef3fb]"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        )}
        {fullscreen && showControls && (
          <div className="absolute inset-x-0 bottom-0 z-10 border-t border-[#24314a] bg-[#0c1322]/95 px-3 py-2 backdrop-blur">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#eef3fb]">
                <Bot className="h-4 w-4 text-[#6ee7b7]" />
                IA Colab
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    status === 'live'
                      ? 'bg-[#6ee7b7]/15 text-[#6ee7b7]'
                      : status === 'error'
                        ? 'bg-[#f87171]/15 text-[#f87171]'
                        : 'bg-[#24314a] text-[#94a3bf]'
                  }`}
                >
                  {statusLabel}
                </span>
              </div>
              <button
                type="button"
                aria-label="Fechar controle"
                onClick={() => setShowControls(false)}
                className="grid h-7 w-7 place-items-center rounded-md text-[#94a3bf] hover:text-[#eef3fb]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => control('start')}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#6ee7b7] px-2.5 text-xs font-bold text-[#07151a] transition-colors hover:brightness-110"
              >
                <Play className="h-3.5 w-3.5" />
                Iniciar
              </button>
              <button
                type="button"
                onClick={() => control('stop')}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[#24314a] bg-[#172033] px-2.5 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
              >
                <Square className="h-3.5 w-3.5" />
                Parar
              </button>
              <button
                type="button"
                onClick={() => control('reset')}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[#24314a] bg-[#172033] px-2.5 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reiniciar
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Controles, status e métricas: FORA do jogo, abaixo dele (ocultos em tela cheia). */}
      {!fullscreen && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#24314a] px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#eef3fb]">
              <Bot className="h-4 w-4 text-[#6ee7b7]" />
              IA Colab
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  status === 'live'
                    ? 'bg-[#6ee7b7]/15 text-[#6ee7b7]'
                    : status === 'error'
                      ? 'bg-[#f87171]/15 text-[#f87171]'
                      : 'bg-[#24314a] text-[#94a3bf]'
                }`}
              >
                {statusLabel}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => control('start')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#6ee7b7] px-2.5 text-xs font-bold text-[#07151a] transition-colors hover:brightness-110"
              >
                <Play className="h-3.5 w-3.5" />
                Iniciar
              </button>
              <button
                type="button"
                onClick={() => control('stop')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#24314a] bg-[#172033] px-2.5 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
              >
                <Square className="h-3.5 w-3.5" />
                Parar
              </button>
              <button
                type="button"
                onClick={() => control('reset')}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#24314a] bg-[#172033] px-2.5 text-xs font-semibold text-[#eef3fb] hover:border-[#3c5078]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reiniciar
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-[#24314a] px-3 py-2 text-[11px] text-[#94a3bf] sm:grid-cols-4">
            <Metric icon={<SignalHigh className="h-3 w-3" />} label="FPS canvas" value={`${fps}`} />
            <Metric icon={<Clock className="h-3 w-3" />} label="Idade frame" value={frameAge !== null ? `${frameAge} ms` : '—'} />
            <Metric
              icon={<Cpu className="h-3 w-3" />}
              label="CPU srv"
              value={typeof health.cpu === 'number' ? `${health.cpu.toFixed(0)}%` : '—'}
            />
            <Metric
              icon={<HardDrive className="h-3 w-3" />}
              label="RSS srv"
              value={typeof health.rss === 'number' ? `${(health.rss / 1048576).toFixed(0)} MB` : '—'}
            />
            <Metric icon={<Bot className="h-3 w-3" />} label="FPS IA" value={typeof state.fps === 'number' ? `${state.fps}` : '—'} />
            <Metric
              icon={<SignalHigh className="h-3 w-3" />}
              label="HP"
              value={hp !== null ? `${hp}${maxHp ? `/${maxHp}` : ''}${hpPct !== null ? ` (${hpPct}%)` : ''}` : '—'}
            />
            <Metric icon={<Cpu className="h-3 w-3" />} label="Mísseis" value={typeof state.missiles === 'number' ? `${state.missiles}` : '—'} />
            <Metric icon={<Clock className="h-3 w-3" />} label="URL" value={base} />
          </div>

          {lastError && (
            <div className="border-t border-[#24314a] bg-[#172033] px-3 py-1.5 text-[11px] text-[#f87171]">
              {lastError}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <span className="text-[#6ee7b7]/80 shrink-0">{icon}</span>
      <span className="shrink-0 text-[#94a3bf]">{label}:</span>
      <span className="truncate font-mono-data text-[#eef3fb]">{value}</span>
    </div>
  );
}
