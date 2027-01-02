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
  'CREATE TABLE IF NOT EXISTS wallet_bonus (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL, judul TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS payouts (id TEXT PRIMARY KEY, user_id TEXT, amount INTEGER, method TEXT, account TEXT, holder TEXT, status TEXT, at INTEGER, paid_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS reports (app_id TEXT, idx INTEGER, data TEXT, PRIMARY KEY (app_id, idx))',
  'CREATE TABLE IF NOT EXISTS logins (email TEXT PRIMARY KEY, user_id TEXT, pass_hash TEXT, data TEXT)',
  'CREATE TABLE IF NOT EXISTS materials (app_id TEXT PRIMARY KEY, data TEXT)',
  'CREATE TABLE IF NOT EXISTS job_extra (job_id TEXT PRIMARY KEY, min_gmv INTEGER, platform TEXT)',
  'CREATE TABLE IF NOT EXISTS errors (at INTEGER, src TEXT, msg TEXT)',
  'CREATE TABLE IF NOT EXISTS otp_kode (email TEXT PRIMARY KEY, hash TEXT, exp INTEGER, tries INTEGER, sent_at INTEGER, day TEXT, n INTEGER)',
  'CREATE TABLE IF NOT EXISTS referrals (user_id TEXT PRIMARY KEY, code TEXT, at INTEGER)',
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

/* ---------- bonus anggota & referral ---------- */
function referralCodeFor(u) {
  const p = parse(u.profil);
  const nama = String(p.nama || u.nama || 'ANGGOTA').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 12) || 'ANGGOTA';
  return (nama + String(p.wa || u.wa || '').replace(/\D/g, '').slice(-4)).slice(0, 20);
}
function profileComplete(p = {}) {
  const keys = ['nama','wa','tiktok','shopee','instagram','threads','tiktokCart','igCart'];
  return keys.every(k => String(p[k] ?? '').trim());
}
async function referralOwner(env, code, exceptId) {
  if (!code) return null;
  const { results } = await env.DB.prepare('SELECT id,nama,wa,profil FROM members LIMIT 10000').all();
  const target = String(code).trim().toUpperCase();
  return results.find(u => { const base = referralCodeFor(u); return u.id !== exceptId && (target === base || (target.startsWith(base) && /^[2-9]$/.test(target.slice(base.length)))); }) || null;
}
async function addBonus(env, id, userId, amount, judul, kind) {
  return env.DB.prepare('INSERT OR IGNORE INTO wallet_bonus (id,user_id,amount,judul,kind,at) VALUES (?,?,?,?,?,?)')
    .bind(id, userId, amount, judul, kind, Date.now()).run();
}
async function creditReferralJob(env, completedUserId, appId, memberName) {
  const ref = await env.DB.prepare('SELECT code FROM referrals WHERE user_id=?').bind(completedUserId).first();
  if (!ref?.code) return;
  const owner = await referralOwner(env, ref.code, completedUserId);
  if (!owner) return;
  await addBonus(env, 'ref-first-' + completedUserId, owner.id, 50, 'Bonus referral: anggota menyelesaikan job pertama', 'referral-first-job');
  await addBonus(env, 'ref-job-' + appId, owner.id, 500, 'Bonus referral job: ' + str(memberName || 'anggota', 100), 'referral-job');
}

