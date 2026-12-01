// Visão computacional 64×48.
//
// Captura o canvas do emulador em um canvas offscreen 64×48 (a área do jogo é
// centralizada e recortada na proporção real do núcleo — 4:3 no SNES, 3:2 no
// GBA —, então a visão não fica esticada nem com faixas pretas), ignora a faixa
// superior do HUD (y < 8) e calcula:
//
// - luminância, tela preta e movimento (energia + centro);
// - mapa de sólidos (ocupação) para achar o piso e os obstáculos do caminho;
// - espaços livres e saliências por lado;
// - ameaças por zona (pixels quentes/brilhantes em movimento);
// - hash visual 4×4 e pixels de preview para o painel da IA.

export const VISION_W = 64;
export const VISION_H = 48;
const HUD_BAND = 8; // linhas superiores do HUD ignoradas na navegação
const ROWS = VISION_H - HUD_BAND;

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
  /** 1 = a área do jogo ocupa a visão; 0 = sobrou faixa preta na captura. */
  captureFidelity: number;
  /** Fração do quadro ocupada por pixels estáticos e claros. */
  clutter: number;
  /** Altura (em linhas da visão) do piso sob os pés do personagem. */
  groundRow: number;
  /** Índice da linha do chão mais próxima do personagem (0..ROWS-1). */
  playerRow: number;
  /** 1 = o caminho logo abaixo/à frente está livre. */
  pathClear: number;
  /** Linhas livres acima do personagem (espaço para pulo). */
  headroom: number;
  /** Obstáculo imediato na direção do movimento (parede/rocha). */
  obstacleAhead: boolean;
  /** Altura de saliência à direita/esquerda (steps que dá para subir). */
  ledgeRight: number;
  ledgeLeft: number;
  previewPixels: Uint8ClampedArray; // RGBA VISION_W*VISION_H*4
}

function emptyVision(): VisionData {
  return {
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
    captureFidelity: 0,
    clutter: 0,
    groundRow: ROWS - 1,
    playerRow: Math.floor(ROWS / 2),
    pathClear: 0,
    headroom: 0,
    obstacleAhead: false,
    ledgeRight: 0,
    ledgeLeft: 0,
    previewPixels: new Uint8ClampedArray(VISION_W * VISION_H * 4),
  };
}

export class VisionSensor {
  private off: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevLuma: Float32Array | null = null;
  private prevPreview: Uint8ClampedArray | null = null;
  /** Última amostragem de luminância crua (para depuração/painel). */
  readonly solidMap = new Uint8Array(VISION_W * VISION_H);

  constructor() {
    this.off = document.createElement('canvas');
    this.off.width = VISION_W;
    this.off.height = VISION_H;
    this.ctx = this.off.getContext('2d', { willReadFrequently: true });
  }

  /**
   * Captura e analisa o canvas do emulador.
   * `coreSize` é a resolução real do jogo (getVideoDimensions); quando ausente
   * usamos a proporção do próprio canvas.
   */
  capture(
    emulatorCanvas: HTMLCanvasElement | null,
    coreSize?: { width: number; height: number } | null,
  ): VisionData {
    const ctx = this.ctx;
    if (!ctx || !emulatorCanvas) return emptyVision();

    try {
      const srcW = emulatorCanvas.width || 0;
      const srcH = emulatorCanvas.height || 0;
      if (srcW < 2 || srcH < 2) return emptyVision();

      // Recorta a região que contém o jogo: o canvas normalmente já tem só o
      // jogo, mas alguns núcleos/hosts adicionam bordas. Mantemos a proporção
      // do núcleo e centralizamos.
      const targetAspect = coreSize && coreSize.width > 0 && coreSize.height > 0
        ? coreSize.width / coreSize.height
        : srcW / srcH;
      const srcAspect = srcW / srcH;
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcAspect > targetAspect + 0.02) {
        sw = Math.max(2, Math.round(srcH * targetAspect));
        sx = Math.floor((srcW - sw) / 2);
      } else if (srcAspect < targetAspect - 0.02) {
        sh = Math.max(2, Math.round(srcW / targetAspect));
        sy = Math.floor((srcH - sh) / 2);
      }
      const captureFidelity = Math.min(1, (sw * sh) / (srcW * srcH) + 0.35);

      ctx.clearRect(0, 0, VISION_W, VISION_H);
      ctx.drawImage(emulatorCanvas, sx, sy, sw, sh, 0, 0, VISION_W, VISION_H);
      const img = ctx.getImageData(0, 0, VISION_W, VISION_H);
      const data = img.data;

      const luma = new Float32Array(VISION_W * VISION_H);
      const sat = new Float32Array(VISION_W * VISION_H);
      let sum = 0;
      for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const l = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        luma[i] = l;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        sat[i] = max === 0 ? 0 : (max - min) / max;
        sum += l;
      }
      const luminance = sum / luma.length;
      const isBlackScreen = luminance < 0.02;

      // --- Movimento temporal (ignora HUD) ---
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

      // --- Bordas/gradientes (aberturas, portas) ---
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
          // "À frente" = parte inferior da área de jogo.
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

