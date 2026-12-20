import { useEffect, useState } from 'react';
import {
  ArrowDownRight,
  Bluetooth,
  Cpu,
  Download,
  FileArchive,
  FolderOpen,
  Gamepad2,
  Keyboard,
  Plane,
  Save,
  Sparkles,
} from 'lucide-react';
import { EmulatorPlayer } from './components/EmulatorPlayer';
import { GameDetailModal } from './components/GameDetailModal';
import { SkydiveMode } from './components/SkydiveMode';
import { escolher_jogo_aleatorio } from './lib/skydive';
import { loadStandaloneHtml } from './lib/githubExport';
import { buildExportCatalog } from './lib/exportCatalog';
import { buildZipArchive, type ZipFileEntry } from './lib/zipBuilder';
import type { GameItem } from './types/emulator';
import { toAssetUrl } from './lib/urls';

function formatSystem(file: string): string {
  return /\.gba$/i.test(file) ? 'Game Boy Advance' : 'Super Nintendo';
}

function formatRomExtension(file: string): string {
  return `.${file.split('.').pop()?.toUpperCase() ?? 'ROM'}`;
}

function isGameItem(value: unknown): value is GameItem {
  if (typeof value !== 'object' || value === null) return false;
  const game = value as Record<string, unknown>;
  return (
    typeof game.title === 'string' &&
    typeof game.file === 'string' &&
    (game.cover === undefined || typeof game.cover === 'string')
  );
}

// último jogo sorteado no SKYDIVE deste navegador (o arquivo memoria-do-projeto.json não é gravável pelo app)
const SKYDIVE_LAST_DRAW_KEY = 'retroplay:skydive:ultimo-jogo-sorteado';

function readLastSkydiveDraw(): string | null {
  try {
    return window.localStorage.getItem(SKYDIVE_LAST_DRAW_KEY);
  } catch {
    return null;
  }
}

function saveLastSkydiveDraw(title: string) {
  try {
    window.localStorage.setItem(SKYDIVE_LAST_DRAW_KEY, title);
  } catch {
    // armazenamento indisponível (modo privado): o sorteio continua funcionando
  }
}

function releaseLocalRom(game: GameItem | null) {
  if (game?.isLocalBlob && game.file.startsWith('blob:')) {
    URL.revokeObjectURL(game.file);
  }
}

