import { useEffect, useRef, useState } from 'react';
import {
  createSkydiveState,
  NO_SKYDIVE_INPUT,
  SKYDIVE_AUTO_OPEN_M,
  SKYDIVE_MANUAL_OPEN_M,
  SKYDIVE_START_ALTITUDE_M,
  speedKmh,
  stepSkydive,
  type SkydiveInput,
  type SkydiveState,
} from '../lib/skydive';
import type { GameItem } from '../types/emulator';

interface SkydiveModeProps {
  /** jogo sorteado que começa depois do pouso */
  game: GameItem;
  onLanded: () => void;
  onAbort: () => void;
}

const CANVAS_W = 960;
const CANVAS_H = 540;
const FEET_Y = 300;
const LANDING_DELAY_MS = 2500;
const HUD_INTERVAL_MS = 100;
const PX_PER_METER_DRIFT = 0.3;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const mix = (a: number[], b: number[], t: number) =>
  `rgb(${a.map((channel, i) => Math.round(channel + (b[i] - channel) * t)).join(',')})`;

function drawScene(ctx: CanvasRenderingContext2D, s: SkydiveState) {
  const altFrac = clamp(s.altitude / SKYDIVE_START_ALTITUDE_M, 0, 1);

  // céu: escurece em altitude, clareia perto do chão
  const sky = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
  sky.addColorStop(0, mix([70, 150, 230], [10, 25, 60], altFrac));
  sky.addColorStop(1, mix([190, 230, 255], [60, 110, 190], altFrac));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // nuvens com paralaxe (sobem conforme a queda)
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (let i = 0; i < 7; i++) {
    const baseX = ((i * 317) % CANVAS_W) - s.x * 0.2;
    const cx = ((baseX % (CANVAS_W + 240)) + CANVAS_W + 240) % (CANVAS_W + 240) - 120;
    const cy = 60 + ((i * 97) % 220) + s.altitude * 0.06;
    if (cy > CANVAS_H + 40) continue;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 70, 22, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 45, cy + 6, 50, 18, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // chão: sobe da parte de baixo da tela conforme a altitude diminui
  const groundY = FEET_Y + s.altitude * 0.25;
  if (groundY < CANVAS_H) {
    const ground = ctx.createLinearGradient(0, groundY, 0, CANVAS_H);
    ground.addColorStop(0, '#3f8f4a');
    ground.addColorStop(1, '#1f4d2a');
    ctx.fillStyle = ground;
    ctx.fillRect(0, groundY, CANVAS_W, CANVAS_H - groundY);

    // faixas que rolam com a deriva horizontal
    const stripe = 120;
    const offset = ((-s.x * PX_PER_METER_DRIFT) % stripe + stripe) % stripe;
    for (let gx = -stripe + offset, i = 0; gx < CANVAS_W; gx += stripe, i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
      ctx.fillRect(gx, groundY + 8, stripe, CANVAS_H - groundY);
    }

    // alvo de pouso no centro da zona (x = 0)
    const targetX = CANVAS_W / 2 + (0 - s.x) * PX_PER_METER_DRIFT;
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(targetX, groundY + 6, 90, 16, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // linhas de velocidade em queda livre
  if (s.phase === 'freefall') {
    const intensity = clamp(s.verticalSpeed / 55, 0, 1);
    ctx.strokeStyle = `rgba(255,255,255,${0.15 + intensity * 0.35})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 18; i++) {
      const x = Math.random() * CANVAS_W;
      const y = Math.random() * CANVAS_H;
      const len = 20 + intensity * 60;
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + len);
    }
    ctx.stroke();
  }

  const cx = CANVAS_W / 2;
  const lean = clamp(s.horizontalSpeed / 35, -1, 1) * 14;

  // paraquedas
  if (s.phase !== 'freefall') {
    const domeCy = FEET_Y - 120;
    ctx.fillStyle = '#f25f5c';
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx + lean, domeCy, 90, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    for (const offset of [-60, -20, 20, 60]) {
      ctx.moveTo(cx + lean + offset, domeCy);
      ctx.lineTo(cx + offset * 0.4, FEET_Y - 58);
    }
    ctx.stroke();
  }

  // personagem (queda livre = braços abertos; paraquedas = braços para cima)
  const headY = FEET_Y - 50;
  ctx.strokeStyle = '#eef3fb';
  ctx.fillStyle = '#eef3fb';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, headY, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, headY + 10);
  ctx.lineTo(cx, FEET_Y - 18);
  if (s.phase === 'freefall') {
    ctx.moveTo(cx, headY + 18);
    ctx.lineTo(cx - 40 + lean, headY + 14);
    ctx.moveTo(cx, headY + 18);
    ctx.lineTo(cx + 40 + lean, headY + 14);
  } else {
    ctx.moveTo(cx, headY + 18);
    ctx.lineTo(cx - 22 + lean * 0.5, headY - 10);
    ctx.moveTo(cx, headY + 18);
    ctx.lineTo(cx + 22 + lean * 0.5, headY - 10);
  }
  ctx.moveTo(cx, FEET_Y - 18);
  ctx.lineTo(cx - 26, FEET_Y);
  ctx.moveTo(cx, FEET_Y - 18);
  ctx.lineTo(cx + 26, FEET_Y);
  ctx.stroke();
}

const PHASE_LABEL: Record<SkydiveState['phase'], string> = {
  freefall: 'Queda livre',
  canopy: 'Paraquedas aberto',
  landed: 'Pousou!',
};

export function SkydiveMode({ game, onLanded, onAbort }: SkydiveModeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<SkydiveState>(createSkydiveState());
  const inputRef = useRef<SkydiveInput>({ ...NO_SKYDIVE_INPUT });
  const openRequestRef = useRef(false);
  const onLandedRef = useRef(onLanded);
  const onAbortRef = useRef(onAbort);
  const [hud, setHud] = useState<SkydiveState>(() => createSkydiveState());

  useEffect(() => {
    onLandedRef.current = onLanded;
    onAbortRef.current = onAbort;
  }, [onLanded, onAbort]);

  // controles: teclado (capturado para o emulador por baixo não reagir) e reset ao perder foco
  useEffect(() => {
    const handled = new Set(['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'Space', 'Enter', 'Escape']);
    const onKeyDown = (e: KeyboardEvent) => {
      if (!handled.has(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        onAbortRef.current();
        return;
      }
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') inputRef.current.left = true;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') inputRef.current.right = true;
      if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) openRequestRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!handled.has(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') inputRef.current.left = false;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') inputRef.current.right = false;
    };
    const onBlur = () => {
      inputRef.current = { ...NO_SKYDIVE_INPUT };
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // laço de animação: física pura + desenho no canvas + HUD em React a cada 100 ms
  useEffect(() => {
    stateRef.current = createSkydiveState();
    inputRef.current = { ...NO_SKYDIVE_INPUT };
    openRequestRef.current = false;

    let frame = 0;
    let last = performance.now();
    let hudAt = 0;
    let landingTimer: number | undefined;

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const input: SkydiveInput = { ...inputRef.current, openCanopy: openRequestRef.current };
      openRequestRef.current = false;

      const next = stepSkydive(stateRef.current, input, dt);
      stateRef.current = next;

      const ctx = canvasRef.current?.getContext('2d');
      if (ctx) drawScene(ctx, next);

      if (next.phase === 'landed' || now - hudAt >= HUD_INTERVAL_MS) {
        hudAt = now;
        setHud(next);
      }

      if (next.phase === 'landed') {
        landingTimer = window.setTimeout(() => onLandedRef.current(), LANDING_DELAY_MS);
        return;
      }
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      if (landingTimer !== undefined) window.clearTimeout(landingTimer);
    };
  }, [game.title]);

  const setTouch = (key: 'left' | 'right', pressed: boolean) => {
    inputRef.current[key] = pressed;
  };

  const touchButtonClass =
    'select-none rounded-2xl border border-white/15 bg-white/10 px-5 py-3 text-sm font-bold text-white active:bg-white/25 touch-none';

  const canOpenHint = hud.phase === 'freefall' && hud.altitude <= SKYDIVE_MANUAL_OPEN_M && hud.altitude > SKYDIVE_AUTO_OPEN_M;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Modo SKYDIVE"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-[#050b16]/95 p-4 backdrop-blur-sm"
    >
      <div className="flex w-full max-w-[960px] flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#9be9d2]">Modo SKYDIVE</p>
          <p className="text-lg font-extrabold text-white" data-testid="jogo-sorteado">
            Jogo sorteado: {game.title}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onAbortRef.current()}
          className="rounded-full border border-white/15 px-4 py-2 text-xs font-bold text-[#d3dbe6] hover:bg-white/10"
        >
          Cancelar (Esc)
        </button>
      </div>

      <div className="relative w-full max-w-[960px]">
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          className="aspect-video w-full rounded-2xl border border-white/10 bg-black shadow-2xl"
          aria-label="Cena da queda livre"
        />

        <div className="pointer-events-none absolute left-3 top-3 grid gap-2 rounded-xl bg-black/50 p-3 font-mono text-xs text-white">
          <span>
            Altitude: <strong data-testid="altitude">{Math.round(hud.altitude)} m</strong>
          </span>
          <span>
            Velocidade: <strong data-testid="velocidade">{speedKmh(hud.verticalSpeed)} km/h</strong>{' '}
            <span className="text-[#8292aa]">({hud.verticalSpeed.toFixed(1)} m/s)</span>
          </span>
          <span>
            Deriva: <strong>{Math.round(hud.x)} m</strong>
          </span>
          <span className="text-[#9be9d2]">{PHASE_LABEL[hud.phase]}</span>
        </div>

        <div className="pointer-events-none absolute right-3 top-3 h-[60%] w-3 overflow-hidden rounded-full bg-white/15">
          <div
            className="absolute bottom-0 w-full bg-gradient-to-t from-[#9af2d7] to-[#a5a9ff]"
            style={{ height: `${clamp((hud.altitude / SKYDIVE_START_ALTITUDE_M) * 100, 0, 100)}%` }}
          />
        </div>

        {hud.phase === 'landed' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-2xl bg-black/50">
            <p className="text-3xl font-extrabold text-white">Pouso!</p>
            <p className="text-sm text-[#d3dbe6]">
              Iniciando <strong>{game.title}</strong>…
            </p>
            <button
              type="button"
              onClick={() => onLandedRef.current()}
              className="rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-5 py-2 text-sm font-bold text-[#071915]"
            >
              Jogar agora
            </button>
          </div>
        )}
      </div>

      <div className="flex w-full max-w-[960px] flex-col items-center gap-3">
        <div className="flex items-center gap-3 sm:hidden">
          <button
            type="button"
            className={touchButtonClass}
            onPointerDown={() => setTouch('left', true)}
            onPointerUp={() => setTouch('left', false)}
            onPointerLeave={() => setTouch('left', false)}
            onPointerCancel={() => setTouch('left', false)}
          >
            ◀
          </button>
          <button
            type="button"
            className={touchButtonClass}
            onPointerDown={() => {
              openRequestRef.current = true;
            }}
          >
            Abrir paraquedas
          </button>
          <button
            type="button"
            className={touchButtonClass}
            onPointerDown={() => setTouch('right', true)}
            onPointerUp={() => setTouch('right', false)}
            onPointerLeave={() => setTouch('right', false)}
            onPointerCancel={() => setTouch('right', false)}
          >
            ▶
          </button>
        </div>
        <p className="text-center text-xs text-[#8796ad]">
          {canOpenHint
            ? 'Espaço / Enter: abra o paraquedas agora (ou aguarde abaixo de 400 m).'
            : 'Setas ← → ou A / D: deslocar · Espaço / Enter: abrir paraquedas entre 1200 m e 400 m · Esc: cancelar'}
        </p>
      </div>
    </div>
  );
}
