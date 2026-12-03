import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';

import { supabase } from '../../data/supabase';
import { clearRecovery, lapseRecovery, recoveryMark, startRecovery, type Recovery } from './recovery';
import { shouldForget } from './remember';

export type SessionState = {
  session: Session | null;
  /** True until the first session read resolves, so the gate never flashes. */
  loading: boolean;
};

/**
 * O modo recuperação (B3 de .claude/skills/notificacoes-por-email/PLANO.md). Enquanto
 * `recovery` não for null, o SessionProvider mostra Nova palavra-passe em vez da app.
 */
export type RecoveryState = {
  recovery: Recovery;
  endRecovery: () => void;
};

/**
 * Session lifecycle.
 *
 * One behaviour here is product truth carried over from the previous
 * implementation: **the UI must only rebuild when the user id actually changes**,
 * never on a token refresh. Supabase fires `TOKEN_REFRESHED` on a timer, and
 * treating every event as a login is what used to repaint the whole app mid-set.
 */
export function useSession(): SessionState & RecoveryState {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  // B4: a janela de 10 min acabou com a app fechada. A marca passa a expirada aqui, e a
  // sessão da recuperação termina no getSession de baixo.
  const [lapsed] = useState(lapseRecovery);
  const [recovery, setRecovery] = useState<Recovery>(recoveryMark);

  useEffect(() => {
    let active = true;
    let currentUserId: string | null = null;

    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      if (data.session && lapsed) {
        void supabase.auth.signOut();
        setLoading(false);
        return;
      }
      // "Lembrar-me" desligado e aba nova: a sessão de ontem não abre a app.
      if (data.session && shouldForget()) {
        void supabase.auth.signOut();
        setLoading(false);
        return;
      }
      currentUserId = data.session?.user.id ?? null;
      setSession(data.session);
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      // O link de recuperação cria uma sessão normal; sem isto a app abria sem pedir
      // a palavra-passe nova.
      if (event === 'PASSWORD_RECOVERY') {
        startRecovery();
        setRecovery(recoveryMark());
      }
      // A sessão que o getSession acima está a deitar fora não passa por aqui.
      if (next && shouldForget()) return;
      const nextUserId = next?.user.id ?? null;

      // A token refresh keeps the same user. Swap the session object so callers
      // hold a fresh token, but do not treat it as an identity change.
      if (nextUserId === currentUserId) {
        setSession(next);
        return;
      }

      currentUserId = nextUserId;
      setSession(next);
      setLoading(false);
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
    // `lapsed` é lido uma vez no arranque e nunca muda.
  }, [lapsed]);

  const endRecovery = useCallback(() => {
    clearRecovery();
    setRecovery(null);
  }, []);

  return { session, loading, recovery, endRecovery };
}
