// Grava somente o canvas do jogo. Nenhum áudio ou dado é enviado pela rede.
export interface GameRecording {
  stop(): void;
  discard(): void;
}

export function startGameRecording(
  canvas: HTMLCanvasElement,
  onFinished: (video: Blob) => void,
  onError: (message: string) => void,
): GameRecording {
  if (typeof window.MediaRecorder !== 'function' || typeof canvas.captureStream !== 'function') {
    throw new Error('Este navegador não suporta gravação do jogo.');
  }
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder;
  const bitrate = Math.round(Math.min(8_000_000, Math.max(900_000,
    canvas.width * canvas.height * 30 * 0.13)));
  try {
    stream = canvas.captureStream(30);
    if (!stream.getVideoTracks().length) throw new Error('O navegador não disponibilizou vídeo do jogo.');
    const types = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    const mimeType = typeof window.MediaRecorder.isTypeSupported === 'function'
      ? types.find((type) => window.MediaRecorder.isTypeSupported(type)) : undefined;
    recorder = mimeType ? new window.MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate })
      : new window.MediaRecorder(stream, { videoBitsPerSecond: bitrate });
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    throw error;
  }
  const chunks: Blob[] = [];
  let discarded = false;
  let failed = false;
  const release = () => stream?.getTracks().forEach((track) => track.stop());
  recorder.ondataavailable = (event) => { if (!discarded && event.data.size) chunks.push(event.data); };
  recorder.onerror = () => {
    if (!discarded) { failed = true; onError('O navegador interrompeu a gravação.'); }
  };
  recorder.onstop = () => {
    release();
    if (discarded) return;
    const video = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || 'video/webm' });
    if (video.size) onFinished(video);
    else if (!failed) onError('A gravação ficou vazia. Tente novamente ou use outro navegador.');
  };
  try { recorder.start(1000); }
  catch (error) { release(); throw error; }
  return {
    stop() { if (recorder.state !== 'inactive') recorder.stop(); },
    discard() {
      discarded = true;
      chunks.length = 0;
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    },
  };
}
