/* PLAPI Worker — job, lamaran, anggota, admin (Cloudflare Workers + D1)
   Binding : DB (D1)
   Secrets : ADMIN_USER, ADMIN_PASS, TOKEN_SECRET, RESEND_API_KEY (OTP)
   Opsional: ALLOWED_ORIGIN (tambahan; github.io dan plapi.my.id sudah diizinkan) */

const DEFAULT_ORIGIN = 'https://amaliaazzahraid-arch.github.io';
const enc = new TextEncoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function corsHeaders(env, req) {
  const origin = req.headers.get('Origin');
  const allow = [env.ALLOWED_ORIGIN, DEFAULT_ORIGIN, 'https://plapi.my.id', 'https://www.plapi.my.id'];
  const h = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Max-Age': '86400' };
  if (origin && allow.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
const json = (d, status = 200) => new Response(JSON.stringify(d), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

/* ---------- token admin (HMAC, 12 jam) ---------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(secret, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
function safeEq(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function makeToken(env) { const exp = String(Date.now() + 12 * 3600e3); return exp + '.' + await hmac(env.TOKEN_SECRET, exp); }
async function isAdmin(req, env) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [exp, sig] = t.split('.');
  if (!exp || !sig || !(+exp > Date.now())) return false;
  return safeEq(sig, await hmac(env.TOKEN_SECRET, exp));
}

/* ---------- helper ---------- */
const clampInt = (v, max = 1e10) => Math.min(max, Math.max(0, Math.floor(+v || 0)));
const str = (v, n = 600) => String(v ?? '').trim().slice(0, n);
const isoPlus = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const parse = s => { try { return JSON.parse(s); } catch { return {}; } };

function cleanJob(b) {
  const ket = Array.isArray(b.ketentuan) ? b.ketentuan : String(b.ketentuan || '').split(/\r?\n/);
  return {
    judul: str(b.judul, 200), brand: str(b.brand, 100),
    untuk: ['buzzer', 'semua'].includes(b.untuk) ? b.untuk : 'creator', platform: b.platform === 'Instagram' ? 'Instagram' : 'TikTok',
    kategori: str(b.kategori, 60) || 'Umum', fee: clampInt(b.fee), kuota: clampInt(b.kuota, 1e6), min_followers: clampInt(b.minFollowers, 1e9),
    barter: b.barter ? 1 : 0, deadline: /^\d{4}-\d{2}-\d{2}$/.test(b.deadline || '') ? b.deadline : isoPlus(7),
    deskripsi: str(b.deskripsi, 2000), ketentuan: JSON.stringify(ket.map(x => str(x, 200)).filter(Boolean).slice(0, 12)),
    aktif: (b.aktif === false || b.aktif === 0) ? 0 : 1
  };
}
function rowToJob(r) {
  let ket = []; try { ket = JSON.parse(r.ketentuan || '[]'); } catch {}
  return { id: r.id, judul: r.judul, brand: r.brand, sumber: 'admin', untuk: r.untuk, platform: r.platform, kategori: r.kategori,
    fee: r.fee, kuota: r.kuota, minFollowers: r.min_followers, barter: !!r.barter, deadline: r.deadline, deskripsi: r.deskripsi,
    ketentuan: ket, createdAt: r.created_at, aktif: !!r.aktif };
}
function cleanProfil(p = {}) {
  const o = {};
  for (const k of ['nama', 'wa', 'tiktok', 'shopee', 'instagram', 'threads', 'tiktokCart', 'igCart', 'barter']) o[k] = str(p[k], 300);
  o.akunTambahan = (Array.isArray(p.akunTambahan) ? p.akunTambahan : []).slice(0, 10).map(x => str(x, 300));
  return o;
}

/* ---------- tabel tambahan (dibuat otomatis) ---------- */
let ready;
const ensure = env => ready ||= env.DB.batch([
  'CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)',
  'CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, tipe TEXT, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS proofs (app_id TEXT PRIMARY KEY, link TEXT, note TEXT, image TEXT, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS push_msg (endpoint TEXT PRIMARY KEY, title TEXT, body TEXT, tag TEXT, url TEXT)',
  'CREATE TABLE IF NOT EXISTS push_admin (endpoint TEXT PRIMARY KEY, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS push_users (endpoint TEXT PRIMARY KEY, user_id TEXT)',
  'CREATE TABLE IF NOT EXISTS accounts (user_id TEXT PRIMARY KEY, key_hash TEXT, data TEXT)',
  'CREATE TABLE IF NOT EXISTS earnings (app_id TEXT PRIMARY KEY, user_id TEXT, amount INTEGER, judul TEXT, at INTEGER)',
  'CREATE TABLE IF NOT EXISTS payouts (id TEXT PRIMARY KEY, user_id TEXT, amount INTEGER, method TEXT, account TEXT, holder TEXT, status TEXT, at INTEGER, paid_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS reports (app_id TEXT, idx INTEGER, data TEXT, PRIMARY KEY (app_id, idx))',
  'CREATE TABLE IF NOT EXISTS logins (email TEXT PRIMARY KEY, user_id TEXT, pass_hash TEXT, data TEXT)',
  'CREATE TABLE IF NOT EXISTS materials (app_id TEXT PRIMARY KEY, data TEXT)',
  'CREATE TABLE IF NOT EXISTS job_extra (job_id TEXT PRIMARY KEY, min_gmv INTEGER, platform TEXT)',
  'CREATE TABLE IF NOT EXISTS errors (at INTEGER, src TEXT, msg TEXT)',
  'CREATE TABLE IF NOT EXISTS otp_kode (email TEXT PRIMARY KEY, hash TEXT, exp INTEGER, tries INTEGER, sent_at INTEGER, day TEXT, n INTEGER)',
  'CREATE TABLE IF NOT EXISTS job_flags (job_id TEXT PRIMARY KEY, wajib_ss INTEGER)'
].map(q => env.DB.prepare(q))).catch(e => { ready = null; throw e; });
const getCfg = async (env, k) => (await env.DB.prepare('SELECT v FROM config WHERE k=?').bind(k).first())?.v;

/* ---------- web push (VAPID, tanpa isi pesan) ---------- */
async function vapid(env) {
  let v = await getCfg(env, 'vapid');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const data = JSON.stringify({ jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) });
    await env.DB.prepare('INSERT OR IGNORE INTO config (k,v) VALUES (?,?)').bind('vapid', data).run();
    v = await getCfg(env, 'vapid');
  }
  return JSON.parse(v);
}
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
async function sendPush(env, rows, msg) {
  if (!rows.length) return;
  const eps = rows.map(r => r.endpoint);
  await env.DB.batch(eps.map(e => env.DB.prepare('INSERT OR REPLACE INTO push_msg (endpoint,title,body,tag,url) VALUES (?,?,?,?,?)').bind(e, msg.title, msg.body, msg.tag, msg.url || './')));
  const v = await vapid(env);
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = o => b64u(enc.encode(JSON.stringify(o)));
  await Promise.allSettled(eps.map(async endpoint => {
    const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: env.ALLOWED_ORIGIN || DEFAULT_ORIGIN });
    const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
    const r = await fetch(endpoint, { method: 'POST', headers: { Authorization: `vapid t=${unsigned}.${sig}, k=${v.pub}`, TTL: '86400', Urgency: 'high' } });
    if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(endpoint).run();
  }));
}
const rupiah = n => 'Rp' + Number(n || 0).toLocaleString('id-ID');
async function notifyJob(env, id, untuk) {
  const job = await env.DB.prepare('SELECT judul,fee FROM jobs WHERE id=?').bind(id).first();
  const { results } = await env.DB.prepare("SELECT endpoint FROM push_subs WHERE ?1='semua' OR tipe=?1 OR tipe='both' ORDER BY at DESC LIMIT 900").bind(untuk).all();
  await sendPush(env, results, { title: 'TUGAS! ' + job.judul, body: 'Fee ' + rupiah(job.fee), tag: 'job-' + id });
}
const notifyUser = async (env, userId, msg) => sendPush(env, (await env.DB.prepare('SELECT endpoint FROM push_users WHERE user_id=? LIMIT 5').bind(userId).all()).results, msg);
const notifyAdmin = async (env, msg) => sendPush(env, (await env.DB.prepare('SELECT endpoint FROM push_admin ORDER BY at DESC LIMIT 5').all()).results, { ...msg, url: 'admin.html' });

