// Suivi des cuves — capteurs ultrason (Arduino Yún + AJ-SR04M) -> PostgreSQL -> tableau de bord web
const express = require('express');
const crypto = require('crypto');
const { Pool } = require('pg');
const { calcul } = require('./volume');

const PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER || !!process.env.VERCEL;
const SERVERLESS = !!process.env.VERCEL;   // Vercel : une fonction par requête, rien de gardé en mémoire
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const VIEW_PASSWORD = process.env.VIEW_PASSWORD || '';      // optionnel : accès lecture seule (client)
const SESSION_SECRET = process.env.SESSION_SECRET || '';
if (PROD && SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET (>= 32 car.) est obligatoire.');
  process.exit(1);
}
// Sans ADMIN_PASSWORD (>= 10 car.), la connexion admin reste fermée ; les capteurs peuvent quand même envoyer.
const ADMIN_OK = ADMIN_PASSWORD.length >= 10;
if (!ADMIN_OK) console.warn('ADMIN_PASSWORD absent ou trop court (< 10 car.) : connexion admin désactivée.');
const SECRET = SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: process.env.PGSSL !== 'noverify' },
  max: SERVERLESS ? 1 : 5,
});

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ---------- En-têtes de sécurité ----------
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (PROD) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '4kb' }));
app.use(express.static(__dirname + '/public', { index: 'index.html' }));

// ---------- Utilitaires ----------
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const egal = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(String(a))), Buffer.from(sha256(String(b))));
const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max);

// Limiteur simple en mémoire : max `n` appels par `fenetreMs` et par clé
function limiteur(n, fenetreMs) {
  const m = new Map();
  return key => {
    const now = Date.now();
    const e = m.get(key) || { c: 0, t: now };
    if (now - e.t > fenetreMs) { e.c = 0; e.t = now; }
    e.c++; m.set(key, e);
    if (m.size > 5000) for (const [k, v] of m) if (now - v.t > fenetreMs) m.delete(k);
    return e.c <= n;
  };
}
// Essais de connexion comptés en base : valable aussi en serverless (plusieurs instances)
async function limiteLogin(ip) {
  const { rows } = await pool.query(
    `WITH n AS (INSERT INTO essais_login (ip) VALUES ($1) RETURNING 1)
     SELECT count(*)::int AS c FROM essais_login WHERE ip = $1 AND ts > now() - interval '15 minutes'`, [String(ip).slice(0, 64)]);
  if (Math.random() < 0.05) pool.query(`DELETE FROM essais_login WHERE ts < now() - interval '1 day'`).catch(() => {});
  return rows[0].c < 5;   // le 5e essai compte aussi (l'insertion n'est pas encore visible dans le SELECT)
}
const limiteIngest = limiteur(30, 60e3);

