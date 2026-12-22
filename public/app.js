// Tableau de bord des cuves — simple : une carte par cuve, un clic pour la courbe 24 h.
const $ = id => document.getElementById(id);
const fmt = n => n == null ? '–' : Math.round(n).toLocaleString('fr-FR');
let role = null, ouverte = null;
let detail = null;   // bloc courbe + clé de la cuve ouverte, gardé d'un rafraîchissement à l'autre

async function api(url, opt = {}) {
  const r = await fetch(url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opt });
  if (r.status === 401) { afficherLogin(); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'erreur');
  return d;
}

function depuis(s) {
  if (s == null) return 'aucune donnée reçue';
  if (s < 90) return 'il y a ' + s + ' s';
  if (s < 5400) return 'il y a ' + Math.round(s / 60) + ' min';
  if (s < 172800) return 'il y a ' + Math.round(s / 3600) + ' h';
  return 'il y a ' + Math.round(s / 86400) + ' j';
}

function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

function carte(c) {
  const d = el('div', 'cuve ' + c.capteur + (c.alerte_bas ? ' bas' : ''));
  const h = el('div', 'haut');
  h.append(el('span', 'nom', c.nom), el('span', 'pct', c.pct == null ? '–' : Math.round(c.pct) + ' %'));
  const j = el('div', 'jauge'), i = el('i'); i.style.width = (c.pct || 0) + '%'; j.append(i);
  const v = el('div', 'vol', fmt(c.volume_l) + ' L' + (c.capacite_l ? ' / ' + fmt(c.capacite_l) + ' L' : '') + (c.alerte_bas ? ' · niveau bas' : ''));
  const e = el('div', 'etat'); e.append(el('span', 'dot'), document.createTextNode(
    c.capteur === 'jamais' ? (c.a_cle ? 'en attente du capteur' : 'capteur pas encore relié') :
    (c.capteur === 'en_ligne' ? 'capteur OK · ' : 'capteur muet · ') + depuis(c.age_s)));
  d.append(h, j, v, e);
  if (ouverte === c.id) d.append(blocDetail(c));
  d.onclick = () => { ouverte = ouverte === c.id ? null : c.id; detail = null; charger(); };
  return d;
}

function blocDetail(c) {
  if (!detail || detail.id !== c.id) {
    const n = el('div'), cv = el('canvas'); n.append(cv);
    detail = { id: c.id, n, cv, t: 0 };
    if (role === 'admin') {
      const b = el('button', null, c.a_cle ? 'Nouvelle clé capteur' : 'Créer la clé capteur');
      b.onclick = async ev => {
        ev.stopPropagation();
        if (c.a_cle && !confirm('L\'ancienne clé ne marchera plus. Continuer ?')) return;
        const { cle } = await api(`/api/cuves/${encodeURIComponent(c.id)}/cle`, { method: 'POST' });
        const p = el('div', 'cle', 'Clé à copier dans le sketch (affichée une seule fois) : ' + cle);
        b.replaceWith(p);
      };
      const w = el('div'); w.style.marginTop = '8px'; w.append(b); n.append(w);
    }
  }
  if (Date.now() - detail.t > 60000) {   // la courbe est une moyenne par 5 min : 1 fois/min suffit
    detail.t = Date.now();
    courbe(c.id, detail.cv).catch(e => { if (e.message !== '401') console.error(e); });
  }
  return detail.n;
}

async function courbe(id, cv) {
  const pts = await api(`/api/cuves/${encodeURIComponent(id)}/serie?periode=24h`);
  const r = devicePixelRatio || 1, W = cv.clientWidth * r, H = cv.clientHeight * r;
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  if (pts.length < 2) { g.fillStyle = '#6b7280'; g.font = 12 * r + 'px system-ui'; g.fillText('Pas assez de données sur 24 h', 4, H / 2); return; }
  const t0 = new Date(pts[0].t), t1 = new Date(pts[pts.length - 1].t);
  g.strokeStyle = '#e5e7eb'; g.beginPath(); g.moveTo(0, H - 1); g.lineTo(W, H - 1); g.stroke();
  g.strokeStyle = '#0ea5e9'; g.lineWidth = 2 * r; g.beginPath();
  pts.forEach((p, k) => {
    const x = (new Date(p.t) - t0) / (t1 - t0 || 1) * W, y = H - (p.p / 100) * (H - 4) - 2;
    k ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.stroke();
}

async function charger() {
  try {
    const cuves = await api('/api/cuves');
    const l = $('liste'); l.replaceChildren(...cuves.map(carte));
    if (!cuves.length) l.append(el('p', 'vide', 'Aucune cuve.'));
  } catch (e) { if (e.message !== '401') console.error(e); }
}

function afficherLogin() {
  role = null; ouverte = detail = null; $('login').hidden = false; $('liste').replaceChildren();
  $('bAjout').hidden = $('bSortie').hidden = true;
}

async function demarrer() {
  try { ({ role } = await api('/api/moi')); } catch { return; }
  $('login').hidden = true; $('bSortie').hidden = false; $('bAjout').hidden = role !== 'admin';
  charger();
}

$('login').onsubmit = async e => {
  e.preventDefault(); $('errLogin').textContent = '';
  try { await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; demarrer(); }
  catch (err) { if (err.message !== '401') $('errLogin').textContent = err.message; else { $('errLogin').textContent = 'Mot de passe incorrect'; $('login').hidden = false; } }
};
$('bSortie').onclick = async () => { await api('/api/logout', { method: 'POST' }); afficherLogin(); };
$('bAjout').onclick = () => { $('errCuve').textContent = ''; $('dlg').showModal(); };
$('fCuve').onsubmit = async e => {
  if (e.submitter && e.submitter.value === 'annuler') return;
  e.preventDefault();
  const o = Object.fromEntries(new FormData(e.target));
  try { await api('/api/cuves', { method: 'POST', body: JSON.stringify(o) }); $('dlg').close(); e.target.reset(); charger(); }
  catch (err) { $('errCuve').textContent = err.message; }
};

demarrer();

// Rafraîchissement toutes les 5 s, cuve ouverte ou non ; en pause si l'onglet est caché.
let enCours = false;
async function rafraichir() {
  if (!role || document.hidden || enCours) return;
  enCours = true;
  try { await charger(); } finally { enCours = false; }
}
setInterval(rafraichir, 5000);
document.addEventListener('visibilitychange', rafraichir);
