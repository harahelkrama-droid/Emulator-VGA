import { useState, type FormEvent } from 'react';
import { Cloud, LockKeyhole, LogIn, LogOut, UserRound, X } from 'lucide-react';
import type { AccountStatus, SaveAccount } from '../hooks/useSaveAccount';

interface SaveAccountPanelProps {
  account: SaveAccount | null;
  status: AccountStatus;
  accountError: string | null;
  onSignIn: (email: string, password: string) => Promise<void>;
  onSignUp: (name: string, email: string, password: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function SaveAccountPanel({
  account,
  status,
  accountError,
  onSignIn,
  onSignUp,
  onSignOut,
}: SaveAccountPanelProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      if (mode === 'sign-up') {
        await onSignUp(name.trim(), email.trim(), password);
        setNotice('Conta criada. Seus saves serão guardados na sua pasta privada.');
      } else {
        await onSignIn(email.trim(), password);
        setNotice('Login realizado. Seus saves privados estão sincronizando.');
      }
      setPassword('');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Não foi possível acessar a conta.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      await onSignOut();
      setNotice('Você saiu da conta. Os saves online continuam protegidos.');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Não foi possível sair da conta.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={account ? `Conta de ${account.displayName}` : 'Conta e saves'}
        className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.035] px-4 py-2 text-xs font-bold text-[#d3dbe6] transition-colors hover:border-[#8df3d0]/30 hover:bg-white/[0.07]"
      >
        {account ? <UserRound className="h-4 w-4 text-[#9af2d7]" /> : <Cloud className="h-4 w-4" />}
        <span className="hidden max-w-28 truncate sm:inline">{account?.displayName ?? 'Conta e saves'}</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#03060c]/80 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-account-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="relative w-full max-w-md rounded-[1.75rem] border border-white/10 bg-[#0e1624] p-6 shadow-2xl shadow-black/60 sm:p-8">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Fechar conta"
              className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#c2ccda] hover:bg-white/[0.08]"
            >
              <X className="h-4 w-4" />
            </button>

            <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#8df3d0]/20 bg-[#8df3d0]/[0.07] text-[#9af2d7]">
              <LockKeyhole className="h-5 w-5" />
            </span>
            <h2 id="save-account-title" className="mt-4 text-xl font-extrabold tracking-tight text-white">
              Saves privados na nuvem
            </h2>
            <p className="mt-2 text-sm leading-6 text-[#91a0b6]">
              Entre com a mesma conta em qualquer dispositivo. Sua pasta é isolada por uma identidade segura, não
              apenas pelo nome exibido.
            </p>

            {status === 'unconfigured' ? (
              <div className="mt-5 rounded-2xl border border-amber-300/20 bg-amber-300/[0.06] p-4 text-xs leading-5 text-amber-100">
                O armazenamento online ainda não está configurado. Defina as variáveis{' '}
                <code className="font-mono-data">VITE_FIREBASE_*</code>, habilite email/senha no Firebase
                Authentication e publique as regras de <code className="font-mono-data">storage.rules</code>.
              </div>
            ) : account ? (
              <div className="mt-5 rounded-2xl border border-[#8df3d0]/15 bg-[#8df3d0]/[0.05] p-4">
                <p className="text-sm font-bold text-white">{account.displayName}</p>
                <p className="mt-1 text-xs text-[#9ba9bd]">{account.email}</p>
                <p className="mt-3 text-xs leading-5 text-[#8df3d0]">
                  Seus saves estão na pasta privada da sua conta e podem ser acessados em outros dispositivos.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void signOut()}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-4 text-xs font-bold text-white hover:bg-white/[0.08] disabled:opacity-50"
                >
                  <LogOut className="h-4 w-4" />
                  Sair da conta
                </button>
              </div>
            ) : (
              <>
                <div className="mt-5 grid grid-cols-2 rounded-full border border-white/10 bg-white/[0.03] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('sign-in');
                      setFormError(null);
                      setNotice(null);
                    }}
                    className={`min-h-9 rounded-full text-xs font-bold ${
                      mode === 'sign-in' ? 'bg-white/10 text-white' : 'text-[#91a0b6]'
                    }`}
                  >
                    Entrar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('sign-up');
                      setFormError(null);
                      setNotice(null);
                    }}
                    className={`min-h-9 rounded-full text-xs font-bold ${
                      mode === 'sign-up' ? 'bg-white/10 text-white' : 'text-[#91a0b6]'
                    }`}
                  >
                    Criar conta
                  </button>
                </div>
                <form className="mt-4 space-y-3" onSubmit={(event) => void submit(event)}>
                  {mode === 'sign-up' && (
                    <label className="block text-xs font-semibold text-[#bac5d5]">
                      Nome da pasta
                      <input
                        autoComplete="nickname"
                        required
                        minLength={2}
                        maxLength={40}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        className="mt-1.5 min-h-11 w-full rounded-xl border border-white/10 bg-[#080e18] px-3 text-sm text-white outline-none focus:border-[#8df3d0]/50"
                        placeholder="Como quer chamar sua pasta"
                      />
                    </label>
                  )}
                  <label className="block text-xs font-semibold text-[#bac5d5]">
                    Email
                    <input
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="mt-1.5 min-h-11 w-full rounded-xl border border-white/10 bg-[#080e18] px-3 text-sm text-white outline-none focus:border-[#8df3d0]/50"
                      placeholder="voce@exemplo.com"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-[#bac5d5]">
                    Senha
                    <input
                      type="password"
                      autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="mt-1.5 min-h-11 w-full rounded-xl border border-white/10 bg-[#080e18] px-3 text-sm text-white outline-none focus:border-[#8df3d0]/50"
                      placeholder="Pelo menos 8 caracteres"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy || status === 'loading'}
                    className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#9af2d7] to-[#69d7bd] px-5 text-sm font-bold text-[#071915] disabled:cursor-wait disabled:opacity-55"
                  >
                    <LogIn className="h-4 w-4" />
                    {busy ? 'Aguarde…' : mode === 'sign-up' ? 'Criar conta segura' : 'Entrar e sincronizar'}
                  </button>
                </form>
              </>
            )}

            {(formError || accountError) && (
              <p role="alert" className="mt-4 rounded-xl border border-red-300/20 bg-red-300/[0.06] p-3 text-xs leading-5 text-red-200">
                {formError ?? accountError}
              </p>
            )}
            {notice && <p role="status" className="mt-4 text-xs leading-5 text-[#8df3d0]">{notice}</p>}
            {status === 'loading' && <p className="mt-4 text-xs text-[#91a0b6]">Verificando sua sessão…</p>}
            {status === 'error' && !accountError && (
              <p role="alert" className="mt-4 text-xs text-red-200">Não foi possível verificar a sessão da conta.</p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
