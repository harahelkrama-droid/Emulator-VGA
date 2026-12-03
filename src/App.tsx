import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Gamepad2 } from 'lucide-react';
import { EmulatorPlayer } from './components/EmulatorPlayer';
import { GameDetailModal } from './components/GameDetailModal';
import type { GameItem } from './types/emulator';
import { prepareLocalRom, systemForGame, systemLabel, type GameSystem } from './lib/rom';

export default function App() {
  const [games, setGames] = useState<GameItem[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [modalGame, setModalGame] = useState<GameItem | null>(null);
  const [activeGame, setActiveGame] = useState<GameItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'library' | 'player'>('library');
  const [pendingArchive, setPendingArchive] = useState<File | null>(null);
  const [openingRom, setOpeningRom] = useState(false);
  const selectionRef = useRef(0);

  useEffect(() => () => {
    if (activeGame?.isLocalBlob) URL.revokeObjectURL(activeGame.file);
  }, [activeGame]);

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

  // Deep link: abrir direto no player com #active-player (testes/compartilhamento).
  useEffect(() => {
    if (loadingGames || activeGame || !games[0]) return;
    if (window.location.hash === '#active-player') {
      handleStartGame(games[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingGames, activeGame, games]);

  const handleOpenLocalRom = async (file: File | undefined, archiveSystem?: GameSystem) => {
    if (!file) return;
    if (/\.7z$/i.test(file.name) && !archiveSystem) {
      selectionRef.current++;
      setOpeningRom(false);
      setPendingArchive(file);
      return;
    }
    setPendingArchive(null);
    const selection = ++selectionRef.current;
    setOpeningRom(true);
    try {
      const prepared = await prepareLocalRom(file, archiveSystem);
      if (selection !== selectionRef.current) return;
      const localItem: GameItem = {
        title: prepared.fileName.replace(/\.[^.]+$/, ''),
        file: URL.createObjectURL(prepared.blob),
        fileName: prepared.fileName,
        system: prepared.system,
        saveKey: prepared.saveKey,
        description: 'ROM carregada diretamente do seu aparelho.',
        isLocalBlob: true,
      };
      setModalGame(null);
      setActiveGame(localItem);
      setActiveSection('player');
      window.setTimeout(() => {
        document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } catch (error) {
      if (selection === selectionRef.current) notify(error instanceof Error ? error.message : 'Não foi possível abrir a ROM.');
    } finally {
      if (selection === selectionRef.current) setOpeningRom(false);
    }
  };

  const handleStartGame = (game: GameItem) => {
    selectionRef.current++;
    setOpeningRom(false);
    setModalGame(null);
    setActiveGame(game);
    setActiveSection('player');
    window.setTimeout(() => {
      document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  return (
    <div className="min-h-dvh bg-[#090e1a] text-[#eef3fb]">
      <div className="mx-auto max-w-6xl px-4 pb-16 pt-4 sm:px-6">
        {/* Top Bar */}
        <header className="flex items-center justify-between gap-8 border-b border-[#24314a] pb-4">
          <a
            href="#biblioteca"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('library');
            }}
            className="flex shrink-0 items-center gap-2.5 text-lg font-extrabold tracking-tight text-[#eef3fb] whitespace-nowrap"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#6ee7b7] text-[#07151a]">
              <Gamepad2 className="h-4 w-4" />
            </span>
            RetroPlay
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#94a3bf] md:flex">
            <a
              href="#biblioteca"
              onClick={(e) => {
                e.preventDefault();
                setActiveSection('library');
                document.getElementById('biblioteca')?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#eef3fb] ${
                activeSection === 'library' ? 'text-[#eef3fb]' : ''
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
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#eef3fb] ${
                activeSection === 'player' ? 'text-[#eef3fb]' : ''
              }`}
            >
              Emulador
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl bg-[#6ee7b7] px-4 py-2 text-xs font-bold text-[#07151a] whitespace-nowrap transition-transform hover:brightness-105 active:scale-[0.98]">
              <FolderOpen className="h-4 w-4" />
              {openingRom ? 'Preparando ROM…' : 'Abrir ROM'}
              <input
                type="file"
                accept=".gba,.sfc,.smc,.zip,.7z,.fig,.swc,application/octet-stream,*/*"
                className="hidden"
                onChange={(e) => {
                  void handleOpenLocalRom(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </header>

        {/* Hero enxuto */}
        <section className="pt-8 pb-6">
          <h1 className="max-w-2xl text-balance text-3xl font-extrabold tracking-tight text-[#eef3fb] sm:text-5xl sm:leading-[1.06]">
            Emulador SNES e GBA no navegador.
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[#94a3bf] sm:text-base">
            Jogue no celular, notebook ou PC com teclado, controle de toque e save states salvos neste
            navegador. Inclui uma IA autônoma 100% interna — treina e joga em cima do EmulatorJS, sem
            backend e sem API externa. O controle manual sempre disponível.
          </p>
        </section>

        {/* Biblioteca */}
        <section id="biblioteca" className="pt-2">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-[#eef3fb]">Biblioteca</h2>
              <p className="text-xs text-[#94a3bf]">
                {loadingGames
                  ? 'Carregando catálogo…'
                  : `${games.length} ${games.length === 1 ? 'título disponível' : 'títulos disponíveis'} · GBA e SNES`}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
            {games.map((g) => (
              <button
                key={g.file}
                type="button"
                onClick={() => setModalGame(g)}
                className="group overflow-hidden rounded-2xl border border-[#24314a] bg-[#111827] text-left transition-transform duration-150 hover:-translate-y-1 hover:border-[#4b638f] focus-visible:outline-2 focus-visible:outline-[#6ee7b7]"
              >
                <div className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden bg-[#0c1322]">
                  {g.cover ? (
                    <>
                      <img
                        src={g.cover}
                        alt=""
                        aria-hidden="true"
                        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-md"
                      />
                      <img
                        src={g.cover}
                        alt={`Capa de ${g.title}`}
                        referrerPolicy="no-referrer"
                        className="relative z-10 max-h-full max-w-full object-contain"
                      />
                    </>
                  ) : (
                    <Gamepad2 className="h-8 w-8 text-[#94a3bf]" />
                  )}
                </div>
                <div className="p-3.5">
                  <div className="truncate text-sm font-bold text-[#eef3fb]">{g.title}</div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[#94a3bf]">
                    <span className="truncate">{systemLabel(systemForGame(g))}</span>
                    <span className="shrink-0 font-semibold text-[#6ee7b7]">Jogar</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Player ativo */}
        {activeGame && (
          <EmulatorPlayer
            key={activeGame.file}
            game={activeGame}
            onClose={() => {
              setActiveGame(null);
              setActiveSection('library');
            }}
            onNotify={notify}
          />
        )}
      </div>

      {pendingArchive && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true" aria-labelledby="archive-title">
          <div className="w-full max-w-md rounded-2xl border border-[#24314a] bg-[#111827] p-6">
            <h2 id="archive-title" className="text-lg font-bold">Qual sistema está dentro do 7z?</h2>
            <p className="mt-2 text-sm text-[#94a3bf]">Use um arquivo com apenas uma ROM e escolha o sistema correto.</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button className="rounded-lg bg-[#6ee7b7] px-4 py-2 text-sm font-bold text-[#07151a]" onClick={() => void handleOpenLocalRom(pendingArchive, 'gba')}>Game Boy Advance</button>
              <button className="rounded-lg bg-[#6ee7b7] px-4 py-2 text-sm font-bold text-[#07151a]" onClick={() => void handleOpenLocalRom(pendingArchive, 'snes')}>Super Nintendo</button>
              <button className="rounded-lg border border-[#24314a] px-4 py-2 text-sm" onClick={() => setPendingArchive(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      <GameDetailModal
        game={modalGame}
        onClose={() => setModalGame(null)}
        onPlay={handleStartGame}
      />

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
