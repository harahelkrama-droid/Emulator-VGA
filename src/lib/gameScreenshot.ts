/** Captura um print da área do jogo, para enviar o momento exato à análise. */
export function captureGameScreenshot(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const finish = (blob: Blob | null) => {
      if (blob?.size) resolve(blob);
      else reject(new Error('Não foi possível montar o print do jogo.'));
    };
    try {
      const direct = () => canvas.toBlob(finish, 'image/png');
      direct();
    } catch {
      // Núcleos que usam contexto WebGL exigem copiar para um canvas 2D.
      try {
        const copy = document.createElement('canvas');
        copy.width = canvas.width; copy.height = canvas.height;
        const context = copy.getContext('2d');
        if (!context) { reject(new Error('Este navegador não permitiu copiar a imagem do jogo.')); return; }
        context.drawImage(canvas, 0, 0);
        copy.toBlob(finish, 'image/png');
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Falha ao capturar a imagem.'));
      }
    }
  });
}

export function screenshotFileName(now: Date): string {
  return `print-${now.toISOString().replace(/[:.]/g, '-')}.png`;
}
