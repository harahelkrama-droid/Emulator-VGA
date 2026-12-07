/**
 * Aviso NÃO bloqueante sobre os espelhos do loader do EmulatorJS (E3 do playtest).
 * Os antigos cdnjs (emulatorjs/3.1.0) e jsDelivr npm (emulatorjs@4.2.3) respondiam 404;
 * este script lista os espelhos atuais e avisa se algum sair do ar, sem quebrar o CI.
 */
const MIRRORS = [
  'https://cdn.emulatorjs.org/stable/data/loader.js',
  // SHA fixado (cadeia de suprimentos determinística); atualize junto com
  // src/lib/emulatorBridge.ts quando houver nova versão validada do loader.
  'https://cdn.jsdelivr.net/gh/EmulatorJS/EmulatorJS@2f5a156222ea6d2bbd4b49f4305ee8396a28d65e/data/loader.js',
];

let failed = 0;
for (const url of MIRRORS) {
  try {
    const response = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    const ok = response.ok;
    if (!ok) failed += 1;
    console.log(`${ok ? '✓' : '✗'} ${response.status} ${url}`);
  } catch (error) {
    failed += 1;
    console.log(`✗ ${url} · ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failed === 0) {
  console.log('MIRRORS OK · todos os espelhos do loader respondem');
} else {
  console.log(`MIRRORS WARNING · ${failed} espelho(s) indisponível(is) — aviso apenas, não bloqueia o build`);
}
// Saída sempre 0: é observação de saúde, não gate.
process.exit(0);
