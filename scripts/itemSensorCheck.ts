/**
 * Checagens do sensor de itens (`src/lib/itemSensor.ts`) — a camada que reproduz a
 * jogada humana: detectar tanque de míssil, super míssil, power bomb (super bomba),
 * tanque de energia, reserva e Morfosfera; lembrar onde foram vistos; e servir alvo
 * de coleta antes de voltar ao objetivo principal.
 *
 *   npm run check:items
 *
 * Puro: não usa DOM nem IndexedDB.
 */
import {
  ItemKnowledge,
  describeResources,
  detectPickups,
  hasMorphBall,
  type ItemStateLike,
} from '../src/lib/itemSensor';

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function section(t: string): void {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

section('A. Detecção por delta de WRAM');

const base: ItemStateLike = {
  missiles: 0, maxMissiles: 4,
  supers: 0, maxSupers: 0,
  powerBombs: 0, maxPowerBombs: 0,
  health: 99, maxHealth: 99,
  reserveEnergy: 0, reserveMax: 0,
  itemsMask: 0,
  roomId: 35709, samusX: 120, samusY: 160,
};

check('sem estado anterior: nenhum evento', detectPickups(null, base, 10).length === 0);

const missileGrow: ItemStateLike = { ...base, maxMissiles: 6, missiles: 6 };
const evMissile = detectPickups(base, missileGrow, 20);
check('crescimento do teto de mísseis vira evento missile', evMissile.some((e) => e.kind === 'missile'), JSON.stringify(evMissile.map((e) => e.kind)));
check('rótulo do tanque de míssil menciona o recurso', evMissile.some((e) => e.label.toLowerCase().includes('míss')), evMissile[0]?.label);

const superGrow: ItemStateLike = { ...base, maxSupers: 5, supers: 2 };
check('crescimento de supers vira evento super', detectPickups(base, superGrow, 21).some((e) => e.kind === 'super'));

const pbGrow: ItemStateLike = { ...base, maxPowerBombs: 3, powerBombs: 1 };
check('crescimento de power bombs vira evento powerBomb', detectPickups(base, pbGrow, 22).some((e) => e.kind === 'powerBomb'));

const tankGrow: ItemStateLike = { ...base, maxHealth: 128, health: 128 };
check('crescimento de HP máximo vira energyTank', detectPickups(base, tankGrow, 23).some((e) => e.kind === 'energyTank'));

const reserveGrow: ItemStateLike = { ...base, reserveMax: 100, reserveEnergy: 40 };
check('crescimento da reserva vira reserveTank', detectPickups(base, reserveGrow, 24).some((e) => e.kind === 'reserveTank'));

const morphGrow: ItemStateLike = { ...base, itemsMask: 0x0004 };
const evMorph = detectPickups(base, morphGrow, 25);
check('bit da Morfosfera 0→0x0004 vira evento morphBall', evMorph.some((e) => e.kind === 'morphBall'));

const spent: ItemStateLike = { ...base, missiles: 0, maxMissiles: 4 };
const prevSpent: ItemStateLike = { ...base, missiles: 4, maxMissiles: 4 };
check('gastar munição (4→0) NÃO é coleta', detectPickups(prevSpent, spent, 26).length === 0);
check('estado idêntico gera zero eventos', detectPickups(base, base, 27).length === 0);
check('evento carrega sala e posição da coleta', evMissile[0]?.roomId === 35709 && evMissile[0]?.x === 120);

section('B. Memória de itens (detectado → coletado → pendência)');

const mem = new ItemKnowledge();
mem.noteDetected('missile', 'Tanque de mísseis (corredor)', 35674, 40, 170, 100);
mem.noteDetected('energyTank', 'Tanque de Energia (poço)', 36019, 150, 600, 110);
mem.noteDetected('visibleItem', 'item visível', 35674, 300, 170, 120);
check('três itens pendentes após detectar', mem.pending().length === 3, `pending=${mem.pending().length}`);
check('energia tem prioridade sobre mísseis na fila', mem.pending()[0]?.kind === 'energyTank', mem.pending().map((i) => i.kind).join(','));

mem.recordPickup({
  tick: 130, kind: 'energyTank', label: 'Tanque de Energia (+29 HP máximo)',
  roomId: 36019, x: 150, y: 600, delta: { maxHealth: 29 },
});
check('após coleta, energia sai dos pendentes', mem.pending().length === 2);
check('contador de coletados por tipo funciona', mem.collectedCount('energyTank') === 1);
check('evento de coleta entra no log', mem.pickupEvents().length === 1);

const near = mem.nearest(35674, 40, 170);
check('nearest prefere item da sala atual', near?.roomId === 35674 && near.kind === 'missile', JSON.stringify(near));

// Coleta por proximidade: a anotação visível usa o PLM no chão; o evento usa a posição
// de Samus — a baixa deve casar por proximidade, e o evento de espécie segue no log.
const pendingBeforePickup = mem.pending().length;
mem.noteDetected('visibleItem', 'tanque visível no chão', 35674, 44, 174, 131);
mem.recordPickup({
  tick: 132, kind: 'missile', label: 'Tanque de mísseis (+2 no teto)',
  roomId: 35674, x: 42, y: 168, delta: { maxMissiles: 2 },
});
check('coleta próxima baixa um pendente da sala (match borrado)', mem.pending().length === pendingBeforePickup);
check('eventos de coleta permanecem registrados no log', mem.pickupEvents().length === 2);

const json = mem.toJSON();
const mem2 = new ItemKnowledge();
mem2.load(json);
check('memória serializa e restaura (roundtrip)', mem2.pending().length === 2 && mem2.collectedCount('energyTank') === 1);
mem2.load(null);
mem2.load({ lixo: true });
check('carga de lixo não quebra a memória', mem2.pending().length === 2);

section('C. Portão de Morfosfera e resumo do arsenal');

check('máscara 0 sem Morfosfera', hasMorphBall(0) === false);
check('máscara 0x0004 com Morfosfera', hasMorphBall(0x0004) === true);
check('outro bit isolado não é Morfosfera', hasMorphBall(0x0002) === false);
check('máscara indefinida não quebra', hasMorphBall(undefined) === false);

const summary = describeResources({ health: 42, maxHealth: 99, missiles: 5, maxMissiles: 10, supers: 0, maxSupers: 0, powerBombs: 0, maxPowerBombs: 0, itemsMask: 0x0004 });
check('resumo lista HP, mísseis e Morfosfera', summary.includes('HP 42/99') && summary.includes('mísseis 5/10') && summary.includes('Morfosfera: sim'), summary);
const summaryNoMorph = describeResources({ health: 99, maxHealth: 99, missiles: 0, maxMissiles: 4, itemsMask: 0 });
check('resumo marca Morfosfera ausente quando o bit não está', summaryNoMorph.includes('Morfosfera: não'));

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mSENSOR DE ITENS OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
