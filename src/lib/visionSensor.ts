// Visão computacional 64×48 aprimorada.
//
// Captura o canvas do emulador em um canvas offscreen 64×48, ignora a faixa
// superior do HUD (y < 8) e calcula luminância, tela preta, energia/centro de
// movimento, bordas/gradientes para abertura de corredores, ameaças por zona,
// hash visual 4×4 e pixels de preview para o painel da IA.

export const VISION_W = 64;
export const VISION_H = 48;
const HUD_BAND = 8; // linhas superiores do HUD ignoradas na navegação

export interface VisionData {
  width: number;
  height: number;
  isBlackScreen: boolean;
  luminance: number;
  motionEnergy: number;
  motionCenterX: number;
  motionCenterY: number;
  openLeft: number;
  openRight: number;
  openUp: number;
  wallAheadScore: number;
  leftThreat: number;
  centerThreat: number;
  rightThreat: number;
  visualHash: number;
  previewPixels: Uint8ClampedArray; // RGBA VISION_W*VISION_H*4
}

export class VisionSensor {
  private off: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevLuma: Float32Array | null = null;
  private prevPreview: Uint8ClampedArray | null = null;

  constructor() {
    this.off = document.createElement('canvas');
    this.off.width = VISION_W;
    this.off.height = VISION_H;
    this.ctx = this.off.getContext('2d', { willReadFrequently: true });
  }

  /** Captura e analisa o canvas do emulador. */
  capture(emulatorCanvas: HTMLCanvasElement | null): VisionData {
    const ctx = this.ctx;
    const empty: VisionData = {
      width: VISION_W,
      height: VISION_H,
      isBlackScreen: true,
      luminance: 0,
      motionEnergy: 0,
      motionCenterX: VISION_W / 2,
      motionCenterY: VISION_H / 2,
      openLeft: 0,
      openRight: 0,
      openUp: 0,
      wallAheadScore: 0,
      leftThreat: 0,
      centerThreat: 0,
      rightThreat: 0,
      visualHash: 0,
      previewPixels: new Uint8ClampedArray(VISION_W * VISION_H * 4),
    };
    if (!ctx || !emulatorCanvas) return empty;

    try {
      ctx.clearRect(0, 0, VISION_W, VISION_H);
      ctx.drawImage(emulatorCanvas, 0, 0, VISION_W, VISION_H);
      const img = ctx.getImageData(0, 0, VISION_W, VISION_H);
      const data = img.data;
      const luma = new Float32Array(VISION_W * VISION_H);
      let sum = 0;
      for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
        const l = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) / 255;
        luma[i] = l;
        sum += l;
      }
      const luminance = sum / luma.length;
      const isBlackScreen = luminance < 0.02;

      // Movimento temporal (ignora HUD).
      let motionEnergy = 0;
      let mx = 0;
      let my = 0;
      let mCount = 0;
      if (this.prevLuma) {
        for (let y = HUD_BAND; y < VISION_H; y++) {
          for (let x = 0; x < VISION_W; x++) {
            const i = y * VISION_W + x;
            const d = Math.abs(luma[i] - this.prevLuma[i]);
            if (d > 0.08) {
              motionEnergy += d;
              mx += x * d;
              my += y * d;
              mCount += d;
            }
          }
        }
      }
      const motionCenterX = mCount > 0 ? mx / mCount : VISION_W / 2;
      const motionCenterY = mCount > 0 ? my / mCount : VISION_H / 2;

