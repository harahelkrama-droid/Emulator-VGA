/**
 * Verificação da guarda espacial nas CÓPIAS LEVES (o laço de IA fora do app).
 *
 *   npm run check:standalone-guard
 *
 * Existem DOIS laços de IA independentes do `LocalVisionAgent` do app:
 *  - `public/standalone.html` — a cópia leve que o GitHub Pages serve;
 *  - `src/lib/githubExport.ts` — o HTML autocontido que o app baixa ("baixar site").
 *
 * A guarda espacial (RF01–RF06) é o que impede o laço de 40 s no canto da sala que o
 * sentinela de travamento não vê (ele mede parada; o laço era movimento contínuo). Se a
 * guarda existe no app mas não nas cópias, o comportamento diverge entre o app e o site —
 * e o usuário vê a divergência como "o site é pior".
 *
 * Esta suíte confere três coisas:
 *  1) o trecho injetado é IDÊNTICO ao snippet (a fonte da verdade);
 *  2) o JavaScript de cada destino é sintaticamente válido (um erro de sintaxe na cópia
 *     leve derruba a página inteira — o pior tipo de regressão);
 *  3) a guarda está de fato LIGADA no laço (alimentada e capaz de assumir o comando).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildStandaloneGitHubHtml } from '../src/lib/githubExport';

const ROOT = path.resolve(import.meta.dirname, '..');
const SNIPPET = path.join(ROOT, 'scripts/standaloneSpatialGuard.snippet.js');
const HTML = path.join(ROOT, 'public/standalone.html');
const EXPORT = path.join(ROOT, 'src/lib/githubExport.ts');

const MARK = '/* ==== RETROPLAY · guarda espacial (cópia leve) ====';
const MARK_END = '/* ==== fim da guarda espacial (cópia leve) ==== */';

let passed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `  ${detail}` : ''}`);
  }
}

function section(t: string): void {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

const snippet = fs.readFileSync(SNIPPET, 'utf8').replace(/\s+$/, '');

/** extrai o corpo do template literal do exportador do GitHub */
function exportBody(): string {
  const gh = fs.readFileSync(EXPORT, 'utf8');
  const start = gh.indexOf('return `<!doctype html>');
  if (start < 0) throw new Error('githubExport.ts não tem mais o template literal do standalone');
  const from = start + 'return `<!doctype html>'.length;
  const end = gh.lastIndexOf('`;');
  if (end < 0) throw new Error('githubExport.ts: template literal sem fechamento');
  return gh.slice(from, end);
}

/** o texto do standalone.html dentro do template literal (é o mesmo arquivo) */
const htmlText = fs.readFileSync(HTML, 'utf8');

/** o HTML REAL que o app baixa (avaliado — é o que o usuário recebe) */
let builtHtmlCache: string | null = null;
function builtHtml(): string {
  if (builtHtmlCache === null) builtHtmlCache = buildStandaloneGitHubHtml();
  return builtHtmlCache;
}

/* ============================================ A. o snippet é a fonte da verdade === */
section('A. O snippet injetado é idêntico à fonte');
{
  check('o snippet não tem crase (vai para dentro de um template literal)', !snippet.includes('`'));
  check('o snippet não tem interpolação ${}', !snippet.includes('${'));

  for (const [label, text] of [
    ['public/standalone.html', htmlText],
    ['src/lib/githubExport.ts', exportBody()],
  ] as const) {
    const at = text.indexOf(MARK);
    const end = at >= 0 ? text.indexOf(MARK_END, at) : -1;
    check(`${label} tem o bloco da guarda espacial`, at >= 0 && end > at);
    if (at < 0 || end < 0) continue;
    const injected = text.slice(at + MARK.length, end).trim();
    check(`${label} tem o mesmo conteúdo do snippet`, injected === snippet.trim(), `divergência de ${injected.length - snippet.trim().length} char(s)`);
  }
}

