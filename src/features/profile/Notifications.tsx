import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { useLocale } from '../../i18n/locale-context';
import { Icon } from '../../ui/Icon';
import { ThemeToggle } from '../../ui/ThemeToggle';
import { askNotifyPermission } from '../calendar/notify';
import { notifyScreen, readNotifyEnv, setRestOverOn, useRestOverOn, type NotifyScreen } from './notifications';
import { loadPushPrefs, PUSH_OFF, PUSH_ON, pushSupported, savePushPrefs, usePushWeek, type PushKind, type PushPrefs } from './push';

/**
 * O ecrã Notificações — skill phase-026-notificacoes, `proto/v2/13-notificacoes.html`:
 * frame 1 (o pedido), frame 3 (recusada), frame 4 (iPhone fora do ecrã principal), e as
 * notificações já ligadas. Entra-se por Perfil › Definições (escolha dele, 2026-09-27).
 *
 * O "Descanso acabou" é local. Os outros três chegam com a app fechada, por Web Push e
 * pela Edge Function push-cron (T2, ordem dele de 2026-10-17); antes de ativar, os
 * interruptores escolhem o que o "Ativar" vai ligar.
 */
/** Um interruptor do frame 1. `live` falso: desligado e inerte (bloqueado pelo browser). */
function Row({
  label,
  hint,
  on,
  live,
  onToggle,
}: {
  label: string;
  hint: string;
  on: boolean;
  live: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="switch-row">
      <div style={{ flex: '1 1 auto', minWidth: 0 }}>
        <p className="t">{label}</p>
        <p className="s">{hint}</p>
      </div>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={live && on}
        aria-label={label}
        disabled={!live}
        onClick={live ? onToggle : undefined}
      />
    </div>
  );
}

