/**
 * Verificação do modo SKYDIVE e do sorteio (`src/lib/skydive.ts`).
 *
 *   npm run check:skydive
 *
 * Puro: sem DOM, sem emulador. Cada afirmação corresponde a uma regra de
 * memoria-do-projeto.json → regras_do_skydive.
 */
import {
  createSkydiveState,
  escolher_jogo_aleatorio,
  NO_SKYDIVE_INPUT,
  SKYDIVE_AUTO_OPEN_M,
  SKYDIVE_CANOPY_SPEED_MS,
  SKYDIVE_START_ALTITUDE_M,
  SKYDIVE_TERMINAL_SPEED_MS,
  speedKmh,
  stepSkydive,
  type SkydiveInput,
  type SkydiveState,
} from '../src/lib/skydive';

let falhas = 0;
function afirmar(condicao: boolean, descricao: string) {
  if (condicao) {
    console.log(`  ok   ${descricao}`);
  } else {
    falhas++;
    console.error(`  FALHA ${descricao}`);
  }
}

const DT = 1 / 60;

function simular(
  estado: SkydiveState,
  entrada: (s: SkydiveState, t: number) => SkydiveInput,
  maxSegundos: number,
  quando?: (s: SkydiveState) => boolean,
): { estado: SkydiveState; tempo: number } {
  let s = estado;
  let t = 0;
  while (t < maxSegundos && s.phase !== 'landed') {
    if (quando && quando(s)) break;
    s = stepSkydive(s, entrada(s, t), DT);
    t += DT;
  }
  return { estado: s, tempo: t };
}

console.log('Sorteio — escolher_jogo_aleatorio');
{
  const jogos = ['Super Metroid', 'Metroid - Zero Mission', 'Light Platinum (BR)'];

  let repetiu = false;
  for (let i = 0; i < 1000; i++) {
    const rng = (i + 0.5) / 1000;
    if (escolher_jogo_aleatorio(jogos, 'Super Metroid', () => rng) === 'Super Metroid') repetiu = true;
  }
  afirmar(!repetiu, 'nunca repete o último jogo sorteado (1000 sorteios determinísticos)');

  const cobertos = new Set<string>();
  for (let i = 0; i < 300; i++) {
    cobertos.add(escolher_jogo_aleatorio(jogos, 'Super Metroid', () => i / 300));
  }
  afirmar(cobertos.size === 2 && !cobertos.has('Super Metroid'), 'sem o último, sorteia entre os 2 restantes');

  afirmar(escolher_jogo_aleatorio(jogos, null, () => 0.999) === 'Light Platinum (BR)', 'sem histórico, pode sortear qualquer jogo');
  afirmar(escolher_jogo_aleatorio(['Único'], 'Único') === 'Único', 'com um único jogo, devolve ele mesmo');

  let lancou = false;
  try {
    escolher_jogo_aleatorio([], null);
  } catch {
    lancou = true;
  }
  afirmar(lancou, 'lista vazia gera erro explícito');
}

console.log('SKYDIVE — física');
{
  afirmar(speedKmh(SKYDIVE_TERMINAL_SPEED_MS) === 198, 'velocidade terminal de 55 m/s aparece como 198 km/h');

  const inicial = createSkydiveState();
  afirmar(inicial.phase === 'freefall' && inicial.altitude === SKYDIVE_START_ALTITUDE_M, `começa em queda livre a ${SKYDIVE_START_ALTITUDE_M} m`);

  // queda livre sem abrir paraquedas
  const antesDoAuto = simular(inicial, () => NO_SKYDIVE_INPUT, 200, (s) => s.altitude <= SKYDIVE_AUTO_OPEN_M);
  afirmar(
    antesDoAuto.estado.verticalSpeed > SKYDIVE_TERMINAL_SPEED_MS * 0.9 &&
      antesDoAuto.estado.verticalSpeed <= SKYDIVE_TERMINAL_SPEED_MS,
    'acelera até perto da velocidade terminal sem passar dela',
  );
  afirmar(antesDoAuto.estado.phase === 'canopy', `abre o paraquedas automaticamente perto do chão (≤ ${SKYDIVE_AUTO_OPEN_M} m)`);

  // abertura automática: estado de paraquedas + desaceleração
  const pouso = simular(inicial, () => NO_SKYDIVE_INPUT, 400);
  afirmar(pouso.estado.phase === 'landed' && pouso.estado.altitude === 0, 'pousa em altitude 0 e entra na fase landed');
  afirmar(pouso.tempo > 60 && pouso.tempo < 150, `tempo de queda jogável (${pouso.tempo.toFixed(1)} s)`);

  // deriva lateral em queda livre
  const direita = simular(inicial, () => ({ ...NO_SKYDIVE_INPUT, right: true }), 3, () => false);
  afirmar(direita.estado.x > 50, `mover para a direita durante a queda (x = ${direita.estado.x.toFixed(0)} m após 3 s)`);
  const esquerda = simular(inicial, () => ({ ...NO_SKYDIVE_INPUT, left: true }), 3, () => false);
  afirmar(esquerda.estado.x < -50, `mover para a esquerda durante a queda (x = ${esquerda.estado.x.toFixed(0)} m após 3 s)`);

  // abertura manual só na janela 1200 m → 400 m
  const alto: SkydiveState = { ...inicial, altitude: 1600, verticalSpeed: 50 };
  const fora = stepSkydive(alto, { ...NO_SKYDIVE_INPUT, openCanopy: true }, DT);
  afirmar(fora.phase === 'freefall', 'abrir paraquedas a 1600 m é ignorado (ainda fora da janela)');

  const janela: SkydiveState = { ...inicial, altitude: 1000, verticalSpeed: 50 };
  const dentro = stepSkydive(janela, { ...NO_SKYDIVE_INPUT, openCanopy: true }, DT);
  afirmar(dentro.phase === 'canopy', 'abrir paraquedas manualmente a 1000 m funciona');

  // sob o paraquedas a descida desacelera para ~5 m/s
  const sob = simular({ ...inicial, phase: 'canopy', altitude: 300, verticalSpeed: 55 }, () => NO_SKYDIVE_INPUT, 200);
  afirmar(sob.estado.phase === 'landed', 'com paraquedas aberto, chega ao chão');
  const meio = simular({ ...inicial, phase: 'canopy', altitude: 300, verticalSpeed: 55 }, () => NO_SKYDIVE_INPUT, 6, () => false);
  afirmar(
    meio.estado.verticalSpeed < SKYDIVE_CANOPY_SPEED_MS + 0.5 && meio.estado.verticalSpeed > SKYDIVE_CANOPY_SPEED_MS - 0.5,
    `velocidade sob o paraquedas converge para ~${SKYDIVE_CANOPY_SPEED_MS} m/s (${meio.estado.verticalSpeed.toFixed(2)} m/s)`,
  );

  // estado pousado é estável e frames longos são limitados
  const pousado = stepSkydive(pouso.estado, NO_SKYDIVE_INPUT, DT);
  afirmar(pousado === pouso.estado, 'estado pousado não muda mais');
  const longo = stepSkydive(inicial, NO_SKYDIVE_INPUT, 10);
  afirmar(longo.altitude > SKYDIVE_START_ALTITUDE_M - 5, 'frame longo (aba em segundo plano) não teleporta o personagem');
}

if (falhas > 0) {
  console.error(`\n${falhas} verificação(ões) falharam.`);
  process.exit(1);
}
console.log('\nTodas as verificações do SKYDIVE passaram.');
