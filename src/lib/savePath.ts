import type { SaveAccount } from '../hooks/useSaveAccount';

function accountFolder(account: SaveAccount): string {
  const name = account.displayName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${account.id}/${name || 'jogador'}`;
}

export function getCloudSaveFolderPath(account: SaveAccount, gameKey: string): string {
  return `users/${accountFolder(account)}/${encodeURIComponent(gameKey)}`;
}

export function getCloudSaveObjectPath(account: SaveAccount, gameKey: string, slot: 1 | 2): string {
  return `${getCloudSaveFolderPath(account, gameKey)}/slot-${slot}.state`;
}
