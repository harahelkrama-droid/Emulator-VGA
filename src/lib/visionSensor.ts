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
  /** Posição da Samus projetada no quadro 64×48. */
  playerX: number;
  playerY: number;
  /** 1 = o caminho logo abaixo/à frente está livre. */
  pathClear: number;
  /** Linhas livres acima do personagem (espaço para pulo). */
  headroom: number;
  /** Obstáculo imediato na direção do movimento (parede/rocha). */
  obstacleAhead: boolean;
  /** Altura de saliência à direita/esquerda (steps que dá para subir). */
  ledgeRight: number;
  ledgeLeft: number;
  /** Mapa visual aproximado de pixels sólidos, na mesma resolução da captura. */
  solidPixels: Uint8Array;
  /** A posição foi projetada a partir da memória (não apenas estimada por movimento). */
  playerPositionReliable: boolean;
  /** Origem da estimativa visual; movimento pode incluir câmera ou inimigos. */
  playerPositionSource: 'memory' | 'motion' | 'center';
  previewPixels: Uint8ClampedArray; // RGBA VISION_W*VISION_H*4
  /** Quadro do jogo sem as cores de diagnóstico do preview, para comparação local. */
  framePixels?: Uint8ClampedArray;

  // --- Análise de menus (auto-menu por reconhecimento de tela) ---
  /** Linhas que contêm uma faixa horizontal acesa (item de menu selecionado). */
  menuHighlights: number[];
  /** Topo da única faixa de seleção visível no quadro atual (-1 = ausente ou ambígua). */
  menuCursorTop: number;
  /** Hash binário do texto claro no quadro, para invalidar OCR ao trocar a tela. */
  menuTextSignature: number;
  /** Linhas que parecem uma entrada de lista (texto/ícone). */
  menuRows: number[];
  /** 1 quando a tela parece um menu (faixa de seleção ou várias linhas). */
  menuLikely: number;
  /** Melhor palpite de quantos itens a lista tem (0 = desconhecido). */
  menuItemCount: number;
  /** Índice do item destacado dentro de menuRows (0-based). */
  menuSelectedIndex: number;
  /**
   * Estimativa de quantas linhas de texto a tela tem no miolo. Menus de idioma
   * do X-Fusion têm 10 linhas, o de opções 6, o de slots 3 — é por aqui que o
   * auto-menu distingue "lista longa" de "só confirmar".
   */
  textRowCount: number;
  /**
   * Linha superior da barra de seleção, com memória temporal (-1 = nenhuma).
   * É o cursor "de verdade" para o auto-menu: estável mesmo quando a barra
   * pisca no jogo.
   */
  menuBarTop: number;
  /**
   * Tipo de tela de menu, medido numa amostra em alta resolução (160×120):
   *  - `dark`: tela escura com pouca coisa (menu de slots, letreiro);
   *  - `list-tall`: lista longa indo até o rodapé (idiomas);
   *  - `list-short`: lista curta no meio da tela (opções);
   *  - `none`: sem texto reconhecível.
   */
  menuLayout: 'dark' | 'list-tall' | 'list-short' | 'none';
  /**
   * Variação média de luminância em relação ao quadro anterior (0..1).
   * Menus estáveis ficam em ~0.000 e qualquer tecla que mude o cursor passa de
   * ~0.016, então esse número é o melhor termômetro de "a tecla funcionou?".
   */
  frameDelta: number;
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
    playerX: Math.floor(VISION_W / 2),
    playerY: VISION_H - Math.floor(ROWS / 2),
    pathClear: 0,
    headroom: 0,
    obstacleAhead: false,
    ledgeRight: 0,
    ledgeLeft: 0,
    solidPixels: new Uint8Array(VISION_W * VISION_H),
    playerPositionReliable: false,
    playerPositionSource: 'center',
    previewPixels: new Uint8ClampedArray(VISION_W * VISION_H * 4),
    menuHighlights: [],
    menuCursorTop: -1,
    menuTextSignature: 0,
    menuRows: [],
    menuLikely: 0,
    menuItemCount: 0,
    menuSelectedIndex: -1,
    textRowCount: 0,
    menuBarTop: -1,
    menuLayout: 'none',
    frameDelta: 0,
  };
}

