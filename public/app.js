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
  for (const k of ['nom', 'client', 'pct', 'vol', 'etat', 'badge']) t[k] = el('span', k);
  const texte = el('span', 'texte'); texte.append(t.pct, t.vol, t.badge);
  b.append(t.nom, t.client, d.s, texte, t.etat); n.append(b);
  b.onclick = () => { ouverte = ouverte === c.id ? null : c.id; detail = null; charger(); };
  return { n, b, t, remplir: d.remplir, forme: c.forme + c.seuil_bas_pct };
}

function majCarte(k, c) {
  const muet = c.capteur === 'hors_ligne', est = ouverte === c.id;
  k.n.className = 'cuve ' + c.capteur + ' p-' + (PRODUITS[c.produit] ? c.produit : 'autre') + (c.alerte_bas ? ' bas' : '');
  k.t.nom.textContent = c.nom;
  k.t.client.textContent = c.client ? 'Client : ' + c.client : '';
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
    const n = el('div', 'detail'), h = blocHistorique(c); n.append(h.n);
    detail = { id: c.id, n, h, t: 0 };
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
  if (Date.now() - detail.t > 60000) {   // des moyennes : 1 fois/min suffit
    detail.t = Date.now(); detail.h.charger();
  }
  return detail.n;
}

// ---------- Historique : niveau, consommation par jour, remplissages ----------
const H = 36e5, J = 24 * H;
const DUREES = { '24h': ['24 h', J, 5 * 6e4], '7j': ['7 jours', 7 * J, 30 * 6e4], '30j': ['30 jours', 30 * J, 2 * H], '1an': ['1 an', 365 * J, J] };
const dateFr = (t, o) => new Date(t).toLocaleString('fr-FR', o);
const jourFr = j => new Date(j + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
let periode = '24h';   // gardée quand on ouvre une autre cuve

function blocHistorique(c) {
  const n = el('div', 'histo'), choix = el('div', 'periodes'), lecture = el('p', 'lecture'), g = el('div', 'graphe'), b = el('div');
  choix.setAttribute('role', 'group'); choix.setAttribute('aria-label', 'Période');
  let pts = [], bil = null, demande = 0;
  const dessiner = () => { if (g.clientWidth) { graphNiveau(g, lecture, pts, periode, c); if (bil) blocBilan(b, bil); } };
  const chargerTout = async () => {
    const id = encodeURIComponent(c.id), moi = ++demande;
    try {
      const [s, x] = await Promise.all([api(`/api/cuves/${id}/serie?periode=${periode}`), api(`/api/cuves/${id}/bilan`)]);
      if (moi !== demande) return;   // une autre période a été choisie entre-temps
      pts = s.map(p => ({ ...p, t: +new Date(p.t) })); bil = x; dessiner();
    } catch (e) { if (e.message !== '401' && moi === demande) lecture.textContent = 'Historique indisponible pour le moment.'; }
  };
  for (const k in DUREES) {
    const x = el('button', null, DUREES[k][0]); x.type = 'button'; x.setAttribute('aria-pressed', k === periode);
    x.onclick = () => { periode = k; for (const y of choix.children) y.setAttribute('aria-pressed', y === x); chargerTout(); };
    choix.append(x);
  }
  n.append(choix, lecture, g, b);
  let large = 0;
  new ResizeObserver(() => { if (g.clientWidth !== large) { large = g.clientWidth; dessiner(); } }).observe(g);
  return { n, charger: chargerTout };
}

const texte = (x, y, t, ancre = 'start') => { const e = svg('text', { x, y, 'text-anchor': ancre }); e.textContent = t; return e; };

function graphNiveau(g, lecture, pts, per, c) {
  const [nom, duree, pas] = DUREES[per], W = g.clientWidth, HT = 190, x0 = 44, x1 = W - 10, y0 = 10, y1 = HT - 26;
  if (!pts.length) { lecture.textContent = 'Aucune mesure sur cette période.'; g.replaceChildren(); return; }
  const fin = Math.max(Date.now(), pts[pts.length - 1].t), debut = Math.max(fin - duree, Math.min(pts[0].t, fin - Math.min(duree, J)));
  const X = t => x0 + (Math.max(t, debut) - debut) / (fin - debut) * (x1 - x0), Y = p => y1 - p / 100 * (y1 - y0);
  const s = svg('svg', { viewBox: `0 0 ${W} ${HT}`, width: W, height: HT, role: 'img', 'aria-label': `Niveau de ${c.nom} sur ${nom}` });
  for (const p of [0, 50, 100]) s.append(svg('line', { x1: x0, x2: x1, y1: Y(p), y2: Y(p), class: 'grille' }), texte(x0 - 6, Y(p) + 4, p + ' %', 'end'));
  s.append(svg('line', { x1: x0, x2: x1, y1: Y(c.seuil_bas_pct), y2: Y(c.seuil_bas_pct), class: 'seuil' }));
  const court = fin - debut <= 1.5 * J, nb = W < 420 ? 3 : 5;
  for (let i = 0; i < nb; i++) {
    const t = debut + (fin - debut) * i / (nb - 1);
    s.append(texte(X(t), HT - 6, dateFr(t, court ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }), i === 0 ? 'start' : i === nb - 1 ? 'end' : 'middle'));
  }
  // Trou de mesures : le trait est coupé, on n'invente pas de niveau (le détail devient horaire après 7 jours)
  const trou = Math.max(3 * pas, 3 * c.periode_s * 1000, per === '24h' ? 0 : 3 * H);
  let d = '';
  pts.forEach((p, i) => {
    const suite = i && p.t - pts[i - 1].t <= trou;
    d += (suite ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.p).toFixed(1);
    if (!suite && !(pts[i + 1] && pts[i + 1].t - p.t <= trou)) s.append(svg('circle', { cx: X(p.t), cy: Y(p.p), r: 3, class: 'point' }));
  });
  const repere = svg('line', { y1: y0, y2: y1, class: 'repere', visibility: 'hidden' }), rond = svg('circle', { r: 5, class: 'point', visibility: 'hidden' });
  s.append(svg('path', { d, class: 'courbe' }), repere, rond);
  const dire = p => { lecture.textContent = `${dateFr(p.t, per === '1an' ? { day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} : ${Math.round(p.p)} %, ${fmt(p.v)} L`; };
  const repos = () => { lecture.textContent = 'Touche la courbe pour lire une valeur.'; for (const e of [repere, rond]) e.setAttribute('visibility', 'hidden'); };
  s.onpointermove = s.onpointerdown = e => {
    const x = (e.clientX - s.getBoundingClientRect().left) * W / s.getBoundingClientRect().width;
    const p = pts.reduce((a, q) => Math.abs(X(q.t) - x) < Math.abs(X(a.t) - x) ? q : a);
    repere.setAttribute('x1', X(p.t)); repere.setAttribute('x2', X(p.t)); rond.setAttribute('cx', X(p.t)); rond.setAttribute('cy', Y(p.p));
    for (const q of [repere, rond]) q.setAttribute('visibility', 'visible');
    dire(p);
  };
  s.onpointerleave = e => { if (e.pointerType === 'mouse') repos(); };
  repos(); g.replaceChildren(s);
}

