self.window = self;
importScripts('config.js');
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let m = {};
  try {
    const sub = await self.registration.pushManager.getSubscription();
    m = await (await fetch(self.PLAPI_API + '/push/msg', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({endpoint:sub.endpoint})})).json();
  } catch {}
  await self.registration.showNotification(m.title || 'PLAPI', {body:m.body || 'Ada info baru', tag:m.tag || 'plapi', renotify:true, vibrate:[200, 100, 200], data:{url:m.url || './'}});
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(l => {
    const c = l.find(x => x.url === url);
    return c ? c.focus() : self.clients.openWindow(url);
  }));
});
