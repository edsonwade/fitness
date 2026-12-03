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