function blocBilan(n, b) {
  const ouvert = n.querySelector('details')?.open, connus = b.jours.filter(d => d.litres != null);
  const chiffres = el('div', 'chiffres');
  const chiffre = (t, v) => { const d = el('div'); d.append(el('span', null, t), el('strong', null, v)); chiffres.append(d); };
  chiffre('Consommation moyenne', b.moyenne_l == null ? 'Après 1 jour complet' : fmt(b.moyenne_l) + ' L par jour');
  if (b.autonomie_j != null) chiffre('Il reste environ', b.autonomie_j < 2 ? Math.round(b.autonomie_j * 24) + ' heures' : b.autonomie_j > 365 ? 'plus d\'un an' : Math.floor(b.autonomie_j) + ' jours');
  n.replaceChildren(chiffres);
  if (connus.length) {
    const W = n.clientWidth, HT = 130, y0 = 18, y1 = HT - 22, max = Math.max(...connus.map(d => d.litres), 1);
    const pas = Math.min(W / b.jours.length, 48), lire = el('p', 'lecture');
    const s = svg('svg', { viewBox: `0 0 ${W} ${HT}`, width: W, height: HT, role: 'img', 'aria-label': 'Consommation par jour, détail dans le tableau' });
    s.append(svg('line', { x1: 0, x2: W, y1, y2: y1, class: 'grille' }));
    const dire = d => { lire.textContent = `${jourFr(d.jour)} : ${d.litres == null ? 'aucune mesure' : fmt(d.litres) + ' L'}`; };
    b.jours.forEach((d, i) => {
      const x = i * pas, h = (d.litres || 0) / max * (y1 - y0), l = Math.max(2, Math.min(24, pas - 2)), r = Math.min(4, h, l / 2), g = x + (pas - l) / 2;
      const zone = svg('rect', { x, y: 0, width: pas, height: HT, class: 'zone' });
      if (h > 0) s.append(svg('path', { d: `M${g} ${y1}v${-(h - r)}q0 ${-r} ${r} ${-r}h${l - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`, class: 'barre' }));
      zone.onpointerenter = zone.onpointerdown = () => dire(d);
      s.append(zone);
    });
    s.append(texte(0, HT - 5, jourFr(b.jours[0].jour)));
    if (b.jours.length * pas > 220) s.append(texte(b.jours.length * pas, HT - 5, 'aujourd\'hui', 'end'));
    dire(b.jours[b.jours.length - 1]);
    n.append(el('h3', null, 'Consommation par jour'), lire, s);
  }
  n.append(el('h3', null, 'Remplissages sur 30 jours'));
  if (!b.remplissages.length) n.append(el('p', 'lecture', 'Aucun remplissage détecté.'));
  else {
    const ul = el('ul', 'remplissages');
    for (const x of b.remplissages.slice(0, 10)) {
      const li = el('li'); li.append(el('span', null, dateFr(x.t, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })), el('strong', null, '+ ' + fmt(x.litres) + ' L')); ul.append(li);
    }
    n.append(ul);
    if (b.remplissages.length > 10) n.append(el('p', 'lecture', `Et ${b.remplissages.length - 10} autres plus anciens.`));
  }
  if (connus.length) {
    const d = el('details'), t = el('table'), tr = (a, z, tag) => { const r = el('tr'); r.append(el(tag, null, a), el(tag, null, z)); return r; };
    t.append(tr('Jour', 'Consommation', 'th'), ...[...b.jours].reverse().map(x => tr(jourFr(x.jour), x.litres == null ? 'aucune mesure' : fmt(x.litres) + ' L', 'td')));
    d.append(el('summary', null, 'Voir le tableau'), t); d.open = !!ouvert; n.append(d);
  }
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
  $('resume').hidden = $('tel').hidden = $('clients').hidden = true; $('listeClients').replaceChildren(); $('titre').textContent = 'Cuves'; afficherAlertes([]);
  $('bAjout').hidden = $('bSortie').hidden = true;
}

