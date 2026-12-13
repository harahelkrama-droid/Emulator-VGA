import { Gamepad2, Play, X } from 'lucide-react';
import type { GameItem } from '../types/emulator';
import { toAssetUrl } from '../lib/urls';

interface GameDetailModalProps {
  game: GameItem | null;
  onClose: () => void;
  onPlay: (game: GameItem) => void;
}

function getSystemLabel(file: string): string {
  return /\.gba$/i.test(file) ? 'Game Boy Advance' : 'Super Nintendo';
}

export function GameDetailModal({ game, onClose, onPlay }: GameDetailModalProps) {
  if (!game) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-[#03060c]/80 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-3xl overflow-hidden rounded-[1.75rem] border border-white/10 bg-[#0e1624] shadow-2xl shadow-black/60">
        <div className="absolute right-4 top-4 z-20">
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar detalhes"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#070b14]/55 text-white/75 backdrop-blur-md transition-colors hover:border-white/30 hover:bg-[#070b14]/85 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-0 md:grid-cols-[1.05fr_0.95fr]">
          <div className="relative flex aspect-[1.2] w-full items-center justify-center overflow-hidden bg-[radial-gradient(ellipse_at_55%_25%,rgba(83,116,157,.42),transparent_58%),linear-gradient(145deg,#17263a,#0b1220_70%)] md:aspect-auto md:min-h-[380px]">
            {game.cover ? (
              <>
                <img
                  src={toAssetUrl(game.cover)}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full scale-110 object-cover opacity-45 blur-2xl"
                />
                <img
                  src={toAssetUrl(game.cover)}
                  alt={`Capa de ${game.title}`}
                  referrerPolicy="no-referrer"
                  className="relative z-10 h-full w-full object-cover"
                />
              </>
            ) : (
              <span className="flex h-24 w-24 items-center justify-center rounded-3xl border border-white/10 bg-white/[0.04] text-[#9af2d7]">
                <Gamepad2 className="h-10 w-10" />
              </span>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[#09101b]/75 via-transparent to-black/20" />
            <span className="absolute bottom-5 left-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-white/85 backdrop-blur-md">
              <span className="h-1.5 w-1.5 rounded-full bg-[#8df3d0]" />
              Pronto para jogar
            </span>
          </div>

          <div className="flex flex-col justify-center p-6 sm:p-8">
            <div className="inline-flex w-fit items-center gap-2 rounded-full border border-[#8df3d0]/20 bg-[#8df3d0]/[0.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#9be9d2]">
              {getSystemLabel(game.file)}
              <span className="h-1 w-1 rounded-full bg-[#79dbc1]" />
              {game.file.split('.').pop()?.toUpperCase()}
            </div>
            <h2 id="detail-modal-title" className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              {game.title}
            </h2>
            <p className="mt-3 text-sm leading-7 text-[#9ba9bd]">
              {game.description || 'Pronto para jogar no celular, notebook ou PC com teclado, gamepad Bluetooth ou touch.'}
            </p>

            <div className="mt-6 flex flex-wrap gap-2">
              <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-3 py-1.5 text-[10px] font-semibold text-[#aab6c8]">
                Teclado
              </span>
              <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-3 py-1.5 text-[10px] font-semibold text-[#aab6c8]">
                Controle Bluetooth
              </span>
            </div>
            <div className="mt-8 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => onPlay(game)}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-6 py-2.5 text-sm font-bold text-[#071915] shadow-lg shadow-[#55d4b0]/15 transition-transform hover:-translate-y-0.5"
              >
                <Play className="h-4 w-4 fill-current" />
                Jogar agora
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[48px] items-center rounded-full border border-white/10 bg-white/[0.04] px-5 py-2.5 text-sm font-semibold text-[#c2ccda] transition-colors hover:border-white/20 hover:bg-white/[0.07] hover:text-white"
              >
                Voltar à biblioteca
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