/* ---------- saldo ---------- */
const SALDO = '(SELECT COALESCE(SUM(amount),0) FROM earnings WHERE user_id=?1) - (SELECT COALESCE(SUM(amount),0) FROM payouts WHERE user_id=?1)';
function validEndpoint(e) {
  try { const u = new URL(e); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && u.href.length <= 1000 ? u.href : ''; } catch { return ''; }
}
async function wallet(req, env, path, ctx) {
  const b = await req.json().catch(() => ({}));
  const userId = str(b.userId, 60), key = str(b.key, 100);
  if (!userId || key.length < 20) return json({ error: 'Data tidak lengkap' }, 400);
  const hash = await hmac(env.TOKEN_SECRET, key);
  await env.DB.prepare("INSERT OR IGNORE INTO accounts (user_id,key_hash,data) VALUES (?,?,'{}')").bind(userId, hash).run();
  const acc = await env.DB.prepare('SELECT key_hash,data FROM accounts WHERE user_id=?').bind(userId).first();
  if (!String(acc.key_hash).split(',').some(k => safeEq(k, hash))) return json({ error: 'Akses ditolak. Hubungi admin.' }, 403);
  const data = parse(acc.data);
  if (path === '/wallet/save') {
    const rek = r => ({ bank: str(r?.bank, 30), nomor: str(r?.nomor, 30).replace(/[^\d]/g, ''), nama: str(r?.nama, 100) });
    const clean = { dana: rek(b.dana), banks: (Array.isArray(b.banks) ? b.banks : []).slice(0, 2).map(rek) };
    await env.DB.prepare('UPDATE accounts SET data=? WHERE user_id=?').bind(JSON.stringify(clean), userId).run();
    return json({ ok: true });
  }
  if (path === '/wallet/withdraw') {
    const r = b.method === 'dana' ? data.dana : b.method === 'bank0' ? data.banks?.[0] : b.method === 'bank1' ? data.banks?.[1] : null;
    if (!r?.nomor || !r.nama || (b.method !== 'dana' && !r.bank)) return json({ error: 'Lengkapi dan simpan rekening tujuan dulu' }, 400);
    const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const res = await env.DB.prepare(`INSERT INTO payouts (id,user_id,amount,method,account,holder,status,at) SELECT ?2,?1,${SALDO},?3,?4,?5,'diminta',?6 WHERE ${SALDO} > 0`)
      .bind(userId, id, b.method === 'dana' ? 'DANA' : r.bank, r.nomor, r.nama, Date.now()).run();
    if (!res.meta.changes) return json({ error: 'Saldo belum tersedia' }, 400);
    ctx.waitUntil(notifyAdmin(env, { title: 'Permintaan pencairan', body: r.nama + ' menunggu pembayaran', tag: id }));
    return json({ ok: true });
  }
  const saldo = (await env.DB.prepare(`SELECT ${SALDO} AS s`).bind(userId).first()).s;
  const { results } = await env.DB.prepare('SELECT amount,method,status,at,paid_at FROM payouts WHERE user_id=? ORDER BY at DESC LIMIT 20').bind(userId).all();
  return json({ saldo, dana: data.dana || {}, banks: data.banks || [], riwayat: results });
}

