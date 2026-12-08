import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCENARIOS = path.join(ROOT, 'playtest/scenarios');
const RESULTS = path.join(ROOT, 'playtest/scenario-results');
const ROM = path.join(ROOT, 'public/games/Super Metroid.sfc');
const states = fs.readdirSync(SCENARIOS).filter((name) => name.toLowerCase().endsWith('.state')).sort();
if (!states.length) {
  console.log(`Nenhum save state encontrado em ${SCENARIOS}. Adicione arquivos boss_*.state, door_*.state ou escape_*.state.`);
  process.exit(0);
}
if (!fs.existsSync(ROM)) throw new Error(`ROM necessária ausente: ${ROM}`);
fs.mkdirSync(RESULTS, { recursive: true });

let failures = 0;
for (const name of states) {
  const kind = name.toLowerCase().startsWith('boss_') ? 'boss'
    : name.toLowerCase().startsWith('door_') ? 'door'
      : name.toLowerCase().startsWith('escape_') ? 'escape' : null;
  if (!kind) {
    console.error(`FAIL ${name}: prefixo de cenário não reconhecido (use boss_, door_ ou escape_).`);
    failures++;
    continue;
  }
  const outputDir = path.join(RESULTS, path.basename(name, '.state'));
  fs.mkdirSync(outputDir, { recursive: true });
  const result = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'playtest/aiPlaytest.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 12 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      INITIAL_STATE_PATH: path.join(SCENARIOS, name),
      GAME_MINUTES: '1.5',
      SNAPSHOT_EVERY: '0',
      OUT_DIR: outputDir,
    },
  });
  if (result.error || result.status !== 0) {
    console.error(`FAIL ${name}: harness falhou${result.error ? ` (${result.error.message})` : ''}.\n${result.stderr?.slice(-3000) ?? ''}`);
    failures++;
    continue;
  }
  const summary = JSON.parse(fs.readFileSync(path.join(outputDir, 'summary.json'), 'utf8')) as { deaths?: number };
  const rows = fs.readFileSync(path.join(outputDir, 'session.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
    .map((line) => JSON.parse(line) as { room?: number; boss?: string | null; bossHpTotal?: number | null });
  const rooms = rows.map((row) => row.room).filter((room): room is number => typeof room === 'number');
  let passed = false;
  let detail = '';
  if (kind === 'boss') {
    const hpRows = rows.filter((row) => row.boss && typeof row.bossHpTotal === 'number').map((row) => row.bossHpTotal as number);
    passed = hpRows.length > 0 && (Math.min(...hpRows) === 0 || Math.min(...hpRows) < Math.max(...hpRows));
    detail = hpRows.length ? `HP agregado ${Math.max(...hpRows)} → ${Math.min(...hpRows)}` : 'nenhuma observação de chefe registrada';
  } else if (kind === 'door') {
    passed = rooms.length > 1 && rooms.some((room) => room !== rooms[0]);
    detail = rooms.length ? `roomId ${rooms[0]} → ${rooms.at(-1)}` : 'sem leitura de roomId';
  } else {
    passed = rooms.length > 1 && rooms.some((room) => room !== rooms[0]) && (summary.deaths ?? 0) === 0;
    detail = `${rooms.length ? `${rooms[0]} → ${rooms.at(-1)}` : 'sem troca de sala'}; mortes=${summary.deaths ?? 0}`;
  }
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!passed) failures++;
}
if (failures) process.exitCode = 1;
