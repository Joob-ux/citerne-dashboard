// Tri des mesures : écarte celles qui sont impossibles, signale un capteur mal placé.
const ZONE_AVEUGLE_MM = 230;   // l'AJ-SR04M reste bloqué vers 20-21 cm quand la surface est trop près
const CONFIRMATIONS = 3;       // un grand saut est accepté s'il est confirmé 3 fois de suite

// dernier : { ts, distance_mm } ou null ; candidat : { d, n } ou null
// => { ok, raison, candidat }   raison : hors_cuve | instable | saut | zone_aveugle | null
function verifier(c, dernier, candidat, d, ecart, maintenant) {
  const ref = c.hauteur_capteur_mm, marge = Math.max(60, ref * 0.05);
  if (d > ref + 50) return { ok: false, raison: 'hors_cuve', candidat: null };
  if (ecart != null && ecart > Math.max(100, ref * 0.05)) return { ok: false, raison: 'instable', candidat };
  if (dernier) {
    const minutes = Math.max(0, maintenant - dernier.ts) / 60000;
    if (Math.abs(d - dernier.distance_mm) > marge + ref * 0.1 * minutes) {   // plus de 10 % de la cuve par minute
      const n = candidat && Math.abs(d - candidat.d) <= marge ? candidat.n + 1 : 1;
      if (n < CONFIRMATIONS) return { ok: false, raison: 'saut', candidat: { d, n } };
    }
  }
  return { ok: true, raison: d < ZONE_AVEUGLE_MM ? 'zone_aveugle' : null, candidat: null };
}

module.exports = { verifier };