      // --- Mapa de sólidos: pixel estático e claro/estrutural = parede/piso ---
      // Usamos o movimento para distinguir cenário de sprites e o gradiente
      // local para não marcar áreas com textura fina como parede.
      let solidCount = 0;
      for (let y = 0; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const i = y * VISION_W + x;
          const moving = this.prevLuma ? Math.abs(luma[i] - this.prevLuma[i]) > 0.06 : false;
          const structural = luma[i] > 0.1 || sat[i] > 0.25;
          const solid = !moving && structural && y >= HUD_BAND;
          this.solidMap[i] = solid ? 1 : 0;
          if (solid) solidCount++;
        }
      }
      // Compartilhado para o agente (viés tático de salto/parede).
      const solidAt = (x: number, y: number): boolean => {
        if (x < 0 || x >= VISION_W || y < HUD_BAND || y >= VISION_H) return true;
        return this.solidMap[y * VISION_W + x] === 1;
      };
      const clutter = ROWS > 0 ? solidCount / (VISION_W * ROWS) : 0;

      // --- Personagem: usa o centro de movimento quando há, senão a base central ---
      const px = mCount > 40 ? Math.round(motionCenterX) : Math.floor(VISION_W / 2);
      const pyApprox = mCount > 40 ? Math.round(motionCenterY) : VISION_H - ROWS / 2;

      // Piso: primeira linha sólida abaixo do personagem (na mesma coluna).
      let groundRow = ROWS - 1;
      let foundGround = false;
      for (let y = Math.max(HUD_BAND, pyApprox); y < VISION_H; y++) {
        if (solidAt(px, y)) {
          groundRow = y - HUD_BAND;
          foundGround = true;
          break;
        }
      }
      if (!foundGround) groundRow = ROWS - 1;
      const playerRow = Math.max(0, Math.min(ROWS - 2, pyApprox - HUD_BAND));

      // Caminho livre: a coluna logo à frente do personagem até o chão?
      const aheadX = px + (openRight >= openLeft ? 3 : -3);
      let blockedAhead = 0;
      for (let y = Math.max(HUD_BAND, pyApprox - 3); y < VISION_H; y++) {
        if (solidAt(aheadX, y)) blockedAhead++;
      }
      const pathClear = blockedAhead <= 1 ? 1 : 0;
      const obstacleAhead = blockedAhead >= 3;

      // Espaço para pular: linhas livres acima do personagem.
      let headroom = 0;
      for (let y = Math.max(HUD_BAND, pyApprox - 1); y >= HUD_BAND; y--) {
        if (solidAt(px, y)) break;
        headroom++;
      }

      // Saliências laterais (escadinha para subir/descer).
      const ledgeOf = (dir: 1 | -1): number => {
        const x0 = px + dir * 4;
        if (x0 < 0 || x0 >= VISION_W) return 8;
        let firstSolid = -1;
        for (let y = Math.max(HUD_BAND, pyApprox - 6); y < VISION_H; y++) {
          if (solidAt(x0, y)) {
            firstSolid = y;
            break;
          }
        }
        if (firstSolid < 0) return 0; // sem apoio: vão/queda
        return Math.max(0, Math.min(8, firstSolid - (pyApprox + 1)));
      };
      const ledgeRight = ledgeOf(1);
      const ledgeLeft = ledgeOf(-1);

      // --- Ameaças por zona (pixels quentes/brilhantes + movimento) ---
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
          const i = y * VISION_W + x;
          const motion = this.prevLuma ? Math.abs(luma[i] - this.prevLuma[i]) > 0.15 : false;
          if (warm || (bright && motion)) {
            if (x < VISION_W / 3) leftThreat++;
            else if (x > (VISION_W * 2) / 3) rightThreat++;
            else centerThreat++;
          }
        }
      }

      // --- Hash visual 4×4 (fallback quando não há WRAM) ---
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

      // --- Preview: movimento (menta), ameaças (âmbar), sólidos (ciano) ---
      const preview = new Uint8ClampedArray(VISION_W * VISION_H * 4);
      for (let y = 0; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const i = y * VISION_W + x;
          const p = i * 4;
          const l = luma[i];
          const dx = x > 0 ? Math.abs(luma[i] - luma[i - 1]) : 0;
          const dy = y > 0 ? Math.abs(luma[i] - luma[i - VISION_W]) : 0;
          const edge = dx + dy;
          const r = data[p];
          const g = data[p + 1];
          const b = data[p + 2];
          const warm = r > 140 && r > g + 30 && r > b + 20;

          let pr = r;
          let pg = g;
          let pb = b;
          const motion = this.prevLuma ? Math.abs(l - this.prevLuma[i]) > 0.1 : false;
          if (this.solidMap[i] === 1) {
            pr = 0x3a;
            pg = 0xc8;
            pb = 0xe7; // ciano: cenário
          }
          if (motion) {
            pr = 0x6e;
            pg = 0xe7;
            pb = 0xb7; // menta: movimento
          }
          if (warm) {
            pr = 0xf5;
            pg = 0x9a;
            pb = 0x3a; // âmbar: ameaça
          }
          void edge;
          preview[p] = pr;
          preview[p + 1] = pg;
          preview[p + 2] = pb;
          preview[p + 3] = 255;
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
        captureFidelity,
        clutter,
        groundRow,
        playerRow,
        pathClear,
        headroom,
        obstacleAhead,
        ledgeRight,
        ledgeLeft,
        previewPixels: preview,
      };
    } catch {
      return emptyVision();
    }
  }

  /** Limpa o frame anterior (usar ao reiniciar o jogo). */
  reset(): void {
    this.prevLuma = null;
    this.prevPreview = null;
  }
}
