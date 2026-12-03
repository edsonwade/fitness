/**
 * O que é devido em cada tick — T2 de .claude/skills/phase-026-notificacoes/PLANO.md.
 *
 * Lógica pura, sem Deno nem rede, para os testes do vitest
 * (src/features/profile/push-due.test.ts) a correrem como o resto. O `index.ts` lê a base,
 * chama `dueNotices` e envia.
 *
 * O cron corre de 5 em 5 minutos, por isso cada janela tem 5 minutos: um tick cai sempre
 * dentro dela, e só um. O `push_sent` é a segunda rede, para um tick repetido.
 *
 * notificacoes-por-email, T2 (.claude/skills/notificacoes-por-email/PLANO.md): os eventos do
 * Calendário são o 4.º aviso, e `emailFor` faz do mesmo aviso um e-mail. Os dois canais
 * calculam os avisos aqui, com as mesmas regras; só o envio muda.
 */

export type Locale = 'pt' | 'en' | 'es' | 'fr';

/** Um dia da semana como a app o resolveu: `no` é o número do dia na rota /treino/:dia. */
export type WeekDay = { no?: number; name: string; rest: boolean; exercises?: number; sets?: number };

export type Subscription = {
  user_id: string;
  tz: string;
  locale: Locale;
  week: WeekDay[];
  daily: boolean;
  trainer: boolean;
  weekly: boolean;
  /** Eventos do calendário. Uma linha de antes da 021 não tem a coluna: conta como ligado. */
  events?: boolean;
  snooze_until: string | null;
};

export type Booking = { id: string; starts_at: string; trainer_name: string | null };

/** Uma linha de `calendar_events` (018): o dia e a hora são os da pessoa, sem fuso. */
export type CalendarEvent = {
  id: string;
  local_date: string;
  local_time: string | null;
  title: string;
  note: string | null;
  notify?: boolean;
};

export type NoticeKind = 'daily' | 'trainer' | 'weekly' | 'event';

export type Notice = {
  kind: NoticeKind;
  /** Com o `kind` e a conta, o que torna o aviso único em `push_sent`. */
  key: string;
  title: string;
  body: string;
  /** Para onde o toque leva, a partir da raiz da app. */
  url: string;
  /** Para onde leva o "Começar" do frame 2: a sessão do dia. */
  startUrl?: string;
  /** As ações do frame 2. Só o Treino do dia as tem. */
  actions?: { action: 'start' | 'snooze'; title: string }[];
};

export const TICK_MIN = 5;
const DAILY_AT = 10 * 60;
const WEEKLY_AT = 20 * 60;
const COACH_LEAD_MIN = 60;
/** Frame 1 de proto/v2/13-notificacoes.html: "ou às 09:00 se não tiver hora". */
const EVENT_DEFAULT_AT = 9 * 60;

