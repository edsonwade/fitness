#!/usr/bin/env bash
# T6 · B4/B5 de .claude/skills/notificacoes-por-email/PLANO.md (skill notificacoes-por-email).
# Põe no Supabase o que a app já faz: o link de recuperação vale 10 minutos (Email OTP
# Expiration = 600) e o e-mail "Reset Password" diz isso. Só mexe nesses dois campos
# (mais o assunto, se estiver vazio) e lê outra vez no fim para confirmar.
#
# Uso (no teu terminal; o token não fica guardado em lado nenhum):
#   SUPABASE_ACCESS_TOKEN=sbp_... bash supabase/recuperacao-10-min.sh
# O token cria-se em https://supabase.com/dashboard/account/tokens
set -euo pipefail

REF=loiiwelbzbweacpwpzil
API="https://api.supabase.com/v1/projects/$REF/config/auth"
LINE='<p>O link vale 10 minutos e só se usa uma vez.</p>'
DEFAULT='<h2>Reset Password</h2>
<p>Follow this link to reset the password for your user:</p>
<p><a href="{{ .ConfirmationURL }}">Reset Password</a></p>'

: "${SUPABASE_ACCESS_TOKEN:?Falta SUPABASE_ACCESS_TOKEN (cria-o em https://supabase.com/dashboard/account/tokens)}"
AUTH=(-H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN")

cur=$(curl -fsS "${AUTH[@]}" "$API")
otp=$(jq -r '.mailer_otp_exp' <<<"$cur")
tpl=$(jq -r '.mailer_templates_recovery_content // ""' <<<"$cur")
subj=$(jq -r '.mailer_subjects_recovery // ""' <<<"$cur")
echo "Antes: mailer_otp_exp=$otp"

[ -n "$tpl" ] || tpl=$DEFAULT
if grep -qF 'O link vale 10 minutos' <<<"$tpl"; then
  echo "O template já tem a frase; não lhe mexo."
else
  tpl="$tpl
$LINE"
fi
[ -n "$subj" ] || subj='Reset Your Password'

body=$(jq -n --arg t "$tpl" --arg s "$subj" \
  '{mailer_otp_exp: 600, mailer_templates_recovery_content: $t, mailer_subjects_recovery: $s}')
curl -fsS -X PATCH "${AUTH[@]}" -H 'Content-Type: application/json' -d "$body" "$API" >/dev/null

after=$(curl -fsS "${AUTH[@]}" "$API")
otp2=$(jq -r '.mailer_otp_exp' <<<"$after")
has=$(jq -r '.mailer_templates_recovery_content // ""' <<<"$after" | grep -cF 'O link vale 10 minutos' || true)
echo "Depois: mailer_otp_exp=$otp2 · frase no template: $([ "$has" -gt 0 ] && echo sim || echo não)"
if [ "$otp2" = 600 ] && [ "$has" -gt 0 ]; then
  echo "OK: o link vale 10 minutos no servidor."
else
  echo "FALHOU: confirma no painel (supabase/PUSH-PASSOS.md, passos 9 e 10)."; exit 1
fi
