// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../../app/ThemeProvider';
import { copyFor } from '../../i18n';
import { RestTimer } from '../train/RestTimer';
import { notifyScreen, restOverOn, setRestOverOn, shouldNotifyRestOver } from './notifications';
import { Notifications } from './Notifications';
import { accountEmail, loadEmailPrefs, loadPushPrefs, PUSH_ON, pushSupported, saveEmailPrefs, savePushPrefs } from './push';

// O Web Push e a base ficam de fora: aqui testa-se o ecrã. O servidor tem os seus testes
// em push-due.test.ts.
vi.mock('./push', async (importOriginal) => {
  const real = await importOriginal<typeof import('./push')>();
  return {
    ...real,
    pushSupported: vi.fn(() => true),
    loadPushPrefs: vi.fn(async () => real.PUSH_ON),
    savePushPrefs: vi.fn(async (p: unknown) => p),
    loadEmailPrefs: vi.fn(async () => null),
    saveEmailPrefs: vi.fn(async (p: unknown) => p),
    accountEmail: vi.fn(async () => 'ana@exemplo.pt'),
    usePushWeek: () => [],
  };
});

/*
 * skill phase-026-notificacoes (ele, 2026-09-27): "porque não implementaste (...) as
 * notificações? (...) implementa isso agora". Entra-se por Perfil › Definições.
 * T2 (ele, 2026-10-17, "começa pelo 2"): os três avisos com servidor passam a funcionar.
 */
const t = copyFor('pt').notify;

function permission(p: NotificationPermission) {
  const N = vi.fn() as unknown as typeof Notification & { permission: NotificationPermission };
  Object.defineProperty(N, 'permission', { value: p, configurable: true });
  (N as unknown as { requestPermission: () => Promise<NotificationPermission> }).requestPermission = vi.fn(
    async () => 'granted' as NotificationPermission,
  );
  vi.stubGlobal('Notification', N);
  return N;
}

function hidden(on: boolean) {
  Object.defineProperty(document, 'visibilityState', { value: on ? 'hidden' : 'visible', configurable: true });
}

