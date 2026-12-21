/**
 * Verificação pura do catálogo exportado (E2 do checklist de publicação).
 * O ZIP não embala ROM: mesmo que a ROM responda 200 no host atual, o games.json do
 * pacote deve sair vazio quando `romBundled` é falso, e os jogos devem ser relatados
 * como `external` para o aviso do toast.
 */
import { buildExportCatalog } from '../src/lib/exportCatalog';
import type { GameItem } from '../src/types/emulator';

const games: GameItem[] = [
  { title: 'Super Metroid', file: 'games/Super Metroid.sfc', cover: 'assets/Super Metroid.png' },
  { title: 'Hack X', file: 'games/x.smc' },
];

let passed = 0;
let failures = 0;
const check = (condition: boolean, label: string) => {
  if (condition) {
    passed += 1;
    console.log(`✓ ${label}`);
  } else {
    failures += 1;
    console.log(`✗ ${label}`);
  }
};

// 1) ZIP sem ROM embalada: catálogo vazio, tudo vira external.
const noBundle = buildExportCatalog(games, { romBundled: false });
check(noBundle.bundled.length === 0, 'sem ROM embalada: games.json fica vazio');
check(noBundle.external.length === games.length, 'jogos externos são relatados no aviso');
check(!noBundle.bundled.some((g) => g.file.includes('.sfc')), 'nenhuma entrada de ROM sobe no catálogo');

// 2) Fluxo futuro com ROM junto da embalagem: catálogo mantido, sem external.
const bundled = buildExportCatalog(games, { romBundled: true });
check(bundled.bundled.length === games.length, 'com ROM embalada: catálogo mantido');
check(bundled.external.length === 0, 'com ROM embalada: nenhum jogo vira external');

// 3) Entradas inválidas (sem file) são descartadas em ambos os modos.
const invalid = buildExportCatalog(
  [{ title: 'sem arquivo' } as unknown as GameItem, ...games],
  { romBundled: true },
);
check(invalid.bundled.length === games.length, 'entrada sem file é descartada');

// 4) Entrada vazia não quebra a exportação.
const empty = buildExportCatalog([], { romBundled: false });
check(empty.bundled.length === 0 && empty.external.length === 0, 'catálogo vazio não gera erro');

console.log(
  failures === 0
    ? `\nEXPORT CATALOG OK · ${passed} verificações`
    : `\n${failures} FALHA(S) · ${passed} OK`,
);
process.exit(failures === 0 ? 0 : 1);
