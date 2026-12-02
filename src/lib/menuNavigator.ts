// Reconhecimento de telas + navegação de menus.
//
// O auto-menu não é mais um roteiro fixo de teclas: ele **identifica o tipo de
// tela** a cada tick (boot, título, menu, cutscene, jogo) e escolhe a agenda da
// fase certa. Dentro de cada fase a navegação é adaptativa:
//
//   - a lista de idiomas desce só até o alvo configurado, ou até o fim da lista
//     quando a visão reconhece uma lista curta;
//   - se uma tela não responde no tempo previsto, entra a varredura de resgate,
//     que percorre opções alternando as teclas de confirmação;
//   - telas de cutscene/intro são avançadas, nunca navegadas.
//
// Medido no Super Metroid X-Fusion 1.3 (o ROM que vem no projeto):
//   gs 0 → boot | gs 2 → título/menu inicial | gs 3 → SAMUS DATA → LANGUAGE
//   SETTING → OPTION MODE | gs 0x21-0x24 → intro | gs >= 4 (fora 0x1a-0x27) →
//   jogo. O estado da WRAM não muda entre os submenus de gs 3, então a
//   progressão dentro da fase é feita pela agenda, não por sinal de tela.

import type { VisionData } from './visionSensor';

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

const PHASE_ORDER: MenuPhase[] = ['slot', 'language', 'option', 'start', 'sweep'];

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
    // 0x04-0x27: intro/cutscene/transição. Mesmo com muito texto na tela (que a
    // visão pode ler como lista), aqui a tecla certa é avançar.
    if (gameState >= 0x04 && gameState <= 0x27) return 'cutscene';
    return 'game';
  }

  // Sem WRAM: visão manda.
  if (!vision || vision.isBlackScreen) return 'boot';
  if (menuish) return 'menu-list';
  if (vision.motionEnergy < 0.05 && vision.clutter < 0.04) return 'title';
  return 'game';
}

export function observe(vision: VisionData | null, gameState: number): ScreenObservation {
  return {
    kind: classifyScreen(vision, gameState),
    gameState,
    selected: vision?.menuSelectedIndex ?? -1,
    itemCount: vision?.menuItemCount ?? 0,
    textRows: vision?.textRowCount ?? 0,
    barTop: vision?.menuBarTop ?? -1,
    layout: vision?.menuLayout ?? 'none',
    signature: screenSignature(vision, gameState),
  };
}

/**
 * Descobre em qual submenu o jogo está usando o layout visual, em vez de supor
 * pela ordem da agenda. Isso evita pular etapas ou descer itens na tela errada.
 */
export function inferMenuPhase(obs: ScreenObservation, current: MenuPhase): MenuPhase {
  if (obs.kind !== 'menu-list' || current === 'sweep') return current;
  if (obs.layout === 'dark') return 'slot';
  if (obs.layout === 'list-tall') return 'language';
  if (obs.layout === 'list-short') return 'option';
  if (obs.itemCount >= 8 || obs.textRows >= 9) return 'language';
  if (obs.itemCount >= 3 && obs.itemCount <= 7 && obs.textRows >= 3) return 'option';
  return current;
}

/** Índice alvo (0-based) da fase, limitado ao que a tela realmente mostra. */
export function targetIndexFor(
  phase: MenuPhase,
  obs: ScreenObservation,
  plan: { languageTarget: number; difficultyTarget: number },
): number {
  if (phase === 'slot') return 0;
  if (phase === 'language') {
    const max = obs.itemCount > plan.languageTarget ? obs.itemCount - 1 : plan.languageTarget;
    return Math.max(0, Math.min(plan.languageTarget, max));
  }
  if (phase === 'option') {
    const wanted = plan.difficultyTarget === 1 ? 1 : 2;
    const max = obs.itemCount > wanted ? obs.itemCount - 1 : wanted;
    return Math.max(0, Math.min(wanted, max));
  }
  return -1;
}

