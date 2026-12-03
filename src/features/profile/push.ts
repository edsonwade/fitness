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

export type PushKind = 'daily' | 'trainer' | 'weekly';
export type PushPrefs = Record<PushKind, boolean>;

export const PUSH_OFF: PushPrefs = { daily: false, trainer: false, weekly: false };
export const PUSH_ON: PushPrefs = { daily: true, trainer: true, weekly: true };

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

/** O que está guardado para este aparelho. Sem linha, os três estão desligados. */
export async function loadPushPrefs(): Promise<PushPrefs> {
  const sub = await existingSubscription();
  if (!sub) return PUSH_OFF;
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('daily, trainer, weekly')
    .eq('endpoint', sub.endpoint)
    .maybeSingle();
  if (error || !data) return PUSH_OFF;
  return { daily: !!data.daily, trainer: !!data.trainer, weekly: !!data.weekly };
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

  if (!prefs.daily && !prefs.trainer && !prefs.weekly) {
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

const SYNCED_KEY = 'fitness.push.synced';

/**
 * Mantém a semana, o fuso e a língua da subscrição em dia: um dia arrastado ou um
 * exercício acrescentado muda o que o aviso das 10:00 tem de dizer. Só escreve quando
 * mudou alguma coisa e só se este aparelho já está subscrito. Não desenha nada.
 */
export function PushWeekSync() {
  const week = usePushWeek();
  const { locale } = useLocale();

  useEffect(() => {
    if (!week.length || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const stamp = JSON.stringify([week, locale, timeZone()]);
    let last: string | null = null;
    try {
      last = localStorage.getItem(SYNCED_KEY);
    } catch {
      /* sem armazenamento, volta a gravar: é idempotente */
    }
    if (last === stamp) return;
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
  }, [week, locale]);

  return null;
}