/* ---------- fee per tugas ---------- */
/* Status fee milik satu anggota. Lunas = ditransfer per tugas (id fee-<appId>)
   atau tertutup pencairan saldo yang sudah dibayar (dihitung dari fee terlama). */
async function feeUser(env, userId) {
  const { results: e } = await env.DB.prepare('SELECT app_id, amount, judul, at FROM earnings WHERE user_id=? ORDER BY at').bind(userId).all();
  const { results: p } = await env.DB.prepare("SELECT id, amount, paid_at FROM payouts WHERE user_id=? AND status='dibayar' ORDER BY paid_at").bind(userId).all();
  const direct = new Map(p.filter(x => x.id.startsWith('fee-')).map(x => [x.id.slice(4), x.paid_at]));
  const lain = p.filter(x => !x.id.startsWith('fee-'));
  let pool = lain.reduce((s, x) => s + x.amount, 0);
  return new Map(e.map(x => {
    let paidAt = direct.get(x.app_id) || null;
    if (!paidAt && pool >= x.amount) { pool -= x.amount; paidAt = lain[lain.length - 1].paid_at; }
    return [x.app_id, { amount: x.amount, judul: x.judul, at: x.at, paidAt }];
  }));
}

/* ---------- catatan error untuk tab Debug (200 terbaru, tanpa email & nomor) ---------- */
async function logErr(env, src, msg) {
  try {
    await ensure(env);
    const bersih = str(msg, 300).replace(/[^\s@/]+@[^\s@/]+/g, '[email]').replace(/\d{8,}/g, '[angka]');
    await env.DB.prepare('INSERT INTO errors (at,src,msg) VALUES (?,?,?)').bind(Date.now(), src, bersih).run();
    await env.DB.prepare('DELETE FROM errors WHERE rowid NOT IN (SELECT rowid FROM errors ORDER BY rowid DESC LIMIT 200)').run();
  } catch {}
}

