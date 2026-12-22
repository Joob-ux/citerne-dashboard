// Suivi des cuves — capteurs ultrason (Arduino Yún + AJ-SR04M) -> PostgreSQL -> tableau de bord web
const express = require('express');
const crypto = require('crypto');
const { Pool } = require('pg');
const { calcul } = require('./volume');
const { verifier } = require('./filtre');
const { bilan } = require('./bilan');
const { telegram, conditions, RETOUR, actif: TELEGRAM } = require('./alertes');

const PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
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
  max: 5,
});
pool.on('error', e => console.error('Connexion base perdue', e.message));   // la base se met en veille : normal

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
const limiteLogin = limiteur(5, 15 * 60e3);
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
// Un code changé ou un client supprimé coupe tout de suite les sessions ouvertes avec l'ancien code.
const sessionValide = s => s && (s.role !== 'client' || (clients.has(s.client) && clients.get(s.client).code_hash.slice(0, 16) === s.v));
const auth = role => (req, res, next) => {
  const s = lireSession(req);
  if (!sessionValide(s) || (role === 'admin' && s.role !== 'admin')) return res.status(401).json({ error: 'non autorisé' });
  if (req.method !== 'GET') { // anti-CSRF : écritures depuis notre origine uniquement
    const o = req.get('origin');
    if (o && o !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'origine refusée' });
  }
  req.session = s; next();
};

