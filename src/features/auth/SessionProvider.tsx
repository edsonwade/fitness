import { useEffect, useState, type ReactNode } from 'react';

import { useT } from '../../i18n/locale-context';
import { NewPassword } from './NewPassword';
import { SessionContext } from './session-context';
import { useSession } from './useSession';

/**
 * Subscribes to Supabase auth exactly once for the whole application.
 *
 * `useSession` opens a real subscription, so calling it from each route guard would
 * open one per guard and leave them to drift apart under a token refresh. One
 * subscription, one answer, read through the context.
 *
 * Em modo recuperação (B3 de .claude/skills/notificacoes-por-email/PLANO.md) a app não
 * monta: o link de recuperação traz sessão, e sem este portão abria direto o Treinar.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const state = useSession();
  const c = useT().gate;
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    if (!changed) return;
    const id = window.setTimeout(() => setChanged(false), 4000);
    return () => window.clearTimeout(id);
  }, [changed]);

  if (state.recovery) {
    return (
      <NewPassword
        recovery={state.recovery}
        session={state.session}
        loading={state.loading}
        onDone={(ok) => {
          state.endRecovery();
          setChanged(ok);
        }}
      />
    );
  }

  return (
    <SessionContext value={state}>
      {children}
      {changed ? (
        <p
          role="status"
          className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-50 mx-auto max-w-[26.5rem] rounded-[8px] border border-white/20 bg-black/70 px-4 py-3 text-center text-[14px] text-white backdrop-blur"
        >
          {c.newPwDone}
        </p>
      ) : null}
    </SessionContext>
  );
}
