#!/usr/bin/env node
/**
 * Injeta (e mantém) o botão `Gravar IA jogando` na cópia leve `public/standalone.html`.
 *
 * Por que um script: a cópia leve é um arquivo único, quase todo em uma linha por função,
 * e o gravador precisa continuar igual ao do app React. Então o código mora em
 * `scripts/standaloneRecorder.snippet.js` (fácil de reler e de fazer `node --check`) e este
 * script escreve o trecho no HTML. `scripts/recorderCheck.ts` §H refaz o cálculo em memória e
 * reclama se o HTML e o snippet divergirem — ou seja: mudar o snippet sem rodar isto aqui quebra o CI.
 *
 *   node scripts/syncStandaloneRecorder.mjs          # aplica
 *   node scripts/syncStandaloneRecorder.mjs --check  # só diz se está aplicado
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const SNIPPET = path.join(root, 'scripts/standaloneRecorder.snippet.js');
const HTML = path.join(root, 'public/standalone.html');
const MARK_OPEN = '/* ==== RETROPLAY · gravador da cópia leve (gerado: scripts/syncStandaloneRecorder.mjs)';

const check = process.argv.includes('--check');
const snippet = fs.readFileSync(SNIPPET, 'utf8').replace(/\s+$/, '');
let html = fs.readFileSync(HTML, 'utf8');

// 1) o botão e o chip do cronômetro entram na barra de ações, antes do botão da IA
const AI_BUTTON = '<button class="button primary" id="aiToggle">';
const CONTROLS =
  '<button class="button primary" id="recAiBtn" title="Sem tela cheia. 1º clique: grava a tela do jogo e a IA começa a jogar. 2º clique: para a gravação e pergunta se deseja salvar o vídeo.">Gravar IA jogando</button>\n' +
  '        <span id="recChip" style="display:none;align-self:center;color:#ff6b6b;font-family:ui-monospace,SFMono-Regular,monospace;font-size:12px;white-space:nowrap"></span>\n        ';
if (!html.includes('id="recAiBtn"')) {
  const at = html.indexOf(AI_BUTTON);
  if (at < 0) throw new Error('não achei o botão da IA (#aiToggle) na cópia leve');
  const lineStart = html.lastIndexOf('\n', at) + 1;
  html = html.slice(0, lineStart) + CONTROLS + html.slice(at);
}

// 2) quem aperta "Gravar IA jogando" não pode ser jogado para a tela cheia
const FS_CALL = 'await enterLandscapeFs();';
const FS_GUARD = 'if(!window.__rpNoFs)await enterLandscapeFs();window.__rpNoFs=false;';
if (!html.includes(FS_GUARD)) {
  if (!html.includes(FS_CALL)) throw new Error('não achei o await enterLandscapeFs() na cópia leve');
  html = html.replace(FS_CALL, FS_GUARD, 1);
}

// 3) o bloco do gravador, idempotente
const at = html.indexOf(MARK_OPEN);
if (at >= 0) {
  // remove o bloco antigo inteiro (do `<script>` que o abre até o `</script>`) para reinserir
  const end = html.indexOf('</script>', at);
  const open = html.lastIndexOf('<script>', at);
  if (end < 0 || open < 0 || open > at) throw new Error('bloco do gravador sem <script>/</script> — a cópia leve está corrompida');
  html = html.slice(0, open) + html.slice(end + '</script>'.length);
}
const bodyEnd = html.lastIndexOf('</body>');
if (bodyEnd < 0) throw new Error('a cópia leve não tem </body>');
const blockTag =
  '<script>\n' + MARK_OPEN + ' — não editar à mão, rode: node scripts/syncStandaloneRecorder.mjs ==== */\n' + snippet + '\n</script>';
// normalizar o fim do body é o que deixa a reinserção idempotente (--check pode rodar em CI)
const head = html.slice(0, bodyEnd).replace(/\s+$/, '');
html = head + '\n\n' + blockTag + '\n' + html.slice(bodyEnd);

const current = fs.readFileSync(HTML, 'utf8');
if (check) {
  const same = current === html;
  console.log(same ? 'cópia leve em dia com o snippet' : 'FALTA rodar: node scripts/syncStandaloneRecorder.mjs');
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(HTML, html);
const bytes = Buffer.byteLength(html);
console.log(`public/standalone.html → ${bytes} bytes · botão recAiBtn + gravador injetados`);
