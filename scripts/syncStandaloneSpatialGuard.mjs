#!/usr/bin/env node
/**
 * Injeta (e mantém) a guarda espacial na cópia leve e no export do GitHub.
 *
 * Por que um script: existem DOIS lugares com um laço de IA independente do `LocalVisionAgent`
 * do app — `public/standalone.html` (a cópia leve que o GitHub Pages serve) e o HTML gerado
 * por `src/lib/githubExport.ts` (o botão "baixar site autocontido" do app). A guarda espacial
 * (RF01–RF06) é o que impede o laço de 40 s que o sentinela de travamento não vê.
 *
 * O código mora em `scripts/standaloneSpatialGuard.snippet.js` (fácil de reler e de rodar
 * `node --check`) e este script escreve o trecho nos dois destinos. `scripts/standaloneGuardCheck.ts`
 * refaz o cálculo em memória e reclama se algum dos dois divergir do snippet — ou seja:
 * mudar o snippet sem rodar isto aqui quebra o CI.
 *
 *   node scripts/syncStandaloneSpatialGuard.mjs          # aplica
 *   node scripts/syncStandaloneSpatialGuard.mjs --check  # só diz se está aplicado
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const SNIPPET = path.join(root, 'scripts/standaloneSpatialGuard.snippet.js');
const HTML = path.join(root, 'public/standalone.html');
const EXPORT = path.join(root, 'src/lib/githubExport.ts');

const MARK = '/* ==== RETROPLAY · guarda espacial (cópia leve) ====';
const MARK_END = '/* ==== fim da guarda espacial (cópia leve) ==== */';

/**
 * A fiação dentro do laço de IA (`decide`). É feita por script porque o laço é minificado
 * e idêntico nos dois destinos: o texto exato é o mesmo, então a injeção também é.
 */
const WIRE_FEED = `  if(w)spFeed(w); /* sp-feed */`;
const WIRE_PLAN = `  const spNow=spPlan(w);if(spNow){dir=spNow.dir;ax=w.sx;ay=w.sy;stall=0;return{keys:[spNow.dir,w.cRun],scene:spNow.phase==='SWEEP'?'Recuperação · Varrendo o piso':'Recuperação · Descendo ao piso',ms:120}} /* sp-plan */`;

/** o ponto onde o detector é alimentado: antes do tratamento de menu, para ver a virada de fase */
const ANCHOR_FEED = `  if((w.gs<=4&&w.room===0)||w.gs===12){`;

/** o ponto onde a recuperação assume: logo antes da exploração normal (depois do "busca em U") */
const ANCHOR_PLAN = `  if(w.hud!==0&&(stall<14||stall>20||mProbes>=2))return{keys:[dir,w.cCancel],scene:'Exploração · Feixe',ms:115};`;

const check = process.argv.includes('--check');
const snippet = fs.readFileSync(SNIPPET, 'utf8').replace(/\s+$/, '');

// O trecho vai para dentro de um template literal do TypeScript: não pode ter crase nem `${`.
if (snippet.includes('`') || snippet.includes('${')) {
  throw new Error('o snippet não pode conter crase nem ${ — ele é injetado num template literal');
}

const block = `${MARK}\n${snippet}\n${MARK_END}`;

/** remove o bloco injetado (idempotente) e devolve o texto sem ele */
function stripBlock(text) {
  const at = text.indexOf(MARK);
  if (at < 0) return text;
  const end = text.indexOf(MARK_END, at);
  if (end < 0) throw new Error('bloco da guarda espacial sem marca de fim — o arquivo está corrompido');
  return text.slice(0, at) + text.slice(end + MARK_END.length);
}

/** remove as linhas de fiação injetadas (para a injeção ser idempotente) */
function stripWiring(text) {
  return text
    .split('\n')
    .filter((line) => !line.includes('/* sp-feed */') && !line.includes('/* sp-plan */'))
    .join('\n');
}

/** injeta o bloco logo antes do `function decide:` do laço de IA e liga a guarda nele */
function inject(text, label) {
  const anchor = 'function decide(rgba,w,diff){';
  const at = text.indexOf(anchor);
  if (at < 0) throw new Error(`não achei o laço de IA (${anchor}) em ${label}`);
  const head = text.slice(0, at).replace(/\s+$/, '');
  let tail = text.slice(at);

  // 1) alimenta o detector antes do tratamento de menu (é lá que a fase global muda)
  tail = tail.replace(
    ANCHOR_FEED,
    `${WIRE_FEED}\n${ANCHOR_FEED}`,
  );
  if (!tail.includes('/* sp-feed */')) {
    throw new Error(`não achei o ponto de alimentação da guarda em ${label}`);
  }

  // 2) a recuperação assume antes da exploração normal
  tail = tail.replace(ANCHOR_PLAN, `${WIRE_PLAN}\n${ANCHOR_PLAN}`);
  if (!tail.includes('/* sp-plan */')) {
    throw new Error(`não achei o ponto de plano da guarda em ${label}`);
  }

  return `${head}\n${block}\n${tail}`;
}

// ── 1) a cópia leve ────────────────────────────────────────────────────────────────
let html = stripWiring(stripBlock(fs.readFileSync(HTML, 'utf8')));
html = inject(html, 'public/standalone.html');

// ── 2) o export do GitHub ──────────────────────────────────────────────────────────
let gh = stripWiring(stripBlock(fs.readFileSync(EXPORT, 'utf8')));
gh = inject(gh, 'src/lib/githubExport.ts');

if (check) {
  const okHtml = fs.readFileSync(HTML, 'utf8') === html;
  const okGh = fs.readFileSync(EXPORT, 'utf8') === gh;
  if (okHtml && okGh) {
    console.log('guarda espacial em dia nos dois destinos (cópia leve + export do GitHub)');
    process.exit(0);
  }
  if (!okHtml) console.log('FALTA rodar: node scripts/syncStandaloneSpatialGuard.mjs (cópia leve)');
  if (!okGh) console.log('FALTA rodar: node scripts/syncStandaloneSpatialGuard.mjs (export do GitHub)');
  process.exit(1);
}

fs.writeFileSync(HTML, html);
fs.writeFileSync(EXPORT, gh);
console.log(
  `guarda espacial injetada · public/standalone.html ${Buffer.byteLength(html)} bytes · ` +
    `src/lib/githubExport.ts ${Buffer.byteLength(gh)} bytes`,
);
