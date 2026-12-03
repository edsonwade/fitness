import { useState } from 'react';
import type { Session } from '@supabase/supabase-js';

import { authErrorCode, supabase } from '../../data/supabase';
import { useT } from '../../i18n/locale-context';
import { AuthField } from './AuthGate';
import type { Recovery } from './recovery';
import { checkPassword } from './validation';

/**
 * Nova palavra-passe, `proto/v2/01-entrada.html` frame 3b (B3 de
 * .claude/skills/notificacoes-por-email/PLANO.md).
 *
 * Quem chega pelo link "Esqueci-me da palavra-passe" vem com sessão, e a app só abre
 * depois de `updateUser({ password })` dar certo. Cancelar termina essa sessão, para
 * que ninguém fique dentro sem ter escolhido a palavra-passe.
 *
 * As regras são as do Criar conta: nada à vista antes de escrever, e depois só a
 * primeira que falta.
 */
export function NewPassword({
  recovery,
  session,
  loading,
  onDone,
}: {
  recovery: Exclude<Recovery, null>;
  session: Session | null;
  loading: boolean;
  onDone: (changed: boolean) => void;
}) {
  const c = useT().gate;
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwSeen, setPwSeen] = useState(false);
  const [confirmSeen, setConfirmSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [lost, setLost] = useState(false);

  // Sem sessão não há como guardar: o link expirou, ou a sessão caiu entretanto.
  const expired = recovery === 'expired' || lost || (!loading && !session);

  function rule(): string | undefined {
    const pw = checkPassword(password);
    if (pw === 'short') return c.errPasswordShort;
    if (pw === 'letter') return c.errPasswordLetter;
    if (pw === 'digit') return c.errPasswordDigit;
    if (pw === 'symbol') return c.errPasswordSymbol;
    return undefined;
  }

  const pwHint = pwSeen && password ? rule() : undefined;
  const confirmHint = confirmSeen && confirm && confirm !== password ? c.errConfirmMismatch : undefined;
  const ready = !!password && !rule() && confirm === password;

  async function onSave(event: React.FormEvent) {
    event.preventDefault();
    setPwSeen(true);
    setConfirmSeen(true);
    if (!ready || busy) return;

    setBusy(true);
    setFormError(null);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (!error) {
      onDone(true);
      return;
    }
    const m = error.message.toLowerCase();
    if (m.includes('session')) setLost(true);
    else if (m.includes('different')) setFormError(c.errSamePassword);
    else {
      const code = authErrorCode(error.message);
      setFormError(
        code === 'WEAK_PASSWORD' ? c.errPasswordShort : code === 'OFFLINE' ? c.errOffline : c.errUnknown,
      );
    }
  }

  async function leave() {
    if (session) await supabase.auth.signOut();
    onDone(false);
  }

  return (
    <main className="auth min-h-[100dvh]">
      <img
        className="auth-bg"
        src={`${import.meta.env.BASE_URL}img/onboard-welcome.jpg`}
        alt=""
        fetchPriority="high"
      />
      <div className="auth-veil" aria-hidden="true" />

      {expired ? (
        <div className="auth-body mx-auto w-full max-w-[26.5rem]">
          <h1 className="auth-title">{c.newPwTitle}</h1>
          <div className="auth-form">
            <div className="notice notice-danger" role="alert">
              <div>
                <p className="notice-title">{c.linkExpiredTitle}</p>
                <p className="notice-body">{c.linkExpiredBody}</p>
              </div>
            </div>
            <button className="auth-submit" type="button" onClick={leave}>
              {c.linkExpiredAction}
            </button>
          </div>
        </div>
      ) : (
        <form className="auth-body mx-auto w-full max-w-[26.5rem]" onSubmit={onSave} noValidate>
          <h1 className="auth-title">{c.newPwTitle}</h1>
          {session?.user.email ? (
            <p className="auth-foot mb-4 mt-0">
              {c.newPwLead} {session.user.email}.
            </p>
          ) : null}

          <div className="auth-form">
            <AuthField
              label={c.newPwLabel}
              placeholder={c.passwordPlaceholder}
              secret
              autoComplete="new-password"
              value={password}
              error={pwHint}
              onChange={setPassword}
              onBlur={() => password && setPwSeen(true)}
            />
            <AuthField
              label={c.confirmPassword}
              placeholder={c.passwordPlaceholder}
              secret
              autoComplete="new-password"
              value={confirm}
              error={confirmHint}
              onChange={setConfirm}
              onBlur={() => confirm && setConfirmSeen(true)}
            />

            {formError ? (
              <p role="alert" className="auth-hint text-[13px]">
                {formError}
              </p>
            ) : null}

            <button className="auth-submit" type="submit" disabled={busy || loading || !ready} aria-busy={busy}>
              {busy ? c.newPwSaving : c.newPwSave}
            </button>
          </div>

          <p className="auth-foot">
            <button type="button" className="auth-link" onClick={leave}>
              {c.newPwCancel}
            </button>
          </p>
        </form>
      )}
    </main>
  );
}
