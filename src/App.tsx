import { useEffect, useState } from 'react';
import { Bot, FolderOpen, Gamepad2 } from 'lucide-react';
import { EmulatorPlayer } from './components/EmulatorPlayer';
import { GameDetailModal } from './components/GameDetailModal';
import { loadColabUrl } from './lib/colabUrlStore';
import type { GameItem } from './types/emulator';

function formatSystem(file: string): string {
  return /\.gba$/i.test(file) ? 'Game Boy Advance' : 'Super Nintendo';
}

export default function App() {
  const [games, setGames] = useState<GameItem[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [modalGame, setModalGame] = useState<GameItem | null>(null);
  const [activeGame, setActiveGame] = useState<GameItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<'library' | 'player'>('library');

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

  // Deep link: abrir direto no player com #active-player (testes/compartilhamento)
  // OU #colab=<url> (link gerado pelo notebook do Colab). O player montado
  // pelo #colab lê o hash e conecta à IA Colab sozinho.
  useEffect(() => {
    if (loadingGames || activeGame || !games[0]) return;
    const hash = window.location.hash;
    if (hash === '#active-player' || hash.startsWith('#colab=')) {
      handleStartGame(games[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingGames, activeGame, games]);

  const handleOpenLocalRom = (file: File | undefined) => {
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['gba', 'sfc', 'smc'].includes(ext)) {
      notify('Formato inválido. Selecione um arquivo .gba, .sfc ou .smc.');
      return;
    }
    const blobUrl = URL.createObjectURL(file);
    const localItem: GameItem = {
      title: file.name.replace(/\.[^.]+$/, ''),
      file: blobUrl,
      description: 'ROM carregada diretamente do seu aparelho.',
      isLocalBlob: true,
    };
    setModalGame(null);
    setActiveGame(localItem);
    setActiveSection('player');
    window.setTimeout(() => {
      document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const handleStartGame = (game: GameItem) => {
    setModalGame(null);
    setActiveGame(game);
    setActiveSection('player');
    window.setTimeout(() => {
      document.getElementById('active-player')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // Botão "Jogar com IA": 1 clique conecta ao Colab (URL salva) e entra em tela cheia.
  const handlePlayWithAi = () => {
    const url = loadColabUrl();
    if (!url) {
      notify('Configure a URL do Colab primeiro: abra um jogo → "IA Jogar (Colab)" → cole a URL → "Salvar URL".');
      return;
    }
    const game = games[0];
    if (!game) {
      notify('Adicione uma ROM para jogar com a IA.');
      return;
    }
    // O player lê o hash #colab=<url> e ativa a IA sozinho (com tela cheia).
    window.location.hash = `#colab=${encodeURIComponent(url)}`;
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
            <button
              type="button"
              onClick={handlePlayWithAi}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#6ee7b7]/50 bg-[#6ee7b7]/10 px-4 py-2 text-xs font-bold text-[#6ee7b7] whitespace-nowrap transition-transform hover:brightness-110 active:scale-[0.98]"
            >
              <Bot className="h-4 w-4" />
              Jogar com IA
            </button>
            <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl bg-[#6ee7b7] px-4 py-2 text-xs font-bold text-[#07151a] whitespace-nowrap transition-transform hover:brightness-105 active:scale-[0.98]">
              <FolderOpen className="h-4 w-4" />
              Abrir ROM
              <input
                type="file"
                accept=".gba,.sfc,.smc"
                className="hidden"
                onChange={(e) => {
                  handleOpenLocalRom(e.target.files?.[0]);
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
            navegador. Sem dependências de API e sem jogador automático — é você no controle.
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
                    <span className="truncate">{formatSystem(g.file)}</span>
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
            game={activeGame}
            onClose={() => {
              setActiveGame(null);
              setActiveSection('library');
            }}
            onNotify={notify}
          />
        )}
      </div>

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
