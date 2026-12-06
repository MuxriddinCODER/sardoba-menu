// Sardoba QR menyu — Cloudflare Worker (API + rasmlar). Statik sahifalar public/ papkasidan beriladi.
// Baza: Cloudflare D1 (binding: DB). Admin paroli: ADMIN_PASSWORD (secret).

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS categories(
     id INTEGER PRIMARY KEY AUTOINCREMENT, name_uz TEXT NOT NULL, name_ru TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS products(
     id INTEGER PRIMARY KEY AUTOINCREMENT, cat_id INTEGER NOT NULL,
     name_uz TEXT NOT NULL, name_ru TEXT NOT NULL DEFAULT '',
     desc_uz TEXT NOT NULL DEFAULT '', desc_ru TEXT NOT NULL DEFAULT '',
     price INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE INDEX IF NOT EXISTS idx_products_cat ON products(cat_id, sort)`,
  `CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts(ip TEXT PRIMARY KEY, n INTEGER NOT NULL, locked_until INTEGER NOT NULL, ts INTEGER NOT NULL)`,
];

const DEFAULT_SETTINGS = { shop_name: 'Sardoba', tagline: '', phone: '', note: '' };
const SETTING_MAX = { shop_name: 60, tagline: 120, phone: 40, note: 200 };

const COOKIE = 'sm_admin';
const SESSION_MS = 30 * 24 * 3600 * 1000;
const MAX_IMAGE = 250 * 1024; // bayt (brauzer odatda 60–150 KB qiladi)
const MAX_CATS = 60;
const MAX_PRODUCTS = 1000;

let schemaReady = null;
function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = db.batch(SCHEMA.map((s) => db.prepare(s))).catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

// ---------- yordamchilar ----------
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
const fail = (error, status = 400, extra = {}) => json({ ok: false, error, ...extra }, status);

const enc = new TextEncoder();
async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const flag = (v) => (v === 0 || v === false || v === '0' ? 0 : 1);

function getCookie(req, name) {
  const h = req.headers.get('cookie') || '';
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

async function makeToken(env) {
  const exp = String(Date.now() + SESSION_MS);
  return exp + '.' + (await hmacHex('session|' + env.ADMIN_PASSWORD, exp));
}
async function isAdmin(req, env) {
  const pw = env.ADMIN_PASSWORD;
  if (!pw) return false;
  const v = getCookie(req, COOKIE);
  const dot = v.indexOf('.');
  if (dot < 1) return false;
  const exp = v.slice(0, dot);
  if (!/^\d{10,16}$/.test(exp) || Number(exp) < Date.now()) return false;
  return safeEq(v.slice(dot + 1), await hmacHex('session|' + pw, exp));
}
const cookieHeader = (value, maxAge, secure) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

async function readJson(req) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 64 * 1024) throw { code: 'too_big', status: 413 };
  try {
    const t = await req.text();
    if (t.length > 64 * 1024) throw 0;
    const d = t ? JSON.parse(t) : {};
    return d && typeof d === 'object' ? d : {};
  } catch (e) {
    throw { code: 'bad_json', status: 400 };
  }
}

// ---------- ommaviy API ----------
async function getSettings(db) {
  const rows = (await db.prepare('SELECT key,value FROM settings').all()).results;
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) s[r.key] = r.value;
  return s;
}

async function apiMenu(env) {
  const db = env.DB;
  const [c, p, st] = await db.batch([
    db.prepare('SELECT id,name_uz,name_ru FROM categories WHERE active=1 ORDER BY sort,id'),
    db.prepare('SELECT id,cat_id,name_uz,name_ru,desc_uz,desc_ru,price,image FROM products WHERE active=1 ORDER BY sort,id'),
    db.prepare('SELECT key,value FROM settings'),
  ]);
  const settings = { ...DEFAULT_SETTINGS };
  for (const r of st.results) if (r.key in DEFAULT_SETTINGS) settings[r.key] = r.value;
  const byCat = new Map();
  for (const x of p.results) {
    if (!byCat.has(x.cat_id)) byCat.set(x.cat_id, []);
    byCat.get(x.cat_id).push({
      id: x.id, name_uz: x.name_uz, name_ru: x.name_ru, desc_uz: x.desc_uz, desc_ru: x.desc_ru,
      price: x.price, image: x.image,
    });
  }
  // bo'sh kategoriyalar mijozga ko'rsatilmaydi
  const cats = c.results
    .map((k) => ({ id: k.id, name_uz: k.name_uz, name_ru: k.name_ru, products: byCat.get(k.id) || [] }))
    .filter((k) => k.products.length);
  return json({ ok: true, settings, cats });
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function serveImage(id, env) {
  if (!/^[a-f0-9]{16,32}$/.test(id)) return new Response('Not found', { status: 404 });
  const r = await env.DB.prepare('SELECT type,data FROM images WHERE id=?').bind(id).first();
  if (!r) return new Response('Not found', { status: 404 });
  return new Response(b64ToBytes(r.data), {
    headers: {
      'content-type': r.type,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

// ---------- login ----------
async function apiLogin(req, env, secure) {
  if (!env.ADMIN_PASSWORD) return fail('no_password', 503);
  const db = env.DB;
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const now = Date.now();
  const row = await db.prepare('SELECT n,locked_until,ts FROM attempts WHERE ip=?').bind(ip).first();
  if (row && row.locked_until > now) return fail('locked', 429, { retry: Math.ceil((row.locked_until - now) / 1000) });
  const body = await readJson(req);
  const given = typeof body.password === 'string' ? body.password : '';
  const [a, b] = await Promise.all([hmacHex('pw', given), hmacHex('pw', env.ADMIN_PASSWORD)]);
  if (given && safeEq(a, b)) {
    await db.prepare('DELETE FROM attempts WHERE ip=?').bind(ip).run();
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(await makeToken(env), SESSION_MS / 1000, secure) });
  }
  const n = (row && now - row.ts < 15 * 60 * 1000 ? row.n : 0) + 1;
  const lock = n >= 5 ? now + 10 * 60 * 1000 : 0;
  await db.batch([
    db.prepare('DELETE FROM attempts WHERE ts < ?').bind(now - 24 * 3600 * 1000),
    db.prepare(
      'INSERT INTO attempts(ip,n,locked_until,ts) VALUES(?,?,?,?) ON CONFLICT(ip) DO UPDATE SET n=excluded.n, locked_until=excluded.locked_until, ts=excluded.ts'
    ).bind(ip, n, lock, now),
  ]);
  return fail('bad_password', 401, lock ? { retry: 600 } : {});
}

// ---------- admin API ----------
async function adminData(env) {
  const db = env.DB;
  const [c, p, s] = await db.batch([
    db.prepare('SELECT id,name_uz,name_ru,sort,active FROM categories ORDER BY sort,id'),
    db.prepare('SELECT id,cat_id,name_uz,name_ru,desc_uz,desc_ru,price,image,sort,active FROM products ORDER BY sort,id'),
    db.prepare('SELECT key,value FROM settings'),
  ]);
  const settings = { ...DEFAULT_SETTINGS };
  for (const r of s.results) if (r.key in DEFAULT_SETTINGS) settings[r.key] = r.value;
  return json({ ok: true, cats: c.results, products: p.results, settings });
}

async function adminCategory(req, env) {
  const d = await readJson(req);
  const name_uz = str(d.name_uz, 60);
  const name_ru = str(d.name_ru, 60);
  if (!name_uz) return fail('name');
  const active = flag(d.active);
  const db = env.DB;
  if (d.id != null) {
    const id = Number(d.id);
    if (!Number.isInteger(id)) return fail('bad_request');
    const r = await db.prepare('UPDATE categories SET name_uz=?, name_ru=?, active=? WHERE id=?').bind(name_uz, name_ru, active, id).run();
    if (!r.meta.changes) return fail('not_found', 404);
    return json({ ok: true, id });
  }
  const cnt = await db.prepare('SELECT COUNT(*) n FROM categories').first();
  if (cnt.n >= MAX_CATS) return fail('too_many');
  const r = await db
    .prepare('INSERT INTO categories(name_uz,name_ru,active,sort) VALUES(?,?,?,(SELECT COALESCE(MAX(sort),-1)+1 FROM categories))')
    .bind(name_uz, name_ru, active)
    .run();
  return json({ ok: true, id: r.meta.last_row_id });
}

async function adminCategoryDelete(id, env) {
  const db = env.DB;
  const imgs = (await db.prepare("SELECT image FROM products WHERE cat_id=? AND image!=''").bind(id).all()).results;
  const stmts = [
    db.prepare('DELETE FROM products WHERE cat_id=?').bind(id),
    db.prepare('DELETE FROM categories WHERE id=?').bind(id),
  ];
  for (const x of imgs) {
    const iid = x.image.replace('/img/', '');
    stmts.push(db.prepare('DELETE FROM images WHERE id=? AND NOT EXISTS (SELECT 1 FROM products WHERE image=?)').bind(iid, x.image));
  }
  await db.batch(stmts);
  return json({ ok: true });
}

async function adminProduct(req, env) {
  const d = await readJson(req);
  const db = env.DB;
  const name_uz = str(d.name_uz, 80);
  if (!name_uz) return fail('name');
  const price = Number(typeof d.price === 'string' ? d.price.replace(/\s/g, '') : d.price);
  if (!Number.isInteger(price) || price < 0 || price > 1_000_000_000) return fail('bad_price');
  const cat_id = Number(d.cat_id);
  if (!Number.isInteger(cat_id)) return fail('no_category');
  const cat = await db.prepare('SELECT id FROM categories WHERE id=?').bind(cat_id).first();
  if (!cat) return fail('no_category');
  const image = typeof d.image === 'string' ? d.image : '';
  if (image) {
    if (!/^\/img\/[a-f0-9]{16,32}$/.test(image)) return fail('bad_image');
    const ex = await db.prepare('SELECT id FROM images WHERE id=?').bind(image.slice(5)).first();
    if (!ex) return fail('bad_image');
  }
  const vals = [name_uz, str(d.name_ru, 80), str(d.desc_uz, 400), str(d.desc_ru, 400), price, image, flag(d.active)];

  if (d.id != null) {
    const id = Number(d.id);
    if (!Number.isInteger(id)) return fail('bad_request');
    const old = await db.prepare('SELECT image,cat_id FROM products WHERE id=?').bind(id).first();
    if (!old) return fail('not_found', 404);
    const stmts = [
      db.prepare('UPDATE products SET name_uz=?, name_ru=?, desc_uz=?, desc_ru=?, price=?, image=?, active=?, cat_id=? WHERE id=?').bind(...vals, cat_id, id),
    ];
    if (old.cat_id !== cat_id) {
      // boshqa kategoriyaga o'tsa — oxiriga qo'yiladi
      stmts.push(db.prepare('UPDATE products SET sort=(SELECT COALESCE(MAX(sort),-1)+1 FROM products WHERE cat_id=?) WHERE id=?').bind(cat_id, id));
    }
    if (old.image && old.image !== image) {
      stmts.push(db.prepare('DELETE FROM images WHERE id=? AND NOT EXISTS (SELECT 1 FROM products WHERE image=?)').bind(old.image.slice(5), old.image));
    }
    await db.batch(stmts);
    return json({ ok: true, id });
  }
  const cnt = await db.prepare('SELECT COUNT(*) n FROM products').first();
  if (cnt.n >= MAX_PRODUCTS) return fail('too_many');
  const r = await db
    .prepare(
      'INSERT INTO products(name_uz,name_ru,desc_uz,desc_ru,price,image,active,cat_id,sort) VALUES(?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(sort),-1)+1 FROM products WHERE cat_id=?))'
    )
    .bind(...vals, cat_id, cat_id)
    .run();
  return json({ ok: true, id: r.meta.last_row_id });
}

async function adminProductDelete(id, env) {
  const db = env.DB;
  const old = await db.prepare('SELECT image FROM products WHERE id=?').bind(id).first();
  if (!old) return fail('not_found', 404);
  const stmts = [db.prepare('DELETE FROM products WHERE id=?').bind(id)];
  if (old.image) stmts.push(db.prepare('DELETE FROM images WHERE id=? AND NOT EXISTS (SELECT 1 FROM products WHERE image=?)').bind(old.image.slice(5), old.image));
  await db.batch(stmts);
  return json({ ok: true });
}

async function adminReorder(req, env) {
  const d = await readJson(req);
  const table = d.type === 'cat' ? 'categories' : d.type === 'product' ? 'products' : null;
  if (!table || !Array.isArray(d.ids) || d.ids.length > MAX_PRODUCTS) return fail('bad_request');
  const ids = d.ids.map(Number);
  if (!ids.every((x) => Number.isInteger(x)) || new Set(ids).size !== ids.length) return fail('bad_request');
  if (ids.length) await env.DB.batch(ids.map((id, i) => env.DB.prepare(`UPDATE ${table} SET sort=? WHERE id=?`).bind(i, id)));
  return json({ ok: true });
}

async function adminSettings(req, env) {
  const d = await readJson(req);
  const db = env.DB;
  const stmts = [];
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (typeof d[k] !== 'string') continue;
    const v = str(d[k], SETTING_MAX[k]);
    if (k === 'shop_name' && !v) return fail('name');
    stmts.push(db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, v));
  }
  if (stmts.length) await db.batch(stmts);
  return json({ ok: true });
}

function sniffImage(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return '';
}

async function adminUpload(req, env) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_IMAGE) return fail('too_big', 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_IMAGE) return fail('too_big', 413);
  const type = sniffImage(bytes);
  if (!type) return fail('bad_image');
  const idb = crypto.getRandomValues(new Uint8Array(12));
  const id = [...idb].map((x) => x.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  const db = env.DB;
  await db.batch([
    db.prepare('INSERT INTO images(id,type,data,created) VALUES(?,?,?,?)').bind(id, type, bytesToB64(bytes), now),
    // yuklangan, lekin hech bir taomga biriktirilmagan eski rasmlarni tozalash
    db.prepare("DELETE FROM images WHERE created < ? AND NOT EXISTS (SELECT 1 FROM products WHERE products.image = '/img/' || images.id)").bind(now - 3600 * 1000),
  ]);
  return json({ ok: true, id, url: '/img/' + id });
}

// ---------- yo'naltirish ----------
async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const secure = url.protocol === 'https:';

  const isApi = path.startsWith('/api/');
  const isImg = path.startsWith('/img/');
  if (!isApi && !isImg) return env.ASSETS.fetch(req);

  if (!env.DB) return fail('no_db', 500);
  await ensureSchema(env.DB);

  if (isImg) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    return serveImage(path.slice(5), env);
  }

  const m = req.method;
  if (m === 'GET' && path === '/api/menu') return apiMenu(env);

  // Zararli saytlardan keladigan so'rovlardan himoya: Origin mos bo'lishi va maxsus sarlavha bo'lishi shart
  if (m !== 'GET' && m !== 'HEAD') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return fail('forbidden', 403);
    if (req.headers.get('x-requested-with') !== 'sardoba') return fail('forbidden', 403);
  }

  if (m === 'POST' && path === '/api/login') return apiLogin(req, env, secure);
  if (m === 'POST' && path === '/api/logout') return json({ ok: true }, 200, { 'set-cookie': cookieHeader('', 0, secure) });

  if (!path.startsWith('/api/admin/')) return fail('not_found', 404);
  if (!(await isAdmin(req, env))) return fail('auth', 401);

  const rest = path.slice('/api/admin/'.length);
  if (m === 'GET' && rest === 'data') return adminData(env);
  if (m === 'POST' && rest === 'category') return adminCategory(req, env);
  if (m === 'POST' && rest === 'product') return adminProduct(req, env);
  if (m === 'POST' && rest === 'reorder') return adminReorder(req, env);
  if (m === 'POST' && rest === 'settings') return adminSettings(req, env);
  if (m === 'POST' && rest === 'upload') return adminUpload(req, env);
  let mm;
  if (m === 'DELETE' && (mm = rest.match(/^category\/(\d{1,12})$/))) return adminCategoryDelete(Number(mm[1]), env);
  if (m === 'DELETE' && (mm = rest.match(/^product\/(\d{1,12})$/))) return adminProductDelete(Number(mm[1]), env);
  return fail('not_found', 404);
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (e) {
      if (e && e.code) return fail(e.code, e.status || 400);
      console.error('worker error', e && e.stack ? e.stack : e);
      return fail('server', 500);
    }
  },
};
