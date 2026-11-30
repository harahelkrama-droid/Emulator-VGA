import type { GameKey } from '../types/emulator';
import { AiController, ACTIONS } from './aiController';
import type { AiStats } from './aiController';
import { callVisionAi, loadVisionConfig } from './visionAi';
import type { VisionAiConfig } from './visionAi';

/**
 * Controlador de IA com **visão externa** (loop de baixa latência).
 *
 * A cada ~1s tira um print do jogo e envia para uma IA de visão (API
 * compatível com OpenAI). Quando a resposta chega, aplica a ação
 * **imediatamente**. Enquanto aguarda a resposta (latência da API), **não
 * congela**: mantém segurando a última ação recebida (ou cai para o
 * heurístico local do `AiController`) — assim a IA não morre esperando.
 *
 * O heurístico local continua rodando como fallback e para manter a máquina
 * de fases/HUD atualizada; quando a IA de visão está fresca (resposta
 * recente), a ação dela sobrescreve a decisão local no momento de aplicar.
 */

const VISION_INTERVAL_MS = 1000; // envia o print a cada 1s
const VISION_HOLD_MS = 1600; // mantém a última ação além do intervalo (não trava)
const VISION_TIMEOUT_MS = 8000; // timeout da requisição
const SHOT_MAX_W = 480; // largura máxima do print (mantém o envio leve)

export type VisionStatus = 'off' | 'noconfig' | 'sending' | 'ready' | 'error';

export interface VisionAiStats extends AiStats {
  vision: boolean;
  visionStatus: VisionStatus;
  visionAction: string;
  visionLatencyMs: number;
}

export class VisionAiController extends AiController {
  private visionOnStats?: (stats: VisionAiStats) => void;
  private config: VisionAiConfig;
  private visionTimer: number | null = null;
  private capturing = false;
  private visionStatus: VisionStatus = 'off';
  private visionActionName = '-';
  private visionActionIdx = 0;
  private visionActionKeys: Exclude<GameKey, 'NONE'>[] = [];
  private visionLatencyMs = 0;
  private lastVisionAt = 0;
  private lastAppliedVisionName = '';
  private offShot: HTMLCanvasElement | null = null;

  // Guarda os stats base vindos da classe pai (definido antes do super via holder).
  private baseHolder: { current: AiStats | null } = { current: null };

  constructor(onStats?: (stats: VisionAiStats) => void, config?: VisionAiConfig) {
    const holder: { current: AiStats | null } = { current: null };
    super((base) => {
      holder.current = base;
    });
    this.baseHolder = holder;
    this.visionOnStats = onStats;
    this.config = config ?? loadVisionConfig();
  }

  start(): void {
    super.start();
    if (this.visionTimer !== null) return;
    if (!this.config.apiKey) {
      this.visionStatus = 'noconfig';
      return;
    }
    this.visionStatus = 'sending';
    this.visionTimer = window.setInterval(() => {
      void this.sendVision();
    }, VISION_INTERVAL_MS);
  }

  stop(): void {
    if (this.visionTimer !== null) {
      window.clearInterval(this.visionTimer);
      this.visionTimer = null;
    }
    super.stop();
    this.visionActionKeys = [];
    this.lastAppliedVisionName = '';
    this.visionStatus = 'off';
  }

  /** Aplica a ação da IA de visão quando a resposta está fresca; caso
   *  contrário, aplica a decisão local (fallback). Nunca congela. */
  protected applyChosenAction(actionIdx: number): void {
    const fresh =
      this.visionActionKeys.length > 0 &&
      this.lastVisionAt > 0 &&
      Date.now() - this.lastVisionAt < VISION_HOLD_MS;
    if (fresh) {
      // Só reconaplica quando a ação mudou (direção fica segurada; pulo é toque).
      if (this.visionActionName !== this.lastAppliedVisionName) {
        this.applyAction(this.visionActionKeys);
        this.lastAppliedVisionName = this.visionActionName;
      }
      this.lastAction = this.visionActionIdx;
      return;
    }
    super.applyChosenAction(actionIdx);
  }

  /** Emite os stats base + os stats de visão. */
  protected emitStats(): void {
    super.emitStats();
    if (this.visionOnStats && this.baseHolder.current) {
      this.visionOnStats({
        ...this.baseHolder.current,
        vision: this.config.apiKey !== '',
        visionStatus: this.visionStatus,
        visionAction: this.visionActionName,
        visionLatencyMs: this.visionLatencyMs,
      });
    }
  }

  /** Cada 1s: tira print e envia para a IA de visão. */
  private async sendVision(): Promise<void> {
    if (this.capturing) return;
    if (!this.config.apiKey) {
      this.visionStatus = 'noconfig';
      return;
    }
    this.capturing = true;
    this.visionStatus = 'sending';
    const shot = this.captureScreenshot();
    if (!shot) {
      this.capturing = false;
      this.visionStatus = 'error';
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), VISION_TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const actionName = await callVisionAi(shot, this.config, ac.signal);
      if (actionName) {
        const idx = this.actionIndexOf(actionName);
        this.visionActionName = actionName;
        this.visionActionIdx = idx;
        this.visionActionKeys = ACTIONS[idx].keys;
        this.lastVisionAt = Date.now();
        this.visionLatencyMs = Math.round(performance.now() - t0);
        this.visionStatus = 'ready';
        // Aplica IMEDIATAMENTE a ação recebida.
        this.applyAction(this.visionActionKeys);
        this.lastAppliedVisionName = actionName;
        this.lastAction = idx;
      } else {
        this.visionStatus = 'error';
      }
    } catch {
      this.visionStatus = 'error';
    } finally {
      window.clearTimeout(timer);
      this.capturing = false;
    }
  }

  private actionIndexOf(name: string): number {
    const i = ACTIONS.findIndex((a) => a.name === name);
    return i >= 0 ? i : 0;
  }

  /** Print do jogo: downscale para JPEG pequeno (envio rápido). WebGL-safe. */
  private captureScreenshot(): string | null {
    const canvas = this.findGameCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const scale = canvas.width > SHOT_MAX_W ? SHOT_MAX_W / canvas.width : 1;
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));
    if (!this.offShot || this.offShot.width !== w || this.offShot.height !== h) {
      this.offShot = document.createElement('canvas');
      this.offShot.width = w;
      this.offShot.height = h;
    }
    const ctx = this.offShot.getContext('2d');
    if (!ctx) return null;
    try {
      ctx.drawImage(canvas, 0, 0, w, h);
    } catch {
      return null;
    }
    return this.offShot.toDataURL('image/jpeg', 0.7);
  }
}
