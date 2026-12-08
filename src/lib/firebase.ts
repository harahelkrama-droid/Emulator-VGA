import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from '@firebase/app';
import { getAuth, type Auth } from '@firebase/auth';
import { getStorage, type FirebaseStorage } from '@firebase/storage';

const config: FirebaseOptions = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim(),
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim(),
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim(),
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim(),
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim(),
};

const requiredConfig = [
  config.apiKey,
  config.authDomain,
  config.projectId,
  config.storageBucket,
  config.appId,
];

export const firebaseConfigMissing = requiredConfig.some((value) => !value);
export let firebaseConfigError: string | null = null;
let app: FirebaseApp | null = null;
export let firebaseAuth: Auth | null = null;
export let firebaseStorage: FirebaseStorage | null = null;

if (!firebaseConfigMissing) {
  try {
    app = getApps().length ? getApp() : initializeApp(config);
    firebaseAuth = getAuth(app);
    firebaseStorage = getStorage(app);
  } catch (error) {
    firebaseConfigError =
      error instanceof Error ? error.message : 'A configuração do Firebase é inválida.';
  }
}
