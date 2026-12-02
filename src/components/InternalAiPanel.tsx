import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Gauge,
  Cpu,
  Heart,
  Crosshair,
  Activity,
  Save,
  Download,
  Upload,
  Trash2,
} from 'lucide-react';
import type { AiController, AiControllerStatus } from '../lib/aiController';

interface InternalAiPanelProps {
  controller: AiController;
  onNotify: (msg: string) => void;
  onStop: () => void;
}

const SCREEN_LABEL: Record<string, string> = {
  boot: 'Boot',
  title: 'Título',
  'menu-list': 'Menu',
  cutscene: 'Cutscene',
  game: 'Jogo',
  inativo: '—',
};

const PHASE_LABEL: Record<string, string> = {
  slot: 'slot',
  language: 'idioma',
  option: 'opções',
  start: 'iniciar',
  sweep: 'varredura',
  inativo: '—',
};

const RADAR_LEGEND: Record<string, string> = {
  '#': 'solido',
  D: 'porta',
  '^': 'poço',
  c: 'crumble',
  s: 'tiro',
  b: 'bomb',
  '.': 'vazio',
  '·': 'fora da sala',
  P: 'Samus',
  o: 'caminho',
  E: 'inimigo',
  B: 'chefe',
};

export function InternalAiPanel({ controller, onNotify, onStop }: InternalAiPanelProps) {
  const [status, setStatus] = useState<AiControllerStatus>(controller.getStatus());
  const visionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Poll do status (~4 Hz) para telemetria leve.
  useEffect(() => {
    const id = window.setInterval(() => {
      setStatus(controller.getStatus());
    }, 250);
    return () => window.clearInterval(id);
  }, [controller]);

  // Renderiza a preview da visão (64x48) em um canvas estilizado.
  useEffect(() => {
    const canvas = visionCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const vision = controller.getLastVision();
    if (vision && vision.previewPixels) {
      const px = vision.previewPixels;
      const img = new ImageData(new Uint8ClampedArray(px), 64, 48);
      ctx.putImageData(img, 0, 0);
    } else {
      ctx.fillStyle = '#0b1120';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#3c5078';
      ctx.fillRect(0, 0, canvas.width, 6);
    }
  }, [status.fps, status.action, controller]);

  const handleMode = (mode: 'train' | 'play') => {
    controller.setMode(mode);
    onNotify(mode === 'train' ? 'Modo Treino ativado (explorar + aprender).' : 'Modo Jogo ativado (play).');
  };

  const handleToggleTurbo = () => {
    controller.setTurbo(!status.turbo);
  };

  const handleToggleAutoMenu = () => {
    controller.setAutoMenu(!status.autoMenu);
  };

  const handleDifficulty = (difficulty: 'easy' | 'normal') => {
    controller.setDifficulty(difficulty);
    onNotify(
      difficulty === 'easy'
        ? 'Dificuldade da IA: 2º modo (Fácil).'
        : 'Dificuldade da IA: 3º modo (Normal).',
    );
  };

  const handleReset = () => {
    controller.reset();
    onNotify('IA reiniciada. Save State local preservado.');
  };

  const handleExport = () => {
    try {
      const json = controller.exportJSON();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `retroplay-brain-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('Peso da IA exportados.');
    } catch {
      onNotify('Falha ao exportar.');
    }
  };

  const handleImport = () => {
    importInputRef.current?.click();
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      if (controller.importJSON(text)) {
        onNotify('Peso da IA importados.');
      } else {
        onNotify('Arquivo inválido para a IA.');
      }
    } catch {
      onNotify('Falha ao importar.');
    }
  };

  const scene = controller.getLastScene();
  const events = controller.getRecentEvents();
  const stats = controller.getEpisodeStats();

  return (
    <div className="space-y-3">
      {/* Status principal */}
      <div className="rounded-xl border border-[#24314a] bg-[#111827] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-[#eef3fb]">
            <Bot className="h-4 w-4 text-[#6ee7b7]" />
            IA Interna (Navegador)
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              status.running ? 'bg-[#6ee7b7] text-[#07151a]' : 'bg-[#3c5078] text-[#eef3fb]'
            }`}
          >
            {status.running ? 'Ativa' : 'Pausada'}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
          <Metric icon={<Gauge className="h-3.5 w-3.5" />} label="FPS" value={String(status.fps)} />
          <Metric icon={<Cpu className="h-3.5 w-3.5" />} label="Ação" value={status.action || '—'} />
          <Metric icon={<Heart className="h-3.5 w-3.5" />} label="Vida" value={`${status.health}/${status.maxHealth}`} />
          <Metric icon={<Crosshair className="h-3.5 w-3.5" />} label="Chefe" value={status.bossHp ? String(status.bossHp) : '—'} />
          <Metric label="Sala" value={String(status.roomId)} />
          <Metric label="Estado" value={String(status.gameState)} />
          <Metric label="Missiles" value={String(status.missiles)} />
          <Metric label="Recompensa" value={String(Math.round(stats.reward))} />
          <Metric label="Movimento" value={`${status.momentum}px`} />
          <Metric label="Parado" value={`${status.stuckTicks}t`} />
          <Metric label="Memória" value={String(status.memory)} />
          <Metric label="Tiles" value={String(status.learnedTiles)} />
          <Metric label="Salas" value={String(status.roomsSeen)} />
          <Metric label="Tela" value={SCREEN_LABEL[status.screen] ?? status.screen} />
          <Metric
            label="Auto-menu"
            value={status.menuPhase === 'inativo' ? '—' : PHASE_LABEL[status.menuPhase]}
          />
          <Metric
            label="Item"
            value={status.menuSelected >= 0 ? `${status.menuSelected + 1}${status.menuItems ? `/${status.menuItems}` : ''}` : '—'}
          />
          <Metric label="Idioma" value={status.menuLanguage ?? '—'} />
          <Metric label="Modo" value={status.menuMode ?? '—'} />
        </div>
        <p className="mt-2 text-[11px] text-[#94a3bf]">
          {status.summary}
          {status.menuTarget ? ` · alvo: ${status.menuTarget}` : ''}
          {status.visionOnly && status.running ? ' · modo visão (sem WRAM)' : ''}
        </p>
      </div>

      <div className="rounded-xl border border-[#24314a] bg-[#111827] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-semibold text-[#eef3fb]">Dificuldade no menu</div>
            <div className="text-[10px] text-[#94a3bf]">Português fixo · Hard nunca é selecionado</div>
          </div>
          <div className="flex gap-1 rounded-lg bg-[#0b1120] p-1">
            <button
              type="button"
              onClick={() => handleDifficulty('easy')}
              className={`min-h-[32px] rounded-md px-3 text-[11px] font-bold whitespace-nowrap transition-colors ${
                status.difficulty === 'easy'
                  ? 'bg-[#6ee7b7] text-[#07151a]'
                  : 'text-[#94a3bf] hover:text-[#eef3fb]'
              }`}
            >
              2º Fácil
            </button>
            <button
              type="button"
              onClick={() => handleDifficulty('normal')}
              className={`min-h-[32px] rounded-md px-3 text-[11px] font-bold whitespace-nowrap transition-colors ${
                status.difficulty === 'normal'
                  ? 'bg-[#6ee7b7] text-[#07151a]'
                  : 'text-[#94a3bf] hover:text-[#eef3fb]'
              }`}
            >
              3º Normal
            </button>
          </div>
        </div>
      </div>

      {/* Controles: modos + turbo + menu automático */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => (status.running ? controller.stop() : controller.start())}
          className="min-h-[38px] flex-1 rounded-lg bg-[#6ee7b7] px-3 text-xs font-bold text-[#07151a] whitespace-nowrap transition-transform hover:brightness-105 active:scale-[0.98]"
        >
          {status.running ? 'Pausar IA' : 'Iniciar IA'}
        </button>
        <button
          type="button"
          onClick={onStop}
          className="min-h-[38px] rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap"
        >
          Jogar manual
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => handleMode(status.mode === 'train' ? 'play' : 'train')}
          className={`min-h-[36px] rounded-lg border px-3 text-xs font-semibold whitespace-nowrap ${
            status.mode === 'train'
              ? 'border-[#6ee7b7] bg-[#6ee7b7] text-[#07151a]'
              : 'border-[#24314a] bg-[#172033] text-[#eef3fb]'
          }`}
        >
          Modo {status.mode === 'train' ? 'Treino' : 'Jogo'}
        </button>
        <CheckToggle label="Turbo 4×" checked={status.turbo} onChange={handleToggleTurbo} />
        <CheckToggle label="Menu automático" checked={status.autoMenu} onChange={handleToggleAutoMenu} />
      </div>

      {/* Visão 64x48 + Radar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-[#24314a] bg-[#111827] p-2.5">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#94a3bf]">Visão (64×48)</div>
          <div className="flex items-center justify-center rounded-md bg-black">
            <canvas
              ref={visionCanvasRef}
              width={64}
              height={48}
              className="aspect-[4/3] w-full max-w-[192px] image-pixelated rounded-sm border border-[#24314a]"
            />
          </div>
          <div className="mt-1.5 text-center text-[9px] text-[#94a3bf]">
            ciano cenário · menta movimento · âmbar ameaça · branco Samus
          </div>
        </div>

        <div className="rounded-xl border border-[#24314a] bg-[#111827] p-2.5 sm:col-span-1">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#94a3bf]">Radar</div>
          <div className="mx-auto w-fit overflow-hidden rounded-md bg-black p-1">
            <div
              className="grid gap-px font-mono-data text-[9px] leading-none"
              style={{ gridTemplateColumns: 'repeat(15, 10px)' }}
            >
              {scene?.radarCells?.map((c, i) => (
                <div
                  key={i}
                  className={`flex h-[10px] w-[10px] items-center justify-center font-bold ${
                    c === 'P'
                      ? 'bg-[#eef3fb] text-[#07151a]'
                      : c === 'B'
                        ? 'text-[#f59a3a]'
                        : c === 'E'
                          ? 'text-[#f87171]'
                          : c === 'o'
                            ? 'text-[#6ee7b7]'
                            : c === '·'
                              ? 'text-[#24314a]'
                              : c === '#'
                                ? 'text-[#94a3bf]'
                                : 'text-[#6ee7b7]'
                  }`}
                  title={`${c}: ${RADAR_LEGEND[c] ?? ''}`}
                >
                  {c}
                </div>
              ))}
              {scene && !scene.radarCells.length && <div className="text-[#94a3bf]">—</div>}
            </div>
          </div>
          <div className="mt-1.5 text-center text-[9px] text-[#94a3bf]">
            P Samus · o caminho · E inimigo · B chefe
          </div>
        </div>

        <div className="rounded-xl border border-[#24314a] bg-[#111827] p-2.5">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#94a3bf]">
            Telemetria
          </div>
          <div className="space-y-1 text-[11px]">
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Passos</span>
              <span className="font-mono-data text-[#eef3fb]">{stats.steps}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Caminho</span>
              <span className="font-mono-data text-[#eef3fb]">
                {scene?.hasPath ? `${scene.pathLength}t` : '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Recompensa</span>
              <span className="font-mono-data text-[#eef3fb]">{Math.round(stats.reward)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Épsilon</span>
              <span className="font-mono-data text-[#eef3fb]">{status.epsilon.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Agressividade</span>
              <span className="font-mono-data text-[#eef3fb]">{status.aggression.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Treinos</span>
              <span className="font-mono-data text-[#eef3fb]">{status.trainSteps}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#94a3bf]">Melhor episódio</span>
              <span className="font-mono-data text-[#eef3fb]">{status.bestReward}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Sliders de parâmetros */}
      <div className="space-y-2 rounded-xl border border-[#24314a] bg-[#111827] p-3">
        <Slider
          label="Épsilon (exploração)"
          value={status.epsilon}
          min={0}
          max={0.5}
          step={0.01}
          onChange={(v) => controller.setEpsilon(v)}
        />
        <Slider
          label="Agressividade (combate)"
          value={status.aggression}
          min={0}
          max={1}
          step={0.05}
          onChange={(v) => controller.setAggression(v)}
        />
      </div>

      {/* Eventos recentes + Q-table */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-[#24314a] bg-[#111827] p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[#eef3fb]">
            <Activity className="h-3.5 w-3.5" />
            Eventos recentes
          </div>
          <div className="space-y-0.5 font-mono-data text-[10px] text-[#94a3bf]">
            {events.length === 0 && <div>—</div>}
            {events.slice(-8).map((ev, i) => (
              <div key={i} className="flex justify-between">
                <span className={ev.reward >= 0 ? 'text-[#6ee7b7]' : 'text-[#fca5a5]'}>{ev.kind}</span>
                <span>{ev.reward}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-[#24314a] bg-[#111827] p-3">
          <div className="mb-1.5 text-[11px] font-semibold text-[#eef3fb]">Top Q-value</div>
          <div className="space-y-0.5 font-mono-data text-[10px] text-[#94a3bf]">
            {stats.topQ.length === 0 && <div>—</div>}
            {stats.topQ.map((q, i) => (
              <div key={i} className="flex justify-between">
                <span>ação {q.action}</span>
                <span className="text-[#6ee7b7]">{q.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Persistência */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleReset}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Reset IA
        </button>
        <button
          type="button"
          onClick={handleExport}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap"
        >
          <Download className="h-3.5 w-3.5" />
          Exportar
        </button>
        <button
          type="button"
          onClick={handleImport}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap"
        >
          <Upload className="h-3.5 w-3.5" />
          Importar
        </button>
        <button
          type="button"
          onClick={() => {
            void controller.saveBrain();
            onNotify('Peso da IA salvos neste navegador.');
          }}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap"
        >
          <Save className="h-3.5 w-3.5" />
          Salvar rede
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            void handleImportFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      <p className="text-[10px] text-[#94a3bf]">
        IA 100% interna: treina e joga em cima do EmulatorJS no navegador. Sem backend, sem API externa.
      </p>
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg bg-[#172033] px-2 py-1.5">
      <div className="flex items-center gap-1 text-[#94a3bf]">
        {icon}
        <span>{label}</span>
      </div>
      <div className="font-mono-data text-[#eef3fb]">{value}</div>
    </div>
  );
}

function CheckToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="inline-flex min-h-[36px] cursor-pointer select-none items-center gap-2 rounded-lg border border-[#24314a] bg-[#172033] px-3 text-xs font-semibold text-[#eef3fb] whitespace-nowrap">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="h-3.5 w-3.5 accent-[#6ee7b7]"
      />
      {label}
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="text-[#94a3bf]">{label}</span>
        <span className="font-mono-data text-[#eef3fb]">{value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-[#6ee7b7]"
      />
    </label>
  );
}