/** Converte linhas em faixas [início, fim] agrupando linhas vizinhas. */
function groupRows(rows: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const r of [...rows].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && r - last[1] <= 2) last[1] = r;
    else out.push([r, r]);
  }
  return out;
}

/**
 * Detecta estruturas de menu/toast no quadro 64×48.
 *
 * Menus do SNES (SAMUS DATA, LANGUAGE SETTING, opções do EmulatorJS) têm duas
 * assinaturas visuais estáveis:
 *  1. uma **faixa horizontal acesa** ocupando boa parte da largura (item
 *     selecionado), que também indica a posição do cursor;
 *  2. várias **linhas de texto** curtas e alinhadas (itens da lista).
 * O fundo do jogo, por outro lado, tem luminância espalhada em toda a área.
 */
function analyzeMenuLayout(
  data: Uint8ClampedArray,
  luma: Float32Array,
): Pick<
  VisionData,
  'menuHighlights' | 'menuRows' | 'menuLikely' | 'menuItemCount' | 'menuSelectedIndex' | 'textRowCount' | 'menuBarTop'
> {
  const highlights: number[] = [];
  const rows: number[] = [];
  const rowWidth = 40; // largura do miolo da tela (descarta molduras)
  const x0 = Math.floor((VISION_W - rowWidth) / 2);
  const x1 = x0 + rowWidth;

  for (let y = HUD_BAND; y < VISION_H; y++) {
    let lit = 0;
    let litAvg = 0;
    let dark = 0;
    let brightRun = 0;
    let bestRun = 0;
    for (let x = x0; x < x1; x++) {
      const i = y * VISION_W + x;
      const l = luma[i];
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      // Faixa de seleção: cor de destaque (azul/roxa). O menu do X-Fusion usa
      // um azul bem escuro (RGB ≈ 40,0,110), então a régua é cor, não brilho.
      const highlighted = b > 55 && b > r + 20 && b > g + 15;
      if (highlighted) {
        lit++;
        litAvg += l;
      }
      if (l < 0.12) dark++;
      if (l > 0.55) {
        brightRun++;
        if (brightRun > bestRun) bestRun = brightRun;
      } else {
        brightRun = 0;
      }
    }
    const litRatio = lit / rowWidth;
    // Faixa de seleção cobre grande parte da linha com cor de destaque.
    if (litRatio >= 0.55) {
      highlights.push(y - HUD_BAND);
    }
    // Linha de lista: fundo escuro dominante + um trecho claro (texto/ícone).
    if (dark / rowWidth > 0.55 && bestRun >= 6) {
      rows.push(y - HUD_BAND);
    }
  }

  // Perfil vertical de texto: linhas com pelo menos 2 pixels claros no miolo.
  const textRows: number[] = [];
  for (let y = 0; y < VISION_H; y++) {
    let bright = 0;
    for (let x = x0; x < x1; x++) {
      if (luma[y * VISION_W + x] > 0.5) bright++;
    }
    if (bright >= 2) textRows.push(y);
  }
  const textBands = groupRows(textRows).filter((b) => b[1] - b[0] <= 6);

  const rowBands = groupRows(rows);
  const highlightBands = groupRows(highlights);
  const itemCount = rowBands.length >= 3 ? rowBands.length : 0;
  const menuLikely = highlightBands.length > 0 || itemCount >= 4 ? 1 : 0;

  // Índice do item selecionado: qual faixa contém a faixa de destaque.
  let selectedIndex = -1;
  if (highlightBands.length > 0 && rowBands.length > 0) {
    const h = highlightBands[0][0];
    let best = 0;
    let bestDist = Infinity;
    rowBands.forEach((band, idx) => {
      const center = (band[0] + band[1]) / 2;
      const d = Math.abs(center - h);
      if (d < bestDist) {
        bestDist = d;
        best = idx;
      }
    });
    selectedIndex = best;
  } else if (highlightBands.length > 0) {
    // Sem linhas detectadas: estima pela posição vertical da faixa.
    selectedIndex = -1;
  }

  return {
    menuHighlights: highlightBands.map((b) => b[0]),
    menuRows: rowBands.map((b) => b[0]),
    menuLikely,
    menuItemCount: itemCount,
    menuSelectedIndex: selectedIndex,
    textRowCount: textBands.length,
    menuBarTop: highlightBands.length > 0 ? highlightBands[0][0] : -1,
  };
}

