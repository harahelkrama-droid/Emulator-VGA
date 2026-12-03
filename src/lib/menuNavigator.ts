// Reconhecimento de telas + navegação de menus.
//
// A orientação de menu busca PORTUGUÊS e FÁCIL por OCR local.
// Sem palavra ou cursor reconhecido, aguarda o usuário.

import type { VisionData } from './visionSensor';
import { directionToWord, type WordMatch } from './menuOcr';

export type ScreenKind = 'boot' | 'title' | 'menu-list' | 'cutscene' | 'game';

export type MenuPhase = 'slot' | 'language' | 'option' | 'start' | 'sweep';

export type MenuKey = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'A' | 'START';

export interface ScreenObservation {
  kind: ScreenKind;
  gameState: number;
  /** Índice estimado do item destacado (-1 = desconhecido). */
  selected: number;
  /** Quantidade de itens detectados na lista (0 = desconhecido). */
  itemCount: number;
  /** Linhas de texto no miolo da tela (distingue lista longa de menu curto). */
  textRows: number;
  /** Topo da barra de seleção (-1 = sem barra). */
  barTop: number;
  /** Layout medido em alta resolução (menus). */
  layout: 'dark' | 'list-tall' | 'list-short' | 'none';
  /** Assinatura grosseira da tela. */
  signature: number;
  /** Resultado OCR para a imagem atual. */
  words: readonly WordMatch[];
  /** Centro estimado do cursor, normalizado na tela (0..1). */
  cursorY: number | null;
}

export type MenuIntent = 'pick-language' | 'start-game' | 'advance' | 'auto';

/** Progresso dentro do plano de boot. */
export interface MenuProgress {
  phase: MenuPhase;
  /** Posição da agenda dentro da fase. */
  step: number;
  /** Teclas dadas na fase atual (orçamento/diagnóstico). */
  presses: number;
  /** O item alvo já foi confirmado com A nesta tela? */
  confirmed: boolean;
}

export interface MenuDecision {
  /** Tecla a pressionar (null = só esperar). */
  key: MenuKey | null;
  intent: MenuIntent;
  reason: string;
  /** Deve encerrar a fase atual depois desta tecla? */
  advance: boolean;
  /** A tecla confirmou o item alvo; a próxima decisão deve avançar. */
  confirmed?: boolean;
}

/** Orçamento de teclas por fase; evita loop infinito em menus desconhecidos. */
export const PHASE_BUDGET: Record<MenuPhase, number> = {
  slot: 4,
  language: 24,
  option: 6,
  start: 10,
  sweep: 40,
};

const PHASE_ORDER: MenuPhase[] = ['slot', 'language', 'option', 'start'];

/**
 * Primeira fase do plano para um estado da WRAM.
 *
 * gs 3 é onde ficam os menus de verdade do X-Fusion (SAMUS DATA → LANGUAGE
 * SETTING → OPTION MODE) e eles sempre começam pelo slot. Em qualquer outro
 * estado a tela é título/intro, então a agenda começa em "iniciar".
 */
export function firstPhaseFor(gameState: number): MenuPhase {
  return gameState === 0x03 ? 'slot' : 'start';
}

export function emptyProgress(gameState = 0x03): MenuProgress {
  return { phase: firstPhaseFor(gameState), step: 0, presses: 0, confirmed: false };
}

/** Próxima fase do boot. */
export function nextPhase(cur: MenuPhase): MenuPhase {
  const i = PHASE_ORDER.indexOf(cur);
  return PHASE_ORDER[Math.min(PHASE_ORDER.length - 1, i + 1)];
}

/** Assinatura grosseira (diagnóstico/painel). */
export function screenSignature(vision: VisionData | null, gameState: number): number {
  if (!vision) return gameState;
  let sig = gameState * 31 + (vision.menuBarTop < 0 ? -1 : vision.menuBarTop >> 2);
  sig = (sig * 13 + vision.textRowCount) | 0;
  sig = (sig * 11 + (vision.menuLikely ? 1 : 0)) | 0;
  if (!vision.menuLikely) sig = (sig * 3 + (vision.visualHash >> 6)) | 0;
  return sig | 0;
}

/**
 * Classifica a tela combinando o estado da WRAM (quando existe) com o layout
 * visual. Sem WRAM (GBA, núcleos sem save-state legível) decide só pela visão.
 */
export function classifyScreen(vision: VisionData | null, gameState: number): ScreenKind {
  const hasWram = gameState > 0 && gameState !== 0x5555;
  const menuish = Boolean(vision && vision.menuLikely);

  if (hasWram) {
    // 0x00-0x02: boot/título. Aqui a tecla certa é START/A (avançar), mesmo que
    // o letreiro "PRESS START" ou o logo sejam lidos como destaque de menu —
    // só uma lista de verdade (muitas linhas de texto) conta como menu.
    if (gameState <= 0x02) return 'title';
    // 0x03: telas de menu de verdade (save slot, idioma, opções).
    if (gameState === 0x03) return 'menu-list';
    // 0x05-0x19 são estados de jogo (incluindo jogo normal 0x08).
    if (gameState >= 0x05 && gameState <= 0x19) return 'game';
    if (gameState === 0x04 || (gameState >= 0x1a && gameState <= 0x27)) return 'cutscene';
    return 'game';
  }

  // Sem WRAM: visão manda.
  if (!vision || vision.isBlackScreen) return 'boot';
  if (menuish) return 'menu-list';
  if (vision.motionEnergy < 0.05 && vision.clutter < 0.04) return 'title';
  return 'game';
}

