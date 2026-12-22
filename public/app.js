// Tableau de bord des cuves — simple : une carte par cuve, un clic pour la courbe 24 h, alertes en haut.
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

const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, ...enfants) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...enfants); return e; }

// Contour de la cuve selon sa forme : x, y, largeur, hauteur, arrondi (dans un dessin de 160 x 120)
const FORMES = { cyl_horizontal: [6, 18, 148, 84, 34], cyl_vertical: [42, 6, 76, 104, 14], rectangulaire: [12, 16, 136, 90, 5], table: [12, 16, 136, 90, 14] };
const PRODUITS = { eau: 'Eau', gasoil: 'Gasoil', super: 'Super', autre: 'Autre' };
const cartes = new Map();   // id -> carte affichée ; on met à jour les cartes au lieu de les recréer
let numero = 0;

function dessin(c) {
  const [x, y, w, h, rx] = FORMES[c.forme] || FORMES.rectangulaire, id = 'cuve' + (++numero);
  const contour = cls => svg('rect', { x, y, width: w, height: h, rx, class: cls });
  const seuil = y + h * (1 - (c.seuil_bas_pct || 0) / 100);
  const niveau = svg('rect', { x, y, width: w, height: h, class: 'liquide' });
  const s = svg('svg', { viewBox: '0 0 160 120', class: 'dessin', 'aria-hidden': 'true' },
    svg('clipPath', { id }, contour('')),
    svg('path', { d: `M${x + w * .22} ${y + h - 4}v14M${x + w * .78} ${y + h - 4}v14`, class: 'pieds' }),
    contour('fond'),
    svg('g', { 'clip-path': `url(#${id})` }, niveau, svg('line', { x1: x, x2: x + w, y1: seuil, y2: seuil, class: 'seuil' })),
    contour('bord'));
  return { s, remplir: pct => { niveau.style.transform = `translateY(${h * (1 - Math.max(0, Math.min(100, pct || 0)) / 100)}px)`; } };
}

function creerCarte(c) {
  const n = el('article'), b = el('button', 'resume'); b.type = 'button';
  const d = dessin(c), t = {};
  for (const k of ['nom', 'pct', 'vol', 'etat', 'badge']) t[k] = el('span', k);
  const texte = el('span', 'texte'); texte.append(t.pct, t.vol, t.badge);
  b.append(t.nom, d.s, texte, t.etat); n.append(b);
  b.onclick = () => { ouverte = ouverte === c.id ? null : c.id; detail = null; charger(); };
  return { n, b, t, remplir: d.remplir, forme: c.forme + c.seuil_bas_pct };
}

function majCarte(k, c) {
  const muet = c.capteur === 'hors_ligne', est = ouverte === c.id;
  k.n.className = 'cuve ' + c.capteur + ' p-' + (PRODUITS[c.produit] ? c.produit : 'autre') + (c.alerte_bas ? ' bas' : '');
  k.t.nom.textContent = c.nom;
  k.t.pct.textContent = c.pct == null ? '–' : Math.round(c.pct) + ' %';
  k.t.vol.textContent = c.volume_l == null ? 'Pas encore de mesure' : fmt(c.volume_l) + ' L' + (c.capacite_l ? ' sur ' + fmt(c.capacite_l) + ' L' : '');
  k.t.badge.textContent = c.alerte_bas ? 'Niveau bas' : muet ? 'Dernière valeur connue' : aVerifier(c) ? 'À vérifier' : '';
  k.t.etat.textContent = c.capteur === 'jamais' ? (c.a_cle ? 'En attente du capteur' : 'Capteur pas encore relié')
    : (muet ? 'Capteur muet, dernière mesure ' : c.anomalie === 'sans_echo' ? 'Carte allumée, pas d\'écho, ' : 'Capteur OK, ') + depuis(c.age_s);
  k.remplir(c.pct);
  k.b.setAttribute('aria-expanded', est);
  if (est) { const bloc = blocDetail(c); if (bloc.parentNode !== k.n) { k.n.querySelector('.detail')?.remove(); k.n.append(bloc); } }
  else k.n.querySelector('.detail')?.remove();
}

function afficherCuves(cuves) {
  const l = $('liste'), noeuds = cuves.map(c => {
    let k = cartes.get(c.id);
    if (!k || k.forme !== c.forme + c.seuil_bas_pct) { k = creerCarte(c); cartes.set(c.id, k); }
    majCarte(k, c);
    return k.n;
  });
  for (const id of [...cartes.keys()]) if (!cuves.some(c => c.id === id)) cartes.delete(id);
  if (!noeuds.length) noeuds.push(el('p', 'vide', 'Aucune cuve.'));
  if (noeuds.length !== l.children.length || noeuds.some((n, i) => n !== l.children[i])) l.replaceChildren(...noeuds);
}

