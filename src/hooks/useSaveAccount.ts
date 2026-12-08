import { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from '@firebase/auth';
import { firebaseAuth, firebaseConfigError, firebaseConfigMissing } from '../lib/firebase';

export interface SaveAccount {
  id: string;
  email: string;
  displayName: string;
}

export type AccountStatus = 'loading' | 'ready' | 'unconfigured' | 'error';

function accountFromUser(user: User | null): SaveAccount | null {
  if (!user) return null;
  return {
    id: user.uid,
    email: user.email ?? '',
    displayName: user.displayName || user.email?.split('@')[0] || 'Jogador',
  };
}

export function useSaveAccount() {
  const [account, setAccount] = useState<SaveAccount | null>(null);
  const [status, setStatus] = useState<AccountStatus>(
    firebaseConfigMissing ? 'unconfigured' : firebaseConfigError ? 'error' : 'loading',
  );
  const [error, setError] = useState<string | null>(firebaseConfigError);

  useEffect(() => {
    if (!firebaseAuth) return;

    let active = true;
    const unsubscribe = onAuthStateChanged(
      firebaseAuth,
      (user) => {
        if (!active) return;
        setAccount(accountFromUser(user));
        setStatus('ready');
        setError(null);
      },
      (authError) => {
        if (!active) return;
        setStatus('error');
        setError(authError.message);
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const signIn = async (email: string, password: string) => {
    if (!firebaseAuth) throw new Error('A conta Firebase não está configurada neste site.');
    await signInWithEmailAndPassword(firebaseAuth, email, password);
  };

  const signUp = async (displayName: string, email: string, password: string) => {
    if (!firebaseAuth) throw new Error('A conta Firebase não está configurada neste site.');
    const credential = await createUserWithEmailAndPassword(firebaseAuth, email, password);
    await updateProfile(credential.user, { displayName });
  };

  const signOut = async () => {
    if (!firebaseAuth) throw new Error('A conta Firebase não está configurada neste site.');
    await firebaseSignOut(firebaseAuth);
  };

  return { account, status, error, signIn, signUp, signOut };
}