export function Notifications() {
  const { locale, t: copy } = useLocale();
  const t = copy.notify;
  const navigate = useNavigate();
  const [screen, setScreen] = useState<NotifyScreen>(() => notifyScreen(readNotifyEnv()));
  const restOn = useRestOverOn();
  const week = usePushWeek();
  const push = pushSupported();
  // Antes de ativar é o que o "Ativar" vai ligar (os três, como o frame 1); depois é o que
  // está gravado para este aparelho.
  const [prefs, setPrefs] = useState<PushPrefs>(screen === 'ask' ? PUSH_ON : PUSH_OFF);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (screen !== 'granted' || !push) return;
    let live = true;
    void loadPushPrefs().then((p) => live && setPrefs(p));
    return () => {
      live = false;
    };
  }, [screen, push]);

  async function save(next: PushPrefs) {
    const before = prefs;
    setPrefs(next);
    setFailed(false);
    try {
      setPrefs(await savePushPrefs(next, week, locale));
    } catch {
      setPrefs(before);
      setFailed(true);
    }
  }

  async function activate() {
    const answer = await askNotifyPermission();
    setScreen(notifyScreen(readNotifyEnv()));
    if (answer === 'granted' && push) await save(prefs);
  }

  const blocked = screen === 'denied' || screen === 'unsupported';
  const serverLive = !blocked && push;
  const serverHint = (hint: string) => (blocked ? t.blockedSwitch : push ? hint : t.pushUnsupported);

  function toggle(kind: PushKind) {
    const next = { ...prefs, [kind]: !prefs[kind] };
    if (screen === 'granted') void save(next);
    else setPrefs(next);
  }

  const switches = (
    <section className="card">
      <Row
        label={t.restOver}
        hint={blocked ? t.blockedSwitch : t.restOverHint}
        on={restOn}
        live={!blocked}
        onToggle={() => setRestOverOn(!restOn)}
      />
      <Row label={t.daily} hint={serverHint(t.dailyHint)} on={prefs.daily} live={serverLive} onToggle={() => toggle('daily')} />
      <Row label={t.coach} hint={serverHint(t.coachHint)} on={prefs.trainer} live={serverLive} onToggle={() => toggle('trainer')} />
      <Row label={t.weekly} hint={serverHint(t.weeklyHint)} on={prefs.weekly} live={serverLive} onToggle={() => toggle('weekly')} />
    </section>
  );

  const failure = failed ? (
    <div className="notice notice-danger" role="alert">
      <Icon name="alert" size={20} strokeWidth={2} />
      <div>
        <p className="notice-title">{t.pushFailedTitle}</p>
        <p className="notice-body">{t.pushFailedBody}</p>
      </div>
    </div>
  ) : null;

  return (
    <div className="min-h-[100dvh]">
      <div className="appbar pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button type="button" className="btn btn-icon" aria-label={t.back} onClick={() => navigate(-1)}>
          <Icon name="back" size={20} strokeWidth={2} />
        </button>
        <h1 className="title-3">{t.title}</h1>
        <span className="spacer" />
        <ThemeToggle />
      </div>

      <div className="screen-pad stack-lg pb-10">
        {screen === 'ios-install' ? (
          <>
            <div className="empty" style={{ paddingTop: 'var(--sp-6)' }}>
              <p className="title-2">{t.iosTitle}</p>
              <p>{t.iosBody}</p>
            </div>
            <section className="card">
              <p className="label">{t.iosStepsTitle}</p>
              <div className="mt-3">
                {[t.ios1, t.ios2, t.ios3].map((s) => (
                  <div key={s} className="list-row">
                    <span className="body-1">{s}</span>
                  </div>
                ))}
              </div>
            </section>
            <div>
              <button type="button" className="btn btn-primary btn-block btn-lg" disabled>
                {t.activate}
              </button>
              <p className="body-2 muted mt-2 text-center">{t.iosDisabled}</p>
            </div>
            <div className="notice">
              <Icon name="info" size={20} strokeWidth={2} />
              <div>
                <p className="notice-title">{t.iosOtherTitle}</p>
                <p className="notice-body">{t.iosOtherBody}</p>
              </div>
            </div>
          </>
        ) : blocked ? (
          <>
            <div className="notice notice-danger">
              <Icon name="alert" size={20} strokeWidth={2} />
              <div>
                <p className="notice-title">{screen === 'denied' ? t.blockedTitle : t.unsupportedTitle}</p>
                <p className="notice-body">{screen === 'denied' ? t.blockedBody : t.unsupportedBody}</p>
              </div>
            </div>
            {screen === 'denied' ? (
              <section className="card">
                <p className="label">{t.howTitle}</p>
                <div className="mt-3">
                  {[t.how1, t.how2, t.how3, t.how4].map((s) => (
                    <div key={s} className="list-row">
                      <span className="body-1">{s}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {switches}
            <div className="notice">
              <Icon name="info" size={20} strokeWidth={2} />
              <div>
                <p className="notice-title">{t.stillTitle}</p>
                <p className="notice-body">{t.stillBody}</p>
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <p className="display display-3">{t.askTitle}</p>
              <p className="body-1 muted mt-3">{t.askBody}</p>
            </div>
            {switches}
            {failure}
            {screen === 'ask' ? (
              <>
                <div className="notice">
                  <Icon name="info" size={20} strokeWidth={2} />
                  <div>
                    <p className="notice-title">{t.nextTitle}</p>
                    <p className="notice-body">{t.nextBody}</p>
                  </div>
                </div>
                <div className="stack-sm">
                  <button type="button" className="btn btn-primary btn-block btn-lg" onClick={() => void activate()}>
                    {t.activate}
                  </button>
                  <button type="button" className="btn btn-ghost btn-block" onClick={() => navigate(-1)}>
                    {t.notNow}
                  </button>
                </div>
              </>
            ) : (
              <div className="notice">
                <Icon name="check" size={20} strokeWidth={2} />
                <div>
                  <p className="notice-title">{t.onTitle}</p>
                  <p className="notice-body">{t.onBody}</p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