const MENU_W = 128;
const MENU_H = 96;

/**
 * Analisa o layout do menu numa amostra 160×120.
 *
 * Medido nas telas reais do X-Fusion:
 *  - SAMUS DATA (slots): quase toda escura, sem faixa de texto contínua;
 *  - LANGUAGE SETTING: texto do topo até o rodapé (lista de 10 itens);
 *  - OPTION MODE: texto só na metade superior (lista de 6 itens);
 * O rodapé preenchido é o que separa "lista longa" de "lista curta".
 */
function analyzeMenuLayoutHiRes(ctx: CanvasRenderingContext2D): Pick<VisionData, 'menuLayout' | 'textRowCount'> {
  let img: ImageData;
  try {
    img = ctx.getImageData(0, 0, MENU_W, MENU_H);
  } catch {
    return { menuLayout: 'none', textRowCount: 0 };
  }
  const data = img.data;
  const brightRows: boolean[] = [];
  for (let y = 0; y < MENU_H; y++) {
    let bright = 0;
    for (let x = 18; x < MENU_W - 18; x++) {
      const p = (y * MENU_W + x) * 4;
      const l = (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114) / 255;
      if (l > 0.3) {
        bright++;
        if (bright >= 2) break;
      }
    }
    brightRows.push(bright >= 2);
  }
  // Conta faixas de texto (linhas claras agrupadas).
  let bands = 0;
  for (let y = 0; y < MENU_H; y++) {
    if (brightRows[y] && !brightRows[y - 1]) bands++;
  }
  const footerFrom = Math.floor(MENU_H * 0.78);
  const footerText = brightRows.slice(footerFrom).some(Boolean);

  if (bands === 0) return { menuLayout: 'dark', textRowCount: 0 };
  return { menuLayout: footerText ? 'list-tall' : 'list-short', textRowCount: bands };
}

export class VisionSensor {
  private off: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevLuma: Float32Array | null = null;
  private prevPreview: Uint8ClampedArray | null = null;
  /** Última amostragem de luminância crua (para depuração/painel). */
  readonly solidMap = new Uint8Array(VISION_W * VISION_H);
  /**
   * Evidência temporal de "sólido" por pixel. Um pixel só vira parede/piso se
   * permanecer estático e estrutural por alguns frames — assim inimigos parados,
   * água animada e o HUD não contaminam o mapa de colisão.
   */
  private solidMemory = new Float32Array(VISION_W * VISION_H);
  /**
   * Memória temporal da barra de seleção.
   *
   * O destaque do menu pisca/alterna (o X-Fusion apaga a barra em alguns
   * quadros), então ler um único frame fazia a posição do cursor sumir. Cada
   * linha acumula evidência e decai devagar: o resultado é uma posição estável.
   */
  private barMemory = new Float32Array(VISION_H);
  /** Amostra em alta resolução só para analisar menus (o 64×48 apaga o texto). */
  private menuCanvas: HTMLCanvasElement;
  private menuCtx: CanvasRenderingContext2D | null;
  private menuTick = 0;
  private lastHiRes: Pick<VisionData, 'menuLayout' | 'textRowCount'> | null = null;

