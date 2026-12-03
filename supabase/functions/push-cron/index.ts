/**
 * push-cron — a Edge Function dos três avisos com servidor.
 * T2 de .claude/skills/phase-026-notificacoes/PLANO.md.
 *
 * Dois pedidos:
 *   {"action":"tick"}                       — o pg_cron, de 5 em 5 min, com o x-cron-secret.
 *                                             ?dry=1 devolve o que mandaria, sem mandar.
 *   {"action":"snooze","endpoint":"..."}    — o "Adiar 15 min" do aviso, vindo do service
 *                                             worker. O endereço do push é a prova: só esse
 *                                             browser o conhece.
 *
 * Deploy: é ele que o faz, no painel do Supabase — passos em supabase/PUSH-PASSOS.md.
 * Dois ficheiros (index.ts e due.ts), "Verify JWT" desligado.
 * Segredos: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, CRON_SECRET.
 *
 * notificacoes-por-email, T2 (.claude/skills/notificacoes-por-email/PLANO.md): o mesmo
 * cálculo serve dois canais. As linhas de push_subscriptions são aparelhos (push); as de
 * email_subscriptions são contas (e-mail pelo Resend, para o endereço da conta). O push_sent
 * guarda o que já foi por cada canal. Segredos novos: RESEND_API_KEY, EMAIL_FROM, APP_URL.
 * Sem RESEND_API_KEY o e-mail não se tenta; o push continua igual.
 */
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

import {
  dailyNotice,
  dueNotices,
  emailFor,
  snoozeDue,
  type CalendarEvent,
  type Notice,
  type Subscription,
} from './due.ts';

type Row = Subscription & { id: string; endpoint: string; p256dh: string; auth: string };
type EmailRow = Omit<Subscription, 'snooze_until'>;
type Channel = 'push' | 'email';

const env = (k: string) => Deno.env.get(k) ?? '';

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
});

webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

async function send(row: Row, n: Notice): Promise<'sent' | 'gone' | 'failed'> {
  try {
    await webpush.sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      JSON.stringify({
        title: n.title,
        body: n.body,
        tag: `${n.kind}-${n.key}`,
        url: n.url,
        startUrl: n.startUrl,
        actions: n.actions,
        endpoint: row.endpoint,
      }),
      { TTL: 60 * 60 },
    );
    return 'sent';
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    // 404/410: o aparelho desistiu da subscrição. Fica a linha a ocupar lugar, e sai.
    if (status === 404 || status === 410) return 'gone';
    console.error('push failed', status, (e as Error).message);
    return 'failed';
  }
}

const RESEND_FROM_DEFAULT = 'Fitness <onboarding@resend.dev>';

/** O endereço da conta, lido na hora: não se guarda numa tabela nossa. */
async function accountEmail(userId: string): Promise<string | null> {
  const { data, error } = await db.auth.admin.getUserById(userId);
  if (error) {
    console.error('getUserById failed', userId, error.message);
    return null;
  }
  return data.user?.email ?? null;
}