app.post('/api/login', (req, res) => {
  if (!limiteLogin(req.ip)) return res.status(429).json({ error: 'trop de tentatives, réessaie dans 15 min' });
  const pw = String((req.body || {}).password || '');
  if (!ADMIN_OK && !VIEW_PASSWORD && !clients.size) return res.status(503).json({ error: 'mot de passe pas encore configuré dans Render (ADMIN_PASSWORD)' });
  let role = null, client = null;
  if (ADMIN_OK && egal(pw, ADMIN_PASSWORD)) role = 'admin';
  else if (VIEW_PASSWORD && egal(pw, VIEW_PASSWORD)) role = 'lecture';
  else {
    const h = hashCode(pw);
    client = [...clients.values()].find(x => x.code_hash === h) || null;
    if (client) role = 'client';
  }
  if (!role) return res.status(401).json({ error: 'mot de passe incorrect' });
  const tok = signer({ role, exp: Date.now() + 7 * 864e5, ...(client && { client: client.id, v: client.code_hash.slice(0, 16) }) });
  res.set('Set-Cookie', `sess=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 86400}${PROD ? '; Secure' : ''}`);
  res.json({ role });
});
app.post('/api/logout', (req, res) => {
  res.set('Set-Cookie', 'sess=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/moi', auth('lecture'), (req, res) => {
  const { role, client } = req.session;
  res.json({ role, nom: client ? clients.get(client).nom : null, telegram: TELEGRAM, telephones: telephonesDe(client || null).length });
});

// Code d'accès client : 16 caractères tirés au hasard, sans lettres qui se confondent (0/O, 1/I/L)
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const nouveauCode = () => Array.from({ length: 16 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');
const hashCode = s => sha256('client:' + s.toUpperCase().replace(/[^0-9A-Z]/g, ''));
// Seule règle de visibilité : un client ne voit que ses cuves ; pour les autres, la cuve « n'existe pas ».
const visible = (req, c) => !!c && (req.session.role !== 'client' || c.client_id === req.session.client);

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
    ALTER TABLE mesures ADD COLUMN IF NOT EXISTS moyenne_h BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS alertes (
      cuve_id TEXT NOT NULL REFERENCES cuves(id) ON DELETE CASCADE, type TEXT NOT NULL,
      depuis TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (cuve_id, type)
    );
    CREATE TABLE IF NOT EXISTS telephones (chat_id TEXT PRIMARY KEY, ajoute_le TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, nom TEXT NOT NULL UNIQUE,
      code_hash TEXT NOT NULL UNIQUE,             -- sha256 du code d'accès (affiché une seule fois)
      cree_le TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE cuves ADD COLUMN IF NOT EXISTS client_id TEXT REFERENCES clients(id) ON DELETE SET NULL;
    ALTER TABLE telephones ADD COLUMN IF NOT EXISTS client_id TEXT REFERENCES clients(id) ON DELETE CASCADE;  -- NULL = toutes les cuves`);
  const { rowCount } = await pool.query('SELECT 1 FROM cuves LIMIT 1');
  if (!rowCount) { // cuve de départ (clé à générer depuis l'appli)
    await pool.query(`INSERT INTO cuves (id, nom, forme, diametre_mm, longueur_mm, hauteur_capteur_mm, capacite_l)
      VALUES ('citerne-40000', 'Citerne eau 40 000 L', 'cyl_horizontal', 2500, 9000, 2260, 40000)`);
  }
  await charger();
}

// ---------- État en mémoire ----------
// La base gratuite a un nombre d'heures limité et ne dort que si on la laisse tranquille. Le serveur
// garde donc tout en mémoire et écrit les mesures par paquets (il doit tourner en un seul exemplaire).
const PAQUET_MS = 30 * 60e3, DETAIL = '7 days', TAMPON_MAX = 50000;
const cuves = new Map();        // id -> ligne de la table cuves
const etats = new Map();        // id -> { dernier, vu, anomalie, candidat }
const enAlerte = new Map();     // id -> Set des types déjà signalés
const clients = new Map();      // id -> ligne de la table clients
const telephones = new Map();   // chat_id -> client_id (null = reçoit tout)
const telephonesDe = client => [...telephones].filter(([, c]) => c === client).map(([id]) => id);
let tampon = [], enVol = [], version = 0, dernierCompactage = 0, ecriture = null;
const cacheSeries = new Map();
// Lors d'une mise à jour, l'ancien serveur sauve ses mesures APRÈS le démarrage du nouveau :
// pendant 5 min on relit donc la base, et on n'envoie aucune alerte.
const DEMARRAGE_MS = 5 * 60e3;
let demarre = 0;

async function charger() {
  const { rows } = await pool.query(`SELECT c.*, m.ts, m.distance_mm FROM cuves c
    LEFT JOIN LATERAL (SELECT ts, distance_mm FROM mesures WHERE cuve_id = c.id ORDER BY ts DESC LIMIT 1) m ON true`);
  cuves.clear(); etats.clear(); enAlerte.clear(); telephones.clear(); clients.clear();
  for (const { ts, distance_mm, ...c } of rows) {
    cuves.set(c.id, c);
    const t = ts && new Date(ts).getTime();
    etats.set(c.id, { dernier: t ? { ts: t, distance_mm, ...calcul(c, distance_mm) } : null, vu: t || null, anomalie: null, candidat: null });
    enAlerte.set(c.id, new Set());
  }
  for (const a of (await pool.query('SELECT cuve_id, type FROM alertes')).rows) enAlerte.get(a.cuve_id)?.add(a.type);
  for (const t of (await pool.query('SELECT chat_id, client_id FROM telephones')).rows) telephones.set(t.chat_id, t.client_id);
  for (const x of (await pool.query('SELECT id, nom, code_hash FROM clients')).rows) clients.set(x.id, x);
  demarre = Date.now();
}

async function rattraper() {
  const { rows } = await pool.query(`SELECT c.id, m.ts, m.distance_mm FROM cuves c
    CROSS JOIN LATERAL (SELECT ts, distance_mm FROM mesures WHERE cuve_id = c.id ORDER BY ts DESC LIMIT 1) m`);
  for (const { id, ts, distance_mm } of rows) {
    const c = cuves.get(id), e = etats.get(id), t = new Date(ts).getTime();
    if (!c || (e.dernier && e.dernier.ts >= t)) continue;
    e.dernier = { ts: t, distance_mm, ...calcul(c, distance_mm) };
    e.vu = Math.max(e.vu || 0, t);
  }
  version++; cacheSeries.clear();
}

// Une seule écriture à la fois ; en cas d'échec les mesures restent en mémoire pour l'essai suivant.
function ecrire() {
  return ecriture ||= (async () => {
    if (!tampon.length) return;
    enVol = tampon; tampon = [];
    const col = k => enVol.map(m => m[k]);
    try {
      await pool.query(`INSERT INTO mesures (cuve_id, ts, distance_mm, hauteur_mm, volume_l, pct, temp_c, ecart_mm)
        SELECT x.* FROM unnest($1::text[], $2::timestamptz[], $3::real[], $4::real[], $5::real[], $6::real[], $7::real[], $8::real[])
          AS x(cuve_id, ts, distance_mm, hauteur_mm, volume_l, pct, temp_c, ecart_mm)
        WHERE EXISTS (SELECT 1 FROM cuves c WHERE c.id = x.cuve_id)`,
        [col('cuve_id'), enVol.map(m => new Date(m.ts).toISOString()), ...['distance_mm', 'hauteur_mm', 'volume_l', 'pct', 'temp_c', 'ecart_mm'].map(col)]);
    } catch (e) { tampon = enVol.concat(tampon).slice(-TAMPON_MAX); throw e; }
    finally { enVol = []; version++; cacheSeries.clear(); }
    if (Date.now() - dernierCompactage > 864e5) await compacter();   // la base est déjà réveillée
  })().finally(() => { ecriture = null; });
}

// Après 7 jours : une moyenne par heure à la place du détail (en une seule requête, donc tout ou rien).
async function compacter() {
  await pool.query(`WITH vieux AS (
      DELETE FROM mesures m WHERE NOT moyenne_h AND ts < date_trunc('hour', now() - $1::interval)
        AND ts < (SELECT max(ts) FROM mesures d WHERE d.cuve_id = m.cuve_id) RETURNING *)
    INSERT INTO mesures (cuve_id, ts, distance_mm, hauteur_mm, volume_l, pct, temp_c, ecart_mm, moyenne_h)
    SELECT cuve_id, date_trunc('hour', ts), avg(distance_mm), avg(hauteur_mm), avg(volume_l), avg(pct), avg(temp_c), avg(ecart_mm), true
    FROM vieux GROUP BY 1, 2`, [DETAIL]);
  dernierCompactage = Date.now();
}

// ---------- Alertes ----------
async function prevenir(texte, ids) {
  let recu = 0;
  for (const id of ids) {
    try { await telegram('sendMessage', { chat_id: id, text: texte }); recu++; }
    catch (e) { console.error('Alerte non envoyée :', e.message); }
  }
  return recu;
}
async function surveiller() {
  if (!TELEGRAM || !telephones.size) return;
  for (const c of [...cuves.values()]) {
    const ids = telephonesDe(null).concat(c.client_id ? telephonesDe(c.client_id) : []);
    const actives = enAlerte.get(c.id), voulu = conditions(c, etats.get(c.id), actives, Date.now());
    for (const type in voulu) {
      const texte = voulu[type];
      if (texte && !actives.has(type) && await prevenir(texte, ids)) {
        actives.add(type);
        await pool.query('INSERT INTO alertes (cuve_id, type) SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM cuves WHERE id = $1) ON CONFLICT DO NOTHING', [c.id, type]);
      } else if (texte === false && actives.has(type) && await prevenir(`${RETOUR[type]} : ${c.nom}.`, ids)) {
        actives.delete(type);
        await pool.query('DELETE FROM alertes WHERE cuve_id = $1 AND type = $2', [c.id, type]);
      }
    }
  }
}

let tourEnCours = false;
async function tour() {   // toutes les minutes
  if (tourEnCours) return;
  tourEnCours = true;
  try {
    // Paquet prêt, ou plus aucun capteur n'envoie (le serveur gratuit va s'endormir : on sauve avant).
    if (tampon.length && (Date.now() - tampon[0].ts > PAQUET_MS || Date.now() - tampon[tampon.length - 1].ts > 3 * 60e3)) {
      await ecrire().catch(e => console.error('Écriture des mesures', e.message));
    }
    if (Date.now() - demarre < DEMARRAGE_MS) await rattraper();
    else await surveiller();
  } catch (e) { console.error('Surveillance', e.message); } finally { tourEnCours = false; }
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
  if (!Number.isInteger(c.periode_s) || c.periode_s < 5 || c.periode_s > 86400) return 'période invalide (5 s à 1 jour)';
  c.client_id = b.client_id || null;
  if (c.client_id && !clients.has(c.client_id)) return 'client inconnu';
  return c;
}
const COLS = ['nom', 'produit', 'forme', 'diametre_mm', 'longueur_mm', 'largeur_mm', 'hauteur_mm',
  'hauteur_capteur_mm', 'capacite_l', 'table_jauge', 'seuil_bas_pct', 'periode_s', 'client_id'];

const etatCuve = (c, e) => {
  const age = e.vu ? (Date.now() - e.vu) / 1000 : null, d = e.dernier;
  return {
    capteur: age == null ? 'jamais' : age < Math.max(90, 3 * c.periode_s) ? 'en_ligne' : 'hors_ligne',
    age_s: age == null ? null : Math.round(age),
    anomalie: e.anomalie ? e.anomalie.type : null,
    anomalie_s: e.anomalie ? Math.round((Date.now() - e.anomalie.depuis) / 1000) : null,
    alerte_bas: !!d && d.pct <= c.seuil_bas_pct,
  };
};

// ---------- Réception des mesures (capteurs) ----------
// Authorization: Bearer <clé>   Corps : {"distance_mm": 1234.5, "temp_c": 31.2, "ecart_mm": 1.1}   ou {"echo": false} si le capteur ne voit rien
app.post('/api/v1/mesures', (req, res) => {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json({ error: 'clé manquante' });
  const empreinte = sha256(m[1]);
  const c = [...cuves.values()].find(x => x.cle_hash === empreinte);
  if (!c) return res.status(401).json({ error: 'clé invalide' });
  if (!limiteIngest(c.id)) return res.status(429).json({ error: 'trop de mesures' });
  const b = req.body || {};
  if (b.echo === false) {   // carte allumée, mais le capteur ne voit pas la surface : rien à enregistrer
    const e = etats.get(c.id), t = Date.now();
    e.vu = t; e.anomalie = { type: 'sans_echo', depuis: e.anomalie ? e.anomalie.depuis : t };
    return res.status(202).json({ ok: false, ecartee: 'sans_echo' });
  }
  if (!num(b.distance_mm, 0, 20000)) return res.status(400).json({ error: 'distance_mm invalide (0 à 20 000)' });
  if (b.temp_c != null && !num(b.temp_c, -40, 100)) return res.status(400).json({ error: 'temp_c invalide' });
  if (b.ecart_mm != null && !num(b.ecart_mm, 0, 5000)) return res.status(400).json({ error: 'ecart_mm invalide' });
  const maintenant = Date.now(), e = etats.get(c.id);
  const v = verifier(c, e.dernier, e.candidat, b.distance_mm, b.ecart_mm, maintenant);
  e.vu = maintenant; e.candidat = v.candidat;
  e.anomalie = v.raison ? { type: v.raison, depuis: e.anomalie ? e.anomalie.depuis : maintenant } : null;
  if (v.raison === 'hors_cuve') return res.status(422).json({ error: 'distance plus grande que la cuve (écho parasite ?)' });
  if (!v.ok) return res.status(202).json({ ok: false, ecartee: v.raison });   // reçue mais pas enregistrée
  const r = calcul(c, b.distance_mm);
  e.dernier = { ts: maintenant, distance_mm: b.distance_mm, ...r };
  tampon.push({ cuve_id: c.id, ts: maintenant, distance_mm: b.distance_mm, ...r, temp_c: b.temp_c ?? null, ecart_mm: b.ecart_mm ?? null });
  if (tampon.length > TAMPON_MAX) tampon.shift();
  res.status(201).json({ ok: true, ...r });
});

// ---------- Lecture (tableau de bord) ----------
app.get('/api/cuves', auth('lecture'), (req, res) => {
  const admin = req.session.role === 'admin';
  res.json([...cuves.values()].filter(c => visible(req, c)).sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map(c => {
    const { cle_hash, table_jauge, cree_le, client_id, ...pub } = c, e = etats.get(c.id), d = e.dernier;
    return { ...pub, ...(admin && { client: clients.get(client_id)?.nom || null }), a_cle: !!cle_hash, ts: d && new Date(d.ts), distance_mm: d && d.distance_mm, niveau_mm: d && d.hauteur_mm,
      volume_l: d && d.volume_l, pct: d && d.pct, ...etatCuve(c, e) };
  }));
});

const PERIODES = { '24h': [864e5, 300], '7j': [7 * 864e5, 1800], '30j': [30 * 864e5, 7200], '1an': [365 * 864e5, 86400] };

// Moyennes par tranche de `pas` secondes : base (relue au plus toutes les 30 min) + mesures encore en mémoire
async function lirePoints(id, duree, pas) {
  const cle = [id, duree, pas].join('|'), debut = Date.now() - duree;
  let c = cacheSeries.get(cle);
  if (!c || Date.now() - c.lu > PAQUET_MS) {
    const v = version;
    const { rows } = await pool.query(`
      SELECT floor(extract(epoch FROM ts)/$2)::float8 AS k, sum(volume_l)::float8 AS v, sum(pct)::float8 AS p, count(*)::int AS n
      FROM mesures WHERE cuve_id=$1 AND ts > $3 GROUP BY 1`, [id, pas, new Date(debut).toISOString()]);
    c = { rows, lu: Date.now() };
    if (v === version) cacheSeries.set(cle, c);
  }
  const g = new Map(c.rows.map(r => [r.k, { ...r }]));
  for (const m of enVol.concat(tampon)) if (m.cuve_id === id && m.ts > debut) {
    const k = Math.floor(m.ts / 1000 / pas), o = g.get(k) || { k, v: 0, p: 0, n: 0 };
    o.v += m.volume_l; o.p += m.pct; o.n++; g.set(k, o);
  }
  return [...g.values()].filter(o => (o.k + 1) * pas * 1000 > debut).sort((a, b) => a.k - b.k)
    .map(o => ({ t: o.k * pas * 1000, v: o.v / o.n, p: o.p / o.n }));
}

app.get('/api/cuves/:id/serie', auth('lecture'), async (req, res) => {
  const { id } = req.params, periode = Object.hasOwn(PERIODES, req.query.periode) ? req.query.periode : '24h';
  if (!visible(req, cuves.get(id))) return res.status(404).json({ error: 'introuvable' });
  res.json((await lirePoints(id, ...PERIODES[periode])).map(o => ({ t: new Date(o.t), v: Math.round(o.v), p: Math.round(o.p * 10) / 10 })));
});

app.get('/api/cuves/:id/bilan', auth('lecture'), async (req, res) => {
  const c = cuves.get(req.params.id);
  if (!visible(req, c)) return res.status(404).json({ error: 'introuvable' });
  const pts = await lirePoints(c.id, 31 * 864e5, 600), plein = calcul(c, -1e9).volume_l;
  const b = bilan(pts, plein * 0.04, Date.now(), 30), d = etats.get(c.id)?.dernier;
  res.json({ ...b, autonomie_j: d && b.moyenne_l > 0 ? Math.round(d.volume_l / b.moyenne_l * 10) / 10 : null });
});

// ---------- Administration ----------
function garder(c) {   // après création ou modification : mémoire à jour, dernier niveau recalculé
  const e = etats.get(c.id) || { dernier: null, vu: null, anomalie: null, candidat: null };
  if (e.dernier) Object.assign(e.dernier, calcul(c, e.dernier.distance_mm));
  cuves.set(c.id, c); etats.set(c.id, e);
  if (!enAlerte.has(c.id)) enAlerte.set(c.id, new Set());
}

app.get('/api/cuves/:id', auth('admin'), (req, res) => {
  const c = cuves.get(req.params.id);
  if (!c) return res.status(404).json({ error: 'introuvable' });
  const { cle_hash, cree_le, ...pub } = c;
  res.json(pub);
});

app.post('/api/cuves', auth('admin'), async (req, res) => {
  const c = validerCuve(req.body || {}, true);
  if (typeof c === 'string') return res.status(400).json({ error: c });
  try {
    const { rows } = await pool.query(`INSERT INTO cuves (id, ${COLS.join(',')}) VALUES ($1, ${COLS.map((_, i) => '$' + (i + 2)).join(',')}) RETURNING *`,
      [c.id, ...COLS.map(k => c[k])]);
    garder(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'cet identifiant existe déjà' });
    throw e;
  }
  res.status(201).json({ ok: true });
});

app.put('/api/cuves/:id', auth('admin'), async (req, res) => {
  const avant = cuves.get(req.params.id), b = { ...req.body };
  if (!avant) return res.status(404).json({ error: 'introuvable' });
  if (b.forme === 'table' && !b.table_jauge) b.table_jauge = avant.table_jauge;   // le formulaire ne montre pas la table
  if (b.client_id === undefined) b.client_id = avant.client_id;
  const c = validerCuve(b, false);
  if (typeof c === 'string') return res.status(400).json({ error: c });
  const { rows } = await pool.query(`UPDATE cuves SET ${COLS.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`,
    [req.params.id, ...COLS.map(k => c[k])]);
  if (!rows[0]) return res.status(404).json({ error: 'introuvable' });
  garder(rows[0]);
  res.json({ ok: true });
});

// Suppression définitive (cuve + historique) : le nom exact doit être envoyé pour confirmer.
app.delete('/api/cuves/:id', auth('admin'), async (req, res) => {
  const { id } = req.params, c = cuves.get(id);
  if (!c) return res.status(404).json({ error: 'introuvable' });
  if ((req.body || {}).nom !== c.nom) return res.status(400).json({ error: 'le nom ne correspond pas, rien n\'est supprimé' });
  await pool.query('DELETE FROM cuves WHERE id=$1', [id]);
  cuves.delete(id); etats.delete(id); enAlerte.delete(id); cacheSeries.clear(); version++;
  tampon = tampon.filter(m => m.cuve_id !== id);
  res.json({ ok: true });
});

// Génère (ou remplace) la clé de l'appareil : affichée une seule fois, seule son empreinte est stockée.
app.post('/api/cuves/:id/cle', auth('admin'), async (req, res) => {
  const cle = crypto.randomBytes(24).toString('base64url');
  const { rows } = await pool.query('UPDATE cuves SET cle_hash=$2 WHERE id=$1 RETURNING *', [req.params.id, sha256(cle)]);
  if (!rows[0]) return res.status(404).json({ error: 'introuvable' });
  garder(rows[0]);
  res.json({ cle });
});

// ---------- Clients ----------
app.get('/api/clients', auth('admin'), (req, res) => {
  res.json([...clients.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map(({ id, nom }) =>
    ({ id, nom, cuves: [...cuves.values()].filter(c => c.client_id === id).length })));
});
app.post('/api/clients', auth('admin'), async (req, res) => {
  const nom = typeof (req.body || {}).nom === 'string' ? req.body.nom.trim() : '';
  if (!nom || nom.length > 80) return res.status(400).json({ error: 'nom du client invalide' });
  const code = nouveauCode(), x = { id: crypto.randomBytes(8).toString('hex'), nom, code_hash: hashCode(code) };
  try { await pool.query('INSERT INTO clients (id, nom, code_hash) VALUES ($1, $2, $3)', [x.id, x.nom, x.code_hash]); }
  catch (e) { if (e.code === '23505') return res.status(409).json({ error: 'ce client existe déjà' }); throw e; }
  clients.set(x.id, x);
  res.status(201).json({ id: x.id, code });
});
app.post('/api/clients/:id/code', auth('admin'), async (req, res) => {
  const x = clients.get(req.params.id), code = nouveauCode();
  if (!x) return res.status(404).json({ error: 'introuvable' });
  await pool.query('UPDATE clients SET code_hash=$2 WHERE id=$1', [x.id, hashCode(code)]);
  x.code_hash = hashCode(code);
  res.json({ code });
});
// Supprime l'accès et ses téléphones ; les cuves et leur historique restent, sans client.
app.delete('/api/clients/:id', auth('admin'), async (req, res) => {
  const { id } = req.params;
  if (!clients.has(id)) return res.status(404).json({ error: 'introuvable' });
  await pool.query('DELETE FROM clients WHERE id=$1', [id]);
  clients.delete(id);
  for (const c of cuves.values()) if (c.client_id === id) c.client_id = null;
  for (const t of telephonesDe(id)) telephones.delete(t);
  res.json({ ok: true });
});

// ---------- Téléphones (Telegram) ----------
// Relier : on ouvre le lien du robot avec un code à usage unique, puis on vérifie que le message est arrivé.
// Portée : l'admin relie des téléphones qui reçoivent tout, un client ceux qui reçoivent ses cuves.
const limiteTelegram = limiteur(20, 60e3);
const liaisons = new Map();   // portée -> { code, exp }
app.use('/api/telegram', auth('lecture'), (req, res, next) => {
  if (req.session.role === 'lecture') return res.status(403).json({ error: 'accès en lecture seule' });
  if (!TELEGRAM) return res.status(503).json({ error: 'les alertes Telegram ne sont pas encore configurées' });
  req.portee = req.session.role === 'admin' ? null : req.session.client;
  if (!limiteTelegram(req.portee || 'admin')) return res.status(429).json({ error: 'trop de demandes, attends une minute' });
  next();
});
const viaTelegram = f => async (req, res) => {
  try { await f(req, res); } catch (e) { if (!/^Telegram/.test(e.message)) throw e; res.status(502).json({ error: e.message }); }
};
app.post('/api/telegram/relier', viaTelegram(async (req, res) => {
  const { username } = await telegram('getMe');
  const code = crypto.randomBytes(12).toString('base64url');
  liaisons.set(req.portee, { code, exp: Date.now() + 10 * 60e3 });
  res.json({ lien: `https://t.me/${username}?start=${code}` });
}));
app.post('/api/telegram/verifier', viaTelegram(async (req, res) => {
  const l = liaisons.get(req.portee);
  if (!l || l.exp < Date.now()) return res.status(400).json({ error: 'lien expiré, recommence' });
  const maj = await telegram('getUpdates', { offset: -100, allowed_updates: ['message'] });
  const m = maj.find(u => u.message && u.message.text === '/start ' + l.code);
  if (!m) return res.status(404).json({ error: 'message pas encore reçu : appuie sur Démarrer dans Telegram' });
  const id = String(m.message.chat.id);
  await pool.query('INSERT INTO telephones (chat_id, client_id) VALUES ($1, $2) ON CONFLICT (chat_id) DO UPDATE SET client_id = $2', [id, req.portee]);
  telephones.set(id, req.portee); liaisons.delete(req.portee);
  await telegram('sendMessage', { chat_id: id, text: 'Suivi des cuves : ce téléphone recevra les alertes.' });
  res.json({ telephones: telephonesDe(req.portee).length });
}));
app.post('/api/telegram/test', viaTelegram(async (req, res) => {
  const n = await prevenir('Suivi des cuves : ceci est un test.', telephonesDe(req.portee));
  n ? res.json({ recu: n }) : res.status(502).json({ error: 'message non envoyé' });
}));
app.post('/api/telegram/delier', async (req, res) => {
  await pool.query('DELETE FROM telephones WHERE client_id IS NOT DISTINCT FROM $1', [req.portee]);
  for (const t of telephonesDe(req.portee)) telephones.delete(t);
  res.json({ telephones: 0 });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'route inconnue' }));
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'requête invalide' });
  console.error(err.message); res.status(500).json({ error: 'erreur serveur' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  init().then(() => {
    const serveur = app.listen(PORT, () => console.log('Suivi des cuves sur :' + PORT));
    setInterval(tour, 60e3);
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => {   // mise à jour ou veille : sauver avant
      serveur.close();
      try { await ecrire(); await ecrire(); } catch (e) { console.error('Mesures non sauvées', e.message); }
      process.exit(0);
    });
  }).catch(e => { console.error('Init base', e.message); process.exit(1); });
}
module.exports = { app, init, pool, ecrire, compacter, tour };
