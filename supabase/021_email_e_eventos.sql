-- =========================================================================
-- 021 · os avisos também por e-mail, e os eventos do calendário no servidor
--
-- T2 de .claude/skills/notificacoes-por-email/PLANO.md. Ele, 2026-12-03: "o que podemos
-- fazer agora é usar o email para notificação também" (Resend, o e-mail da conta), e
-- "tudo que é evento criado ou marcado pelos usuários e os treinadores, como está para o
-- telefone".
--
--   email_subscriptions        — uma por conta: o canal "Por e-mail" ligado, com o fuso,
--                                a língua, a semana e os quatro interruptores. O endereço
--                                não se guarda aqui: é o da conta, lido na hora.
--   push_subscriptions.events  — o 4.º interruptor, Eventos do calendário, no telemóvel.
--   push_sent.channel          — 'push' ou 'email': o mesmo aviso manda-se uma vez por canal.
--                                A chave passa a (user_id, channel, kind, key) e kind aceita 'event'.
--   cron push-cron             — reagendado com timeout de 30 s (B2: desde 2026-12-03 14:40 UTC
--                                dava "Timeout of 5000 ms reached").
--
-- Só acrescenta: as linhas que já existem em push_sent ficam com channel = 'push'.
-- É idempotente. Correr uma vez no SQL editor do Supabase, depois da 020.
-- =========================================================================

-- ---- o canal e-mail -------------------------------------------------------
create table if not exists public.email_subscriptions (
  user_id     uuid primary key references auth.users on delete cascade,
  tz          text not null default 'Europe/Lisbon',
  locale      text not null default 'pt' check (locale in ('pt', 'en', 'es', 'fr')),
  -- A mesma forma que push_subscriptions.week: é a app que a escreve.
  week        jsonb not null default '[]'::jsonb,
  daily       boolean not null default true,
  trainer     boolean not null default true,
  weekly      boolean not null default true,
  events      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.email_subscriptions enable row level security;

drop policy if exists email_subscriptions_own on public.email_subscriptions;
create policy email_subscriptions_own on public.email_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop trigger if exists email_subscriptions_touch on public.email_subscriptions;
create trigger email_subscriptions_touch before update on public.email_subscriptions
  for each row execute function public.touch_updated_at();

-- ---- o 4.º interruptor no telemóvel ---------------------------------------
alter table public.push_subscriptions add column if not exists events boolean not null default true;

-- ---- o que já foi mandado, por canal --------------------------------------
alter table public.push_sent add column if not exists channel text not null default 'push';

alter table public.push_sent drop constraint if exists push_sent_channel_check;
alter table public.push_sent add constraint push_sent_channel_check check (channel in ('push', 'email'));

alter table public.push_sent drop constraint if exists push_sent_kind_check;
alter table public.push_sent add constraint push_sent_kind_check
  check (kind in ('daily', 'trainer', 'weekly', 'event'));

alter table public.push_sent drop constraint if exists push_sent_pkey;
alter table public.push_sent add constraint push_sent_pkey primary key (user_id, channel, kind, key);

-- ---- o relógio, com 30 s em vez dos 5 s por omissão do pg_net (B2) --------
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
    body    := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 30000
  );
  $cron$
);

-- ---- verificação: 1 linha com rls = true, e o cron com o timeout ----------
select c.relname as tabela, c.relrowsecurity as rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'email_subscriptions';

select jobname, schedule, command like '%timeout_milliseconds := 30000%' as timeout_30s
from cron.job where jobname = 'push-cron';
