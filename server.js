// Atlas ACAB : serveur sans dépendance (Node >= 22.13)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = import.meta.dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PHOTOS = path.join(DATA, 'photos');
const PORT = Number(process.env.PORT || 3112);
const HOST = process.env.HOST || '127.0.0.1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TYPES = ['tag', 'autocollant', 'pochoir', 'affiche', 'autre'];
const MAX_BODY = 6 * 1024 * 1024;
const REPORTS_TO_HIDE = 3;

fs.mkdirSync(PHOTOS, { recursive: true });

// ---------- Mot de passe de modération ----------
const tokenFile = path.join(DATA, 'admin-token.txt');
let ADMIN = process.env.ADMIN_TOKEN;
if (!ADMIN) {
  if (!fs.existsSync(tokenFile)) {
    fs.writeFileSync(tokenFile, crypto.randomBytes(18).toString('base64url'), { mode: 0o600 });
  }
  ADMIN = fs.readFileSync(tokenFile, 'utf8').trim();
}
if (ADMIN.length < 12) throw new Error('ADMIN_TOKEN doit faire au moins 12 caractères.');

// ---------- Base de données ----------
// Aucune donnée sur les contributeurs : ni IP, ni compte, ni heure précise.
const db = new DatabaseSync(path.join(DATA, 'atlas.db'));
db.exec(`CREATE TABLE IF NOT EXISTS spots (
  id TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  type TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reports INTEGER NOT NULL DEFAULT 0,
  delete_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS spots_status ON spots(status);`);

const q = {
  approved: db.prepare(`SELECT id, lat, lng, type, note, day FROM spots WHERE status='approved' ORDER BY rowid DESC`),
  queue: db.prepare(`SELECT id, lat, lng, type, note, day, status, reports FROM spots
                     WHERE status='pending' OR reports > 0 ORDER BY reports DESC, rowid LIMIT 100`),
  get: db.prepare('SELECT * FROM spots WHERE id=?'),
  add: db.prepare('INSERT INTO spots (id, lat, lng, type, note, day, delete_hash) VALUES (?,?,?,?,?,?,?)'),
  approve: db.prepare(`UPDATE spots SET status='approved', reports=0 WHERE id=?`),
  report: db.prepare(`UPDATE spots SET reports=reports+1,
                      status=CASE WHEN reports+1 >= ? THEN 'pending' ELSE status END
                      WHERE id=? AND status='approved'`),
  remove: db.prepare('DELETE FROM spots WHERE id=?'),
};

// ---------- Outils ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const photoPath = (id) => path.join(PHOTOS, id + '.jpg');

class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Limite de débit en mémoire. L'IP est hachée avec un sel jetable, jamais écrite sur disque.
const salt = crypto.randomBytes(32);
const hits = new Map();
function clientKey(req) {
  const forwarded = TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return crypto.createHmac('sha256', salt).update(forwarded || req.socket.remoteAddress || '').digest('base64');
}
function limit(req, action, max, minutes) {
  const key = action + clientKey(req);
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.until < now) hits.set(key, (h = { n: 0, until: now + minutes * 60_000 }));
  if (++h.n > max) throw new HttpError(429, 'Trop de demandes, réessaie un peu plus tard.');
}
setInterval(() => {
  const now = Date.now();
  for (const [k, h] of hits) if (h.until < now) hits.delete(k);
}, 60_000).unref();

// Réécrit le JPEG sans EXIF, XMP, commentaires ni données cachées après la fin de l'image.
function cleanJpeg(buf) {
  const bad = () => new HttpError(400, 'Image JPEG invalide.');
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw bad();
  const out = [buf.subarray(0, 2)];
  let i = 2;
  let sized = false;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw bad();
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    const len = buf.readUInt16BE(i + 2);
    const end = i + 2 + len;
    if (len < 2 || end > buf.length) throw bad();
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (len < 8) throw bad();
      const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7);
      if (!w || !h || w > 4000 || h > 4000) throw bad();
      sized = true;
    }
    const metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) out.push(buf.subarray(i, end));
    if (marker === 0xda) {
      const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), end);
      if (eoi < 0 || !sized) throw bad();
      out.push(buf.subarray(end, eoi + 2));
      return Buffer.concat(out);
    }
    i = end;
  }
  throw bad();
}

async function readJson(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'JSON attendu.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Photo trop lourde.');
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (v && typeof v === 'object') return v;
  } catch { /* message commun ci-dessous */ }
  throw new HttpError(400, 'Requête illisible.');
}

