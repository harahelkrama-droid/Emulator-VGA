import { getCloudSaveFolderPath, getCloudSaveObjectPath } from '../src/lib/savePath';
import type { SaveAccount } from '../src/hooks/useSaveAccount';

const check = (condition: boolean, label: string) => {
  if (!condition) {
    console.error(`✗ ${label}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✓ ${label}`);
};

const accountA: SaveAccount = { id: 'user-a', email: 'a@example.com', displayName: 'Player One' };
const accountB: SaveAccount = { id: 'user-b', email: 'b@example.com', displayName: 'Player One' };
const gameKey = 'Super Metroid::4194304';
const aSlot1 = getCloudSaveObjectPath(accountA, gameKey, 1);
const bSlot1 = getCloudSaveObjectPath(accountB, gameKey, 1);

check(aSlot1 === getCloudSaveObjectPath(accountA, gameKey, 1), 'same account and game reuse the same save folder');
check(aSlot1 !== bSlot1, 'different account IDs always use isolated save folders');
check(aSlot1.startsWith('users/user-a/player-one/'), 'folder path contains the authenticated ID and normalized name');
check(
  getCloudSaveFolderPath(accountA, gameKey) === 'users/user-a/player-one/Super%20Metroid%3A%3A4194304',
  'game key is encoded as one safe folder segment',
);
check(!getCloudSaveObjectPath(
  { ...accountA, displayName: '../Player/One' },
  gameKey,
  2,
).includes('../'), 'user-provided folder name cannot escape its private directory');
check(aSlot1.endsWith('/slot-1.state'), 'slot number is represented in the object name');

if (process.exitCode) process.exit(1);
console.log('\nCLOUD SAVE PATHS OK');