async function sendEmail(to: string, sub: EmailRow, n: Notice): Promise<'sent' | 'failed'> {
  const mail = emailFor(n, sub.locale, env('APP_URL'));
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env('RESEND_API_KEY')}`,
        'Content-Type': 'application/json',
        // Um tick repetido não manda o mesmo e-mail duas vezes, mesmo antes do push_sent.
        'Idempotency-Key': `${sub.user_id}-${n.kind}-${n.key}`,
      },
      body: JSON.stringify({
        from: env('EMAIL_FROM') || RESEND_FROM_DEFAULT,
        to: [to],
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    });
    if (res.ok) return 'sent';
    console.error('resend failed', res.status, await res.text());
    return 'failed';
  } catch (e) {
    console.error('resend failed', (e as Error).message);
    return 'failed';
  }
}

async function tick(dry: boolean) {
  const now = new Date();
  const [pushSubs, emailSubs] = await Promise.all([
    db.from('push_subscriptions').select('*'),
    db.from('email_subscriptions').select('*'),
  ]);
  if (pushSubs.error) throw pushSubs.error;
  if (emailSubs.error) throw emailSubs.error;
  const rows = (pushSubs.data ?? []) as Row[];
  const emailRows = (emailSubs.data ?? []) as EmailRow[];
  if (!rows.length && !emailRows.length) return { subscriptions: 0, emails: 0, notices: [] };

  const users = [...new Set([...rows, ...emailRows].map((r) => r.user_id))];
  const soon = new Date(now.getTime() + 2 * 60 * 60_000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  // O dia local de qualquer fuso cabe entre ontem e amanhã em UTC.
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

  const [bookings, sessions, sent, events] = await Promise.all([
    db
      .from('trainer_sessions')
      .select('id, user_id, starts_at, trainers(name)')
      .in('user_id', users)
      .gte('starts_at', now.toISOString())
      .lt('starts_at', soon),
    db.from('sessions').select('user_id, performed_at').in('user_id', users).gte('performed_at', weekAgo),
    db.from('push_sent').select('user_id, channel, kind, key').in('user_id', users).gte('sent_at', weekAgo),
    db
      .from('calendar_events')
      .select('id, user_id, local_date, local_time, title, note, notify')
      .in('user_id', users)
      .eq('notify', true)
      .gte('local_date', day(-1))
      .lte('local_date', day(1)),
  ]);
  for (const r of [bookings, sessions, sent, events]) if (r.error) throw r.error;

  const sentKey = (channel: Channel, user: string, n: Notice) => `${channel}|${user}|${n.kind}|${n.key}`;
  const already = new Set((sent.data ?? []).map((s) => `${s.channel ?? 'push'}|${s.user_id}|${s.kind}|${s.key}`));
  const report: {
    channel: Channel;
    user_id: string;
    kind: string;
    key: string;
    title: string;
    body: string;
    result: string;
  }[] = [];

  /** O que a conta tem agora: marcações, sessões da semana e eventos. Igual para os dois canais. */
  const contextOf = (userId: string) => ({
    bookings: (bookings.data ?? [])
      .filter((b) => b.user_id === userId)
      .map((b) => ({
        id: b.id as string,
        starts_at: b.starts_at as string,
        trainer_name: ((b.trainers as { name?: string } | null)?.name ?? null) || null,
      })),
    performed: (sessions.data ?? []).filter((s) => s.user_id === userId).map((s) => s.performed_at as string),
    events: (events.data ?? []).filter((e) => e.user_id === userId) as CalendarEvent[],
  });

  for (const row of rows) {
    const c = contextOf(row.user_id);
    const notices = dueNotices(row, now, c.bookings, c.performed, c.events).filter(
      (n) => !already.has(sentKey('push', row.user_id, n)),
    );

    // O adiado volta sem passar pelo push_sent: já lá está de propósito, desde a primeira vez.
    const snoozed = snoozeDue(row, now) ? dailyNotice(row, now) : null;
    if (snoozed) notices.push(snoozed);

    for (const n of notices) {
      const result = dry ? 'dry' : await send(row, n);
      report.push({ channel: 'push', user_id: row.user_id, kind: n.kind, key: n.key, title: n.title, body: n.body, result });
      if (dry) continue;
      if (result === 'gone') {
        await db.from('push_subscriptions').delete().eq('id', row.id);
        break;
      }
      if (result === 'sent' && n !== snoozed) {
        already.add(sentKey('push', row.user_id, n));
        await db.from('push_sent').upsert({ user_id: row.user_id, channel: 'push', kind: n.kind, key: n.key });
      }
    }
    if (!dry && snoozeDue(row, now)) {
      await db.from('push_subscriptions').update({ snooze_until: null }).eq('id', row.id);
    }
  }

  // O e-mail: o mesmo cálculo, sem o "Adiar 15 min", que é um botão do push.
  const canEmail = Boolean(env('RESEND_API_KEY'));
  for (const row of emailRows) {
    const c = contextOf(row.user_id);
    const notices = dueNotices({ ...row, snooze_until: null }, now, c.bookings, c.performed, c.events).filter(
      (n) => !already.has(sentKey('email', row.user_id, n)),
    );
    if (!notices.length) continue;
    const to = await accountEmail(row.user_id);
    for (const n of notices) {
      const result = !to ? 'no-address' : dry ? 'dry' : !canEmail ? 'no-resend-key' : await sendEmail(to, row, n);
      report.push({ channel: 'email', user_id: row.user_id, kind: n.kind, key: n.key, title: n.title, body: n.body, result });
      if (result === 'sent') {
        already.add(sentKey('email', row.user_id, n));
        await db.from('push_sent').upsert({ user_id: row.user_id, channel: 'email', kind: n.kind, key: n.key });
      }
    }
  }

  return { subscriptions: rows.length, emails: emailRows.length, notices: report };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  const body = (await req.json().catch(() => ({}))) as { action?: string; endpoint?: string };

  if (body.action === 'snooze') {
    if (!body.endpoint) return json({ error: 'endpoint' }, 400);
    const until = new Date(Date.now() + 15 * 60_000).toISOString();
    const { error } = await db.from('push_subscriptions').update({ snooze_until: until }).eq('endpoint', body.endpoint);
    if (error) return json({ error: error.message }, 500);
    return json({ snooze_until: until });
  }

  if (!env('CRON_SECRET') || req.headers.get('x-cron-secret') !== env('CRON_SECRET')) {
    return json({ error: 'forbidden' }, 403);
  }
  try {
    return json(await tick(new URL(req.url).searchParams.get('dry') === '1'));
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