  constructor() {
    this.off = document.createElement('canvas');
    this.off.width = VISION_W;
    this.off.height = VISION_H;
    this.ctx = this.off.getContext('2d', { willReadFrequently: true });
    this.menuCanvas = document.createElement('canvas');
    this.menuCanvas.width = MENU_W;
    this.menuCanvas.height = MENU_H;
    this.menuCtx = this.menuCanvas.getContext('2d', { willReadFrequently: true });
  }

  /**
   * Captura e analisa o canvas do emulador.
   * `coreSize` é a resolução real do jogo (getVideoDimensions); quando ausente
   * usamos a proporção do próprio canvas.
   */
  capture(
    emulatorCanvas: HTMLCanvasElement | null,
    coreSize?: { width: number; height: number } | null,
    /** Posição da Samus em pixels de TELA (mundo − câmera). */
    playerScreen?: { x: number; y: number } | null,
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
      let frameDelta = 0;
      if (this.prevLuma) {
        let absSum = 0;
        for (let i = 0; i < luma.length; i++) absSum += Math.abs(luma[i] - this.prevLuma[i]);
        frameDelta = absSum / luma.length;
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
      const solidMemory = this.solidMemory;
      for (let y = 0; y < VISION_H; y++) {
        for (let x = 0; x < VISION_W; x++) {
          const i = y * VISION_W + x;
          const moving = this.prevLuma ? Math.abs(luma[i] - this.prevLuma[i]) > 0.06 : false;
          const structural = luma[i] > 0.1 || sat[i] > 0.25;
          const candidate = structural && !moving;
          // Acumula evidência de sólido; decai rápido quando o pixel se mexe.
          if (candidate) solidMemory[i] = Math.min(4, solidMemory[i] + 1);
          else solidMemory[i] = Math.max(0, solidMemory[i] - 0.7);
          const solid = y >= HUD_BAND && candidate && solidMemory[i] >= 1;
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

      // --- Personagem: projeta a Samus da WRAM (mundo − câmera) na visão ---
      // Sem WRAM/posição válida, cai no centro de movimento (como antes).
      let playerPositionReliable = false;
      let playerPositionSource: VisionData['playerPositionSource'] = mCount > 40 ? 'motion' : 'center';
      let px = mCount > 40 ? Math.round(motionCenterX) : Math.floor(VISION_W / 2);
      let pyApprox = mCount > 40 ? Math.round(motionCenterY) : VISION_H - ROWS / 2;
      if (playerScreen) {
        const vw = coreSize && coreSize.width > 0 ? coreSize.width : srcW;
        const vh = coreSize && coreSize.height > 0 ? coreSize.height : srcH;
        const gx = playerScreen.x / vw;
        const gy = playerScreen.y / vh;
        // Aceita só se estiver dentro da tela (câmera plausível) e, com a Samus
        // em movimento, se concordar com o centro de movimento detectado.
        if (gx >= -0.04 && gx <= 1.04 && gy >= -0.04 && gy <= 1.04) {
          const vx = Math.max(0, Math.min(VISION_W - 1, Math.round(gx * VISION_W)));
          const vy = Math.max(HUD_BAND, Math.min(VISION_H - 1, Math.round(gy * VISION_H)));
          const agrees = mCount <= 40 || Math.hypot(vx - motionCenterX, vy - motionCenterY) < 16;
          if (agrees) {
            px = vx;
            pyApprox = vy;
            playerPositionReliable = true;
            playerPositionSource = 'memory';
          }
        }
      }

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

      const markPreview = (x: number, y: number, r: number, g: number, b: number): void => {
        if (x < 0 || x >= VISION_W || y < 0 || y >= VISION_H) return;
        const p = (y * VISION_W + x) * 4;
        preview[p] = r;
        preview[p + 1] = g;
        preview[p + 2] = b;
        preview[p + 3] = 255;
      };
      for (let d = -1; d <= 1; d++) {
        markPreview(px + d, pyApprox, 0xff, 0xff, 0xff);
        markPreview(px, pyApprox + d, 0xff, 0xff, 0xff);
      }
      if (obstacleAhead) markPreview(aheadX, pyApprox, 0xff, 0x4d, 0x4d);

      // --- Menu em alta resolução (o 64×48 não enxerga o texto) ---
      let menuLayout: VisionData['menuLayout'] = 'none';
      let hiTextRows = 0;
      const mctx = this.menuCtx;
      // Análise em alta resolução é cara (getImageData); roda a cada 3 ticks.
      this.menuTick++;
      const runHiRes = mctx && this.menuTick % 3 === 0;
      if (mctx && runHiRes) {
        try {
          mctx.clearRect(0, 0, MENU_W, MENU_H);
          mctx.drawImage(emulatorCanvas, sx, sy, sw, sh, 0, 0, MENU_W, MENU_H);
          const hi = analyzeMenuLayoutHiRes(mctx);
          menuLayout = hi.menuLayout;
          hiTextRows = hi.textRowCount;
          this.lastHiRes = hi;
        } catch {
          menuLayout = 'none';
        }
      } else if (this.lastHiRes) {
        menuLayout = this.lastHiRes.menuLayout;
        hiTextRows = this.lastHiRes.textRowCount;
      }

      // Mesmo limiar da captura OCR; não depende da memória do cursor.
      let menuTextSignature = 2166136261;
      for (let i = 0; i < luma.length; i++) {
        menuTextSignature = Math.imul(menuTextSignature ^ (luma[i] >= 155 / 255 ? 1 : 0), 16777619);
      }
      const menu = analyzeMenuLayout(data, luma);
      const menuCursorTop = menu.menuHighlights.length === 1 ? menu.menuHighlights[0] : -1;
      // Soma a evidência do frame atual à memória e decai o resto.
      for (let y = 0; y < VISION_H; y++) this.barMemory[y] *= 0.93;
      for (const band of menu.menuHighlights) {
        // menuHighlights vem como início de faixa; recupera a faixa inteira.
        for (let y = band; y < Math.min(VISION_H, band + 6); y++) {
          this.barMemory[y] = Math.min(6, this.barMemory[y] + 1);
        }
      }
      let bestY = -1;
      let bestScore = 0;
      for (let y = 0; y < VISION_H; y++) {
        if (this.barMemory[y] > bestScore) {
          bestScore = this.barMemory[y];
          bestY = y;
        }
      }
      if (bestScore >= 1.2 && bestY >= 0) {
        // Centro da faixa: sobe/desce enquanto ainda houver memória alta.
        let lo = bestY;
        let hi = bestY;
        while (lo > 0 && this.barMemory[lo - 1] > bestScore * 0.5) lo--;
        while (hi < VISION_H - 1 && this.barMemory[hi + 1] > bestScore * 0.5) hi++;
        menu.menuHighlights = [lo, hi];
        menu.menuBarTop = lo;
        menu.menuLikely = 1;
      } else if (menu.menuHighlights.length === 0) {
        menu.menuSelectedIndex = -1;
      }
      if (hiTextRows > 0) menu.textRowCount = hiTextRows;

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
        playerX: px,
        playerY: pyApprox,
        pathClear,
        headroom,
        obstacleAhead,
        ledgeRight,
        ledgeLeft,
        solidPixels: this.solidMap.slice(),
        playerPositionReliable,
        playerPositionSource,
        previewPixels: preview,
        framePixels: new Uint8ClampedArray(data),
        frameDelta,
        menuLayout,
        menuCursorTop,
        menuTextSignature,
        ...menu,
      };
    } catch {
      return emptyVision();
    }
  }

  /** Limpa o frame anterior (usar ao reiniciar o jogo). */
  reset(): void {
    this.prevLuma = null;
    this.prevPreview = null;
    this.solidMemory.fill(0);
    this.barMemory.fill(0);
  }
}