      // Bordas/gradientes: |Δx| + |Δy|. Ignora HUD.
      let openLeft = 0;
      let openRight = 0;
      let openUp = 0;
      let wallAheadScore = 0;
      let leftCnt = 0;
      let rightCnt = 0;
      let upCnt = 0;
      let aheadCnt = 0;
      for (let y = HUD_BAND; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const i = y * VISION_W + x;
          const dx = x > 0 ? Math.abs(luma[i] - luma[i - 1]) : 0;
          const dy = y > HUD_BAND ? Math.abs(luma[i] - luma[i - VISION_W]) : 0;
          const edge = dx + dy;
          if (x < VISION_W / 3) {
            openLeft += edge;
            leftCnt++;
          } else if (x > (VISION_W * 2) / 3) {
            openRight += edge;
            rightCnt++;
          }
          if (y === HUD_BAND) {
            openUp += edge;
            upCnt++;
          }
          // "A frente" = parte inferior da área de jogo (Samus avança para baixo).
          if (y >= VISION_H - 6) {
            wallAheadScore += edge;
            aheadCnt++;
          }
        }
      }
      openLeft = leftCnt ? openLeft / leftCnt : 0;
      openRight = rightCnt ? openRight / rightCnt : 0;
      openUp = upCnt ? openUp / upCnt : 0;
      wallAheadScore = aheadCnt ? wallAheadScore / aheadCnt : 0;

      // Ameaças por zona (pixels quentes vermelho/laranja + brilho + movimento).
      let leftThreat = 0;
      let centerThreat = 0;
      let rightThreat = 0;
      for (let y = HUD_BAND; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const p = (y * VISION_W + x) * 4;
          const r = data[p];
          const g = data[p + 1];
          const b = data[p + 2];
          const warm = r > 140 && r > g + 30 && r > b + 20;
          const bright = (r + g + b) / 3 > 180;
          const motion = this.prevLuma ? Math.abs(luma[y * VISION_W + x] - this.prevLuma[y * VISION_W + x]) > 0.15 : false;
          if ((warm || (bright && motion)) && y > HUD_BAND) {
            if (x < VISION_W / 3) leftThreat++;
            else if (x > (VISION_W * 2) / 3) rightThreat++;
            else centerThreat++;
          }
        }
      }

      // Hash visual 4×4 (média de luminância por célula) para fallback sem WRAM.
      let visualHash = 0;
      const cell = 4;
      for (let cy = 0; cy < 4; cy++) {
        for (let cx = 0; cx < 4; cx++) {
          let s = 0;
          let n = 0;
          for (let y = cy * cell; y < (cy + 1) * cell; y++) {
            for (let x = cx * cell; x < (cx + 1) * cell; x++) {
              s += luma[y * VISION_W + x];
              n++;
            }
          }
          visualHash = (visualHash * 31 + Math.round((s / Math.max(1, n)) * 16)) | 0;
        }
      }

      // Pixels de preview: realce movimento (verde-menta), ameaças (âmbar),
      // bordas/portas (ciano).
      const preview = new Uint8ClampedArray(VISION_W * VISION_H * 4);
      for (let y = 0; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const i = y * VISION_W + x;
          const p = i * 4;
          const l = luma[i];
          const dx = x > 0 ? Math.abs(luma[i] - luma[i - 1]) : 0;
          const dy = y > 0 ? Math.abs(luma[i] - luma[i - VISION_W]) : 0;
          const edge = dx + dy;
          const p2 = (y * VISION_W + x) * 4;
          const r = data[p2];
          const g = data[p2 + 1];
          const b = data[p2 + 2];
          const warm = r > 140 && r > g + 30 && r > b + 20;

          let pr = r;
          let pg = g;
          let pb = b;
          const motion = this.prevLuma ? Math.abs(luma[i] - this.prevLuma[i]) > 0.1 : false;
          if (motion) {
            pr = 0x6e;
            pg = 0xe7;
            pb = 0xb7; // mint
          }
          if (warm) {
            pr = 0xf5;
            pg = 0x9a;
            pb = 0x3a; // âmbar
          }
          if (edge > 0.25 && !warm && !motion) {
            pr = 0x3a;
            pg = 0xc8;
            pb = 0xe7; // ciano (bordas/portas)
          }
          preview[p] = pr;
          preview[p + 1] = pg;
          preview[p + 2] = pb;
          preview[p + 3] = 255;
          void l;
        }
      }

      this.prevLuma = luma;
      this.prevPreview = preview;

      return {
        width: VISION_W,
        height: VISION_H,
        isBlackScreen,
        luminance,
        motionEnergy,
        motionCenterX,
        motionCenterY,
        openLeft,
        openRight,
        openUp,
        wallAheadScore,
        leftThreat,
        centerThreat,
        rightThreat,
        visualHash,
        previewPixels: preview,
      };
    } catch {
      return empty;
    }
  }

  /** Limpa o frame anterior (usar ao reiniciar o jogo). */
  reset(): void {
    this.prevLuma = null;
    this.prevPreview = null;
  }
}
