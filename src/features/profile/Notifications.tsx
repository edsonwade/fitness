import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { useLocale } from '../../i18n/locale-context';
import { Icon } from '../../ui/Icon';
import { ThemeToggle } from '../../ui/ThemeToggle';
import { askNotifyPermission } from '../calendar/notify';
import { notifyScreen, readNotifyEnv, setRestOverOn, useRestOverOn, type NotifyScreen } from './notifications';
import {
  accountEmail,
  anyOn,
  loadEmailPrefs,
  loadPushPrefs,
  PUSH_OFF,
  PUSH_ON,
  pushSupported,
  saveEmailPrefs,
  savePushPrefs,
  usePushWeek,
  type PushKind,
  type PushPrefs,
} from './push';

/**
 * O ecrã Notificações — skill phase-026-notificacoes, `proto/v2/13-notificacoes.html`:
 * frame 1 (o pedido), frame 3 (recusada), frame 4 (iPhone fora do ecrã principal), e as
 * notificações já ligadas. Entra-se por Perfil › Definições (escolha dele, 2026-09-27).
 *
 * O "Descanso acabou" é local. Os outros três chegam com a app fechada, por Web Push e
 * pela Edge Function push-cron (T2, ordem dele de 2026-10-17); antes de ativar, os
 * interruptores escolhem o que o "Ativar" vai ligar.
 *
 * notificacoes-por-email, T3 (frame 5): dois canais, "No telemóvel" e "Por e-mail" (o
 * endereço da conta), com os mesmos quatro avisos do servidor, Eventos do calendário
 * incluído. Basta um canal ligado para os avisos mexerem; cada toque grava em cada canal
 * ligado. O "Descanso acabou" é só no telemóvel.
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
  hint: ReactNode;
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
  // Antes de ativar é o que o "Ativar" vai ligar (os quatro, como o frame 1); depois é o
  // que está gravado no canal ligado.
  const [prefs, setPrefs] = useState<PushPrefs>(PUSH_ON);
  const [pushOn, setPushOn] = useState(false);
  const [emailOn, setEmailOn] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [address, mail, device] = await Promise.all([
        accountEmail(),
        loadEmailPrefs(),
        screen === 'granted' && push ? loadPushPrefs() : Promise.resolve(null),
      ]);
      if (!live) return;
      setEmail(address);
      setEmailOn(!!mail);
      setPushOn(!!device);
      const saved = device ?? mail;
      if (saved) setPrefs(saved);
    })();
    return () => {
      live = false;
    };
  }, [screen, push]);

  /** Grava `next` em cada canal ligado; se algum falha, volta tudo atrás e diz porquê. */
  async function save(next: PushPrefs, channels: { push: boolean; email: boolean }) {
    const before = { prefs, pushOn, emailOn };
    setPrefs(next);
    setPushOn(channels.push);
    setEmailOn(channels.email);
    setFailed(false);
    try {
      const device = channels.push ? await savePushPrefs(next, week, locale) : null;
      const mail = channels.email ? await saveEmailPrefs(next, week, locale) : null;
      setPushOn(!!device && anyOn(device));
      setEmailOn(!!mail);
      setPrefs(device ?? mail ?? next);
    } catch {
      setPrefs(before.prefs);
      setPushOn(before.pushOn);
      setEmailOn(before.emailOn);
      setFailed(true);
    }
  }

  async function activate() {
    const answer = await askNotifyPermission();
    setScreen(notifyScreen(readNotifyEnv()));
    if (answer === 'granted' && push) await save(prefs, { push: true, email: false });
  }

  /** Desliga um canal sem tocar no outro. */
  async function channelOff(which: 'push' | 'email') {
    setFailed(false);
    try {
      if (which === 'push') {
        await savePushPrefs(PUSH_OFF, week, locale);
        setPushOn(false);
      } else {
        await saveEmailPrefs(null, week, locale);
        setEmailOn(false);
      }
    } catch {
      setFailed(true);
    }
  }

  function toggleChannel(which: 'push' | 'email') {
    const on = which === 'push' ? pushOn : emailOn;
    if (on) return void channelOff(which);
    const next = anyOn(prefs) ? prefs : PUSH_ON;
    void save(next, { push: which === 'push', email: which === 'email' });
  }

  const blocked = screen === 'denied' || screen === 'unsupported';
  const asking = screen === 'ask';
  const pushLive = !blocked && push;
  const oneChannel = pushOn || emailOn;
  const serverLive = asking ? pushLive : oneChannel;
  const serverHint = (hint: string) => (asking ? (push ? hint : t.pushUnsupported) : oneChannel ? hint : t.noChannel);

  function toggle(kind: PushKind) {
    const next = { ...prefs, [kind]: !prefs[kind] };
    if (asking) setPrefs(next);
    else void save(next, { push: pushOn, email: emailOn });
  }

  const server = (kind: PushKind, label: string, hint: string) => (
    <Row label={label} hint={serverHint(hint)} on={prefs[kind]} live={serverLive} onToggle={() => toggle(kind)} />
  );
  const rest = (
    <Row
      label={t.restOver}
      hint={asking ? t.restOverHint : blocked ? t.restOverPhoneBlocked : t.restOverPhone}
      on={restOn}
      live={!blocked}
      onToggle={() => setRestOverOn(!restOn)}
    />
  );

  // Frame 1: uma só lista, a do pedido. Frames 3 e 5 e já ligadas: os canais em cima.
  const switches = asking ? (
    <section className="card">
      {server('daily', t.daily, t.dailyHint)}
      {rest}
      {server('trainer', t.coach, t.coachHint)}
      {server('events', t.events, t.eventsHint)}
      {server('weekly', t.weekly, t.weeklyHint)}
    </section>
  ) : (
    <>
      <section className="card">
        <p className="label">{t.channelsTitle}</p>
        <div style={{ marginTop: 'var(--sp-3)' }}>
          <Row
            label={t.pushChannel}
            hint={blocked ? t.pushChannelBlocked : push ? t.pushChannelHint : t.pushUnsupported}
            on={pushOn}
            live={pushLive}
            onToggle={() => toggleChannel('push')}
          />
          <Row
            label={t.emailChannel}
            hint={
              email ? (
                <>
                  {t.emailChannelTo} <strong>{email}</strong>
                  {t.emailChannelSuffix}
                </>
              ) : (
                t.emailNoAccount
              )
            }
            on={emailOn}
            live={!!email}
            onToggle={() => toggleChannel('email')}
          />
        </div>
      </section>
      <section className="card">
        <p className="label">{t.whatTitle}</p>
        <div style={{ marginTop: 'var(--sp-3)' }}>
          {server('daily', t.daily, t.dailyHint)}
          {server('trainer', t.coach, t.coachHint)}
          {server('events', t.events, t.eventsHint)}
          {server('weekly', t.weekly, t.weeklyHint)}
          {rest}
        </div>
      </section>
    </>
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
            {failure}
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
                <Icon name={pushOn && !emailOn ? 'check' : 'info'} size={20} strokeWidth={2} />
                <div>
                  <p className="notice-title">{pushOn && !emailOn ? t.onTitle : t.bothTitle}</p>
                  <p className="notice-body">{pushOn && !emailOn ? t.onBody : t.bothBody}</p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