beforeEach(() => {
  vi.mocked(pushSupported).mockReturnValue(true);
  vi.mocked(loadPushPrefs).mockResolvedValue(PUSH_ON);
  vi.mocked(savePushPrefs).mockClear().mockImplementation(async (p) => p);
  vi.mocked(loadEmailPrefs).mockResolvedValue(null);
  vi.mocked(saveEmailPrefs).mockClear().mockImplementation(async (p) => p);
  vi.mocked(accountEmail).mockResolvedValue('ana@exemplo.pt');
  localStorage.clear();
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  hidden(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('qual frame o ecrã mostra', () => {
  it('iPhone fora do ecrã principal é o frame 4, seja qual for a permissão', () => {
    expect(notifyScreen({ permission: 'default', ios: true, standalone: false })).toBe('ios-install');
    expect(notifyScreen({ permission: 'default', ios: true, standalone: true })).toBe('ask');
  });
  it('o resto é o que o browser diz', () => {
    expect(notifyScreen({ permission: 'default', ios: false, standalone: false })).toBe('ask');
    expect(notifyScreen({ permission: 'denied', ios: false, standalone: false })).toBe('denied');
    expect(notifyScreen({ permission: 'granted', ios: false, standalone: false })).toBe('granted');
    expect(notifyScreen({ permission: 'unsupported', ios: false, standalone: false })).toBe('unsupported');
  });
});

describe('o ecrã Notificações', () => {
  const mount = () =>
    render(
      <ThemeProvider>
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>
      </ThemeProvider>,
    );

  it('frame 1: Ativar pede ao browser só no toque, e liga os três com servidor', async () => {
    const N = permission('default');
    mount();
    expect(N.requestPermission).not.toHaveBeenCalled();
    for (const name of [t.daily, t.coach, t.events, t.weekly]) {
      const sw = screen.getByRole('switch', { name }) as HTMLButtonElement;
      expect(sw.disabled).toBe(false);
      expect(sw.getAttribute('aria-checked')).toBe('true');
    }
    expect(screen.getByRole('switch', { name: t.restOver }).getAttribute('aria-checked')).toBe('true');
    expect(savePushPrefs).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t.activate }));
    });
    expect(N.requestPermission).toHaveBeenCalledTimes(1);
    expect(savePushPrefs).toHaveBeenCalledWith(PUSH_ON, [], 'pt');
  });

  it('frame 1: o que se desliga antes de ativar não é ligado pelo Ativar', async () => {
    permission('default');
    mount();
    fireEvent.click(screen.getByRole('switch', { name: t.weekly }));
    expect(savePushPrefs).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t.activate }));
    });
    expect(savePushPrefs).toHaveBeenCalledWith({ ...PUSH_ON, weekly: false }, [], 'pt');
  });

  it('ligadas: lê o que está gravado e cada toque grava logo', async () => {
    permission('granted');
    vi.mocked(loadPushPrefs).mockResolvedValue({ daily: true, trainer: false, weekly: true, events: true });
    await act(async () => {
      mount();
    });
    expect(screen.getByRole('switch', { name: t.coach }).getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: t.daily }));
    });
    expect(savePushPrefs).toHaveBeenCalledWith({ daily: false, trainer: false, weekly: true, events: true }, [], 'pt');
    expect(saveEmailPrefs).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: t.daily }).getAttribute('aria-checked')).toBe('false');
  });

  it('se o servidor não grava, o interruptor volta atrás e diz porquê', async () => {
    permission('granted');
    vi.mocked(savePushPrefs).mockRejectedValue(new Error('offline'));
    await act(async () => {
      mount();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: t.daily }));
    });
    expect(screen.getByRole('switch', { name: t.daily }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(t.pushFailedTitle)).toBeTruthy();
  });

  it('browser sem Web Push e sem e-mail ligado: o telemóvel diz porquê e os avisos esperam por um canal', async () => {
    permission('granted');
    vi.mocked(pushSupported).mockReturnValue(false);
    await act(async () => {
      mount();
    });
    expect((screen.getByRole('switch', { name: t.pushChannel }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(t.pushUnsupported)).toBeTruthy();
    for (const name of [t.daily, t.coach, t.events, t.weekly]) {
      expect((screen.getByRole('switch', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getAllByText(t.noChannel)).toHaveLength(4);
  });

  it('frame 5: recusada no browser, o e-mail liga-se com o endereço da conta e os avisos voltam a mexer', async () => {
    permission('denied');
    await act(async () => {
      mount();
    });
    expect(screen.getByText('ana@exemplo.pt')).toBeTruthy();
    expect((screen.getByRole('switch', { name: t.pushChannel }) as HTMLButtonElement).disabled).toBe(true);
    const email = screen.getByRole('switch', { name: t.emailChannel }) as HTMLButtonElement;
    expect(email.disabled).toBe(false);
    expect(email.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(email);
    });
    expect(saveEmailPrefs).toHaveBeenCalledWith(PUSH_ON, [], 'pt');
    expect(email.getAttribute('aria-checked')).toBe('true');
    for (const name of [t.daily, t.coach, t.events, t.weekly]) {
      const sw = screen.getByRole('switch', { name }) as HTMLButtonElement;
      expect(sw.disabled).toBe(false);
      expect(sw.getAttribute('aria-checked')).toBe('true');
    }
    // "Descanso acabou" é só no telemóvel.
    expect((screen.getByRole('switch', { name: t.restOver }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: t.events }));
    });
    expect(saveEmailPrefs).toHaveBeenLastCalledWith({ ...PUSH_ON, events: false }, [], 'pt');
    expect(savePushPrefs).not.toHaveBeenCalled();
  });

  it('com os dois canais ligados, um toque grava nos dois; desligar o e-mail não desliga o telemóvel', async () => {
    permission('granted');
    vi.mocked(loadEmailPrefs).mockResolvedValue(PUSH_ON);
    await act(async () => {
      mount();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: t.weekly }));
    });
    expect(savePushPrefs).toHaveBeenLastCalledWith({ ...PUSH_ON, weekly: false }, [], 'pt');
    expect(saveEmailPrefs).toHaveBeenLastCalledWith({ ...PUSH_ON, weekly: false }, [], 'pt');
    vi.mocked(savePushPrefs).mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: t.emailChannel }));
    });
    expect(saveEmailPrefs).toHaveBeenLastCalledWith(null, [], 'pt');
    expect(savePushPrefs).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: t.pushChannel }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: t.daily }).getAttribute('aria-checked')).toBe('true');
  });

  it('sem sessão, o e-mail não se liga', async () => {
    permission('denied');
    vi.mocked(accountEmail).mockResolvedValue(null);
    await act(async () => {
      mount();
    });
    expect((screen.getByRole('switch', { name: t.emailChannel }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('o interruptor do descanso liga e desliga, e fica guardado', async () => {
    permission('granted');
    await act(async () => {
      mount();
    });
    fireEvent.click(screen.getByRole('switch', { name: t.restOver }));
    expect(restOverOn()).toBe(false);
    expect(screen.getByRole('switch', { name: t.restOver }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(t.onTitle)).toBeTruthy();
  });

  it('frame 3: recusada, sem botão Ativar, com os passos e tudo desligado', async () => {
    permission('denied');
    await act(async () => {
      mount();
    });
    expect(screen.getByText(t.blockedTitle)).toBeTruthy();
    expect(screen.getByText(t.how4)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.activate })).toBeNull();
    for (const name of [t.restOver, t.daily, t.coach, t.events, t.weekly]) {
      const sw = screen.getByRole('switch', { name }) as HTMLButtonElement;
      expect(sw.disabled).toBe(true);
      expect(sw.getAttribute('aria-checked')).toBe('false');
    }
  });
});

describe('Descanso acabou', () => {
  it('só avisa com a app fora do ecrã, a permissão dada e o interruptor ligado', () => {
    permission('granted');
    expect(shouldNotifyRestOver(true)).toBe(true);
    expect(shouldNotifyRestOver(false)).toBe(false);
    setRestOverOn(false);
    expect(shouldNotifyRestOver(true)).toBe(false);
    setRestOverOn(true);
    permission('default');
    expect(shouldNotifyRestOver(true)).toBe(false);
  });

  it('o relógio do descanso dispara o aviso ao chegar a 0 com a app escondida, uma vez só', async () => {
    vi.useFakeTimers();
    const N = permission('granted');
    hidden(true);
    render(<RestTimer seconds={2} exerciseName="Leg Press 45°" onClose={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(N).toHaveBeenCalledTimes(1);
    expect(N).toHaveBeenCalledWith(`${t.restOverNotif} · Leg Press 45°`, expect.objectContaining({ body: t.restOverNotifBody }));
  });

  it('com a app à vista não avisa', async () => {
    vi.useFakeTimers();
    const N = permission('granted');
    render(<RestTimer seconds={1} exerciseName="Remada" onClose={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(N).not.toHaveBeenCalled();
  });
});
