/* Tambahan PLAPI: kartu TUGAS, notifikasi HP, kirim bukti tugas */
(() => {
  const API = (window.PLAPI_API || '').replace(/\/$/, '');
  if (!API) return;
  const css = document.createElement('style');
  css.textContent = `#px{position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:40;display:flex;flex-direction:column;gap:8px;align-items:flex-end}
  #px button{font:700 14px system-ui;border:0;border-radius:14px;padding:11px 14px;background:#8054d8;color:#fff;box-shadow:0 4px 14px #0003}
  #px .tugas{width:100%;text-align:left;background:#29223a}
  #pm{position:fixed;inset:0;z-index:60;background:#0008;display:flex;align-items:center;justify-content:center;padding:16px}
  #pm>div{background:#fff;color:#29223a;border-radius:16px;padding:16px;width:100%;max-width:420px;max-height:90vh;overflow:auto;font:14px system-ui}
  #pm input,#pm select,#pm textarea{width:100%;box-sizing:border-box;margin:4px 0 10px;padding:10px;border:1px solid #ddd;border-radius:10px;font:inherit}
  #pm button{font:700 14px system-ui;border:0;border-radius:10px;padding:10px 14px;margin-right:6px;background:#eee}
  #pm .go{background:#8054d8;color:#fff}`;
  document.head.appendChild(css);
  const box = document.createElement('div'); box.id = 'px'; document.body.appendChild(box);
  const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let subscribed = '', last = '';

  async function subscribe(u){
    if (!canPush || Notification.permission !== 'granted' || subscribed === u.tipe) return;
    subscribed = u.tipe;
    try {
      const reg = await navigator.serviceWorker.ready;
      let s = await reg.pushManager.getSubscription();
      if (!s){
        const {key} = await (await fetch(API + '/push/key')).json();
        const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        s = await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:bytes});
      }
      const r = await fetch(API + '/push/subscribe', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({endpoint:s.endpoint, tipe:u.tipe})});
      if (!r.ok) subscribed = '';
    } catch { subscribed = ''; }
  }
  const shrink = file => new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1000 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = img.width * k; c.height = img.height * k;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src); ok(c.toDataURL('image/jpeg', 0.6));
    };
    img.onerror = no; img.src = URL.createObjectURL(file);
  });
  function openProof(list){
    const m = document.createElement('div'); m.id = 'pm';
    m.innerHTML = `<div><h3>Kirim Bukti Tugas</h3><label>Tugas<select id="p_app"></select></label><label>Link hasil tugas<input id="p_link" placeholder="https://..."></label>
      <label>Catatan / username akun<textarea id="p_note"></textarea></label><label>Screenshot<input id="p_img" type="file" accept="image/*"></label>
      <p id="p_msg"></p><button class="go" id="p_go">Kirim</button><button id="p_x">Tutup</button></div>`;
    document.body.appendChild(m);
    const q = s => m.querySelector(s);
    list.forEach(a => q('#p_app').add(new Option((a.snap && a.snap.judul) || 'Tugas', a.id)));
    q('#p_x').onclick = () => m.remove();
    q('#p_go').onclick = async () => {
      const msg = t => q('#p_msg').textContent = t;
      q('#p_go').disabled = true; msg('Mengirim…');
      try {
        const f = q('#p_img').files[0];
        const r = await fetch(API + '/proofs', {method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({appId:q('#p_app').value, userId:sid, link:q('#p_link').value.trim(), note:q('#p_note').value.trim(), image:f ? await shrink(f) : ''})});
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        msg('Bukti terkirim. Tunggu dicek admin.');
      } catch (e) { msg(e.message || 'Gagal mengirim'); }
      q('#p_go').disabled = false;
    };
  }
  function draw(){
    const u = me();
    if (!u){ box.textContent = ''; last = ''; return; }
    subscribe(u);
    const ask = canPush && Notification.permission === 'default';
    const mine = db.apps.filter(a => a.userId === u.id && a.status !== 'ditolak');
    const job = tab === 'dash' && !portal ? myJobs(u).find(j => !appOf(u, j.id) && !sisa(j.deadline).ended) : null;
    const state = JSON.stringify([ask, mine.length, job && job.id, job && job.judul, job && job.fee]);
    if (state === last) return;
    last = state; box.textContent = '';
    const add = (text, fn, cls) => { const b = document.createElement('button'); b.textContent = text; b.className = cls || ''; b.onclick = fn; box.appendChild(b); };
    if (ask) add('🔔 Aktifkan notifikasi HP', async () => { await Notification.requestPermission(); draw(); });
    if (mine.length) add('📤 Kirim bukti tugas', () => openProof(mine));
    if (job) add('TUGAS! ' + job.judul + ' · Fee ' + rp(job.fee) + ' ›', () => bukaPortal(job.id), 'tugas');
  }
  setInterval(draw, 1500); draw();
})();
