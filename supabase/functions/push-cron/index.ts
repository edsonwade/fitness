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
 */
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

import { dailyNotice, dueNotices, snoozeDue, type Notice, type Subscription } from './due.ts';

type Row = Subscription & { id: string; endpoint: string; p256dh: string; auth: string };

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

async function tick(dry: boolean) {
  const now = new Date();
  const { data: subs, error } = await db.from('push_subscriptions').select('*');
  if (error) throw error;
  const rows = (subs ?? []) as Row[];
  if (!rows.length) return { subscriptions: 0, notices: [] };

  const users = [...new Set(rows.map((r) => r.user_id))];
  const soon = new Date(now.getTime() + 2 * 60 * 60_000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();

  const [bookings, sessions, sent] = await Promise.all([
    db
      .from('trainer_sessions')
      .select('id, user_id, starts_at, trainers(name)')
      .in('user_id', users)
      .gte('starts_at', now.toISOString())
      .lt('starts_at', soon),
    db.from('sessions').select('user_id, performed_at').in('user_id', users).gte('performed_at', weekAgo),
    db.from('push_sent').select('user_id, kind, key').in('user_id', users).gte('sent_at', weekAgo),
  ]);
  for (const r of [bookings, sessions, sent]) if (r.error) throw r.error;

  const already = new Set((sent.data ?? []).map((s) => `${s.user_id}|${s.kind}|${s.key}`));
  const report: { user_id: string; kind: string; key: string; title: string; body: string; result: string }[] = [];

  for (const row of rows) {
    const mine = (bookings.data ?? [])
      .filter((b) => b.user_id === row.user_id)
      .map((b) => ({
        id: b.id as string,
        starts_at: b.starts_at as string,
        trainer_name: ((b.trainers as { name?: string } | null)?.name ?? null) || null,
      }));
    const performed = (sessions.data ?? []).filter((s) => s.user_id === row.user_id).map((s) => s.performed_at as string);

    const notices = dueNotices(row, now, mine, performed).filter(
      (n) => !already.has(`${row.user_id}|${n.kind}|${n.key}`),
    );

    // O adiado volta sem passar pelo push_sent: já lá está de propósito, desde a primeira vez.
    const snoozed = snoozeDue(row, now) ? dailyNotice(row, now) : null;
    if (snoozed) notices.push(snoozed);

    for (const n of notices) {
      const result = dry ? 'dry' : await send(row, n);
      report.push({ user_id: row.user_id, kind: n.kind, key: n.key, title: n.title, body: n.body, result });
      if (dry) continue;
      if (result === 'gone') {
        await db.from('push_subscriptions').delete().eq('id', row.id);
        break;
      }
      if (result === 'sent' && n !== snoozed) {
        already.add(`${row.user_id}|${n.kind}|${n.key}`);
        await db.from('push_sent').upsert({ user_id: row.user_id, kind: n.kind, key: n.key });
      }
    }
    if (!dry && snoozeDue(row, now)) {
      await db.from('push_subscriptions').update({ snooze_until: null }).eq('id', row.id);
    }
  }

  return { subscriptions: rows.length, notices: report };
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
