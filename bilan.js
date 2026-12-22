// Consommation par jour et remplissages, à partir de points { t: ms, v: litres } triés.
// On suit le niveau : il baisse (consommation) ou il remonte franchement (remplissage).
// Une remontée plus petite que `seuil` est du bruit de mesure : elle n'est comptée nulle part.
const JOUR = 864e5;
const jourDe = t => new Date(t).toISOString().slice(0, 10);   // Sénégal = heure UTC

function bilan(pts, seuil, maintenant, nbJours) {
  const conso = new Map(), remplissages = [];
  if (!pts.length) return { jours: [], remplissages, moyenne_l: null };
  const consommer = (t, l) => conso.set(jourDe(t), (conso.get(jourDe(t)) || 0) + l);
  let min = pts[0], max = null, iMax = 0;   // max != null : remplissage en cours
  for (let i = 0; i < pts.length || max; i++) {
    const p = pts[i];
    if (max && (!p || p.v < max.v - seuil)) {   // remplissage terminé : on relit la baisse depuis le sommet, au bon jour
      remplissages.push({ t: new Date(max.t), debut: new Date(min.t), litres: Math.round(max.v - min.v) });
      min = max; max = null; i = iMax;
    } else if (max) { if (p.v >= max.v) { max = p; iMax = i; } }
    else if (p.v <= min.v) { consommer(p.t, min.v - p.v); min = p; }
    else if (p.v > min.v + seuil) { max = p; iMax = i; }
  }

  const jours = [], mesures = new Set(pts.map(p => jourDe(p.t)));
  const premier = Math.max(Math.floor(pts[0].t / JOUR), Math.floor(maintenant / JOUR) - nbJours + 1);
  for (let j = premier; j <= Math.floor(maintenant / JOUR); j++) {
    const jour = jourDe(j * JOUR);
    jours.push({ jour, litres: mesures.has(jour) ? Math.round(conso.get(jour) || 0) : null });   // null = aucune mesure ce jour-là
  }
  // Moyenne sur les 7 derniers jours complets (ni aujourd'hui, ni le premier jour de mesure)
  const complets = jours.slice(0, -1).filter(d => d.jour > jourDe(pts[0].t));
  // Après un trou, la baisse est comptée le jour du retour : la période doit donc commencer avant le trou.
  let i0 = Math.max(0, complets.length - 7);
  while (i0 > 0 && (complets[i0].litres == null || complets[i0 - 1].litres == null)) i0--;
  complets.splice(0, i0);
  const connus = complets.filter(d => d.litres != null);
  return { jours, remplissages: remplissages.reverse(), moyenne_l: connus.length ? Math.round(connus.reduce((s, d) => s + d.litres, 0) / complets.length) : null };
}

module.exports = { bilan };
