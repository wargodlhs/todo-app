// 서비스 워커: 브라우저 탭을 닫아도 백그라운드에서 푸시를 받아 알림을 띄운다.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: '일과 Todo', body: event.data?.text() ?? '' };
  }

  event.waitUntil(
    self.registration.showNotification(data.title || '일과 Todo', {
      body: data.body || '',
      tag: 'todo-reminder', // 같은 tag는 새 알림이 이전 알림을 대신한다 (쌓이지 않음)
      renotify: true,
      data: { url: data.url || '/' },
    })
  );
});

// 알림을 누르면 열려 있는 앱 탭으로 가고, 없으면 새로 연다
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;

  event.waitUntil((async () => {
    const tabs = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = tabs.find((t) => t.url.startsWith(self.location.origin));
    if (open) return open.focus();
    return clients.openWindow(url);
  })());
});
