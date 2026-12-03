import { keepThisTab } from './remember';

/**
 * Modo recuperação da palavra-passe (B3 e B4 de .claude/skills/notificacoes-por-email/PLANO.md).
 *
 * O link do e-mail "Esqueci-me da palavra-passe" volta com `#access_token…&type=recovery`.
 * O cliente do Supabase consome-o e cria uma sessão normal, e a app abria logo, sem
 * nunca pedir a palavra-passe nova. A marca fica aqui e só sai quando a palavra-passe
 * nova está guardada, ou quando ele cancela.
 *
 * - `set`: chegou pelo link e tem de escolher a palavra-passe nova.
 * - `expired`: o link voltou com `error_code` (expirado ou já usado), ou a janela de
 *   10 minutos acabou.
 *
 * B4: a marca vive em localStorage, com a hora em que começou. Em sessionStorage (v1)
 * morria com a aba, e fechar a aba a meio deixava a sessão da recuperação abrir a app.
 */
export type Recovery = 'set' | 'expired' | null;

/**
 * Quanto tempo vale a recuperação. Tem de bater com Supabase › Authentication ›
 * Sign In / Providers › Email › Email OTP Expiration = 600 s, que é quem fecha o link.
 */
export const RECOVERY_WINDOW_MS = 10 * 60_000;

const KEY = 'vw.recovery.v2';
const KEY_V1 = 'vw.recovery.v1';

type Mark = { state: 'set' | 'expired'; at: number };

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

function write(mark: Mark): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(mark));
    sessionStorage.removeItem(KEY_V1);
  } catch {
    // Sem storage a marca vive só na memória do useSession, que chega para esta visita.
  }
}

function read(): Mark | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const m = JSON.parse(raw) as Partial<Mark>;
      if ((m.state === 'set' || m.state === 'expired') && typeof m.at === 'number') {
        return { state: m.state, at: m.at };
      }
      return null;
    }
    // A marca antiga (T5) não tinha hora: a janela conta a partir de agora.
    const v1 = sessionStorage.getItem(KEY_V1);
    if (v1 === 'set' || v1 === 'expired') {
      const m: Mark = { state: v1, at: Date.now() };
      write(m);
      return m;
    }
  } catch {
    // marca ilegível conta como nenhuma
  }
  return null;
}

/** Grava a marca de novo, com a hora de agora (um link novo começa a janela outra vez). */
export function markRecovery(value: Exclude<Recovery, null>, now = Date.now()): void {
  write({ state: value, at: now });
}

/** O evento PASSWORD_RECOVERY: começa a janela só se ainda não houver uma a correr. */
export function startRecovery(now = Date.now()): void {
  const m = read();
  if (m?.state === 'set' && now - m.at <= RECOVERY_WINDOW_MS) return;
  markRecovery('set', now);
}

/**
 * Se a janela de uma recuperação `set` já acabou, passa-a a `expired` e devolve true.
 * O useSession usa isto no arranque para terminar a sessão da recuperação.
 */
export function lapseRecovery(now = Date.now()): boolean {
  const m = read();
  if (m?.state !== 'set' || now - m.at <= RECOVERY_WINDOW_MS) return false;
  write({ state: 'expired', at: m.at });
  return true;
}

/** Quando acaba a janela da recuperação em curso, ou null se não há nenhuma `set`. */
export function recoveryDeadline(): number | null {
  const m = read();
  return m?.state === 'set' ? m.at + RECOVERY_WINDOW_MS : null;
}

export function recoveryMark(now = Date.now()): Recovery {
  const m = read();
  if (!m) return null;
  if (m.state === 'set' && now - m.at > RECOVERY_WINDOW_MS) return 'expired';
  return m.state;
}

export function clearRecovery(): void {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY_V1);
  } catch {
    // nada a limpar
  }
}
