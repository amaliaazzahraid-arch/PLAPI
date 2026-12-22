self.window = self;
importScripts('config.js');
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let j = {};
  try { j = await (await fetch(self.PLAPI_API + '/push/latest', {cache:'no-store'})).json(); } catch {}
  await self.registration.showNotification('TUGAS! ' + (j.judul || 'Job baru'), {
    body: j.fee ? 'Fee Rp' + Number(j.fee).toLocaleString('id-ID') + ' · ketuk untuk lihat' : 'Ketuk untuk membuka PLAPI',
    tag: 'job-' + (j.id || 'baru'), renotify: true, vibrate: [200, 100, 200]
  });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(l => {
    const c = l.find(x => x.url.startsWith(self.registration.scope));
    return c ? c.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
