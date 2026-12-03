import { useEffect, useMemo } from 'react';
import { sendGameInput } from '../lib/emulatorBridge';
import { createTouchPress } from '../lib/touchPress';
import type { GameKey } from '../types/emulator';

interface TouchButtonProps {
  label: string;
  controlKey: Exclude<GameKey, 'NONE'>;
  className?: string;
}

function TouchButton({ label, controlKey, className = '' }: TouchButtonProps) {
  const press = useMemo(() => createTouchPress((down) => sendGameInput(controlKey, down)), [controlKey]);
  useEffect(() => {
    const release = () => press.releaseAll();
    const onVisibilityChange = () => { if (document.hidden) release(); };
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      release();
    };
  }, [press]);
  return (
    <button
      type="button"
      aria-label={controlKey}
      className={`touch-control-button ${className}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* captura não suportada */ }
        press.press(e.pointerId);
      }}
      onPointerUp={(e) => {
        e.preventDefault();
        e.stopPropagation();
        press.release(e.pointerId);
        try { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ponteiro já liberado */ }
      }}
      onPointerCancel={(e) => press.release(e.pointerId)}
      onLostPointerCapture={(e) => press.release(e.pointerId)}
      onPointerLeave={(e) => {
        if (typeof e.currentTarget.hasPointerCapture !== 'function' || !e.currentTarget.hasPointerCapture(e.pointerId)) press.release(e.pointerId);
      }}
      onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press.press(-1); } }}
      onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); press.release(-1); } }}
    >
      {label}
    </button>
  );
}

/** Os controles em tela cheia são sobrepostos às bordas, sem interceptar o centro. */
export function TouchControls({ fullscreen = false }: { fullscreen?: boolean }) {
  return (
    <div className={fullscreen ? 'touch-pad touch-pad-fullscreen' : 'touch-pad touch-pad-inline'}
      aria-label="Controle de toque" onDoubleClick={(e) => e.stopPropagation()}>
      <div className="touch-pad-direction touch-pad-grid" role="group" aria-label="Direcional">
        <span /> <TouchButton label="▲" controlKey="UP" /> <span />
        <TouchButton label="◀" controlKey="LEFT" /> <span /> <TouchButton label="▶" controlKey="RIGHT" />
        <span /> <TouchButton label="▼" controlKey="DOWN" /> <span />
      </div>
      <div className="touch-pad-shoulder touch-pad-shoulder-left"><TouchButton label="L" controlKey="L" /></div>
      <div className="touch-pad-shoulder touch-pad-shoulder-right"><TouchButton label="R" controlKey="R" /></div>
      <div className="touch-pad-middle" role="group" aria-label="Start e Select">
        <TouchButton label="SELECT" controlKey="SELECT" className="touch-control-small" />
        <TouchButton label="START" controlKey="START" className="touch-control-small" />
      </div>
      <div className="touch-pad-actions touch-pad-grid" role="group" aria-label="Botões de ação">
        <span /> <TouchButton label="X" controlKey="X" /> <span />
        <TouchButton label="Y" controlKey="Y" /> <span /> <TouchButton label="A" controlKey="A" />
        <span /> <TouchButton label="B" controlKey="B" /> <span />
      </div>
    </div>
  );
}