/** A data, o dia da semana (0 = segunda) e os minutos do dia, no fuso do aparelho. */
export function localParts(now: Date, tz: string): { date: string; weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday'));
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    weekday,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function inWindow(minutes: number, at: number): boolean {
  return minutes >= at && minutes < at + TICK_MIN;
}

const TEXT = {
  pt: {
    dailyTitle: (name: string) => `Treino às 10h · ${name}`,
    dailyBody: (ex: number, sets: number) => `${ex} exercícios, ${sets} séries.`,
    lastDay: 'É o último dia de treino da semana.',
    start: 'Começar',
    snooze: 'Adiar 15 min',
    coachTitle: 'Sessão com o treinador',
    coachBody: (who: string | null, at: string) => (who ? `${who}, às ${at}.` : `Às ${at}.`),
    weeklyTitle: 'Resumo da semana',
    weeklyBody: (n: number) =>
      n === 0 ? 'Nenhuma sessão esta semana.' : n === 1 ? '1 sessão esta semana.' : `${n} sessões esta semana.`,
    eventTitle: (title: string, at: string | null) => (at ? `Hoje às ${at} · ${title}` : `Hoje · ${title}`),
    eventNote: (note: string) => `A nota que escreveste: "${note}"`,
    dateLocale: 'pt-PT',
    open: 'Abrir a app',
    footer: 'Recebes isto porque ligaste Por e-mail em Perfil › Definições › Notificações. É lá que se desliga, este ou todos.',
  },
  en: {
    dailyTitle: (name: string) => `Training at 10 · ${name}`,
    dailyBody: (ex: number, sets: number) => `${ex} exercises, ${sets} sets.`,
    lastDay: 'It is the last training day of the week.',
    start: 'Start',
    snooze: 'Snooze 15 min',
    coachTitle: 'Session with your trainer',
    coachBody: (who: string | null, at: string) => (who ? `${who}, at ${at}.` : `At ${at}.`),
    weeklyTitle: 'Your week',
    weeklyBody: (n: number) =>
      n === 0 ? 'No sessions this week.' : n === 1 ? '1 session this week.' : `${n} sessions this week.`,
    eventTitle: (title: string, at: string | null) => (at ? `Today at ${at} · ${title}` : `Today · ${title}`),
    eventNote: (note: string) => `Your note: "${note}"`,
    dateLocale: 'en-GB',
    open: 'Open the app',
    footer: 'You get this because you turned on By email in Profile › Settings › Notifications. That is where you turn it off, this one or all of them.',
  },
  es: {
    dailyTitle: (name: string) => `Entreno a las 10 · ${name}`,
    dailyBody: (ex: number, sets: number) => `${ex} ejercicios, ${sets} series.`,
    lastDay: 'Es el último día de entreno de la semana.',
    start: 'Empezar',
    snooze: 'Aplazar 15 min',
    coachTitle: 'Sesión con el entrenador',
    coachBody: (who: string | null, at: string) => (who ? `${who}, a las ${at}.` : `A las ${at}.`),
    weeklyTitle: 'Resumen de la semana',
    weeklyBody: (n: number) =>
      n === 0 ? 'Ninguna sesión esta semana.' : n === 1 ? '1 sesión esta semana.' : `${n} sesiones esta semana.`,
    eventTitle: (title: string, at: string | null) => (at ? `Hoy a las ${at} · ${title}` : `Hoy · ${title}`),
    eventNote: (note: string) => `Tu nota: "${note}"`,
    dateLocale: 'es-ES',
    open: 'Abrir la app',
    footer: 'Recibes esto porque activaste Por correo en Perfil › Ajustes › Notificaciones. Ahí se desactiva, este o todos.',
  },
  fr: {
    dailyTitle: (name: string) => `Entraînement à 10 h · ${name}`,
    dailyBody: (ex: number, sets: number) => `${ex} exercices, ${sets} séries.`,
    lastDay: "C'est le dernier jour d'entraînement de la semaine.",
    start: 'Commencer',
    snooze: 'Reporter 15 min',
    coachTitle: "Séance avec l'entraîneur",
    coachBody: (who: string | null, at: string) => (who ? `${who}, à ${at}.` : `À ${at}.`),
    weeklyTitle: 'Résumé de la semaine',
    weeklyBody: (n: number) =>
      n === 0 ? 'Aucune séance cette semaine.' : n === 1 ? '1 séance cette semaine.' : `${n} séances cette semaine.`,
    eventTitle: (title: string, at: string | null) => (at ? `Aujourd'hui à ${at} · ${title}` : `Aujourd'hui · ${title}`),
    eventNote: (note: string) => `Ta note : « ${note} »`,
    dateLocale: 'fr-FR',
    open: "Ouvrir l'app",
    footer: 'Tu reçois ceci parce que tu as activé Par e-mail dans Profil › Réglages › Notifications. C’est là qu’on le désactive, celui-ci ou tous.',
  },
} as const;

function hhmm(iso: string, tz: string): string {
  const m = localParts(new Date(iso), tz).minutes;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "Quinta-feira, 3 de dezembro", a partir de um AAAA-MM-DD, sem passar por fuso nenhum. */
function longDate(date: string, locale: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const s = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** O aviso de um evento, no dia dele. A chave leva a data: mudar o evento de dia volta a avisar. */
export function eventNotice(ev: CalendarEvent, locale: Locale): Notice {
  const t = TEXT[locale] ?? TEXT.pt;
  const date = `${longDate(ev.local_date, t.dateLocale)}.`;
  const note = ev.note?.trim();
  return {
    kind: 'event',
    key: `${ev.id}@${ev.local_date}`,
    title: t.eventTitle(ev.title, ev.local_time),
    body: note ? `${date} ${t.eventNote(note)}` : date,
    url: `calendario?dia=${ev.local_date}`,
  };
}

/** O Treino do dia de hoje, ou null num dia de descanso ou sem semana guardada. */
export function dailyNotice(sub: Subscription, now: Date): Notice | null {
  const { date, weekday } = localParts(now, sub.tz);
  const day = sub.week[weekday];
  if (!day || day.rest) return null;
  const t = TEXT[sub.locale] ?? TEXT.pt;
  const last = sub.week.slice(weekday + 1, 7).every((d) => d.rest);
  const body = [
    day.exercises && day.sets ? t.dailyBody(day.exercises, day.sets) : null,
    last ? t.lastDay : null,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    kind: 'daily',
    key: date,
    title: t.dailyTitle(day.name),
    body,
    url: day.no ? `treino/${day.no}` : 'treino',
    startUrl: day.no ? `treino/${day.no}/executar` : 'treino',
    actions: [
      { action: 'start', title: t.start },
      { action: 'snooze', title: t.snooze },
    ],
  };
}

/**
 * Os avisos devidos agora para um aparelho.
 * `sessionsThisWeek` são os `performed_at` das sessões da conta nos últimos 7 dias; aqui
 * conta-se só o que cai de segunda até hoje, no fuso do aparelho.
 */
export function dueNotices(
  sub: Subscription,
  now: Date,
  bookings: Booking[],
  sessionsThisWeek: string[],
  events: CalendarEvent[] = [],
): Notice[] {
  const out: Notice[] = [];
  const { date, weekday, minutes } = localParts(now, sub.tz);
  const t = TEXT[sub.locale] ?? TEXT.pt;

  if (sub.daily && inWindow(minutes, DAILY_AT)) {
    const n = dailyNotice(sub, now);
    if (n) out.push(n);
  }

  if (sub.trainer) {
    const from = now.getTime() + COACH_LEAD_MIN * 60_000;
    for (const b of bookings) {
      const at = Date.parse(b.starts_at);
      if (at >= from && at < from + TICK_MIN * 60_000) {
        out.push({
          kind: 'trainer',
          key: b.id,
          title: t.coachTitle,
          body: t.coachBody(b.trainer_name, hhmm(b.starts_at, sub.tz)),
          url: 'equipa',
        });
      }
    }
  }

  if (sub.weekly && weekday === 6 && inWindow(minutes, WEEKLY_AT)) {
    const monday = localParts(new Date(now.getTime() - 6 * 86_400_000), sub.tz).date;
    const n = sessionsThisWeek.filter((iso) => {
      const d = localParts(new Date(iso), sub.tz).date;
      return d >= monday && d <= date;
    }).length;
    out.push({ kind: 'weekly', key: date, title: t.weeklyTitle, body: t.weeklyBody(n), url: 'progresso' });
  }

  if (sub.events !== false) {
    for (const ev of events) {
      if (ev.notify === false || ev.local_date !== date) continue;
      const at = ev.local_time ? minutesOf(ev.local_time) : EVENT_DEFAULT_AT;
      if (inWindow(minutes, at)) out.push(eventNotice(ev, sub.locale));
    }
  }

  return out;
}

/** O "Adiar 15 min" chegou à hora: o primeiro tick depois dela volta a mandar o Treino do dia. */
export function snoozeDue(sub: Subscription, now: Date): boolean {
  return sub.snooze_until !== null && Date.parse(sub.snooze_until) <= now.getTime() + 60_000;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** O volt de proto/v2/tokens.css: um e-mail não lê variáveis CSS. */
const ACCENT = '#d2f53c';
const ACCENT_INK = '#0a0a0b';

/**
 * O mesmo aviso, como e-mail — frame 6 de proto/v2/13-notificacoes.html. O assunto é o
 * título, para se ler sem abrir; por dentro, o texto do push e um só botão, "Abrir a app".
 * `appUrl` é a raiz da app publicada (o segredo APP_URL).
 */
export function emailFor(n: Notice, locale: Locale, appUrl: string): { subject: string; html: string; text: string } {
  const t = TEXT[locale] ?? TEXT.pt;
  const href = `${appUrl.replace(/\/+$/, '')}/${n.url}`;
  const html = `<!DOCTYPE html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(n.title)}</title></head>
<body style="margin:0;padding:24px 16px;background:#f4f4f5;color:#18181b;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto">
<tr><td style="background:#fff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden">
<div style="background:#0f1115;color:#fff;padding:16px 20px;font-weight:700;letter-spacing:.02em">Fitness</div>
<div style="padding:20px">
<p style="font-family:Anton,Impact,sans-serif;font-size:26px;line-height:1.1;margin:0;text-transform:uppercase">${esc(n.title)}</p>
${n.body ? `<p style="font-size:15px;line-height:1.5;color:#3f3f46;margin:12px 0 0">${esc(n.body)}</p>` : ''}
<a href="${esc(href)}" style="display:block;text-align:center;margin-top:20px;padding:14px 18px;border-radius:999px;background:${ACCENT};color:${ACCENT_INK};font-weight:700;text-decoration:none">${esc(t.open)}</a>
</div></td></tr>
<tr><td style="font-size:12px;line-height:1.5;color:#71717a;padding:16px 8px 0">${esc(t.footer)}</td></tr>
</table></body></html>`;
  const text = [n.title, n.body, `${t.open}: ${href}`, '', t.footer].filter((l) => l !== undefined).join('\n');
  return { subject: n.title, html, text };
}