/* ---------- password & OTP ---------- */
const sha256 = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(x => x.toString(16).padStart(2, '0')).join('');
const findMember = (env, email) => env.DB.prepare('SELECT * FROM members WHERE lower(email)=? ORDER BY updated_at DESC LIMIT 1').bind(email).first();
/* ganti password; akun yang belum ada di server dibuatkan dari data anggota */
async function setPassword(env, email, passHash, u) {
  const ph = await hmac(env.TOKEN_SECRET, 'pw:' + passHash);
  const r = await env.DB.prepare('UPDATE logins SET pass_hash=? WHERE email=?').bind(ph, email).run();
  if (!r.meta.changes) {
    const user = { id: u.id, tipe: u.tipe, nama: u.nama, wa: u.wa, email, profil: parse(u.profil), notifs: [], wallet: { saldo: 0, transaksi: [] } };
    await env.DB.prepare('INSERT INTO logins (email,user_id,pass_hash,data) VALUES (?,?,?,?)').bind(email, u.id, ph, JSON.stringify(user)).run();
  }
  /* semua perangkat harus login ulang untuk membuka saldo */
  await env.DB.prepare("UPDATE accounts SET key_hash='' WHERE user_id IN (SELECT user_id FROM logins WHERE email=?)").bind(email).run();
}
async function otp(req, env, path) {
  const b = await req.json().catch(() => ({})), email = str(b.email, 120).toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: 'Email tidak valid' }, 400);
  const now = Date.now();
  if (path === '/auth/forgot') {
    if (!env.RESEND_API_KEY) return json({ error: 'RESEND_API_KEY belum diatur di Cloudflare' }, 500);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    /* jeda 60 detik, maksimal 5 kode per email per hari */
    const r = await env.DB.prepare(`INSERT INTO otp_kode (email,hash,exp,tries,sent_at,day,n) VALUES (?1,?2,?3,0,?4,?5,1)
      ON CONFLICT(email) DO UPDATE SET hash=?2, exp=?3, tries=0, sent_at=?4, n=CASE WHEN day=?5 THEN n+1 ELSE 1 END, day=?5
      WHERE sent_at <= ?4 - 60000 AND (day<>?5 OR n<5)`)
      .bind(email, await hmac(env.TOKEN_SECRET, 'otp:' + email + ':' + code), now + 600e3, now, new Date(now).toISOString().slice(0, 10)).run();
    if (!r.meta.changes) return json({ error: 'Terlalu sering. Tunggu 1 menit (maksimal 5 kode per hari).' }, 429);
    /* email tak terdaftar: jawaban sama, tapi tidak dikirimi apa pun */
    if (!await env.DB.prepare('SELECT email FROM logins WHERE email=?').bind(email).first() && !await findMember(env, email)) return json({ ok: true });
    const mail = await fetch('https://api.resend.com/emails', { method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || 'PLAPI <no-reply@plapi.my.id>', to: [email], subject: 'Kode reset password PLAPI: ' + code,
        text: 'Kode reset password PLAPI kamu: ' + code + '\n\nBerlaku 10 menit. Jangan berikan kode ini ke siapa pun.\nKalau kamu tidak meminta reset, abaikan email ini.' }) }).catch(() => null);
    if (!mail?.ok) {
      await logErr(env, 'server', 'Resend gagal ' + (mail?.status || 'jaringan') + ': ' + (await mail?.text() || ''));
      await env.DB.prepare("UPDATE otp_kode SET sent_at=0, n=n-1, hash='' WHERE email=?").bind(email).run();
      return json({ error: 'Email gagal dikirim. Coba lagi atau hubungi admin.' }, 502);
    }
    return json({ ok: true });
  }
  if (!/^[a-f0-9]{64}$/.test(b.passHash || '')) return json({ error: 'Data tidak lengkap' }, 400);
  const salah = () => json({ error: 'Kode salah atau sudah kedaluwarsa' }, 400);
  const t = await env.DB.prepare('UPDATE otp_kode SET tries=tries+1 WHERE email=? AND tries<5 AND exp>?').bind(email, now).run();
  if (!t.meta.changes) return salah();
  const row = await env.DB.prepare('SELECT hash FROM otp_kode WHERE email=?').bind(email).first();
  if (!safeEq(row.hash, await hmac(env.TOKEN_SECRET, 'otp:' + email + ':' + str(b.otp, 6)))) return salah();
  const u = await findMember(env, email);
  if (!u && !await env.DB.prepare('SELECT email FROM logins WHERE email=?').bind(email).first()) return salah();
  await env.DB.prepare("UPDATE otp_kode SET hash='', exp=0 WHERE email=?").bind(email).run();
  await setPassword(env, email, b.passHash, u);
  return json({ ok: true });
}

