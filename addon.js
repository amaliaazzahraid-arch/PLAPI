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
      const r = await fetch(API + '/push/subscribe', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({endpoint:s.endpoint, tipe:u.tipe, userId:u.id})});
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
  async function openWallet(u){
    const slot = 'plapi.kunci.' + u.id;
    let key = localStorage.getItem(slot);
    if (!key){ key = Array.from(crypto.getRandomValues(new Uint8Array(24)), x => x.toString(16).padStart(2, '0')).join(''); localStorage.setItem(slot, key); }
    const call = async (path, extra) => {
      const r = await fetch(API + path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({userId:u.id, key, ...extra})});
      const d = await r.json(); if (!r.ok) throw new Error(d.error); return d;
    };
    const m = document.createElement('div'); m.id = 'pm';
    const rek = (i, label, bank) => `<b>${label}</b>${bank ? `<input id="b${i}" placeholder="Nama bank">` : ''}<input id="n${i}" inputmode="numeric" placeholder="${bank ? 'Nomor rekening' : 'Nomor DANA'}"><input id="a${i}" placeholder="Atas nama">`;
    m.innerHTML = `<div><h3>Saldo: <span id="w_s">…</span></h3><p id="w_msg"></p>${rek('d', 'DANA', false)}${rek(0, 'Rekening lainnya 1', true)}${rek(1, 'Rekening lainnya 2', true)}
      <button id="w_save">Simpan rekening</button><hr style="margin:12px 0"><label>Cairkan seluruh saldo ke<select id="w_to"><option value="dana">DANA</option><option value="bank0">Rekening 1</option><option value="bank1">Rekening 2</option></select></label>
      <button class="go" id="w_go">Cairkan</button><button id="w_x">Tutup</button><div id="w_h"></div></div>`;
    document.body.appendChild(m);
    const q = s => m.querySelector(s), msg = t => q('#w_msg').textContent = t;
    const load = async fill => {
      const d = await call('/wallet');
      q('#w_s').textContent = rp(d.saldo);
      if (fill){
        q('#nd').value = d.dana.nomor || ''; q('#ad').value = d.dana.nama || '';
        d.banks.forEach((r, i) => { q('#b' + i).value = r.bank; q('#n' + i).value = r.nomor; q('#a' + i).value = r.nama; });
      }
      q('#w_h').textContent = '';
      d.riwayat.forEach(p => { const el = document.createElement('p'); el.textContent = `${p.status === 'dibayar' ? '✅ Sudah dibayar' : '⏳ Menunggu pembayaran'} · ${rp(p.amount)} · ${p.method} · ${new Date(p.at).toLocaleDateString('id-ID')}`; q('#w_h').appendChild(el); });
    };
    const save = () => call('/wallet/save', {dana:{nomor:q('#nd').value, nama:q('#ad').value}, banks:[0, 1].map(i => ({bank:q('#b' + i).value, nomor:q('#n' + i).value, nama:q('#a' + i).value}))});
    const act = (btn, fn) => q(btn).onclick = async () => { q(btn).disabled = true; try { await fn(); } catch (e) { msg(e.message || 'Gagal'); } q(btn).disabled = false; };
    act('#w_save', async () => { await save(); msg('Rekening tersimpan.'); });
    act('#w_go', async () => {
      if (!confirm('Cairkan seluruh saldo?')) return;
      await save(); await call('/wallet/withdraw', {method:q('#w_to').value}); msg('Permintaan terkirim ke admin.'); await load(false);
    });
    q('#w_x').onclick = () => m.remove();
    load(true).catch(e => msg(e.message || 'Gagal memuat saldo'));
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
    add('💰 Saldo & pencairan', () => openWallet(u));
    if (mine.length) add('📤 Kirim bukti tugas', () => openProof(mine));
    if (job) add('TUGAS! ' + job.judul + ' · Fee ' + rp(job.fee) + ' ›', () => bukaPortal(job.id), 'tugas');
  }
  setInterval(draw, 1500); draw();
})();