export default function App() {
  const [games, setGames] = useState<GameItem[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [modalGame, setModalGame] = useState<GameItem | null>(null);
  const [activeGame, setActiveGame] = useState<GameItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'library' | 'player' | 'export'>('library');
  const [skydiveGame, setSkydiveGame] = useState<GameItem | null>(null);

  const notify = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2800);
  };

  useEffect(() => {
    fetch('./games.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data)) {
          setGames(data);
        }
      })
      .catch(() => {
        setGames([]);
      })
      .finally(() => setLoadingGames(false));
  }, []);

  const handleOpenLocalRom = (file: File | undefined) => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['gba', 'sfc'].includes(ext)) {
      notify('Formato inválido. Selecione um arquivo .gba ou .sfc.');
      return;
    }
    releaseLocalRom(activeGame);
    const blobUrl = URL.createObjectURL(file);
    const localItem: GameItem = {
      title: file.name.replace(/\.[^.]+$/, ''),
      file: blobUrl,
      description: 'ROM carregada diretamente do seu aparelho.',
      isLocalBlob: true,
      fileExt: ext,
      sizeBytes: file.size,
    };
    setModalGame(null);
    setActiveGame(localItem);
    setActiveSection('player');
    window.setTimeout(() => {
      document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const handleStartGame = (game: GameItem) => {
    releaseLocalRom(activeGame);
    setModalGame(null);
    setActiveGame(game);
    setActiveSection('player');
    window.setTimeout(() => {
      document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const handleStartSkydive = () => {
    if (games.length === 0) {
      notify('Nenhum jogo disponível para sortear.');
      return;
    }
    const titulo = escolher_jogo_aleatorio(
      games.map((game) => game.title),
      readLastSkydiveDraw(),
    );
    const sorteado = games.find((game) => game.title === titulo);
    if (!sorteado) return;
    saveLastSkydiveDraw(titulo);
    setModalGame(null);
    setSkydiveGame(sorteado);
  };

  const handleDownloadGitHubHtml = async () => {
    try {
      const { html, origin, light } = await loadStandaloneHtml();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'index.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(
        light
          ? `Gerado a partir da cópia leve (${origin}). Para o app completo, rode npm run build antes de exportar.`
          : `index.html standalone gerado (${Math.round(html.length / 1024)} KB, base: ${origin}).`,
      );
    } catch (error) {
      notify((error as Error).message || 'Não foi possível gerar o HTML standalone.');
    }
  };

  const handleDownloadGitHubZip = async () => {
    try {
      const staticFiles = [
        'atualizacoes.html',
        // Páginas institucionais e arquivos de transparência: o pacote exportado para o
        // GitHub Pages precisa chegar completo (filtros web verificam estes documentos).
        'privacidade.html',
        'termos.html',
        'contato.html',
        'robots.txt',
        'sitemap.xml',
        'manifest.webmanifest',
        'service-worker.js',
        'app-icon.svg',
      ];
      const { html, origin, light } = await loadStandaloneHtml();
      const entries: ZipFileEntry[] = [{ name: 'index.html', data: html }];

      const catalogResponse = await fetch('./games.json', { cache: 'no-store' });
      if (!catalogResponse.ok) {
        throw new Error(`Não foi possível ler games.json (HTTP ${catalogResponse.status}).`);
      }
      const catalogData: unknown = await catalogResponse.json();
      if (!Array.isArray(catalogData)) throw new Error('games.json não contém uma lista válida de jogos.');
      const catalogGames = catalogData.filter(isGameItem);
      if (catalogGames.length !== catalogData.length) {
        throw new Error('games.json contém entradas inválidas; corrija o catálogo antes de exportar.');
      }

      // O ZIP nunca embala ROM: a decisão do catálogo vem da embalagem, não do HEAD/GET do
      // host atual. ROM que responde 200 no site de origem não vira entrada do ZIP (senão o
      // pacote publicado num repositório novo quebra em 404 ao clicar no cartão).
      const { bundled, external } = buildExportCatalog(catalogGames, { romBundled: false });

      const fetchZipFile = async (name: string): Promise<ZipFileEntry | null> => {
        const response = await fetch(toAssetUrl(name), { cache: 'no-store' });
        if (!response.ok) return null;
        return { name, data: new Uint8Array(await response.arrayBuffer()) };
      };
      const fetchedStaticFiles = await Promise.all(staticFiles.map(fetchZipFile));
      for (const item of fetchedStaticFiles) {
        if (item) entries.push(item);
      }

      const coverPaths = Array.from(
        new Set(bundled.flatMap((game) => (game.cover ? [game.cover] : []))),
      );
      const fetchedCovers = await Promise.all(
        coverPaths.map(async (name) => ({ name, entry: await fetchZipFile(name) })),
      );
      const coverEntries = new Map<string, ZipFileEntry>();
      for (const { name, entry } of fetchedCovers) {
        if (!entry) continue;
        coverEntries.set(name, entry);
        entries.push(entry);
      }

      const gamesForZip = bundled.map((game) => {
        if (!game.cover || coverEntries.has(game.cover)) return game;
        const gameWithoutCover = { ...game };
        delete gameWithoutCover.cover;
        return gameWithoutCover;
      });
      entries.push({ name: 'games.json', data: JSON.stringify(gamesForZip, null, 2) });

      const zipBytes = buildZipArchive(entries);
      const zipCopy = new Uint8Array(zipBytes.length);
      zipCopy.set(zipBytes);
      const blob = new Blob([zipCopy], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Emulator-VGA-atualizado.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const externalNotice =
        external.length > 0
          ? ` ${external.length} jogo(s) ficaram de fora: o ZIP não embala ROM — publique os arquivos de games/ em separado ou use "Abrir ROM" no navegador.`
          : '';
      notify(
        light
          ? `${externalNotice}Pacote .zip com ${entries.length} arquivos, mas o index.html veio da cópia leve (${origin}). Rode npm run build para exportar o app completo.`
          : `${externalNotice}Pacote .zip gerado com ${entries.length} arquivos (base: ${origin}); games.json com ${gamesForZip.length} jogo(s).`,
      );
    } catch (error) {
      notify((error as Error).message || 'Não foi possível gerar o pacote .zip.');
    }
  };

  return (
    <div className="retro-page min-h-dvh text-[#eef3fb]">
      <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <header className="sticky top-0 z-30 -mx-4 mb-7 flex items-center justify-between gap-4 border-b border-white/10 bg-[#080d18]/85 px-4 py-3.5 backdrop-blur-xl sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <div className="flex shrink-0 flex-col">
            <a
              href="#biblioteca"
              onClick={(e) => {
                e.preventDefault();
                setActiveSection('library');
                document.getElementById('biblioteca')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className="flex items-center gap-3 text-lg font-extrabold tracking-tight text-[#eef3fb] whitespace-nowrap"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8df3d0] to-[#47b9a2] text-[#07151a] shadow-lg shadow-[#45c5a5]/20">
                <Gamepad2 className="h-5 w-5" />
              </span>
              <span>
                RetroPlay
                <span className="mt-0.5 block text-[9px] font-semibold uppercase tracking-[0.2em] text-[#8292aa]">
                  Arcade para fãs
                </span>
              </span>
            </a>
          </div>

          <nav className="hidden items-center gap-1 rounded-full border border-white/8 bg-white/[0.03] p-1 text-[13px] font-semibold text-[#9ba9bd] md:flex">
            <a
              href="#biblioteca"
              onClick={(e) => {
                e.preventDefault();
                setActiveSection('library');
                document.getElementById('biblioteca')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`whitespace-nowrap rounded-full px-4 py-2 transition-colors hover:text-white ${
                activeSection === 'library' ? 'bg-white/10 text-white' : ''
              }`}
            >
              Biblioteca
            </a>
            <a
              href="#active-player"
              onClick={(e) => {
                e.preventDefault();
                setActiveSection('player');
                if (!activeGame && games[0]) {
                  handleStartGame(games[0]);
                } else {
                  document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={`whitespace-nowrap rounded-full px-4 py-2 transition-colors hover:text-white ${
                activeSection === 'player' ? 'bg-white/10 text-white' : ''
              }`}
            >
              Emulador
            </a>
            <a
              href="#github-sync"
              onClick={(e) => {
                e.preventDefault();
                setActiveSection('export');
                document.getElementById('github-sync')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`whitespace-nowrap rounded-full px-4 py-2 transition-colors hover:text-white ${
                activeSection === 'export' ? 'bg-white/10 text-white' : ''
              }`}
            >
              Exportar
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <div
              title="Os save states ficam armazenados neste navegador e não são sincronizados com outros dispositivos."
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.035] px-3 text-xs font-semibold text-[#d3dbe6]"
            >
              <Save className="h-4 w-4 text-[#9af2d7]" />
              <span className="hidden sm:inline">Saves locais</span>
            </div>
            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-full border border-[#8df3d0]/25 bg-[#8df3d0]/10 px-4 py-2 text-xs font-bold text-[#a6f4dc] whitespace-nowrap transition-colors hover:border-[#8df3d0]/50 hover:bg-[#8df3d0]/15">
              <FolderOpen className="h-4 w-4" />
              Abrir ROM
              <input
                type="file"
                accept=".gba,.sfc"
                className="hidden"
                onChange={(e) => {
                  handleOpenLocalRom(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </header>

        <section className="retro-grid relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[#101827]/75 p-6 shadow-2xl shadow-black/30 sm:p-9 lg:p-12">
          <div className="pointer-events-none absolute -right-20 -top-32 -z-10 h-96 w-96 rounded-full bg-[#39c9a2]/15 blur-[100px]" />
          <div className="pointer-events-none absolute -bottom-36 left-1/3 -z-10 h-80 w-80 rounded-full bg-[#6d72ee]/10 blur-[100px]" />
          <div className="grid items-center gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
            <div className="relative z-10">
              <span className="inline-flex items-center gap-2 rounded-full border border-[#8df3d0]/20 bg-[#8df3d0]/[0.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-[#9be9d2]">
                <Sparkles className="h-3.5 w-3.5" />
                Uma nova forma de jogar retrô
              </span>
              <h1 className="mt-5 max-w-2xl text-balance text-4xl font-extrabold leading-[1.04] tracking-[-0.045em] text-white sm:text-5xl lg:text-6xl">
                Seus clássicos.
                <span className="mt-1 block bg-gradient-to-r from-[#9af2d7] via-[#80ded4] to-[#a5a9ff] bg-clip-text text-transparent">
                  Do seu jeito.
                </span>
              </h1>
              <p className="mt-5 max-w-xl text-sm leading-7 text-[#a1afc3] sm:text-base">
                Uma experiência feita para fãs: jogue títulos de Game Boy Advance e Super Nintendo direto no navegador,
                com teclado ou controle Bluetooth.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('library');
                    document.getElementById('biblioteca')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-5 text-sm font-bold text-[#071915] shadow-lg shadow-[#55d4b0]/15 transition-transform hover:-translate-y-0.5"
                >
                  Explorar biblioteca
                  <ArrowDownRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleStartSkydive}
                  disabled={loadingGames || games.length === 0}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-[#a5a9ff]/30 bg-[#a5a9ff]/10 px-5 text-sm font-bold text-[#d6d8ff] transition-colors hover:border-[#a5a9ff]/60 hover:bg-[#a5a9ff]/15 disabled:opacity-50"
                >
                  <Plane className="h-4 w-4" />
                  SKYDIVE: sortear jogo
                </button>
                <span className="inline-flex items-center gap-2 px-2 text-xs font-medium text-[#8796ad]">
                  <Keyboard className="h-4 w-4 text-[#a5a9ff]" />
                  Teclado
                  <span className="text-[#4d5a70]">/</span>
                  <Bluetooth className="h-4 w-4 text-[#a5a9ff]" />
                  Bluetooth
                </span>
              </div>
              <div className="mt-9 flex flex-wrap gap-2">
                {['Game Boy Advance', 'Super Nintendo', 'Sem instalação'].map((feature) => (
                  <span
                    key={feature}
                    className="rounded-full border border-white/[0.08] bg-white/[0.035] px-3 py-1.5 text-[11px] font-medium text-[#a7b3c5]"
                  >
                    {feature}
                  </span>
                ))}
              </div>
            </div>

            <div className="relative mx-auto w-full max-w-[480px]">
              <div className="absolute -inset-4 rounded-[2rem] bg-gradient-to-br from-[#76e6c6]/10 to-[#777cf6]/10 blur-2xl" />
              <div className="relative overflow-hidden rounded-[1.65rem] border border-white/10 bg-[#0a101d] p-3 shadow-2xl shadow-black/40">
                <div className="flex items-center justify-between px-2 pb-3 pt-1">
                  <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8796ad]">
                    <Cpu className="h-3.5 w-3.5 text-[#8de8ce]" />
                    RetroPlay player
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#8df3d0]/[0.08] px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-[#8df3d0]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#8df3d0]" />
                    Pronto
                  </span>
                </div>
                <div className="relative aspect-[1.38] overflow-hidden rounded-[1.2rem] border border-white/10 bg-[radial-gradient(ellipse_at_55%_20%,rgba(83,116,157,.42),transparent_58%),linear-gradient(145deg,#17263a,#0b1220_70%)]">
                  {games[0]?.cover && (
                    <img
                      src={toAssetUrl(games[0].cover)}
                      alt=""
                      aria-hidden="true"
                      className="absolute inset-0 h-full w-full object-cover opacity-45 mix-blend-screen"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#070b13] via-[#070b13]/15 to-transparent" />
                  <div className="absolute left-5 top-5 flex items-center gap-2 rounded-full border border-white/15 bg-black/25 px-3 py-1.5 text-[9px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-md">
                    <Gamepad2 className="h-3.5 w-3.5 text-[#9af2d7]" />
                    16-bit library
                  </div>
                  <div className="absolute inset-x-5 bottom-5 flex items-end justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-[#9af2d7]">
                        {games[0] ? formatSystem(games[0].file) : 'Sua próxima aventura'}
                      </p>
                      <h2 className="mt-1 truncate text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                        {games[0]?.title ?? 'Jogue seus clássicos'}
                      </h2>
                    </div>
                    {games[0] && (
                      <button
                        type="button"
                        aria-label={`Ver detalhes de ${games[0].title}`}
                        onClick={() => setModalGame(games[0])}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#9af2d7] text-[#081a16] transition-transform hover:scale-105"
                      >
                        <ArrowDownRight className="h-5 w-5 -rotate-45" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-3 divide-x divide-white/[0.08] px-1 pb-1 pt-4 text-center">
                  <div>
                    <p className="text-sm font-extrabold text-white">GBA</p>
                    <p className="mt-0.5 text-[9px] font-medium uppercase tracking-wider text-[#76859a]">Game Boy</p>
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-white">SNES</p>
                    <p className="mt-0.5 text-[9px] font-medium uppercase tracking-wider text-[#76859a]">16-bit</p>
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-white">Seu jeito</p>
                    <p className="mt-0.5 text-[9px] font-medium uppercase tracking-wider text-[#76859a]">Controles</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="biblioteca" className="scroll-mt-24 pt-14 sm:pt-16">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[#83dfc6]">Escolha sua aventura</p>
              <h2 className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">Biblioteca de jogos</h2>
              <p className="mt-1.5 text-sm text-[#8d9bb0]">
                {loadingGames
                  ? 'Carregando catálogo…'
                  : `${games.length} ${games.length === 1 ? 'jogo disponível' : 'jogos disponíveis'} para GBA e SNES`}
              </p>
            </div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.035] px-3.5 py-2 text-[11px] font-semibold text-[#9ba9bd]">
              <Gamepad2 className="h-4 w-4 text-[#8de8ce]" />
              Toque em um jogo para ver detalhes
            </span>
          </div>

          {loadingGames ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 4 }, (_, index) => (
                <div
                  key={index}
                  className="aspect-[0.82] animate-pulse rounded-3xl border border-white/[0.07] bg-white/[0.035]"
                />
              ))}
            </div>
          ) : games.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-white/[0.025] px-6 py-12 text-center">
              <Gamepad2 className="mx-auto h-9 w-9 text-[#8191a8]" />
              <h3 className="mt-4 text-lg font-bold text-white">Sua biblioteca está pronta para receber jogos</h3>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#8d9bb0]">
                Abra uma ROM .gba ou .sfc do seu dispositivo para começar a jogar.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {games.map((g) => (
                <button
                  key={g.file}
                  type="button"
                  onClick={() => setModalGame(g)}
                  className="group relative overflow-hidden rounded-3xl border border-white/[0.09] bg-[#101827]/80 text-left shadow-lg shadow-black/10 transition-all duration-300 hover:-translate-y-1 hover:border-[#8df3d0]/35 hover:shadow-xl hover:shadow-[#40c5a3]/[0.08] focus-visible:outline-2 focus-visible:outline-[#8df3d0]"
                >
                  <div className="relative aspect-[0.82] overflow-hidden bg-[radial-gradient(ellipse_at_50%_35%,rgba(70,105,135,.4),transparent_65%),#0b1220]">
                    {g.cover ? (
                      <>
                        <img
                          src={toAssetUrl(g.cover)}
                          alt=""
                          aria-hidden="true"
                          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-2xl"
                        />
                        <img
                          src={toAssetUrl(g.cover)}
                          alt={`Capa de ${g.title}`}
                          referrerPolicy="no-referrer"
                          className="relative z-10 h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                        />
                      </>
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Gamepad2 className="h-12 w-12 text-[#71839d]" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-[#09101b] via-transparent to-black/20" />
                    <span className="absolute left-3 top-3 rounded-full border border-white/15 bg-[#070b14]/65 px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.12em] text-white/90 backdrop-blur-md">
                      {formatSystem(g.file)}
                    </span>
                    <span className="absolute bottom-3 left-3 rounded-full bg-[#8df3d0]/10 px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.12em] text-[#a5f2dc] backdrop-blur-md">
                      {formatRomExtension(g.file)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3.5 py-3.5 sm:px-4">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-bold text-white">{g.title}</h3>
                      <p className="mt-1 truncate text-[11px] text-[#8392a8]">
                        {g.description || 'Pronto para jogar'}
                      </p>
                    </div>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#9af2d7] transition-colors group-hover:border-[#8df3d0]/30 group-hover:bg-[#8df3d0]/10">
                      <ArrowDownRight className="h-4 w-4 -rotate-45" />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Player ativo */}
        {activeGame && (
          <EmulatorPlayer
            game={activeGame}
            onClose={() => {
              releaseLocalRom(activeGame);
              setActiveGame(null);
              setActiveSection('library');
            }}
            onNotify={notify}
          />
        )}

        {/* Exportar para o repositório GitHub */}
        <section
          id="github-sync"
          className="mt-16 flex flex-wrap items-center justify-between gap-5 rounded-3xl border border-white/[0.09] bg-[#101827]/75 p-6 shadow-xl shadow-black/15 sm:p-8"
        >
          <div className="max-w-2xl">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-[#83dfc6]">Leve seu projeto com você</p>
            <h2 className="text-xl font-extrabold tracking-tight text-white">Publique no GitHub Pages</h2>
            <p className="mt-2 text-sm leading-6 text-[#8d9bb0]">
              Baixe o pacote <code className="font-mono-data text-[#eef3fb]">.zip</code> para atualizar <code className="font-mono-data text-[#eef3fb]">harahelkrama-droid/Emulator-VGA</code>. Ele inclui os arquivos do app e as capas do <code className="font-mono-data text-[#eef3fb]">games.json</code>; o catálogo exportado mantém apenas jogos cuja ROM existe em <code className="font-mono-data text-[#eef3fb]">games/</code>. As ROMs não são incluídas no ZIP e devem ser enviadas separadamente se houver autorização.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleDownloadGitHubZip}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-5 py-2.5 text-xs font-bold text-[#071915] whitespace-nowrap transition-transform hover:-translate-y-0.5"
            >
              <FileArchive className="h-4 w-4" />
              Baixar .zip p/ GitHub
            </button>
            <button
              type="button"
              onClick={handleDownloadGitHubHtml}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-5 py-2.5 text-xs font-bold text-[#d3dbe6] whitespace-nowrap transition-colors hover:border-white/20 hover:bg-white/[0.07] hover:text-white"
            >
              <Download className="h-4 w-4" />
              Só index.html
            </button>
          </div>
        </section>

        {/* Rodapé institucional: links visíveis para as páginas de transparência
            (Política de Privacidade, Termos, Contato) — sinais de legitimidade para
            usuários e para robôs de categorização de filtros web. */}
        <footer className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[#24314a] pt-6 text-xs text-[#94a3bf]">
          <p>
            © {new Date().getFullYear()} RetroPlay — Emulador com IA local. Projeto de código aberto.
          </p>
          <nav className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href="./privacidade.html" className="transition-colors hover:text-[#6ee7b7]">
              Política de Privacidade
            </a>
            <a href="./termos.html" className="transition-colors hover:text-[#6ee7b7]">
              Termos de Uso
            </a>
            <a href="./contato.html" className="transition-colors hover:text-[#6ee7b7]">
              Contato
            </a>
            <a href="./atualizacoes.html" className="transition-colors hover:text-[#6ee7b7]">
              Atualizações
            </a>
            <a
              href="https://github.com/harahelkrama-droid/Emulator-VGA"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#6ee7b7]"
            >
              Código-fonte
            </a>
          </nav>
        </footer>
      </div>

      <GameDetailModal
        game={modalGame}
        onClose={() => setModalGame(null)}
        onPlay={handleStartGame}
      />

      {skydiveGame && (
        <SkydiveMode
          game={skydiveGame}
          onAbort={() => setSkydiveGame(null)}
          onLanded={() => {
            const sorteado = skydiveGame;
            setSkydiveGame(null);
            handleStartGame(sorteado);
          }}
        />
      )}

      {toastMsg && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-[#24314a] bg-[#172033] px-4 py-2.5 text-xs font-semibold text-[#eef3fb] shadow-lg"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