/* ---------- saldo ---------- */
const SALDO = '(SELECT COALESCE(SUM(amount),0) FROM earnings WHERE user_id=?1) + (SELECT COALESCE(SUM(amount),0) FROM wallet_bonus WHERE user_id=?1) - (SELECT COALESCE(SUM(amount),0) FROM payouts WHERE user_id=?1)';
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
  /* Referral: daftar anggota dibaca dari server, karena mereka mendaftar di HP lain.
     Hanya nama dan progres yang dikirim (tanpa WA / email). */
  let anggota = [];
  const me = await env.DB.prepare('SELECT id,nama,wa,profil FROM members WHERE id=?').bind(userId).first();
  if (me) {
    const base = referralCodeFor(me);
    const { results: refs } = await env.DB.prepare(`SELECT r.user_id,r.code,r.at,m.nama,m.profil,
      (SELECT COUNT(*) FROM applications a WHERE a.user_id=r.user_id) AS job
      FROM referrals r JOIN members m ON m.id=r.user_id WHERE r.user_id<>? ORDER BY r.at DESC`).bind(userId).all();
    anggota = refs.filter(x => {
      const c = String(x.code || '').toUpperCase();
      return c === base || (c.startsWith(base) && /^[2-9]$/.test(c.slice(base.length)));
    }).map(x => ({ nama: x.nama || 'Anggota PLAPI', at: x.at, lengkap: profileComplete(parse(x.profil)), job: x.job }));
  }
  const { results: bonus } = await env.DB.prepare("SELECT amount,judul,at FROM wallet_bonus WHERE user_id=? AND kind LIKE 'referral%' ORDER BY at DESC").bind(userId).all();
  const saldoReferral = Math.max(0, Math.min(saldo, bonus.reduce((n, x) => n + x.amount, 0)));
  return json({ saldo, dana: data.dana || {}, banks: data.banks || [], riwayat: results, anggota, saldoReferral,
    saldoJob: Math.max(0, saldo - saldoReferral),
    referralTransactions: bonus.slice(0, 50).map(x => ({ ...x, status: 'masuk saldo' })) });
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
/* lamaran dengan email ini yang menempel di ID lama dipindah ke akun login. Yang fee-nya sudah masuk saldo tidak disentuh. */
async function satukanLamaran(env, email) {
  const login = await env.DB.prepare('SELECT user_id FROM logins WHERE email=?').bind(email).first();
  if (!login) return;
  const { results } = await env.DB.prepare('SELECT id,data FROM applications WHERE user_id<>?1 AND instr(lower(data), ?2)>0 AND id NOT IN (SELECT app_id FROM earnings)').bind(login.user_id, email).all();
  for (const a of results) if (str(parse(a.data).email, 120).toLowerCase() === email)
    await env.DB.prepare('UPDATE applications SET user_id=?, updated_at=? WHERE id=?').bind(login.user_id, Date.now(), a.id).run();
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
  await satukanLamaran(env, email);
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
    if (!await env.DB.prepare('SELECT id FROM applications WHERE id=?').bind(id).first()) return json({ error: 'Lamaran tidak tersimpan' }, 409);
    return json({ ok: true });
  }

  /* PUBLIK: status lamaran milik satu user */
  if (path === '/applications' && m === 'GET') {
    const userId = str(url.searchParams.get('userId'), 60);
    if (!userId) return json([]);
    const { results } = await env.DB.prepare('SELECT id, job_id, status, snap, data, created_at FROM applications WHERE user_id=? LIMIT 200').bind(userId).all();
    /* snap + data (tanpa WA/email) supaya lamaran dari perangkat lain ikut tampil */
    return json(results.map(r => { const { tipe, platform, link, followers, gmv, cart } = parse(r.data);
      return { id: r.id, jobId: r.job_id, status: r.status, at: r.created_at, snap: parse(r.snap), data: { tipe, platform, link, followers, gmv, cart } }; }));
  }

  /* PUBLIK: cek kode referral. Kode = huruf nama (12) + 4 angka akhir WA, sama seperti di aplikasi */
  if (path === '/referral' && m === 'GET') {
    const kode = str(url.searchParams.get('kode'), 30).toUpperCase();
    const { results } = await env.DB.prepare('SELECT nama,wa,profil FROM members LIMIT 5000').all();
    const ada = results.some(u => {
      const p = parse(u.profil);
      const nama = String(p.nama || u.nama || 'ANGGOTA').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 12) || 'ANGGOTA';
      const base = (nama + String(p.wa || u.wa || '').replace(/\D/g, '').slice(-4)).slice(0, 20);
      return kode === base || (kode.startsWith(base) && /^[2-9]$/.test(kode.slice(base.length)));
    });
    return json({ ada });
  }

  /* PUBLIK: simpan / perbarui data anggota (tanpa password) */
  if (path === '/members' && m === 'POST') {
    const raw = await req.text();
    if (raw.length > 20000) return json({ error: 'Data terlalu besar' }, 413);
    let b; try { b = JSON.parse(raw); } catch { return json({ error: 'JSON tidak valid' }, 400); }
    const id = str(b.id, 60);
    if (!id) return json({ error: 'Data tidak lengkap' }, 400);
    const now = Date.now(), created = (+b.createdAt > 0 && +b.createdAt <= now) ? Math.floor(+b.createdAt) : now;
    const tipe = ['creator', 'buzzer', 'both'].includes(b.tipe) ? b.tipe : 'creator';
    await env.DB.prepare(`INSERT INTO members (id,tipe,nama,wa,email,profil,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET tipe=excluded.tipe, nama=excluded.nama, wa=excluded.wa, email=excluded.email, profil=excluded.profil, updated_at=excluded.updated_at`)
      .bind(id, tipe, str(b.nama, 100), str(b.wa, 20), str(b.email, 120), JSON.stringify(cleanProfil(b.profil)), created, now).run();
    /* catat siapa memakai kode siapa */
    const ref = str(b.referredByCode, 30).toUpperCase();
    if (ref) await env.DB.prepare('INSERT OR IGNORE INTO referrals (user_id,code,at) VALUES (?,?,?)').bind(id, ref, now).run();
    const profil = cleanProfil(b.profil || {});
    if (profileComplete(profil)) await addBonus(env, 'profile-' + id, id, 10, 'Bonus melengkapi profil PLAPI', 'profile-complete');
    return json({ ok: true });
  }

  if (path === '/push/key' && m === 'GET') return json({ key: (await vapid(env)).pub });
  if (path === '/push/latest' && m === 'GET') {
    const r = await env.DB.prepare('SELECT id,judul,fee FROM jobs WHERE id=?').bind((await getCfg(env, 'last_job')) || '').first();
    return json(r || {});
  }
  if (path === '/push/subscribe' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    const e = validEndpoint(b.endpoint);
    if (!e) return json({ error: 'Endpoint tidak valid' }, 400);
    await env.DB.prepare('INSERT OR REPLACE INTO push_subs (endpoint,tipe,at) VALUES (?,?,?)').bind(e, ['buzzer', 'both'].includes(b.tipe) ? b.tipe : 'creator', Date.now()).run();
    if (b.userId) await env.DB.prepare('INSERT OR REPLACE INTO push_users (endpoint,user_id) VALUES (?,?)').bind(e, str(b.userId, 60)).run();
    return json({ ok: true });
  }
  if (path === '/push/msg' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    return json((await env.DB.prepare('SELECT title,body,tag,url FROM push_msg WHERE endpoint=?').bind(str(b.endpoint, 1000)).first()) || {});
  }
  if (path.startsWith('/wallet') && m === 'POST') return wallet(req, env, path, ctx);
  if (path === '/proofs' && m === 'POST') {
    const raw = await req.text();
    if (raw.length > 500000) return json({ error: 'Gambar terlalu besar' }, 413);
    let b; try { b = JSON.parse(raw); } catch { return json({ error: 'JSON tidak valid' }, 400); }
    const appId = str(b.appId, 60), link = str(b.link, 300), note = str(b.note, 500);
    const image = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(b.image || '') ? b.image : '';
    if (!link && !image) return json({ error: 'Isi link atau screenshot' }, 400);
    const own = await env.DB.prepare('SELECT id FROM applications WHERE id=? AND user_id=?').bind(appId, str(b.userId, 60)).first();
    if (!own) return json({ error: 'Tugas belum terkirim ke server' }, 404);
    await env.DB.prepare('INSERT OR REPLACE INTO proofs (app_id,link,note,image,at) VALUES (?,?,?,?,?)').bind(appId, link, note, image, Date.now()).run();
    return json({ ok: true });
  }

  if (path === '/reports' && m === 'POST') {
    const b = await req.json().catch(() => ({})), r = b.report || {}, id = str(b.applicationId, 60);
    if (!await env.DB.prepare('SELECT id FROM applications WHERE id=? AND user_id=?').bind(id, str(b.userId, 60)).first()) return json({ error: 'Tugas tidak ditemukan' }, 404);
    const proof = /^data:image\//.test(r.proof || '') && r.proof.length < 1800000 ? r.proof : '';
    const idx = clampInt(b.idx, 4);
    const prev = await env.DB.prepare('SELECT data FROM reports WHERE app_id=? AND idx=?').bind(id, idx).first();
    const old = prev ? parse(prev.data) : null;
    if (old && old.status === 'setuju') return json({ error: 'Report sudah disetujui' }, 409);
    const history = old ? [...(old.history || []), { postLink: old.postLink, note: old.note, at: old.at }].slice(-10) : [];
    await env.DB.prepare('INSERT OR REPLACE INTO reports (app_id,idx,data) VALUES (?,?,?)').bind(id, idx, JSON.stringify({ username: str(r.username, 100), postLink: str(r.postLink, 600), proof, at: Date.now(), status: 'menunggu', history })).run();
    ctx.waitUntil(notifyAdmin(env, { title: 'Report masuk', body: str(r.username, 100), tag: 'report-' + id }));
    return json({ ok: true });
  }

  if ((path === '/auth/forgot' || path === '/auth/reset') && m === 'POST') return otp(req, env, path);

  if ((path === '/auth/save' || path === '/auth/login') && m === 'POST') {
    const raw = await req.text();
    if (raw.length > 200000) return json({ error: 'Data terlalu besar' }, 413);
    const b = parse(raw), email = str(b.email, 120).toLowerCase();
    if (!email || !/^[a-f0-9]{64}$/.test(b.passHash || '')) return json({ error: 'Data tidak lengkap' }, 400);
    const ph = await hmac(env.TOKEN_SECRET, 'pw:' + b.passHash);
    const row = await env.DB.prepare('SELECT * FROM logins WHERE email=?').bind(email).first();
    if (path === '/auth/save') {
      const uid = str(b.user?.id, 60);
      if (!uid) return json({ error: 'Data tidak lengkap' }, 400);
      if (row && (row.user_id !== uid || !safeEq(row.pass_hash, ph))) return json({ error: 'Email sudah terdaftar' }, 409);
      if (!row) {
        const { results } = await env.DB.prepare('SELECT id FROM members WHERE lower(email)=?').bind(email).all();
        if (results.length && !results.some(x => x.id === uid)) return json({ error: 'Email sudah terdaftar' }, 409);
      }
      await env.DB.prepare('INSERT OR REPLACE INTO logins (email,user_id,pass_hash,data) VALUES (?,?,?,?)').bind(email, uid, ph, JSON.stringify(b.user)).run();
      return json({ ok: true });
    }
    if (!row) return json({ error: 'Belum terdaftar' }, 404);
    if (!safeEq(row.pass_hash, ph)) { await sleep(700); return json({ error: 'Password salah' }, 401); }
    const key = str(b.key, 100);
    /* kunci saldo: simpan 5 perangkat terakhir, supaya perangkat lama tidak ditolak */
    if (key.length >= 20) await env.DB.prepare("UPDATE accounts SET key_hash=substr(CASE WHEN key_hash='' THEN ?1 ELSE ?1||','||key_hash END,1,219) WHERE user_id=?2").bind(await hmac(env.TOKEN_SECRET, key), row.user_id).run();
    const { results } = await env.DB.prepare('SELECT * FROM applications WHERE user_id=? LIMIT 200').bind(row.user_id).all();
    return json({ user: { ...parse(row.data), passHash: b.passHash }, apps: results.map(r => ({ id: r.id, userId: r.user_id, jobId: r.job_id, status: r.status, at: r.created_at, sync: 'terkirim', snap: parse(r.snap), data: parse(r.data) })) });
  }

  /* ADMIN: login */
  if (path === '/admin/login' && m === 'POST') {
    if (!env.ADMIN_USER || !env.ADMIN_PASS || !env.TOKEN_SECRET) return json({ error: 'Secret belum diatur di Cloudflare' }, 500);
    let b = {}; try { b = await req.json(); } catch {}
    const ok = safeEq(str(b.username, 100), env.ADMIN_USER) & safeEq(String(b.password ?? '').slice(0, 200), env.ADMIN_PASS);
    if (!ok) { await sleep(700); return json({ error: 'Username atau password salah' }, 401); }
    return json({ token: await makeToken(env) });
  }

  if (path.startsWith('/admin/')) {
    if (!(await isAdmin(req, env))) return json({ error: 'Tidak diizinkan' }, 401);

    if (path === '/admin/debug' && m === 'GET') return json((await env.DB.prepare('SELECT at,src,msg FROM errors ORDER BY rowid DESC LIMIT 100').all()).results);
    if (path === '/admin/debug' && m === 'DELETE') { await env.DB.prepare('DELETE FROM errors').run(); return json({ ok: true }); }

    if (path === '/admin/jobs' && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 300').all();
      return json(results.map(rowToJob));
    }
    if (path === '/admin/jobs' && m === 'POST') {
      const j = cleanJob(await req.json().catch(() => ({})));
      if (!j.judul || !j.brand) return json({ error: 'Judul dan brand wajib diisi' }, 400);
      const id = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await env.DB.prepare('INSERT INTO jobs (id,judul,brand,untuk,platform,kategori,fee,kuota,min_followers,barter,deadline,deskripsi,ketentuan,aktif,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, j.judul, j.brand, j.untuk, j.platform, j.kategori, j.fee, j.kuota, j.min_followers, j.barter, j.deadline, j.deskripsi, j.ketentuan, j.aktif, Date.now()).run();
      if (j.aktif) ctx.waitUntil(notifyJob(env, id, j.untuk));
      return json({ ok: true, id });
    }
    let mm = path.match(/^\/admin\/jobs\/([\w-]+)$/);
    if (mm && m === 'PUT') {
      const j = cleanJob(await req.json().catch(() => ({})));
      if (!j.judul || !j.brand) return json({ error: 'Judul dan brand wajib diisi' }, 400);
      const before = await env.DB.prepare('SELECT aktif FROM jobs WHERE id=?').bind(mm[1]).first();
      await env.DB.prepare('UPDATE jobs SET judul=?,brand=?,untuk=?,platform=?,kategori=?,fee=?,kuota=?,min_followers=?,barter=?,deadline=?,deskripsi=?,ketentuan=?,aktif=? WHERE id=?')
        .bind(j.judul, j.brand, j.untuk, j.platform, j.kategori, j.fee, j.kuota, j.min_followers, j.barter, j.deadline, j.deskripsi, j.ketentuan, j.aktif, mm[1]).run();
      if (j.aktif && before && !before.aktif) ctx.waitUntil(notifyJob(env, mm[1], j.untuk));
      return json({ ok: true });
    }
    if (mm && m === 'DELETE') { await env.DB.prepare('DELETE FROM jobs WHERE id=?').bind(mm[1]).run(); return json({ ok: true }); }

    if (path === '/admin/applications' && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM applications ORDER BY created_at DESC LIMIT 1000').all();
      /* tandai lamaran yang tidak menempel ke akun login anggota (materinya tidak akan terlihat) */
      const akun = new Map((await env.DB.prepare('SELECT email,user_id FROM logins').all()).results.map(x => [x.email, x.user_id]));
      return json(results.map(r => { const data = parse(r.data), uid = akun.get(str(data.email, 120).toLowerCase());
        return { id: r.id, userId: r.user_id, jobId: r.job_id, status: r.status, at: r.created_at, snap: parse(r.snap), data, akunLain: !!uid && uid !== r.user_id }; }));
    }
    mm = path.match(/^\/admin\/applications\/([\w-]+)$/);
    if (mm && m === 'PUT') {
      const b = await req.json().catch(() => ({}));
      if (!['dikirim', 'diterima', 'ditolak'].includes(b.status)) return json({ error: 'Status tidak valid' }, 400);
      await env.DB.prepare('UPDATE applications SET status=?, updated_at=? WHERE id=?').bind(b.status, Date.now(), mm[1]).run();
      return json({ ok: true });
    }

    mm = path.match(/^\/admin\/applications\/([\w-]+)\/pindah$/);
    if (mm && m === 'POST') {
      const a = await env.DB.prepare('SELECT data FROM applications WHERE id=?').bind(mm[1]).first();
      const login = a && await env.DB.prepare('SELECT user_id FROM logins WHERE email=?').bind(str(parse(a.data).email, 120).toLowerCase()).first();
      if (!login) return json({ error: 'Akun dengan email ini tidak ditemukan' }, 404);
      if (await env.DB.prepare('SELECT app_id FROM earnings WHERE app_id=?').bind(mm[1]).first()) return json({ error: 'Fee sudah masuk saldo akun lama, tidak bisa dipindah' }, 409);
      await env.DB.prepare('UPDATE applications SET user_id=?, updated_at=? WHERE id=?').bind(login.user_id, Date.now(), mm[1]).run();
      return json({ ok: true });
    }

    if (path === '/admin/proofs' && m === 'GET') {
      const { results } = await env.DB.prepare("SELECT app_id AS appId, link, note, at, image<>'' AS hasImage FROM proofs ORDER BY at DESC LIMIT 1000").all();
      return json(results);
    }
    mm = path.match(/^\/admin\/proofs\/([\w-]+)$/);
    if (mm && m === 'GET') return json((await env.DB.prepare('SELECT image FROM proofs WHERE app_id=?').bind(mm[1]).first()) || {});

    if (path === '/admin/push/subscribe' && m === 'POST') {
      const e = validEndpoint((await req.json().catch(() => ({}))).endpoint);
      if (!e) return json({ error: 'Endpoint tidak valid' }, 400);
      await env.DB.prepare('INSERT OR REPLACE INTO push_admin (endpoint,at) VALUES (?,?)').bind(e, Date.now()).run();
      return json({ ok: true });
    }
    if (path === '/admin/review' && m === 'POST') {
      const b = await req.json().catch(() => ({}));
      const id = str(b.appId, 60), idx = clampInt(b.idx, 4), note = str(b.note, 500);
      if (!['setuju', 'revisi'].includes(b.status)) return json({ error: 'Status tidak valid' }, 400);
      if (b.status === 'revisi' && !note) return json({ error: 'Isi keterangan revisi' }, 400);
      const row = await env.DB.prepare('SELECT data FROM reports WHERE app_id=? AND idx=?').bind(id, idx).first();
      const a = await env.DB.prepare('SELECT user_id,job_id FROM applications WHERE id=?').bind(id).first();
      if (!row || !a) return json({ error: 'Report tidak ditemukan' }, 404);
      const d = parse(row.data);
      if (d.status === 'setuju') return json({ ok: true });
      await env.DB.prepare('UPDATE reports SET data=? WHERE app_id=? AND idx=?').bind(JSON.stringify({ ...d, status: b.status, note: b.status === 'revisi' ? note : '', reviewedAt: Date.now() }), id, idx).run();
      ctx.waitUntil(notifyUser(env, a.user_id, b.status === 'revisi' ? { title: 'Revisi Materi ' + (idx + 1), body: note, tag: 'rev-' + id } : { title: 'Materi ' + (idx + 1) + ' disetujui', body: 'Cek di Job Saya', tag: 'ok-' + id }));
      /* semua materi disetujui -> fee masuk saldo, sekali saja */
      const mr = await env.DB.prepare('SELECT data FROM materials WHERE app_id=?').bind(id).first();
      const total = mr ? (JSON.parse(mr.data).length || 0) : 0;
      const { results } = await env.DB.prepare('SELECT idx,data FROM reports WHERE app_id=?').bind(id).all();
      let done = total > 0 && results.filter(x => x.idx < total && parse(x.data).status === 'setuju').length === total;
      if (done) {
        const job = await env.DB.prepare('SELECT judul,fee FROM jobs WHERE id=?').bind(a.job_id).first();
        if (job && job.fee > 0) {
          const r = await env.DB.prepare('INSERT OR IGNORE INTO earnings (app_id,user_id,amount,judul,at) VALUES (?,?,?,?,?)').bind(id, a.user_id, job.fee, job.judul, Date.now()).run();
          if (r.meta.changes) {
             const appData = parse((await env.DB.prepare('SELECT data FROM applications WHERE id=?').bind(id).first())?.data);
             await creditReferralJob(env, a.user_id, id, appData.nama);
             ctx.waitUntil(notifyUser(env, a.user_id, { title: 'Saldo bertambah ' + rupiah(job.fee), body: job.judul, tag: 'saldo-' + id }));
           }
        } else done = false;
      }
      return json({ ok: true, done });
    }
    if (path === '/admin/earnings' && m === 'GET') return json((await env.DB.prepare('SELECT app_id AS appId FROM earnings').all()).results);
    if (path === '/admin/earnings' && m === 'POST') {
      const id = str((await req.json().catch(() => ({}))).appId, 60);
      const a = await env.DB.prepare('SELECT user_id,job_id,snap FROM applications WHERE id=?').bind(id).first();
      if (!a) return json({ error: 'Lamaran tidak ditemukan' }, 404);
      const job = await env.DB.prepare('SELECT judul,fee FROM jobs WHERE id=?').bind(a.job_id).first();
      if (!job || !(job.fee > 0)) return json({ error: 'Job sudah dihapus atau fee kosong' }, 400);
      const r = await env.DB.prepare('INSERT OR IGNORE INTO earnings (app_id,user_id,amount,judul,at) VALUES (?,?,?,?,?)').bind(id, a.user_id, job.fee, job.judul, Date.now()).run();
      await env.DB.prepare("UPDATE applications SET status='diterima', updated_at=? WHERE id=?").bind(Date.now(), id).run();
      if (r.meta.changes) {
        const appData = parse((await env.DB.prepare('SELECT data FROM applications WHERE id=?').bind(id).first())?.data);
        await creditReferralJob(env, a.user_id, id, appData.nama);
        ctx.waitUntil(notifyUser(env, a.user_id, { title: 'Saldo bertambah ' + rupiah(job.fee), body: job.judul, tag: 'saldo-' + id }));
      }
      return json({ ok: true });
    }
    mm = path.match(/^\/admin\/fee\/([\w-]+)$/);
    if (mm && (m === 'GET' || m === 'POST')) {
      const id = mm[1];
      const e = await env.DB.prepare('SELECT user_id, amount, judul FROM earnings WHERE app_id=?').bind(id).first();
      if (!e) return json({ error: 'Fee belum masuk saldo' }, 404);
      const acc = await env.DB.prepare('SELECT data FROM accounts WHERE user_id=?').bind(e.user_id).first();
      const data = parse(acc?.data);
      const rekening = [data.dana && { ...data.dana, bank: 'DANA' }, ...(data.banks || [])].filter(r => r && r.nomor && r.nama && r.bank);
      const paid = !!(await feeUser(env, e.user_id)).get(id)?.paidAt;
      const saldo = (await env.DB.prepare(`SELECT ${SALDO} AS s`).bind(e.user_id).first()).s;
      if (m === 'GET') return json({ amount: e.amount, judul: e.judul, rekening, paid, saldo });
      const b = await req.json().catch(() => ({}));
      const r = rekening[clampInt(b.rekening, 5)];
      if (paid) return json({ error: 'Fee ini sudah dibayar' }, 409);
      if (!r) return json({ error: 'Anggota belum mengisi rekening' }, 400);
      /* id unik per tugas + cek saldo dalam satu query: tidak bisa dibayar dua kali */
      const now = Date.now();
      const res = await env.DB.prepare(`INSERT OR IGNORE INTO payouts (id,user_id,amount,method,account,holder,status,at,paid_at) SELECT ?2,?1,?3,?4,?5,?6,'dibayar',?7,?7 WHERE ${SALDO} >= ?3`)
        .bind(e.user_id, 'fee-' + id, e.amount, r.bank, r.nomor, r.nama, now).run();
      if (!res.meta.changes) return json({ error: 'Saldo tidak cukup: cek permintaan pencairan di Saldo & Pembayaran' }, 409);
      ctx.waitUntil(notifyUser(env, e.user_id, { title: 'Fee sudah ditransfer ✅', body: '+' + rupiah(e.amount) + ' ' + e.judul, tag: 'fee-' + id }));
      return json({ ok: true });
    }

    if (path === '/admin/payouts' && m === 'GET') {
      const { results } = await env.DB.prepare("SELECT p.id,p.amount,p.method,p.account,p.holder,p.status,p.at,p.paid_at,m.nama,m.wa,e.judul FROM payouts p LEFT JOIN members m ON m.id=p.user_id LEFT JOIN earnings e ON p.id='fee-'||e.app_id ORDER BY p.status='dibayar', p.at DESC LIMIT 500").all();
      return json(results);
    }
    mm = path.match(/^\/admin\/payouts\/([\w-]+)$/);
    if (mm && m === 'PUT') {
      const p = await env.DB.prepare('SELECT user_id,amount FROM payouts WHERE id=?').bind(mm[1]).first();
      const r = await env.DB.prepare("UPDATE payouts SET status='dibayar', paid_at=? WHERE id=? AND status='diminta'").bind(Date.now(), mm[1]).run();
      if (r.meta.changes) ctx.waitUntil(notifyUser(env, p.user_id, { title: 'Sudah dibayar ✅', body: 'Pencairan ' + rupiah(p.amount) + ' sudah dikirim admin', tag: mm[1] }));
      return json({ ok: true });
    }

    if (path === '/admin/members' && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM members ORDER BY created_at DESC LIMIT 2000').all();
      const { results: refs } = await env.DB.prepare('SELECT user_id,code FROM referrals').all();
      const referredBy = new Map(refs.map(x => [x.user_id, x.code]));
      const counts = new Map();
      for (const x of refs) counts.set(String(x.code || '').toUpperCase(), (counts.get(String(x.code || '').toUpperCase()) || 0) + 1);
      return json(results.map(r => {
        const profil = parse(r.profil), referralCode = referralCodeFor(r);
        return { id: r.id, tipe: r.tipe, nama: r.nama, wa: r.wa, email: r.email, profil, referralCode,
          referralCount: [...counts.entries()].reduce((n,[code,total]) => n + (code === referralCode.toUpperCase() || (code.startsWith(referralCode.toUpperCase()) && /^[2-9]$/.test(code.slice(referralCode.length))) ? total : 0), 0), referredByCode: referredBy.get(r.id) || '', createdAt: r.created_at, updatedAt: r.updated_at };
      }));
    }
    /* reset password anggota; akun yang belum ada di server dibuatkan dari data anggota */
    mm = path.match(/^\/admin\/members\/([\w-]+)\/password$/);
    if (mm && m === 'POST') {
      const password = String((await req.json().catch(() => ({}))).password ?? '');
      if (password.length < 8) return json({ error: 'Password minimal 8 karakter' }, 400);
      const u = await env.DB.prepare('SELECT * FROM members WHERE id=?').bind(mm[1]).first();
      const email = str(u?.email, 120).toLowerCase();
      if (!email) return json({ error: 'Anggota atau email tidak ditemukan' }, 404);
      await setPassword(env, email, await sha256(password), u);
      return json({ ok: true });
    }
    mm = path.match(/^\/admin\/members\/([\w-]+)$/);
    if (mm && m === 'DELETE') { await env.DB.prepare('DELETE FROM members WHERE id=?').bind(mm[1]).run(); return json({ ok: true }); }
  }
  return json({ error: 'Tidak ditemukan' }, 404);
}

