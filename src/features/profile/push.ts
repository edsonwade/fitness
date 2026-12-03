import { useEffect, useMemo } from 'react';

import { supabase } from '../../data/supabase';
import type { Locale } from '../../i18n';
import { useLocale } from '../../i18n/locale-context';
import { useDays } from '../train/custom-days';
import { useProgramme } from '../train/day-entries';
import type { WeekDay } from '../../../supabase/functions/push-cron/due';

/**
 * Os três avisos com servidor — T2 de .claude/skills/phase-026-notificacoes/PLANO.md.
 *
 * O browser subscreve o Web Push com a chave VAPID pública e guarda a subscrição em
 * `push_subscriptions` (supabase/020_push.sql), com o fuso, a língua e a semana tal como a
 * app a resolve. A Edge Function `push-cron` lê isso de 5 em 5 minutos e manda o que for
 * devido. A chave pública é pública como a publishable key do Supabase; a privada só
 * existe nos segredos da função.
 */
export const VAPID_PUBLIC_KEY =
  'BNrtKkw1CQMPFit7es3izX3RM4Uiiw-nUM6LCWpTMM_nRyEwUZDmDmElmpR4Ximpwbys9l0ZVAsBucYoBnJrOA0';

export type PushKind = 'daily' | 'trainer' | 'weekly' | 'events';
export type PushPrefs = Record<PushKind, boolean>;

export const PUSH_OFF: PushPrefs = { daily: false, trainer: false, weekly: false, events: false };
export const PUSH_ON: PushPrefs = { daily: true, trainer: true, weekly: true, events: true };

export const anyOn = (p: PushPrefs) => p.daily || p.trainer || p.weekly || p.events;

const PREF_COLUMNS = 'daily, trainer, weekly, events';

function prefsOf(row: Partial<Record<PushKind, unknown>>): PushPrefs {
  return { daily: !!row.daily, trainer: !!row.trainer, weekly: !!row.weekly, events: !!row.events };
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

async function existingSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription() : null;
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Lisbon';
  } catch {
    return 'Europe/Lisbon';
  }
}

/** Grava (ou passa para esta conta) o aparelho, com a semana, o fuso e a língua de agora. */
async function saveSubscription(sub: PushSubscription, week: WeekDay[], locale: Locale) {
  const json = sub.toJSON();
  const { error } = await supabase.rpc('push_subscribe', {
    p_endpoint: sub.endpoint,
    p_p256dh: json.keys?.p256dh ?? '',
    p_auth: json.keys?.auth ?? '',
    p_tz: timeZone(),
    p_locale: locale,
    p_week: week,
  });
  if (error) throw error;
}

/** O que está guardado para este aparelho; `null` quando não está subscrito. */
export async function loadPushPrefs(): Promise<PushPrefs | null> {
  const sub = await existingSubscription();
  if (!sub) return null;
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select(PREF_COLUMNS)
    .eq('endpoint', sub.endpoint)
    .maybeSingle();
  if (error || !data) return null;
  return prefsOf(data);
}

/**
 * Muda os três de uma vez. Com algum ligado, garante a subscrição e grava; com os três
 * desligados, a linha sai e o browser deixa de estar subscrito — nada fica a receber
 * avisos que ninguém quer.
 */
export async function savePushPrefs(prefs: PushPrefs, week: WeekDay[], locale: Locale): Promise<PushPrefs> {
  const reg = await registration();
  if (!reg) return PUSH_OFF;
  let sub = await reg.pushManager.getSubscription();

  if (!anyOn(prefs)) {
    if (sub) {
      await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe();
    }
    return PUSH_OFF;
  }

  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  }
  await saveSubscription(sub, week, locale);
  const { error } = await supabase.from('push_subscriptions').update(prefs).eq('endpoint', sub.endpoint);
  if (error) throw error;
  return prefs;
}

