/*
 * Os avisos da app no service worker — skill phase-026-notificacoes.
 * Entra no service worker do Workbox por `workbox.importScripts` em vite.config.ts.
 *
 * T1: tocar num aviso traz a app para a frente. Com a app aberta num separador, foca-o;
 * sem nenhum, abre-a.
 * T2: o `push` da Edge Function push-cron (Treino do dia, Sessão com o treinador, Resumo
 * de domingo). O aviso leva o sítio para onde o toque vai; o Treino do dia leva as duas
 * ações do frame 2, Começar (a sessão do dia) e Adiar 15 min (volta a avisar).
 */
var PUSH_FN = 'https://loiiwelbzbweacpwpzil.supabase.co/functions/v1/push-cron';

self.addEventListener('push', (event) => {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: event.data ? event.data.text() : '' };
  }
  if (!data.title) return;
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body || '',
      tag: data.tag,
      icon: self.registration.scope + 'favicon.svg',
      actions: data.actions || [],
      data: { url: data.url, startUrl: data.startUrl, endpoint: data.endpoint },
    }),
  );
});

function openApp(path) {
  var target = new URL(path || '', self.registration.scope).href;
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    var open = list.find((c) => 'focus' in c);
    if (open) {
      return open.focus().then((c) => (path && 'navigate' in c ? c.navigate(target) : c));
    }
    return self.clients.openWindow(target);
  });
}

self.addEventListener('notificationclick', (event) => {
  var data = event.notification.data || {};
  event.notification.close();

  if (event.action === 'snooze') {
    event.waitUntil(
      fetch(PUSH_FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'snooze', endpoint: data.endpoint }),
      }).catch(() => undefined),
    );
    return;
  }

  event.waitUntil(openApp(event.action === 'start' ? data.startUrl : data.url));
});