// Total par produit (on n'additionne pas de l'eau et du gasoil)
function afficherResume(cuves) {
  const tot = {};
  for (const c of cuves) if (c.volume_l != null) {
    const p = PRODUITS[c.produit] || 'Autre', t = tot[p] ||= { v: 0, n: 0, muet: 0 };
    t.v += c.volume_l; t.n++; if (c.capteur === 'hors_ligne') t.muet++;
  }
  $('resume').replaceChildren(...Object.entries(tot).map(([p, t]) => {
    const d = el('div');
    d.append(el('span', null, p + ' en stock'), el('strong', null, fmt(t.v) + ' L'),
      el('span', null, t.n + (t.n > 1 ? ' cuves mesurées' : ' cuve mesurée') + (t.muet ? `, dont ${t.muet} avec une ancienne valeur` : '')));
    return d;
  }));
  $('resume').hidden = !Object.keys(tot).length;
}

let alertesAvant = '';
function afficherAlertes(liste) {
  const cle = JSON.stringify(liste);
  if (cle === alertesAvant) return;   // rien de neuf : le lecteur d'écran ne répète pas
  alertesAvant = cle;
  $('alertes').replaceChildren(...liste.map(a => {
    const b = el(a.id ? 'button' : 'p', 'alerte ' + a.type);
    b.append(el('strong', null, a.titre), el('span', null, a.texte));
    if (a.id) { b.type = 'button'; b.onclick = () => { const k = cartes.get(a.id); if (k) { k.n.scrollIntoView({ block: 'center' }); k.b.focus(); } }; }
    return b;
  }));
  document.title = (liste.length ? `(${liste.length}) ` : '') + 'Cuves';
}
const ANOMALIES = {
  sans_echo: 'La carte est allumée, mais le capteur ne voit pas le liquide. Vérifie qu\'il est droit, propre et bien branché.',
  zone_aveugle: 'Le capteur est trop près du liquide ou bloqué. Remonte-le à 25 cm au moins au-dessus du niveau maximum.',
  hors_cuve: 'La distance mesurée est plus grande que la cuve. Vérifie la hauteur du capteur dans les réglages.',
  instable: 'Les mesures sont instables. Vérifie que le capteur est droit et loin des parois.',
  saut: 'Les mesures sautent sans arrêt. Vérifie la fixation et le câble du capteur.',
};
// Un saut isolé est normal (attente de confirmation) : on ne prévient que si ça dure.
const aVerifier = c => c.capteur === 'en_ligne' && c.anomalie && (c.anomalie === 'zone_aveugle' || c.anomalie_s > 60);
function alertesDe(cuves) {
  const bas = cuves.filter(c => c.alerte_bas).map(c => ({ id: c.id, type: 'grave', titre: 'Niveau bas : ' + c.nom, texte: `${Math.round(c.pct)} %, ${fmt(c.volume_l)} L` }));
  const muets = cuves.filter(c => c.capteur === 'hors_ligne').map(c => ({ id: c.id, type: 'attention', titre: 'Capteur muet : ' + c.nom, texte: 'Dernière mesure ' + depuis(c.age_s) }));
  const verif = cuves.filter(aVerifier).map(c => ({ id: c.id, type: 'attention', titre: 'Capteur à vérifier : ' + c.nom, texte: ANOMALIES[c.anomalie] }));
  return [...bas, ...muets, ...verif];
}

function blocDetail(c) {
  if (!detail || detail.id !== c.id) {
    const n = el('div', 'detail'), cv = el('canvas'); n.append(el('p', 'legende', 'Niveau sur 24 heures'), cv);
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
      const mod = el('button', null, 'Modifier'), sup = el('button', 'danger', 'Supprimer');
      mod.onclick = () => ouvrirForm(c.id);
      sup.onclick = () => supprimer(c);
      const w = el('div', 'actions'); w.append(mod, b, sup); n.append(w);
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

let echecs = 0;
async function charger() {
  try {
    const cuves = await api('/api/cuves');
    if (!role) return;   // déconnecté pendant le chargement
    echecs = 0;
    afficherCuves(cuves); afficherResume(cuves); afficherAlertes(alertesDe(cuves));
  } catch (e) {
    if (e.message === '401') return;
    console.error(e);
    if (++echecs >= 2) afficherAlertes([{ type: 'grave', titre: 'Connexion au serveur perdue', texte: 'Les valeurs affichées ne sont plus à jour. Nouvel essai automatique.' }]);
  }
}

function afficherLogin() {
  role = null; ouverte = detail = null; $('login').hidden = false; $('liste').replaceChildren(); cartes.clear();
  $('resume').hidden = $('tel').hidden = true; afficherAlertes([]);
  $('bAjout').hidden = $('bSortie').hidden = true;
}

async function demarrer() {
  let moi;
  try { moi = await api('/api/moi'); } catch { return; }
  role = moi.role;
  if (role === 'admin') afficherTel(moi.telegram, moi.telephones);
  $('login').hidden = true; $('bSortie').hidden = false; $('bAjout').hidden = role !== 'admin';
  charger();
}

$('login').onsubmit = async e => {
  e.preventDefault(); $('errLogin').textContent = '';
  try { await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('pw').value }) }); $('pw').value = ''; demarrer(); }
  catch (err) { if (err.message !== '401') $('errLogin').textContent = err.message; else { $('errLogin').textContent = 'Mot de passe incorrect'; $('login').hidden = false; } }
};
$('bSortie').onclick = async () => { await api('/api/logout', { method: 'POST' }); afficherLogin(); };

