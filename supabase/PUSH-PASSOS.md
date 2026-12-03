# Avisos com a app fechada — o que corres no Supabase

Skill `phase-026-notificacoes`, invoca-se com `/phase-026-notificacoes`.
Plano: `.claude/skills/phase-026-notificacoes/PLANO.md`, secção T2.

Tudo se faz no painel do Supabase (https://supabase.com/dashboard, projeto `loiiwelbzbweacpwpzil`).
Não é preciso CLI nem terminal. São quatro passos, e a ordem conta.

Os valores secretos estão fora do repositório, neste ficheiro:
`~/.config/fitness-push/push-secrets.env` (gerado de novo a 2026-12-01; só tu o lês).
Para os veres: `! cat` desse caminho. Já não é temporário.

---

## 1 · Os segredos da função

Painel → **Edge Functions** → **Secrets** → acrescenta os quatro, com os valores do ficheiro:

| Nome | Valor |
|---|---|
| `VAPID_PUBLIC_KEY` | o do ficheiro (é o mesmo que está em `src/features/profile/push.ts`) |
| `VAPID_PRIVATE_KEY` | o do ficheiro. **Nunca vai para o repositório.** |
| `VAPID_SUBJECT` | `https://loiiwelbzbweacpwpzil.supabase.co` |
| `CRON_SECRET` | o do ficheiro. Volta a ser preciso no passo 3. |

O `SUPABASE_URL` e o `SUPABASE_SERVICE_ROLE_KEY` já existem: o Supabase dá-os sozinho a todas as funções.

## 2 · A função `push-cron`

Painel → **Edge Functions** → **Deploy a new function** → **Via Editor**.

1. Nome: `push-cron`. Tem de ser este nome, porque o cron e o service worker chamam-na por ele.
2. Dois ficheiros, com o conteúdo copiado tal e qual:
   - `index.ts` ← `supabase/functions/push-cron/index.ts`
   - `due.ts` ← `supabase/functions/push-cron/due.ts` (no editor: **Add file**)
3. **Deploy function**.
4. Na função, separador **Details** (ou **Settings**): desliga **Verify JWT** / **Enforce JWT verification** e grava.
   Sem isto, o cron e o botão "Adiar 15 min" levam 401. A função protege-se sozinha: o tick exige o
   `CRON_SECRET`, e o adiar só funciona com o endereço do push do aparelho.

## 3 · O segredo do cron no Vault

Painel → **SQL Editor** → nova query → corre isto, com o **mesmo** `CRON_SECRET` do passo 1:

```sql
select vault.create_secret('<CRON_SECRET>', 'push_cron_secret');
```

Uma vez só. Se tiveres de o trocar: `select vault.update_secret(id, '<novo>') from vault.secrets where name = 'push_cron_secret';`

## 4 · A migração

Painel → **SQL Editor** → cola o `supabase/020_push.sql` inteiro → **Run**.

Cria as tabelas `push_subscriptions` e `push_sent`, a função `push_subscribe()` e o cron `push-cron`, que corre de 5 em 5 minutos.
Só cria coisas novas e não mexe em nada do que já existe. É idempotente: podes correr outra vez.

Se der erro em `pg_cron` ou `pg_net`: Painel → **Database** → **Extensions** → liga as duas e corre outra vez.

---

## Ver se ficou bem

- **A função responde.** Painel → Edge Functions → `push-cron` → **Test**: método POST, header
  `x-cron-secret: <CRON_SECRET>`, body `{"action":"tick"}`, e no URL `?dry=1`. Tem de devolver
  `{"subscriptions": N, "notices": [...]}`. Com `dry=1` não manda nada: só mostra o que mandaria agora.
- **O cron corre.** SQL Editor:
  ```sql
  select status, return_message, start_time from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'push-cron')
  order by start_time desc limit 5;
  ```
  Tem de haver uma linha nova de 5 em 5 minutos, com `succeeded`.
- **As respostas da função.** SQL Editor: `select status_code, content from net._http_response order by created desc limit 5;`
  `200` está bem; `403` quer dizer que o segredo do Vault não é igual ao `CRON_SECRET`.
- **O teu aparelho está subscrito.** Depois de carregares em Ativar no ecrã Notificações:
  `select endpoint, tz, locale, daily, trainer, weekly from push_subscriptions;`

Os testes do ecrã e dos avisos estão em `.claude/skills/phase-026-notificacoes/COMO-TESTAR.md`, secção T2.

---

# Os avisos também por e-mail, e os eventos do calendário (021)

Skill `notificacoes-por-email`, invoca-se com `/notificacoes-por-email`.
Plano: `.claude/skills/notificacoes-por-email/PLANO.md`, secção T2.

**A ordem conta.** A função nova lê `email_subscriptions` e `push_sent.channel`. Se fizeres o deploy
antes de correr a 021, o tick dá 500 até a correres.

## 5 · A conta no Resend

1. Cria a conta em https://resend.com, com o e-mail para onde queres receber os avisos.
   Sem domínio verificado, o Resend só entrega ao e-mail da própria conta Resend. Para os testes chega,
   desde que seja o mesmo e-mail da tua conta da app.
2. **API Keys** → **Create API key**, com a permissão *Sending access*. Copia a chave (`re_...`).
   Só a vês uma vez.

## 6 · A migração 021

Painel → **SQL Editor** → cola o `supabase/021_email_e_eventos.sql` inteiro → **Run**.

- Cria `email_subscriptions` (uma por conta, só o dono lhe chega).
- Acrescenta `push_subscriptions.events` e `push_sent.channel`. As linhas antigas ficam com `push`.
- Reagenda o cron com 30 s de timeout, porque os 5 s davam `timed_out`.

As duas consultas do fim têm de dar `rls = true` e `timeout_30s = true`. Pode-se correr outra vez.

## 7 · Os segredos novos da função

Painel → **Edge Functions** → **Secrets**:

| Nome | Valor |
|---|---|
| `RESEND_API_KEY` | a chave `re_...` do passo 5. **Nunca vai para o repositório.** |
| `EMAIL_FROM` | opcional. Sem ele: `Fitness <onboarding@resend.dev>`. Com domínio verificado: `Fitness <avisos@o-teu-dominio>`. |
| `APP_URL` | a raiz da app publicada, onde o botão "Abrir a app" leva. |

Sem `RESEND_API_KEY` a função não tenta mandar e-mails (fica `no-resend-key` no `?dry=1`). O push continua igual.

## 8 · A função outra vez

Igual ao passo 2: `index.ts` e `due.ts`, os dois com o conteúdo novo. O **Verify JWT** fica desligado.

## Ver se ficou bem

- `?dry=1` (como no passo "A função responde") devolve agora `{"subscriptions": N, "emails": M, "notices": [...]}`.
  Cada aviso traz `channel`: `push` ou `email`.
- Depois de ligares **Por e-mail** na app: `select user_id, tz, locale, daily, trainer, weekly, events from email_subscriptions;`
- O que já foi por e-mail: `select channel, kind, key, sent_at from push_sent order by sent_at desc limit 10;`
- O cron responde a tempo: `select status_code, timed_out, error_msg from net._http_response order by created desc limit 5;`
  `200` e `timed_out = false`.

---

# Recuperar a palavra-passe: o link vale 10 minutos (T6 · B4/B5)

Skill `notificacoes-por-email`, invoca-se com `/notificacoes-por-email`.
Plano: `.claude/skills/notificacoes-por-email/PLANO.md`, B4 e B5.

A app fecha a recuperação aos 10 minutos (`RECOVERY_WINDOW_MS` em `src/features/auth/recovery.ts`).
O servidor tem de dizer o mesmo. Se não disser, o link continua válido durante 1 hora.

## Mais rápido: o script

No teu terminal, com um token de https://supabase.com/dashboard/account/tokens:

    SUPABASE_ACCESS_TOKEN=sbp_... bash supabase/recuperacao-10-min.sh

Faz os passos 9 e 10 e lê outra vez para confirmar. Tem de acabar em `OK: o link vale 10 minutos no servidor.`
Sem o script, fazem-se à mão:

## 9 · O prazo do link

Authentication › Sign In / Providers › Email › **Email OTP Expiration** = `600`.
É global: a confirmação de conta e os convites também passam a valer 10 minutos.

## 10 · A frase no e-mail

Authentication › Emails › **Reset Password**: acrescenta, antes ou depois do botão:

    <p>O link vale 10 minutos e só se usa uma vez.</p>

## Ver se ficou bem

- Pede um link e espera 11 minutos antes de clicar. Tem de aparecer "Este link já não é válido".
- Pede outro, usa-o e clica outra vez no mesmo link. Tem de aparecer "Este link já não é válido".
- Os 7 testes completos estão em `.claude/skills/notificacoes-por-email/COMO-TESTAR.md`.