function send(res, code, body, headers = {}) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function requireAdmin(req) {
  const given = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (same(given, ADMIN)) return;
  limit(req, 'login', 10, 15);
  throw new HttpError(401, 'Mot de passe incorrect.');
}

function destroy(id) {
  fs.rmSync(photoPath(id), { force: true });
  q.remove.run(id);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};

function serveStatic(res, pathname) {
  const wanted = { '/': '/index.html', '/moderation': '/moderation.html' }[pathname] || pathname;
  const file = path.join(PUBLIC, wanted);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new HttpError(404, 'Page introuvable.');
  }
  send(res, 200, fs.readFileSync(file), {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache',
  });
}

// ---------- Routes ----------
async function route(req, res) {
  const { pathname } = new URL(req.url, 'http://x');
  const m = req.method === 'HEAD' ? 'GET' : req.method;
  let match;

  if (m === 'GET' && pathname === '/api/spots') return send(res, 200, q.approved.all());

  if (m === 'POST' && pathname === '/api/spots') {
    limit(req, 'add', 15, 60);
    const b = await readJson(req);
    const { lat, lng } = b;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new HttpError(400, 'Position invalide.');
    }
    if (!TYPES.includes(b.type)) throw new HttpError(400, 'Type invalide.');
    if (typeof b.photo !== 'string') throw new HttpError(400, 'Photo manquante.');
    const note = String(b.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const photo = cleanJpeg(Buffer.from(b.photo, 'base64'));
    const id = crypto.randomUUID();
    const deleteKey = crypto.randomBytes(18).toString('base64url');
    fs.writeFileSync(photoPath(id), photo);
    try {
      // 4 décimales : environ 11 m de précision.
      q.add.run(id, +lat.toFixed(4), +lng.toFixed(4), b.type, note,
        new Date().toISOString().slice(0, 10), sha(deleteKey).toString('hex'));
    } catch (e) {
      fs.rmSync(photoPath(id), { force: true });
      throw e;
    }
    return send(res, 201, { id, deleteKey });
  }

  if (m === 'POST' && (match = pathname.match(/^\/api\/spots\/([\w-]{36})\/(report|delete)$/))) {
    const [, id, action] = match;
    limit(req, action, 20, 60);
    if (action === 'report') {
      q.report.run(REPORTS_TO_HIDE, id);
      return send(res, 200, { ok: true });
    }
    const { key } = await readJson(req);
    const spot = q.get.get(id);
    if (!spot || !same(sha(String(key)).toString('hex'), spot.delete_hash)) throw new HttpError(403, 'Suppression refusée.');
    destroy(id);
    return send(res, 200, { ok: true });
  }

  if (m === 'GET' && (match = pathname.match(/^\/photos\/([\w-]{36})\.jpg$/))) {
    const spot = q.get.get(match[1]);
    // Une photo en attente n'est visible que par la modération.
    if (!spot || spot.status !== 'approved') {
      if (!req.headers.authorization) throw new HttpError(404, 'Photo introuvable.');
      requireAdmin(req);
    }
    if (!spot) throw new HttpError(404, 'Photo introuvable.');
    return send(res, 200, fs.readFileSync(photoPath(spot.id)), { 'Content-Type': 'image/jpeg' });
  }

  if (pathname.startsWith('/api/admin/')) {
    requireAdmin(req);
    if (m === 'GET' && pathname === '/api/admin/queue') return send(res, 200, q.queue.all());
    if (m === 'POST' && (match = pathname.match(/^\/api\/admin\/([\w-]{36})\/(approve|remove)$/))) {
      if (!q.get.get(match[1])) throw new HttpError(404, 'Introuvable.');
      if (match[2] === 'approve') q.approve.run(match[1]);
      else destroy(match[1]);
      return send(res, 200, { ok: true });
    }
  }

  if (m === 'GET' && !pathname.startsWith('/api/')) return serveStatic(res, pathname);
  throw new HttpError(404, 'Introuvable.');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; " +
    "img-src 'self' blob: data: https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; " +
    "form-action 'self'; frame-ancestors 'none'");
  try {
    await route(req, res);
  } catch (e) {
    const known = e instanceof HttpError;
    if (!known) console.error(e);
    if (res.headersSent) res.end();
    else send(res, known ? e.code : 500, { error: known ? e.message : 'Erreur du serveur.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Atlas ACAB : http://localhost:${PORT}`);
  console.log(`Modération : http://localhost:${PORT}/moderation`);
  if (!process.env.ADMIN_TOKEN) console.log(`Mot de passe de modération : voir ${tokenFile}`);
});