/* ================================================ B. o JavaScript é válido ===== */
section('B. O JavaScript de cada destino é sintaticamente válido');
{
  // a cópia leve: o script principal (o que tem a IA) e o do gravador
  const scripts = [...htmlText.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
  check('a cópia leve tem o script principal da IA', scripts.length >= 1, `${scripts.length} bloco(s)`);
  scripts.forEach((code, i) => {
    let ok = true;
    let err = '';
    try {
      new vm.Script(code);
    } catch (e) {
      ok = false;
      err = e instanceof Error ? e.message : String(e);
    }
    check(`script ${i + 1} da cópia leve compila`, ok, err);
  });

  // o export do GitHub: o mesmo conteúdo, dentro do template literal — compila-se o
  // JAVASCRIPT dele, não o HTML (o HTML não é JavaScript).
  const ghScripts = [...builtHtml().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
  check('o export do GitHub tem o script principal da IA', ghScripts.length >= 1, `${ghScripts.length} bloco(s)`);
  ghScripts.forEach((code, i) => {
    let ok = true;
    let err = '';
    try {
      new vm.Script(code);
    } catch (e) {
      ok = false;
      err = e instanceof Error ? e.message : String(e);
    }
    check(`script ${i + 1} do export do GitHub compila`, ok, err);
  });
}

/* ============================================ C. a guarda está LIGADA no laço === */
section('C. A guarda está ligada no laço de IA dos dois destinos');
for (const [label, text] of [
  ['public/standalone.html', htmlText],
  ['src/lib/githubExport.ts', exportBody()],
] as const) {
  check(`${label} alimenta o detector no laço`, text.includes('/* sp-feed */'));
  check(`${label} permite que a recuperação assuma o comando`, text.includes('/* sp-plan */'));
  // a ordem importa: alimentar antes do menu (aí a fase global muda) e o plano antes
  // da exploração normal (aí a recuperação ganha do plano padrão)
  const feed = text.indexOf('/* sp-feed */');
  const menu = text.indexOf('if((w.gs<=4&&w.room===0)||w.gs===12){');
  const plan = text.indexOf('/* sp-plan */');
  const explore = text.indexOf("scene:'Exploração · Feixe'");
  check(`${label} alimenta o detector antes do tratamento de menu`, feed >= 0 && menu >= 0 && feed < menu);
  check(`${label} o plano de recuperação vem antes da exploração normal`, plan >= 0 && explore >= 0 && plan < explore);
}

/* ============================== D. a regra funciona: o snippet é executável ==== */
section('D. O snippet executa e detecta o ciclo (regra real, não texto)');
{
  // um contexto mínimo com as dependências do laço (blk, step, dir, graph)
  const ctx: Record<string, unknown> = {
    step: 0,
    dir: 'RIGHT',
    graph: new Map(),
    console,
  };
  const blk = (w: { bt?: number[]; rw?: number; rh?: number }, bx: number, by: number): number => {
    if (!w.bt || !w.rw || !w.rh) return 8;
    if (bx < 0 || by < 0 || bx >= w.rw || by >= w.rh) return 8;
    return w.bt[by * w.rw + bx] ?? 0;
  };
  ctx.__blk = blk;
  vm.createContext(ctx);
  vm.runInContext(
    `var blk = globalThis.__blk;\n${snippet}\nthis.__sp = { spFeed, spPlan, spFloorOpening, spSolid, spRegion, spState };`,
    ctx,
  );
  const sp = ctx.__sp as {
    spFeed: (w: unknown) => unknown;
    spPlan: (w: unknown) => unknown;
    spFloorOpening: (w: unknown) => unknown;
    spRegion: (x: number, y: number, w: number, h: number) => string;
  };

  // grade da sala pós-túnel: 16×14, piso na linha 9 com um vão à direita (o poço)
  const COLS = 16;
  const ROWS = 14;
  const bt = new Array(COLS * ROWS).fill(0);
  for (let bx = 0; bx < 12; bx++) bt[9 * COLS + bx] = 8; // piso (colunas 0-11)
  // colunas 12-15: o POÇO vertical (o vão que a Samus tem que cair)
  for (let bx = 0; bx < COLS; bx++) bt[0 * COLS + bx] = 8; // teto
  const w = {
    gs: 8,
    tm: false,
    room: 0x8cb3,
    sx: 100,
    sy: 140,
    rw: COLS,
    rh: ROWS,
    rwPx: COLS * 16,
    rhPx: ROWS * 16,
    bt,
    bts: null,
    enemies: [],
  };

  check('a região é derivada de geometria (terço × banda)', sp.spRegion(20, 20, 512, 448) === 'L:TOP');
  check('a abertura do piso é achada no vão à direita', (sp.spFloorOpening(w) as { bx: number } | null)?.bx === 12, JSON.stringify(sp.spFloorOpening(w)));

  // ciclo vertical: a mesma célula revisitada, sem ganho líquido, com eixo vertical
  const feed = sp.spFeed;
  const plan = sp.spPlan;
  let detected = false;
  const ctxStep = ctx as { step: number };
  for (let t = 0; t < 120; t++) {
    ctxStep.step = t;
    // sobe e desce no mesmo par de células, tick a tick (o laço do vídeo: a escadaria
    // e o vão, uma ida e volta sem ganho líquido de deslocamento)
    w.sx = 100;
    w.sy = t % 2 === 0 ? 140 : 124;
    const rec = feed(w);
    if (rec) detected = true;
    if (plan(w)) break;
  }
  check('o ciclo vertical abre a recuperação', detected);
  check('a recuperação produz um plano (andar, sem pulo e sem tiro)', !!plan(w));
  check(
    'o plano de recuperação tem direção e fase',
    typeof (plan(w) as { dir: string } | null)?.dir === 'string' &&
      ['DESCEND', 'SWEEP'].includes((plan(w) as { phase: string }).phase),
    JSON.stringify(plan(w)),
  );

  // a virada de fase global invalida a memória de porta fechada
  const graph = ctx.graph as Map<number, { doors: Map<string, { locked: boolean }> }>;
  graph.set(0x8cb3, { doors: new Map([['UP@8:0', { locked: true }]]) });
  ctxStep.step = 200;
  w.tm = true; // entra em fuga
  feed(w);
  check('a virada de fase global esquece a porta trancada', graph.get(0x8cb3)!.doors.get('UP@8:0')!.locked === false);
}

console.log(
  failures.length === 0
    ? `\n\x1b[1m\x1b[32mGUARDA ESPACIAL DAS CÓPIAS LEVES OK\x1b[0m  · ${passed} verificações\n`
    : `\n\x1b[1m\x1b[31m${failures.length} FALHA(S)\x1b[0m  · ${passed + failures.length} verificações\n\nFalhas:\n${failures.map((f) => `  - ${f}`).join('\n')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