export function observe(vision: VisionData | null, gameState: number, words: readonly WordMatch[] = []): ScreenObservation {
  return {
    kind: classifyScreen(vision, gameState),
    gameState,
    selected: vision?.menuSelectedIndex ?? -1,
    itemCount: vision?.menuItemCount ?? 0,
    textRows: vision?.textRowCount ?? 0,
    barTop: vision?.menuCursorTop ?? -1,
    layout: vision?.menuLayout ?? 'none',
    signature: screenSignature(vision, gameState),
    words,
    cursorY: vision && vision.menuCursorTop >= 0 ? (vision.menuCursorTop + 8 + 2) / 48 : null,
  };
}

/**
 * Descobre em qual submenu o jogo está usando o layout visual, em vez de supor
 * pela ordem da agenda. Isso evita pular etapas ou descer itens na tela errada.
 */
export function inferMenuPhase(obs: ScreenObservation, current: MenuPhase): MenuPhase {
  if (obs.kind !== 'menu-list' || current === 'sweep') return current;
  if (obs.layout === 'dark') return current === 'slot' || current === 'start' ? 'slot' : current;
  if (obs.layout === 'list-tall') return 'language';
  if (obs.layout === 'list-short') return current === 'language' || current === 'option' ? 'option' : current;
  if (obs.itemCount >= 8 || obs.textRows >= 9) return 'language';
  if (obs.itemCount >= 3 && obs.itemCount <= 7 && obs.textRows >= 3 && (current === 'language' || current === 'option')) return 'option';
  return current;
}

/** Aguarda o cursor reagir antes de enviar outra direção. */
export function menuMovementState(
  selectedBefore: number,
  selectedNow: number,
  elapsedMs: number,
): 'changed' | 'waiting' | 'stalled' {
  if (selectedNow >= 0 && selectedNow !== selectedBefore) return 'changed';
  return elapsedMs >= 1500 ? 'stalled' : 'waiting';
}

export function decideMenuStep(
  obs: ScreenObservation,
  p: MenuProgress,
): MenuDecision {
  if (obs.kind !== 'menu-list') {
    if (obs.kind === 'title') return { key: 'START', intent: 'start-game', reason: 'título: abrir menu', advance: false };
    if (obs.kind === 'cutscene') return { key: 'START', intent: 'advance', reason: 'cutscene: avançar', advance: false };
    return { key: null, intent: 'auto', reason: 'sem menu na tela', advance: false };
  }

  const intent: MenuIntent = p.phase === 'language' ? 'pick-language' : p.phase === 'sweep' ? 'auto' : 'start-game';

  if (p.phase === 'language' || p.phase === 'option') {
    const word = p.phase === 'language' ? 'PORTUGUES' : 'FACIL';
    const target = obs.words.find((item) => item.word === word);
    const direction = target ? directionToWord(target, obs.cursorY) : null;
    if (!target || !direction) {
      return { key: null, intent, reason: `Não identifiquei ${word === 'FACIL' ? 'FÁCIL' : 'PORTUGUÊS'} e o cursor. Selecione manualmente.`, advance: false };
    }
    if (p.phase === 'language') {
      // Nesta versão PORTUGUÊS é a 7ª opção. O OCR e o cursor devem
      // concordar com a lista: não confirme um cabeçalho reconhecido na 2ª.
      if (obs.itemCount < 7 || obs.selected < 0 || obs.selected >= obs.itemCount) {
        return { key: null, intent, reason: 'Não consegui conferir a 7ª opção. Escolha PORTUGUÊS manualmente.', advance: false };
      }
      if (obs.selected !== 6) {
        return { key: obs.selected < 6 ? 'DOWN' : 'UP', intent, reason: 'Buscando PORTUGUÊS na 7ª opção', advance: false };
      }
      if (direction !== 'SELECT') {
        return { key: null, intent, reason: 'A 7ª opção não coincide com PORTUGUÊS. Selecione manualmente.', advance: false };
      }
    }
    if (direction !== 'SELECT') {
      return { key: direction, intent, reason: `Buscando ${word} · ${direction}`, advance: false };
    }
    if (!p.confirmed) {
      return { key: 'A', intent, reason: `${word} identificado · confirmar`, advance: false, confirmed: true };
    }
    return { key: null, intent, reason: `${word} confirmado · aguardando mudança de tela`, advance: false };
  }

  return { key: null, intent, reason: 'Palavra do menu não identificada. Selecione manualmente.', advance: false };
}
