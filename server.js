const express = require('express');
const { Pool } = require('pg');

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false },
});
const API_KEY = process.env.API_KEY || 'CHANGE_MOI';
const SEUIL_L = Number(process.env.SEUIL_L || 200); // filtre bruit pour conso (L)

app.use(express.json());
app.use(express.static(__dirname + '/public'));

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS citerne_mesures (
      id BIGSERIAL PRIMARY KEY,
      cuve TEXT NOT NULL DEFAULT 'citerne1',
      ts TIMESTAMPTZ NOT NULL DEFAULT now(),
      distance_m REAL, hauteur_cm REAL, volume_l REAL, pct REAL, l_par_cm REAL
    );
    CREATE INDEX IF NOT EXISTS citerne_mesures_cuve_ts ON citerne_mesures (cuve, ts DESC);`);
}

// Reception depuis l'Arduino
app.post('/api/mesures', async (req, res) => {
  if (req.get('x-api-key') !== API_KEY) return res.status(401).json({ error: 'cle invalide' });
  const { cuve = 'citerne1', d, h, v, pct, lpc } = req.body || {};
  if (![d, h, v].every(Number.isFinite)) return res.status(400).json({ error: 'donnees invalides' });
  await pool.query(
    'INSERT INTO citerne_mesures (cuve, distance_m, hauteur_cm, volume_l, pct, l_par_cm) VALUES ($1,$2,$3,$4,$5,$6)',
    [cuve, d, h, v, pct ?? null, lpc ?? null]);
  res.status(201).json({ ok: true });
});

// Derniere mesure
app.get('/api/derniere', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM citerne_mesures WHERE cuve=$1 ORDER BY ts DESC LIMIT 1', [req.query.cuve || 'citerne1']);
  res.json(rows[0] || null);
});

// Serie pour le graphique (moyennee selon la periode)
const PERIODES = { '24h': ['24 hours', 60], '7j': ['7 days', 600], '30j': ['30 days', 3600], '1an': ['365 days', 86400] };
app.get('/api/serie', async (req, res) => {
  const [intervalle, pas] = PERIODES[req.query.periode] || PERIODES['24h'];
  const { rows } = await pool.query(`
    SELECT to_timestamp(floor(extract(epoch FROM ts)/$2)*$2) AS t,
           round(avg(volume_l)) AS v, round(avg(hauteur_cm)::numeric,1) AS h
    FROM citerne_mesures WHERE cuve=$1 AND ts > now() - $3::interval
    GROUP BY 1 ORDER BY 1`, [req.query.cuve || 'citerne1', pas, intervalle]);
  res.json(rows);
});

// Consommation / remplissage par jour (sur moyennes horaires pour lisser le bruit)
app.get('/api/conso', async (req, res) => {
  const jours = Math.min(Number(req.query.jours) || 30, 365);
  const { rows } = await pool.query(`
    WITH hh AS (
      SELECT date_trunc('hour', ts) AS t, avg(volume_l) AS v
      FROM citerne_mesures WHERE cuve=$1 AND ts > now() - ($2 || ' days')::interval GROUP BY 1),
    dd AS (SELECT t, v, v - lag(v) OVER (ORDER BY t) AS dv FROM hh)
    SELECT date_trunc('day', t)::date AS jour,
      round(sum(CASE WHEN dv < -$3 THEN -dv ELSE 0 END)) AS conso_l,
      round(sum(CASE WHEN dv >  $3 THEN  dv ELSE 0 END)) AS rempli_l,
      round(min(v)) AS min_l, round(max(v)) AS max_l
    FROM dd GROUP BY 1 ORDER BY 1 DESC`, [req.query.cuve || 'citerne1', String(jours), SEUIL_L]);
  res.json(rows);
});

// Export CSV brut pour analyse (Excel, Python...)
app.get('/api/export.csv', async (req, res) => {
  const jours = Math.min(Number(req.query.jours) || 30, 3650);
  const { rows } = await pool.query(`
    SELECT ts, distance_m, hauteur_cm, volume_l, pct, l_par_cm FROM citerne_mesures
    WHERE cuve=$1 AND ts > now() - ($2 || ' days')::interval ORDER BY ts`,
    [req.query.cuve || 'citerne1', String(jours)]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="citerne.csv"');
  res.send('ts,distance_m,hauteur_cm,volume_l,pct,l_par_cm\n' +
    rows.map(r => [r.ts.toISOString(), r.distance_m, r.hauteur_cm, r.volume_l, r.pct, r.l_par_cm].join(',')).join('\n'));
});

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'serveur' }); });

const PORT = process.env.PORT || 3000;
init().then(() => app.listen(PORT, () => console.log('Dashboard citerne sur :' + PORT)))
  .catch(e => { console.error('DB init', e); process.exit(1); });