async function demarrer() {
  let moi;
  try { moi = await api('/api/moi'); } catch { return; }
  role = moi.role;
  $('titre').textContent = moi.nom || 'Cuves';
  if (role === 'admin' || (role === 'client' && moi.telegram)) afficherTel(moi.telegram, moi.telephones);
  if (role === 'admin') chargerClients();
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
  try { await chargerClients(); } catch (e) { if (e.message !== '401') alert(e.message); return; }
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
    $('dlg').close(); charger(); chargerClients();
  } catch (err) { $('errCuve').textContent = err.message; }
};
async function supprimer(c) {
  const nom = prompt(`Supprimer « ${c.nom} » et tout son historique ? C'est définitif.\nPour confirmer, écris le nom de la cuve :`);
  if (nom == null) return;
  try {
    await api('/api/cuves/' + encodeURIComponent(c.id), { method: 'DELETE', body: JSON.stringify({ nom: nom.trim() }) });
    ouverte = detail = null; charger(); chargerClients();
  } catch (e) { if (e.message !== '401') alert(e.message); }
}

// ---------- Clients ----------
async function chargerClients() {
  const liste = await api('/api/clients');
  $('clients').hidden = false;
  const vide = el('option', null, 'Aucun (toi seul)'); vide.value = '';
  $('choixClient').replaceChildren(vide, ...liste.map(x => { const o = el('option', null, x.nom); o.value = x.id; return o; }));
  // Un code affiché reste visible tant qu'on ne recharge pas la page : il n'est montré qu'une fois.
  const codes = new Map([...$('listeClients').children].map(li => [li.dataset.id, li.querySelector('.cle')]));
  $('listeClients').replaceChildren(...liste.map(x => {
    const li = el('li'), t = el('span'), code = el('button', null, 'Nouveau code'), sup = el('button', 'danger', 'Supprimer');
    li.dataset.id = x.id;
    t.append(el('strong', null, x.nom), ' ' + (x.cuves ? x.cuves + (x.cuves > 1 ? ' cuves' : ' cuve') : 'aucune cuve'));
    const action = f => async () => { $('errClient').textContent = ''; try { await f(); } catch (e) { if (e.message !== '401') $('errClient').textContent = e.message; } };
    code.onclick = action(async () => {
      if (!confirm(`L'ancien code de « ${x.nom} » ne marchera plus et il sera déconnecté. Continuer ?`)) return;
      montrerCode(x.id, (await api(`/api/clients/${x.id}/code`, { method: 'POST' })).code);
    });
    sup.onclick = action(async () => {
      if (!confirm(`Supprimer l'accès de « ${x.nom} » ? Ses cuves et leur historique restent, mais il ne pourra plus les voir.`)) return;
      await api('/api/clients/' + x.id, { method: 'DELETE' }); await chargerClients(); charger();
    });
    li.append(t, code, sup);
    if (codes.get(x.id)) li.append(codes.get(x.id));
    return li;
  }));
}
function montrerCode(id, code) {
  const li = [...$('listeClients').children].find(x => x.dataset.id === id);
  li.querySelector('.cle')?.remove();
  li.append(el('p', 'cle', 'Code à donner au client (affiché une seule fois) : ' + code));
}
$('fClient').onsubmit = async e => {
  e.preventDefault(); $('errClient').textContent = '';
  try {
    const { id, code } = await api('/api/clients', { method: 'POST', body: JSON.stringify({ nom: $('nomClient').value }) });
    $('nomClient').value = ''; await chargerClients(); montrerCode(id, code);
  } catch (err) { if (err.message !== '401') $('errClient').textContent = err.message; }
};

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