// ---------- Créer, modifier, supprimer ----------
let enModif = null;   // id de la cuve en cours de modification, null = création
async function ouvrirForm(id = null) {
  const f = $('fCuve').elements;
  $('fCuve').reset(); $('errCuve').textContent = ''; enModif = id;
  const table = f.forme.querySelector('[value=table]');
  table.hidden = table.disabled = true;
  if (id) {
    let c;
    try { c = await api('/api/cuves/' + encodeURIComponent(id)); } catch (e) { if (e.message !== '401') alert(e.message); return; }
    if (c.forme === 'table') table.hidden = table.disabled = false;
    for (const e of f) if (e.name && e.name in c) e.value = c[e.name] ?? '';
  }
  f.id.disabled = !!id;
  $('titreCuve').textContent = id ? 'Modifier la cuve' : 'Nouvelle cuve';
  $('bOk').textContent = id ? 'Enregistrer' : 'Créer';
  $('dlg').showModal();
}
$('bAjout').onclick = () => ouvrirForm();
$('fCuve').onsubmit = async e => {
  if (e.submitter && e.submitter.value === 'annuler') return;
  e.preventDefault();
  const o = Object.fromEntries(new FormData(e.target));
  try {
    await api('/api/cuves' + (enModif ? '/' + encodeURIComponent(enModif) : ''), { method: enModif ? 'PUT' : 'POST', body: JSON.stringify(o) });
    $('dlg').close(); charger();
  } catch (err) { $('errCuve').textContent = err.message; }
};
async function supprimer(c) {
  const nom = prompt(`Supprimer « ${c.nom} » et tout son historique ? C'est définitif.\nPour confirmer, écris le nom de la cuve :`);
  if (nom == null) return;
  try {
    await api('/api/cuves/' + encodeURIComponent(c.id), { method: 'DELETE', body: JSON.stringify({ nom: nom.trim() }) });
    ouverte = detail = null; charger();
  } catch (e) { if (e.message !== '401') alert(e.message); }
}

// ---------- Alertes sur téléphone (Telegram) ----------
function afficherTel(configure, n) {
  $('tel').hidden = false; $('errTel').textContent = '';
  $('telEtat').textContent = !configure ? 'Pas encore activées : ajoute TELEGRAM_BOT_TOKEN dans Render (voir le README).'
    : n ? `${n} téléphone${n > 1 ? 's reçoivent' : ' reçoit'} les alertes (niveau bas, capteur muet ou à vérifier).` : 'Aucun téléphone relié.';
  const action = (texte, f) => {
    const b = el('button', null, texte);
    b.onclick = async () => {
      b.disabled = true; $('errTel').textContent = '';
      try { await f(); } catch (e) { if (e.message !== '401') $('errTel').textContent = e.message; } finally { b.disabled = false; }
    };
    return b;
  };
  const post = u => api('/api/telegram/' + u, { method: 'POST' });
  const boutons = !configure ? [] : [action('Relier un téléphone', async () => {
    const { lien } = await post('relier');
    const a = el('a', null, 'Ouvrir Telegram et appuyer sur Démarrer'); a.href = lien; a.target = '_blank'; a.rel = 'noopener';
    $('telActions').replaceChildren(a, action('C\'est fait', async () => { const r = await post('verifier'); afficherTel(true, r.telephones); }));
  })];
  if (configure && n) boutons.push(
    action('Envoyer un test', async () => { const r = await post('test'); $('errTel').textContent = `Test envoyé (${r.recu}).`; }),
    action('Tout délier', async () => { if (confirm('Plus aucun téléphone ne recevra les alertes. Continuer ?')) { await post('delier'); afficherTel(true, 0); } }));
  $('telActions').replaceChildren(...boutons);
}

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
