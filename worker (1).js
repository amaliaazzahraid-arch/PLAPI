/* PLAPI Worker — job, lamaran, anggota, admin (Cloudflare Workers + D1)
   Binding : DB (D1)
   Secrets : ADMIN_USER, ADMIN_PASS, TOKEN_SECRET
   Opsional: ALLOWED_ORIGIN (default https://amaliaazzahraid-arch.github.io) */

const DEFAULT_ORIGIN = 'https://amaliaazzahraid-arch.github.io';
const enc = new TextEncoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function corsHeaders(env, req) {
  const allow = env.ALLOWED_ORIGIN || DEFAULT_ORIGIN;
  const h = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Max-Age': '86400' };
  if (req.headers.get('Origin') === allow) h['Access-Control-Allow-Origin'] = allow;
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
    untuk: b.untuk === 'buzzer' ? 'buzzer' : 'creator', platform: b.platform === 'Instagram' ? 'Instagram' : 'TikTok',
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

/* ---------- router ---------- */
async function route(req, env, url) {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;
  if (path === '/') return json({ ok: true, app: 'plapi-worker' });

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
    const now = Date.now();
    await env.DB.prepare('INSERT OR IGNORE INTO applications (id,user_id,job_id,status,snap,data,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, userId, jobId, 'dikirim', JSON.stringify(snap), JSON.stringify(data), now, now).run();
    return json({ ok: true });
  }

  /* PUBLIK: status lamaran milik satu user */
  if (path === '/applications' && m === 'GET') {
    const userId = str(url.searchParams.get('userId'), 60);
    if (!userId) return json([]);
    const { results } = await env.DB.prepare('SELECT id, job_id, status FROM applications WHERE user_id=? LIMIT 200').bind(userId).all();
    return json(results.map(r => ({ id: r.id, jobId: r.job_id, status: r.status })));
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
    return json({ ok: true });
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
      return json({ ok: true, id });
    }
    let mm = path.match(/^\/admin\/jobs\/([\w-]+)$/);
    if (mm && m === 'PUT') {
      const j = cleanJob(await req.json().catch(() => ({})));
      if (!j.judul || !j.brand) return json({ error: 'Judul dan brand wajib diisi' }, 400);
      await env.DB.prepare('UPDATE jobs SET judul=?,brand=?,untuk=?,platform=?,kategori=?,fee=?,kuota=?,min_followers=?,barter=?,deadline=?,deskripsi=?,ketentuan=?,aktif=? WHERE id=?')
        .bind(j.judul, j.brand, j.untuk, j.platform, j.kategori, j.fee, j.kuota, j.min_followers, j.barter, j.deadline, j.deskripsi, j.ketentuan, j.aktif, mm[1]).run();
      return json({ ok: true });
    }
    if (mm && m === 'DELETE') { await env.DB.prepare('DELETE FROM jobs WHERE id=?').bind(mm[1]).run(); return json({ ok: true }); }

    if (path === '/admin/applications' && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM applications ORDER BY created_at DESC LIMIT 1000').all();
      return json(results.map(r => ({ id: r.id, userId: r.user_id, jobId: r.job_id, status: r.status, at: r.created_at, snap: parse(r.snap), data: parse(r.data) })));
    }
    mm = path.match(/^\/admin\/applications\/([\w-]+)$/);
    if (mm && m === 'PUT') {
      const b = await req.json().catch(() => ({}));
      if (!['dikirim', 'diterima', 'ditolak'].includes(b.status)) return json({ error: 'Status tidak valid' }, 400);
      await env.DB.prepare('UPDATE applications SET status=?, updated_at=? WHERE id=?').bind(b.status, Date.now(), mm[1]).run();
      return json({ ok: true });
    }

    if (path === '/admin/members' && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM members ORDER BY created_at DESC LIMIT 2000').all();
      return json(results.map(r => ({ id: r.id, tipe: r.tipe, nama: r.nama, wa: r.wa, email: r.email, profil: parse(r.profil), createdAt: r.created_at, updatedAt: r.updated_at })));
    }
    mm = path.match(/^\/admin\/members\/([\w-]+)$/);
    if (mm && m === 'DELETE') { await env.DB.prepare('DELETE FROM members WHERE id=?').bind(mm[1]).run(); return json({ ok: true }); }
  }
  return json({ error: 'Tidak ditemukan' }, 404);
}

export default {
  async fetch(req, env) {
    const cors = corsHeaders(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try { res = await route(req, env, new URL(req.url)); } catch (e) { res = json({ error: 'Kesalahan server' }, 500); }
    Object.entries(cors).forEach(([k, v]) => res.headers.set(k, v));
    return res;
  }
};
