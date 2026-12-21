// Calcul hauteur / volume selon la forme de chaque cuve.
// Toutes les longueurs en mm, volumes en litres.

function volumeCylHorizontal(h, D, L) {
  const R = D / 2;
  if (h <= 0) return 0;
  if (h >= D) return Math.PI * R * R * L / 1e6;
  const a = 2 * Math.acos((R - h) / R);
  return (R * R / 2) * (a - Math.sin(a)) * L / 1e6;
}

function interpTable(h, table) {
  // table : [[hauteur_mm, litres], ...] triée par hauteur
  if (!table.length) return 0;
  if (h <= table[0][0]) return table[0][1] * (table[0][0] ? h / table[0][0] : 1);
  for (let i = 1; i < table.length; i++) {
    const [h1, v1] = table[i];
    if (h <= h1) {
      const [h0, v0] = table[i - 1];
      return v0 + (v1 - v0) * (h - h0) / (h1 - h0);
    }
  }
  return table[table.length - 1][1];
}

// Volume géométrique « plein » (pour la correction vers la capacité nominale)
function volumePlein(c) {
  switch (c.forme) {
    case 'cyl_horizontal': return volumeCylHorizontal(c.diametre_mm, c.diametre_mm, c.longueur_mm);
    case 'cyl_vertical': return Math.PI * (c.diametre_mm / 2) ** 2 * c.hauteur_mm / 1e6;
    case 'rectangulaire': return c.longueur_mm * c.largeur_mm * c.hauteur_mm / 1e6;
    default: return null;
  }
}

function volumeBrut(c, h) {
  switch (c.forme) {
    case 'cyl_horizontal': return volumeCylHorizontal(h, c.diametre_mm, c.longueur_mm);
    case 'cyl_vertical': return Math.PI * (c.diametre_mm / 2) ** 2 * h / 1e6;
    case 'rectangulaire': return c.longueur_mm * c.largeur_mm * h / 1e6;
    case 'table': return interpTable(h, c.table_jauge || []);
    default: return 0;
  }
}

// Hauteur max de liquide (pour borner)
function hauteurMax(c) {
  if (c.forme === 'cyl_horizontal') return c.diametre_mm;
  if (c.forme === 'table') { const t = c.table_jauge || []; return t.length ? t[t.length - 1][0] : 0; }
  return c.hauteur_mm;
}

// distance capteur -> surface (mm)  =>  { hauteur_mm, volume_l, pct }
function calcul(c, distance_mm) {
  let h = c.hauteur_capteur_mm - distance_mm;
  h = Math.max(0, Math.min(h, hauteurMax(c)));
  let v = volumeBrut(c, h);
  const plein = volumePlein(c);
  if (plein && c.capacite_l) v *= c.capacite_l / plein; // calage sur la capacité nominale
  const cap = c.capacite_l || plein || volumeBrut(c, hauteurMax(c)) || 1;
  return {
    hauteur_mm: Math.round(h * 10) / 10,
    volume_l: Math.round(v * 10) / 10,
    pct: Math.round(Math.min(100, v / cap * 100) * 10) / 10,
  };
}

module.exports = { calcul, volumeCylHorizontal, interpTable, hauteurMax };
