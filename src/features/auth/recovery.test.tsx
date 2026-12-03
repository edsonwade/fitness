// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * B3 de .claude/skills/notificacoes-por-email/PLANO.md (ele, 2026-12-03): "after clik to
 * the link it goes directly to the page already logged (...) what is supposed to happen to
 * the person to insert new password ?". O link de recuperação nunca abre a app sem a
 * palavra-passe nova guardada.
 */

type Listener = (event: string, session: unknown) => void;
const auth = vi.hoisted(() => ({
  session: null as unknown,
  listener: null as null | ((event: string, session: unknown) => void),
  updateUser: vi.fn(async (a: unknown) => ({ data: { a }, error: null as null | { message: string } })),
  signOut: vi.fn(async () => ({ error: null })),
}));

vi.mock('../../data/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: auth.session } }),
      onAuthStateChange: (fn: Listener) => {
        auth.listener = fn;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      updateUser: (a: unknown) => auth.updateUser(a),
      signOut: () => auth.signOut(),
    },
  },
  authErrorCode: () => 'UNKNOWN',
}));

import { LocaleProvider } from '../../i18n/LocaleProvider';
import { captureRecoveryFromUrl, recoveryFromUrl, recoveryMark } from './recovery';
import { shouldForget } from './remember';
import { SessionProvider } from './SessionProvider';

const SESSION = { user: { id: 'u1', email: 'ele@exemplo.pt' } };

function mount() {
  return render(
    <LocaleProvider>
      <SessionProvider>
        <p>A APP</p>
      </SessionProvider>
    </LocaleProvider>,
  );
}

async function type(label: string, value: string) {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

beforeEach(() => {
  localStorage.setItem('vw.locale.v1', 'pt');
  auth.session = SESSION;
  auth.listener = null;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  auth.updateUser.mockClear();
  auth.signOut.mockClear();
  window.history.replaceState(null, '', '/');
});

describe('o URL do link de recuperação', () => {
  it('type=recovery no hash é recuperação', () => {
    expect(recoveryFromUrl({ hash: '#access_token=x&refresh_token=y&type=recovery', search: '' })).toBe('set');
  });

  it('error_code é link expirado', () => {
    expect(
      recoveryFromUrl({ hash: '#error=access_denied&error_code=otp_expired&error_description=x', search: '' }),
    ).toBe('expired');
  });

  it('um URL normal não é nada', () => {
    expect(recoveryFromUrl({ hash: '', search: '?dia=2026-12-03' })).toBeNull();
  });

  it('a captura grava a marca e não deixa o "Lembrar-me" desligado deitar a sessão fora', () => {
    localStorage.setItem('vw.remember.v1', '0');
    window.history.replaceState(null, '', '/fitness/#access_token=x&type=recovery');
    captureRecoveryFromUrl();
    expect(recoveryMark()).toBe('set');
    expect(shouldForget()).toBe(false);
  });

  it('um link expirado grava a marca e limpa o erro do URL', () => {
    window.history.replaceState(null, '', '/fitness/?dia=1#error=access_denied&error_code=otp_expired');
    captureRecoveryFromUrl();
    expect(recoveryMark()).toBe('expired');
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?dia=1');
  });
});

describe('Nova palavra-passe antes da app', () => {
  it('com a marca e sessão, aparece Nova palavra-passe e não a app', async () => {
    sessionStorage.setItem('vw.recovery.v1', 'set');
    mount();
    expect(await screen.findByRole('heading', { name: 'Nova palavra-passe' })).toBeTruthy();
    expect(screen.queryByText('A APP')).toBeNull();
  });

  it('o evento PASSWORD_RECOVERY tira a app e mostra Nova palavra-passe', async () => {
    mount();
    expect(await screen.findByText('A APP')).toBeTruthy();
    act(() => auth.listener?.('PASSWORD_RECOVERY', SESSION));
    expect(await screen.findByRole('heading', { name: 'Nova palavra-passe' })).toBeTruthy();
    expect(screen.queryByText('A APP')).toBeNull();
    // Um recarregamento a meio não salta o ecrã.
    expect(recoveryMark()).toBe('set');
  });

  it('palavras-passe diferentes: o botão fica desligado e não guarda', async () => {
    sessionStorage.setItem('vw.recovery.v1', 'set');
    mount();
    await screen.findByRole('heading', { name: 'Nova palavra-passe' });
    await type('Palavra-passe nova', 'Forte123!');
    await type('Confirmar palavra-passe', 'Forte123?');
    expect((screen.getByRole('button', { name: 'Guardar e entrar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('As palavras-passe não coincidem.')).toBeTruthy();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('guardar chama updateUser com a palavra-passe nova e só depois abre a app', async () => {
    sessionStorage.setItem('vw.recovery.v1', 'set');
    mount();
    await screen.findByRole('heading', { name: 'Nova palavra-passe' });
    await type('Palavra-passe nova', 'Forte123!');
    await type('Confirmar palavra-passe', 'Forte123!');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar e entrar' }));
    await waitFor(() => expect(screen.getByText('A APP')).toBeTruthy());
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'Forte123!' });
    expect(screen.getByRole('status').textContent).toBe('Palavra-passe alterada.');
    expect(recoveryMark()).toBeNull();
  });

  it('se o Supabase recusar, fica no ecrã com o erro', async () => {
    auth.updateUser.mockResolvedValueOnce({
      data: { a: null },
      error: { message: 'New password should be different from the old password.' },
    });
    sessionStorage.setItem('vw.recovery.v1', 'set');
    mount();
    await screen.findByRole('heading', { name: 'Nova palavra-passe' });
    await type('Palavra-passe nova', 'Forte123!');
    await type('Confirmar palavra-passe', 'Forte123!');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar e entrar' }));
    expect(await screen.findByText('Escolhe uma palavra-passe diferente da antiga.')).toBeTruthy();
    expect(screen.queryByText('A APP')).toBeNull();
  });

  it('Cancelar termina a sessão e não abre a app com ela', async () => {
    sessionStorage.setItem('vw.recovery.v1', 'set');
    mount();
    await screen.findByRole('heading', { name: 'Nova palavra-passe' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalled());
    expect(recoveryMark()).toBeNull();
  });

  it('link expirado: diz que já não é válido e não mostra o formulário', async () => {
    auth.session = null;
    sessionStorage.setItem('vw.recovery.v1', 'expired');
    mount();
    expect(await screen.findByText('Este link já não é válido')).toBeTruthy();
    expect(screen.queryByLabelText('Palavra-passe nova')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir outro link' }));
    await waitFor(() => expect(screen.getByText('A APP')).toBeTruthy());
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('sem a marca, a app abre como sempre', async () => {
    mount();
    expect(await screen.findByText('A APP')).toBeTruthy();
  });
});
