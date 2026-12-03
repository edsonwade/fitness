/**
 * O que é devido em cada tick — T2 de .claude/skills/phase-026-notificacoes/PLANO.md.
 *
 * Lógica pura, sem Deno nem rede, para os testes do vitest
 * (src/features/profile/push-due.test.ts) a correrem como o resto. O `index.ts` lê a base,
 * chama `dueNotices` e envia.
 *
 * O cron corre de 5 em 5 minutos, por isso cada janela tem 5 minutos: um tick cai sempre
 * dentro dela, e só um. O `push_sent` é a segunda rede, para um tick repetido.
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
  snooze_until: string | null;
};

export type Booking = { id: string; starts_at: string; trainer_name: string | null };

export type NoticeKind = 'daily' | 'trainer' | 'weekly';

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
  },
} as const;

function hhmm(iso: string, tz: string): string {
  const m = localParts(new Date(iso), tz).minutes;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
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

  return out;
}

/** O "Adiar 15 min" chegou à hora: o primeiro tick depois dela volta a mandar o Treino do dia. */
export function snoozeDue(sub: Subscription, now: Date): boolean {
  return sub.snooze_until !== null && Date.parse(sub.snooze_until) <= now.getTime() + 60_000;
}