/* ---------- router ---------- */
async function route(req, env, url, ctx) {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;
  if (path === '/') return json({ ok: true, app: 'plapi-worker' });
  await ensure(env);

  /* PUBLIK: laporan error dari aplikasi anggota, maksimal 20 per menit */
  if (path === '/debug/log' && m === 'POST') {
    const b = parse((await req.text()).slice(0, 1000));
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM errors WHERE src='anggota' AND at>?").bind(Date.now() - 60000).first()).n;
    if (b?.msg && n < 20) await logErr(env, 'anggota', b.msg);
    return json({ ok: true });
  }

  /* PUBLIK: job aktif */
  if (path === '/jobs' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM jobs WHERE aktif=1 ORDER BY created_at DESC LIMIT 200').all();
    return json(results.map(rowToJob).map(({ aktif, ...j }) => j));
  }

  /* PUBLIK: kirim lamaran (idempoten) */
  if (path === '/applications' && m === 'POST') {
    const raw = await req.text();
    if (raw.length > 20000) return json({ error: 'Data terlalu besar' }, 413);
    let a; try { a = JSON.parse(raw); } catch { return json({ error: 'JSON tidak valid' }, 400); }
    const id = str(a.id, 60), userId = str(a.userId, 60), jobId = str(a.jobId, 60);
    if (!id || !userId || !jobId) return json({ error: 'Data tidak lengkap' }, 400);
    const job = await env.DB.prepare('SELECT id,aktif FROM jobs WHERE id=?').bind(jobId).first();
    if (!job || !job.aktif) return json({ error: 'Job tidak tersedia' }, 404);
    const d = a.data || {}, s = a.snap || {};
    const data = { nama: str(d.nama, 100), wa: str(d.wa, 20), email: str(d.email, 120), tipe: str(d.tipe, 10), platform: str(d.platform, 20),
      link: str(d.link, 300), followers: clampInt(d.followers), gmv: d.gmv == null ? null : clampInt(d.gmv), cart: d.cart == null ? null : str(d.cart, 20) };
    const snap = { judul: str(s.judul, 200), brand: str(s.brand, 100), fee: clampInt(s.fee), platform: str(s.platform, 20), untuk: str(s.untuk, 10) };
    const key = v => String(v || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/(\?(?!id=).*|\/+)$/, '').replace(/\/+$/, '');
    const { results: same } = await env.DB.prepare('SELECT id,data FROM applications WHERE job_id=?').bind(jobId).all();
    if (data.link && same.some(x => x.id !== id && key(parse(x.data).link) === key(data.link))) return json({ error: 'Link akun sudah terdaftar di job ini' }, 409);
    const now = Date.now();
    await env.DB.prepare('INSERT OR IGNORE INTO applications (id,user_id,job_id,status,snap,data,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, userId, jobId, 'dikirim', JSON.stringify(snap), JSON.stringify(data), now, now).run();
    if (!await env.DB.prepare('SELECT id FROM applications WHERE id=?').bind(id).first()) return json({ 
