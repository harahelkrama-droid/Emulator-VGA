# Cenários headless por save state

O runner procura `*.state` nesta pasta e roda cada estado por 90 segundos de jogo (1,5 minuto simulado):

```sh
npm run check:scenarios
```

Antes, instale os pacotes opcionais já usados pelo harness, se ainda não estiverem disponíveis (`romdev-core-host` e `romdev-platform-snes`). A ROM `public/games/Super Metroid.sfc` também precisa estar presente localmente. Os estados/resultados são artefatos locais; não versione ROMs nem saves.

## Exportar um estado do player web

1. Abra a ROM no RetroPlay e carregue o ponto exato que deseja testar.
2. Com o player ativo, abra o DevTools do navegador → Console e execute:

```js
(async () => {
  const data = await window.EJS_emulator.gameManager.getState();
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'boss_exemplo.state' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
})();
```

3. Mova o arquivo baixado para `playtest/scenarios/` e escolha um prefixo de cenário:
   - `boss_*.state`: passa se houver observação de chefe e o HP agregado dos inimigos observados diminuir ou chegar a zero.
   - `door_*.state`: passa se `roomId` mudar ao menos uma vez.
   - `escape_*.state`: passa se `roomId` mudar ao menos uma vez e não houver morte durante os 90 segundos.

Os relatórios de cada execução ficam em `playtest/scenario-results/<nome>/`. O arquivo de estado bruto não deve ser adicionado ao Git.
