// Persistência da URL pública do servidor Colab no navegador (localStorage),
// para não precisar colar a URL toda vez que acessar o site.

const STORAGE_KEY = 'retroplay.colabUrl';

export function loadColabUrl(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    // localStorage pode estar bloqueado (modo privado/sem persistência).
    return '';
  }
}

export function saveColabUrl(url: string): void {
  const trimmed = url.trim();
  try {
    if (trimmed) {
      window.localStorage.setItem(STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Sem persistência disponível: fica só na sessão atual.
  }
}