/**
 * Agenda de teclas da fase.
 *
 * Cada fase devolve uma lista curta e explícita; o controlador executa uma tecla
 * por passo. Os DOWNs da fase de idioma vêm do alvo configurado
 * (`languageTarget`), então trocar a lista de idiomas é mudar uma constante —
 * não reescrever um roteiro.
 */
function scheduleFor(phase: MenuPhase, plan: { languageTarget: number; difficultyTarget: number }): MenuKey[] {
  if (phase === 'slot') {
    // Menu de slots: a opção útil (slot vazio) é a primeira.
    return ['A', 'START'];
  }
  if (phase === 'language') {
    // Lista de idiomas: desce até o alvo configurado e confirma. O alvo vem de
    // LANGUAGE_PT_INDEX (7ª linha = Português), a única informação que depende
    // da ROM; a navegação em si é contada em teclas.
    return [...Array<MenuKey>(Math.max(1, plan.languageTarget)).fill('DOWN'), 'A', 'START'];
  }
  if (phase === 'option') {
    // Dificuldade: desce até o alvo e confirma (2º Fácil ou 3º Normal).
    return [...Array<MenuKey>(Math.max(0, plan.difficultyTarget)).fill('DOWN'), 'A', 'START'];
  }
  if (phase === 'start') {
    // Confirmações alternadas até a tela sair do menu (vira intro/jogo).
    return ['A', 'START', 'A', 'START', 'A', 'START'];
  }
  // Plano B seguro: volta ao topo, confirma e desce no máximo até o 3º item.
  return [
    'UP', 'UP', 'UP', 'UP', 'UP', 'UP', 'UP', 'UP', 'A', 'START',
    'DOWN', 'DOWN', 'A', 'START',
    'UP', 'UP', 'UP', 'UP', 'A', 'START',
  ];
}

export function decideMenuStep(
  obs: ScreenObservation,
  plan: { languageTarget: number; difficultyTarget: number },
  p: MenuProgress,
): MenuDecision {
  if (obs.kind !== 'menu-list') {
    if (obs.kind === 'title') return { key: 'START', intent: 'start-game', reason: 'título: abrir menu', advance: false };
    if (obs.kind === 'cutscene') return { key: 'START', intent: 'advance', reason: 'cutscene: avançar', advance: false };
    return { key: null, intent: 'auto', reason: 'sem menu na tela', advance: false };
  }

  const intent: MenuIntent = p.phase === 'language' ? 'pick-language' : p.phase === 'sweep' ? 'auto' : 'start-game';
  const target = targetIndexFor(p.phase, obs, plan);

  if (p.phase !== 'sweep' && p.phase !== 'start' && obs.selected >= 0 && target >= 0) {
    if (obs.selected !== target) {
      const key: MenuKey = obs.selected < target ? 'DOWN' : 'UP';
      return {
        key,
        intent,
        reason: `${p.phase}: item ${obs.selected + 1} → alvo ${target + 1} · ${key}`,
        advance: false,
      };
    }
    if (!p.confirmed) {
      return {
        key: 'A',
        intent,
        reason: `${p.phase}: alvo ${target + 1} selecionado · confirmar`,
        advance: false,
        confirmed: true,
      };
    }
    return {
      key: 'START',
      intent,
      reason: `${p.phase}: alvo ${target + 1} confirmado · avançar`,
      advance: true,
    };
  }

  const schedule = scheduleFor(p.phase, plan);
  const step = p.step % schedule.length;
  const key = schedule[step];
  const last = p.step + 1 >= schedule.length;

  return {
    key,
    intent,
    reason: `${p.phase} ${p.step + 1}/${schedule.length} · ${key}`,
    advance: last,
  };
}

/**
 * Ordem dos idiomas na tela do X-Fusion / Super Metroid PT-BR patch. A 7ª linha
 * é Português (índice 6), contada a partir do topo da lista.
 */
export const LANGUAGE_ROWS = [
  'English',
  'Français',
  '日本語',
  'Deutsch',
  'Italiano',
  'Español',
  'Português',
  'Русский',
  '简体中文',
  '繁體中文',
] as const;

export const LANGUAGE_PT_INDEX = LANGUAGE_ROWS.indexOf('Português');