// ---------- Session (cookie signé HMAC, httpOnly, SameSite=Strict) ----------
function signer(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return b + '.' + crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
}
function lireSession(req) {
  const m = /(?:^|;\s*)sess=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [b, sig] = m[1].split('.');
  if (!b || !sig) return null;
  const att = crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
  if (sig.length !== att.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(att))) return null;
  try {
    const p = JSON.parse(Buffer.from(b, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
const auth = role => (req, res, next) => {
  const s = lireSession(req);
  if (!s || (role === 'admin' && s.role !== 'admin')) return res.status(401).json({ error: 'non autorisé' });
  if (req.method !== 'GET') { // anti-CSRF : écritures depuis notre origine uniquement
    const o = req.get('origin');
    if (o && o !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'origine refusée' });
  }
  req.session = s; next();
};

app.post('/api/login', async (req, res) => {
  if (!(await limiteLogin(req.ip))) return res.status(429).json({ error: 'trop de tentatives, réessaie dans 15 min' });
  const pw = String((req.body || {}).password || '');
  if (!ADMIN_OK && !VIEW_PASSWORD) return res.status(503).json({ error: 'mot de passe pas encore configuré (ADMIN_PASSWORD)' });
  let role = null;
  if (ADMIN_OK && egal(pw, ADMIN_PASSWORD)) role = 'admin';
  else if (VIEW_PASSWORD && egal(pw, VIEW_PASSWORD)) role = 'lecture';
  if (!role) return res.status(401).json({ error: 'mot de passe incorrect' });
  const tok = signer({ role, exp: Date.now() + 7 * 864e5 });
  res.set('Set-Cookie', `sess=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 86400}${PROD ? '; Secure' : ''}`);
  res.json({ role });
});
app.post('/api/logout', (req, res) => {
  res.set('Set-Cookie', 'sess=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/moi', auth('lecture'), (req, res) => res.json({ role: req.session.role }));

// ---------- Base ----------
async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cuves (
      id TEXT PRIMARY KEY,
      nom TEXT NOT NULL,
      produit TEXT NOT NULL DEFAULT 'eau',
      forme TEXT NOT NULL CHECK (forme IN ('cyl_horizontal','cyl_vertical','rectangulaire','table')),
      diametre_mm REAL, longueur_mm REAL, largeur_mm REAL, hauteur_mm REAL,
      hauteur_capteur_mm REAL NOT NULL,          -- distance capteur -> fond de la cuve
      capacite_l REAL,                            -- capacité nominale (calage)
      table_jauge JSONB,                          -- [[hauteur_mm, litres], ...] si forme = table
      seuil_bas_pct REAL NOT NULL DEFAULT 20,
      periode_s INTEGER NOT NULL DEFAULT 60,      -- période d'envoi attendue du capteur
      cle_hash TEXT UNIQUE,                       -- sha256 de la clé de l'appareil
      cree_le TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS mesures (
      id BIGSERIAL PRIMARY KEY,
      cuve_id TEXT NOT NULL REFERENCES cuves(id) ON DELETE CASCADE,
      ts TIMESTAMPTZ NOT NULL DEFAULT now(),
      distance_mm REAL NOT NULL, hauteur_mm REAL NOT NULL, volume_l REAL NOT NULL, pct REAL NOT NULL,
      temp_c REAL, ecart_mm REAL
    );
    CREATE INDEX IF NOT EXISTS mesures_cuve_ts ON mesures (cuve_id, ts DESC);
    CREATE TABLE IF NOT EXISTS essais_login (ip TEXT NOT NULL, ts TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS essais_login_ip_ts ON essais_login (ip, ts);`);
  const { rowCount } = await pool.query('SELECT 1 FROM cuves LIMIT 1');
  if (!rowCount) { // cuve de départ (clé à générer depuis l'appli)
    await pool.query(`INSERT INTO cuves (id, nom, forme, diametre_mm, longueur_mm, hauteur_capteur_mm, capacite_l)
      VALUES ('citerne-40000', 'Citerne eau 40 000 L', 'cyl_horizontal', 2500, 9000, 2260, 40000)`);
  }
}

// ---------- Validation d'une cuve ----------
function validerCuve(b, nouvelle) {
  const c = {};
  if (nouvelle) {
    if (!ID_RE.test(b.id || '')) return 'identifiant : lettres minuscules, chiffres, tirets (2 à 40)';
    c.id = b.id;
  }
  if (typeof b.nom !== 'string' || !b.nom.trim() || b.nom.length > 80) return 'nom invalide';
  c.nom = b.nom.trim();
  c.produit = ['eau', 'gasoil', 'super', 'autre'].includes(b.produit) ? b.produit : 'eau';
  if (!['cyl_horizontal', 'cyl_vertical', 'rectangulaire', 'table'].includes(b.forme)) return 'forme invalide';
  c.forme = b.forme;
  for (const k of ['diametre_mm', 'longueur_mm', 'largeur_mm', 'hauteur_mm', 'capacite_l']) {
    c[k] = b[k] == null || b[k] === '' ? null : Number(b[k]);
    if (c[k] != null && !num(c[k], 1, 1e7)) return `${k} invalide`;
  }
  c.hauteur_capteur_mm = Number(b.hauteur_capteur_mm);
  if (!num(c.hauteur_capteur_mm, 50, 20000)) return 'hauteur capteur invalide (50 à 20 000 mm)';
  const req = { cyl_horizontal: ['diametre_mm', 'longueur_mm'], cyl_vertical: ['diametre_mm', 'hauteur_mm'],
    rectangulaire: ['longueur_mm', 'largeur_mm', 'hauteur_mm'], table: [] }[c.forme];
  for (const k of req) if (c[k] == null) return `${k} obligatoire pour cette forme`;
  c.table_jauge = null;
  if (c.forme === 'table') {
    const t = b.table_jauge;
    if (!Array.isArray(t) || t.length < 2 || t.length > 2000) return 'table de jauge : 2 à 2000 lignes';
    for (const r of t) if (!Array.isArray(r) || r.length !== 2 || !num(r[0], 0, 20000) || !num(r[1], 0, 1e7)) return 'table de jauge invalide';
    t.sort((x, y) => x[0] - y[0]);
    c.table_jauge = JSON.stringify(t);
  }
  c.seuil_bas_pct = b.seuil_bas_pct == null || b.seuil_bas_pct === '' ? 20 : Number(b.seuil_bas_pct);
  if (!num(c.seuil_bas_pct, 0, 100)) return 'seuil bas invalide';
  c.periode_s = b.periode_s == null || b.periode_s === '' ? 60 : Number(b.periode_s);
  if (!Number.isInteger(c.periode_s) || c.periode_s < 10 || c.periode_s > 86400) return 'période invalide (10 s à 1 jour)';
  return c;
}
const COLS = ['nom', 'produit', 'forme', 'diametre_mm', 'longueur_mm', 'largeur_mm', 'hauteur_mm',
  'hauteur_capteur_mm', 'capacite_l', 'table_jauge', 'seuil_bas_pct', 'periode_s'];

const etatCuve = c => {
  const age = c.ts ? (Date.now() - new Date(c.ts).getTime()) / 1000 : null;
  return {
    capteur: age == null ? 'jamais' : age < 3 * c.periode_s ? 'en_ligne' : 'hors_ligne',
    age_s: age == null ? null : Math.round(age),
    alerte_bas: c.pct != null && c.pct <= c.seuil_bas_pct,
  };
};

// ---------- Réception des mesures (capteurs) ----------
// Authorization: Bearer <clé>   Corps : {"distance_mm": 1234.5, "temp_c": 31.2, "ecart_mm": 1.1}
app.post('/api/v1/mesures', async (req, res) => {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json({ error: 'clé manquante' });
  const { rows } = await pool.query('SELECT * FROM cuves WHERE cle_hash = $1', [sha256(m[1])]);
  const c = rows[0];
  if (!c) return res.status(401).json({ error: 'clé invalide' });
  if (!limiteIngest(c.id)) return res.status(429).json({ error: 'trop de mesures' });
  const b = req.body || {};
  if (!num(b.distance_mm, 0, 20000)) return res.status(400).json({ error: 'distance_mm invalide (0 à 20 000)' });
  if (b.temp_c != null && !num(b.temp_c, -40, 100)) return res.status(400).json({ error: 'temp_c invalide' });
  if (b.ecart_mm != null && !num(b.ecart_mm, 0, 5000)) return res.status(400).json({ error: 'ecart_mm invalide' });
  if (b.distance_mm > c.hauteur_capteur_mm + 50) return res.status(422).json({ error: 'distance plus grande que la cuve (écho parasite ?)' });
  const r = calcul(c, b.distance_mm);
  await pool.query(`INSERT INTO mesures (cuve_id, distance_mm, hauteur_mm, volume_l, pct, temp_c, ecart_mm)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [c.id, b.distance_mm, r.hauteur_mm, r.volume_l, r.pct, b.temp_c ?? null, b.ecart_mm ?? null]);
  res.status(201).json({ ok: true, ...r });
});

// ---------- Lecture (tableau de bord) ----------
app.get('/api/cuves', auth('lecture'), async (req, res) => {
  const { rows } = await pool.query(`
    SELECT c.id, c.nom, c.produit, c.forme, c.diametre_mm, c.longueur_mm, c.largeur_mm, c.hauteur_mm,
           c.hauteur_capteur_mm, c.capacite_l, c.seuil_bas_pct, c.periode_s,
           (c.cle_hash IS NOT NULL) AS a_cle, m.ts, m.distance_mm, m.hauteur_mm AS niveau_mm, m.volume_l, m.pct, m.temp_c
    FROM cuves c LEFT JOIN LATERAL (SELECT * FROM mesures WHERE cuve_id = c.id ORDER BY ts DESC LIMIT 1) m ON true
    ORDER BY c.nom`);
  res.json(rows.map(c => ({ ...c, ...etatCuve(c) })));
});

const PERIODES = { '24h': ['24 hours', 300], '7j': ['7 days', 1800], '30j': ['30 days', 7200], '1an': ['365 days', 86400] };
app.get('/api/cuves/:id/serie', auth('lecture'), async (req, res) => {
  const [intervalle, pas] = PERIODES[req.query.periode] || PERIODES['24h'];
  const { rows } = await pool.query(`
    SELECT to_timestamp(floor(extract(epoch FROM ts)/$2)*$2) AS t, round(avg(volume_l)) AS v, round(avg(pct)::numeric,1) AS p
    FROM mesures WHERE cuve_id=$1 AND ts > now() - $3::interval GROUP BY 1 ORDER BY 1`, [req.params.id, pas, intervalle]);
  res.json(rows);
});

// ---------- Administration ----------
app.get('/api/cuves/:id', auth('admin'), async (req, res) => {
  const { rows } = await pool.query(`SELECT id, ${COLS.join(',')} FROM cuves WHERE id=$1`, [req.params.id]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'introuvable' });
});

app.post('/api/cuves', auth('admin'), async (req, res) => {
  const c = validerCuve(req.body || {}, true);
  if (typeof c === 'string') return res.status(400).json({ error: c });
  try {
    await pool.query(`INSERT INTO cuves (id, ${COLS.join(',')}) VALUES ($1, ${COLS.map((_, i) => '$' + (i + 2)).join(',')})`,
      [c.id, ...COLS.map(k => c[k])]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'cet identifiant existe déjà' });
    throw e;
  }
  res.status(201).json({ ok: true });
});

app.put('/api/cuves/:id', auth('admin'), async (req, res) => {
  const c = validerCuve(req.body || {}, false);
  if (typeof c === 'string') return res.status(400).json({ error: c });
  const { rowCount } = await pool.query(`UPDATE cuves SET ${COLS.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1`,
    [req.params.id, ...COLS.map(k => c[k])]);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'introuvable' });
});

// Génère (ou remplace) la clé de l'appareil : affichée une seule fois, seule son empreinte est stockée.
app.post('/api/cuves/:id/cle', auth('admin'), async (req, res) => {
  const cle = crypto.randomBytes(24).toString('base64url');
  const { rowCount } = await pool.query('UPDATE cuves SET cle_hash=$2 WHERE id=$1', [req.params.id, sha256(cle)]);
  rowCount ? res.json({ cle }) : res.status(404).json({ error: 'introuvable' });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'route inconnue' }));
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'requête invalide' });
  console.error(err.message); res.status(500).json({ error: 'erreur serveur' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  init().then(() => app.listen(PORT, () => console.log('Suivi des cuves sur :' + PORT)))
    .catch(e => { console.error('Init base', e.message); process.exit(1); });
}
module.exports = { app, init, pool };
