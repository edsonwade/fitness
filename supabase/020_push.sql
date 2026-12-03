-- =========================================================================
-- 020 · os avisos com a app fechada (Web Push)
--
-- T2 de .claude/skills/phase-026-notificacoes/PLANO.md. Ele, 2026-10-17: "começa pelo 2"
-- — Treino do dia, Sessão com o treinador e Resumo de domingo, que até aqui estavam à
-- vista e desligados. Escolheu Supabase Edge Function + pg_cron.
--
--   push_subscriptions — um aparelho que aceitou avisos: o endereço do push, as chaves,
--                        o fuso, a língua, a semana (nome e descanso de cada dia) e os
--                        três interruptores.
--   push_sent          — o que já foi mandado, para nunca mandar o mesmo aviso duas vezes.
--   push_subscribe()   — guarda o aparelho da conta que está a usar o browser agora.
--   cron push-cron     — de 5 em 5 minutos chama a Edge Function supabase/functions/push-cron.
--
-- Só tabelas novas: não mexe numa linha que já exista. É idempotente.
-- Correr uma vez no SQL editor do Supabase, DEPOIS do passo 0 (o segredo no Vault).
--
-- PASSO 0, antes de correr isto (uma vez; o valor é o mesmo que o CRON_SECRET da função):
--   select vault.create_secret('<o segredo>', 'push_cron_secret');
-- =========================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.push_subscriptions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users on delete cascade,
  endpoint      text not null unique,
  p256dh        text not null,
  auth          text not null,
  tz            text not null default 'Europe/Lisbon',
  locale        text not null default 'pt' check (locale in ('pt', 'en', 'es', 'fr')),
  -- Sete entradas, segunda a domingo: {"name": "...", "rest": false, "exercises": 6, "sets": 20}.
  -- É a app que a escreve, porque a semana resolvida (dias arrastados, exercícios
  -- acrescentados) só existe no cliente.
  week          jsonb not null default '[]'::jsonb,
  daily         boolean not null default true,
  trainer       boolean not null default true,
  weekly        boolean not null default true,
  -- "Adiar 15 min" do frame 2: o tick seguinte a esta hora volta a mandar o Treino do dia.
  snooze_until  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists push_subscriptions_user on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_own on public.push_subscriptions;
create policy push_subscriptions_own on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create table if not exists public.push_sent (
  user_id  uuid not null references auth.users on delete cascade,
  kind     text not null check (kind in ('daily', 'trainer', 'weekly')),
  key      text not null,
  sent_at  timestamptz not null default now(),
  primary key (user_id, kind, key)
);

alter table public.push_sent enable row level security;
-- Sem políticas: só a função (service_role) lá chega.

-- O mesmo browser pode passar de uma conta para outra. O endereço do push é do aparelho,
-- e com RLS a conta nova não conseguia tocar na linha da antiga; esta função passa-a para
-- quem está agora, e só a partir do próprio endereço, que só esse browser conhece.
create or replace function public.push_subscribe(
  p_endpoint text,
  p_p256dh   text,
  p_auth     text,
  p_tz       text,
  p_locale   text,
  p_week     jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, tz, locale, week)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, p_tz, p_locale, p_week)
  on conflict (endpoint) do update set
    user_id    = excluded.user_id,
    p256dh     = excluded.p256dh,
    auth       = excluded.auth,
    tz         = excluded.tz,
    locale     = excluded.locale,
    week       = excluded.week,
    updated_at = now();
end;
$$;

revoke all on function public.push_subscribe(text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text, text, jsonb) to authenticated;

-- O relógio. O segredo vem do Vault na hora, para não ficar escrito neste ficheiro.
select cron.unschedule('push-cron') where exists (select 1 from cron.job where jobname = 'push-cron');
select cron.schedule(
  'push-cron',
  '*/5 * * * *',
  $cron$
  select net.http_post(
    url     := 'https://loiiwelbzbweacpwpzil.supabase.co/functions/v1/push-cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_cron_secret')
    ),
    body    := '{"action":"tick"}'::jsonb
  );
  $cron$
);