/* ---------- tambahan: materi, minimal GMV, platform ---------- */
async function extra(req, env, url, ctx) {
  const path = url.pathname.replace(/\/+$/, '') || '/', m = req.method;
  const copy = (m === 'PUT' || m === 'POST') && path.startsWith('/admin/') && path !== '/admin/login' ? req.clone() : null;
  const res = await route(req, env, url, ctx);
  if (!res.ok) return res;
  const isJobs = path === '/jobs' || path === '/admin/jobs';
  const isApps = path === '/applications' || path === '/admin/applications';
  let mm;

  if (m === 'GET' && (isJobs || isApps)) {
    await ensure(env);
    const list = await res.json();
    const { results } = await env.DB.prepare(isJobs ? 'SELECT * FROM job_extra' : 'SELECT * FROM materials').all();
    const map = new Map(results.map(r => [isJobs ? r.job_id : r.app_id, r]));
    const reps = isApps ? (await env.DB.prepare(path === '/applications' ? "SELECT app_id, idx, data FROM reports WHERE app_id IN (SELECT id FROM applications WHERE user_id=?)" : 'SELECT * FROM reports').bind(...(path === '/applications' ? [str(url.searchParams.get('userId'), 60)] : [])).all()).results : [];
    const flags = new Map((await env.DB.prepare('SELECT * FROM job_flags').all()).results.map(r => [r.job_id, !!r.wajib_ss]));
    let fees = new Map();
    if (path === '/applications') fees = await feeUser(env, str(url.searchParams.get('userId'), 60));
    return json(list.map(x => {
      if (path === '/applications') x = { ...x, wajibSs: flags.get(x.jobId) || false, fee: fees.get(x.id) || null };
      const rs = reps.filter(q => q.app_id === x.id);
      if (rs.length) x = { ...x, reports: Object.fromEntries(rs.map(q => { const d = parse(q.data); return [q.idx, path === '/applications' ? { at: d.at, status: d.status, note: d.note } : d]; })) };
      const r = map.get(x.id);
      if (isJobs) return { ...x, minGmv: r?.min_gmv || 0, platform: r?.platform || x.platform, wajibSs: flags.get(x.id) || false };
      return r ? { ...x, materials: parse(r.data) } : x;
    }));
  }

  if (!copy) return res;
  const b = await copy.json().catch(() => ({}));

  if (m === 'PUT' && (mm = path.match(/^\/admin\/applications\/([\w-]+)$/)) && Array.isArray(b.materials)) {
    await ensure(env);
    const mats = b.materials.slice(0, 5).map(x => ({ link: str(x?.link, 1000), teks: str(x?.teks, 3000), produk: str(x?.produk, 1000), keterangan: str(x?.keterangan, 1000) }));
    await env.DB.prepare('INSERT OR REPLACE INTO materials (app_id,data) VALUES (?,?)').bind(mm[1], JSON.stringify(mats)).run();
    const a = await env.DB.prepare('SELECT user_id FROM applications WHERE id=?').bind(mm[1]).first();
    if (a) ctx.waitUntil(notifyUser(env, a.user_id, { title: 'Materi sudah tersedia', body: 'Buka Job Saya untuk lihat materi', tag: 'materi-' + mm[1] }));
  }

  mm = path.match(/^\/admin\/jobs\/([\w-]+)$/);
  if ((m === 'POST' && path === '/admin/jobs') || (m === 'PUT' && mm)) {
    await ensure(env);
    const id = mm ? mm[1] : (await res.clone().json()).id;
    const platform = ['TikTok', 'Instagram', 'Shopee', 'Facebook', 'YouTube', 'Threads'].includes(b.platform) ? b.platform : 'TikTok';
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO job_extra (job_id,min_gmv,platform) VALUES (?,?,?)').bind(id, clampInt(b.minGmv), platform),
      env.DB.prepare('UPDATE jobs SET platform=? WHERE id=?').bind(platform, id),
      env.DB.prepare('INSERT OR REPLACE INTO job_flags (job_id,wajib_ss) VALUES (?,?)').bind(id, b.wajibSs ? 1 : 0)
    ]);
  }
  return res;
}

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try { res = await extra(req, env, new URL(req.url), ctx); } catch (e) {
      await logErr(env, 'server', req.method + ' ' + new URL(req.url).pathname + ': ' + e?.message);
      res = json({ error: 'Kesalahan server' }, 500);
    }
    Object.entries(cors).forEach(([k, v]) => res.headers.set(k, v));
    return res;
  }
};