/** A semana como o servidor a precisa: segunda a domingo, com o nome e o volume do bloco 1. */
export function usePushWeek(): WeekDay[] {
  const { days } = useDays();
  const { resolve } = useProgramme('b1');
  return useMemo(
    () =>
      days.slice(0, 7).map((d) => {
        const entries = d.type === 'rest' ? [] : resolve(d.day, d.no).entries;
        return {
          no: d.no,
          name: d.name,
          rest: d.type === 'rest',
          exercises: entries.length,
          sets: entries.reduce((n, e) => n + (Number(e.prescription.s) || 0), 0),
        };
      }),
    [days, resolve],
  );
}

// ---- o canal e-mail (notificacoes-por-email, T3) ----------------------------
//
// Uma linha por conta em `email_subscriptions` (supabase/021_email_e_eventos.sql), escrita
// pela app: a RLS só deixa o dono. O endereço não se guarda, é o da conta, e o servidor
// lê-o na hora. Os quatro interruptores são os mesmos do telemóvel.

/** O e-mail da conta com sessão, ou `null` sem sessão. */
export async function accountEmail(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.email ?? null;
}

async function accountId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** O que está guardado para o e-mail desta conta; `null` com o canal desligado. */
export async function loadEmailPrefs(): Promise<PushPrefs | null> {
  const uid = await accountId();
  if (!uid) return null;
  const { data, error } = await supabase
    .from('email_subscriptions')
    .select(PREF_COLUMNS)
    .eq('user_id', uid)
    .maybeSingle();
  if (error || !data) return null;
  return prefsOf(data);
}

/** Liga (ou atualiza) o canal com estes avisos; `null` desliga-o e a linha sai. */
export async function saveEmailPrefs(prefs: PushPrefs | null, week: WeekDay[], locale: Locale): Promise<PushPrefs | null> {
  const uid = await accountId();
  if (!uid) return null;
  if (!prefs) {
    const { error } = await supabase.from('email_subscriptions').delete().eq('user_id', uid);
    if (error) throw error;
    return null;
  }
  const { error } = await supabase
    .from('email_subscriptions')
    .upsert({ user_id: uid, tz: timeZone(), locale, week, ...prefs }, { onConflict: 'user_id' });
  if (error) throw error;
  return prefs;
}

const SYNCED_KEY = 'fitness.push.synced';
const EMAIL_SYNCED_KEY = 'fitness.email.synced';

function lastStamp(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; /* sem armazenamento, volta a gravar: é idempotente */
  }
}


/**
 * Mantém a semana, o fuso e a língua em dia nos dois canais: um dia arrastado ou um
 * exercício acrescentado muda o que o aviso das 10:00 tem de dizer. Só escreve quando
 * mudou alguma coisa, e só no canal que está ligado (o aparelho subscrito, a linha do
 * e-mail da conta). Não desenha nada.
 */
export function PushWeekSync() {
  const week = usePushWeek();
  const { locale } = useLocale();

  useEffect(() => {
    if (!week.length) return;
    const stamp = JSON.stringify([week, locale, timeZone()]);

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && lastStamp(SYNCED_KEY) !== stamp) {
      void (async () => {
        const sub = await existingSubscription();
        if (!sub) return;
        try {
          await saveSubscription(sub, week, locale);
          localStorage.setItem(SYNCED_KEY, stamp);
        } catch {
          /* Sem rede fica para a próxima abertura. */
        }
      })();
    }

    if (lastStamp(EMAIL_SYNCED_KEY) !== stamp) {
      void (async () => {
        const uid = await accountId();
        if (!uid) return;
        // Sem linha, o update não mexe em nada: o canal continua desligado.
        const { error } = await supabase
          .from('email_subscriptions')
          .update({ week, locale, tz: timeZone() })
          .eq('user_id', uid);
        if (!error) {
          try {
            localStorage.setItem(EMAIL_SYNCED_KEY, stamp);
          } catch {
            /* idem */
          }
        }
      })();
    }
  }, [week, locale]);

  return null;
}
