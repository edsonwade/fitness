import { keepThisTab } from './remember';

/**
 * Modo recuperação da palavra-passe (B3 de .claude/skills/notificacoes-por-email/PLANO.md).
 *
 * O link do e-mail "Esqueci-me da palavra-passe" volta com `#access_token…&type=recovery`.
 * O cliente do Supabase consome-o e cria uma sessão normal, e a app abria logo, sem
 * nunca pedir a palavra-passe nova. A marca fica aqui e só sai quando a palavra-passe
 * nova está guardada, ou quando ele cancela.
 *
 * - `set`: chegou pelo link e tem de escolher a palavra-passe nova.
 * - `expired`: o link voltou com `error_code` (expirado ou já usado).
 *
 * Fica em sessionStorage para que um recarregamento a meio não salte o ecrã, e morre
 * com a aba.
 */
export type Recovery = 'set' | 'expired' | null;

const KEY = 'vw.recovery.v1';

function params(loc: Pick<Location, 'hash' | 'search'>): URLSearchParams {
  const all = new URLSearchParams(loc.search);
  new URLSearchParams(loc.hash.replace(/^#/, '')).forEach((v, k) => all.set(k, v));
  return all;
}

/** O que o URL diz, sem tocar em nada. */
export function recoveryFromUrl(loc: Pick<Location, 'hash' | 'search'>): Recovery {
  const p = params(loc);
  if (p.get('error_code') || p.get('error_description')) return 'expired';
  if (p.get('type') === 'recovery') return 'set';
  return null;
}

/**
 * Corre uma vez, antes de `createClient` (src/data/supabase.ts), porque o cliente apaga
 * o hash quando o lê.
 */
export function captureRecoveryFromUrl(): void {
  if (typeof window === 'undefined') return;
  const found = recoveryFromUrl(window.location);
  if (!found) return;
  markRecovery(found);
  // Um link de e-mail abre aba nova: com "Lembrar-me" desligado, a sessão da
  // recuperação seria deitada fora antes de ele poder escrever a palavra-passe.
  keepThisTab();
  if (found === 'expired') {
    // O Supabase não limpa um hash de erro. Sem isto, cada recarregamento voltava aqui.
    const { pathname, search } = window.location;
    const clean = new URLSearchParams(search);
    ['error', 'error_code', 'error_description'].forEach((k) => clean.delete(k));
    const q = clean.toString();
    window.history.replaceState(window.history.state, '', pathname + (q ? `?${q}` : ''));
  }
}

export function markRecovery(value: Exclude<Recovery, null>): void {
  try {
    sessionStorage.setItem(KEY, value);
  } catch {
    // Sem storage a marca vive só na memória do useSession, que chega para esta visita.
  }
}

export function recoveryMark(): Recovery {
  try {
    const v = sessionStorage.getItem(KEY);
    return v === 'set' || v === 'expired' ? v : null;
  } catch {
    return null;
  }
}

export function clearRecovery(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nada a limpar
  }
}
