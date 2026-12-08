import type { SaveAccount } from '../hooks/useSaveAccount';
import type { SaveSlotSummary } from '../types/emulator';
import { getCloudSaveFolderPath, getCloudSaveObjectPath } from './savePath';
import { FirebaseError } from '@firebase/app';
import { getBytes, getMetadata, listAll, ref, uploadBytes } from '@firebase/storage';
import { firebaseStorage } from './firebase';

function getStorage() {
  if (!firebaseStorage) {
    throw new Error('Os saves online não estão configurados neste site.');
  }
  return firebaseStorage;
}

function isObjectNotFound(error: unknown): boolean {
  return error instanceof FirebaseError && error.code === 'storage/object-not-found';
}

export async function cloudSaveExists(
  account: SaveAccount,
  gameKey: string,
  slot: 1 | 2,
): Promise<boolean> {
  try {
    await getMetadata(ref(getStorage(), getCloudSaveObjectPath(account, gameKey, slot)));
    return true;
  } catch (error) {
    if (isObjectNotFound(error)) return false;
    throw error;
  }
}

export async function readCloudSave(
  account: SaveAccount,
  gameKey: string,
  slot: 1 | 2,
): Promise<{ state: Uint8Array; updated: number } | null> {
  const saveRef = ref(getStorage(), getCloudSaveObjectPath(account, gameKey, slot));
  try {
    const [state, metadata] = await Promise.all([getBytes(saveRef, 100 * 1024 * 1024), getMetadata(saveRef)]);
    return {
      state: new Uint8Array(state),
      updated: metadata.updated ? Date.parse(metadata.updated) : Date.now(),
    };
  } catch (error) {
    if (isObjectNotFound(error)) return null;
    throw error;
  }
}

export async function writeCloudSave(
  account: SaveAccount,
  gameKey: string,
  slot: 1 | 2,
  state: Uint8Array,
): Promise<void> {
  const buffer = new ArrayBuffer(state.byteLength);
  new Uint8Array(buffer).set(state);
  await uploadBytes(
    ref(getStorage(), getCloudSaveObjectPath(account, gameKey, slot)),
    new Blob([buffer], { type: 'application/octet-stream' }),
    { contentType: 'application/octet-stream' },
  );
}

export async function getCloudSaveSummary(
  account: SaveAccount,
  gameKey: string,
): Promise<[SaveSlotSummary, SaveSlotSummary]> {
  const result = await listAll(ref(getStorage(), getCloudSaveFolderPath(account, gameKey)));
  const toSummary = async (slot: 1 | 2): Promise<SaveSlotSummary> => {
      const saveRef = result.items.find((item) => item.name === `slot-${slot}.state`);
      if (!saveRef) return { slot, savedAt: null, byteLength: 0 };
      const metadata = await getMetadata(saveRef);
      return {
        slot,
        savedAt: metadata.updated ? Date.parse(metadata.updated) : null,
        byteLength: Number(metadata.size) || 0,
      };
  };
  return [await toSummary(1), await toSummary(2)];
}
