// Alertes Telegram (gratuit). Sans TELEGRAM_BOT_TOKEN, rien n'est envoyé.
const JETON = process.env.TELEGRAM_BOT_TOKEN || '';
const API = process.env.TELEGRAM_API || 'https://api.telegram.org';

async function telegram(methode, corps = {}) {
  let r;
  try {
    r = await fetch(`${API}/bot${JETON}/${methode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corps), signal: AbortSignal.timeout(10000) });
  } catch { throw new Error('Telegram injoignable'); }   // l'erreur d'origine peut contenir l'adresse, donc le jeton
  const d = await r.json().catch(() => ({}));
  if (!d.ok) { const e = new Error('Telegram a refusé (' + r.status + ')'); e.statut = r.status; throw e; }
  return d.result;
}

const RAISONS = {
  sans_echo: 'la carte est allumée mais le capteur ne voit pas le liquide',
  zone_aveugle: 'le capteur est trop près du liquide ou bloqué (moins de 23 cm)',
  hors_cuve: 'la distance mesurée est plus grande que la cuve',
  instable: 'les mesures sont instables',
  saut: 'les mesures sautent sans arrêt',
};
const litres = n => Math.round(n).toLocaleString('fr-FR').replace(/\s/g, ' ') + ' L';

// Alertes voulues pour une cuve : { type: texte }. `null` = on ne sait pas, garder l'état précédent.
function conditions(c, e, enCours, maintenant) {
  const r = { bas: false, muet: false, anomalie: false };
  if (!e.vu) return r;
  const age = (maintenant - e.vu) / 1000;
  if (age > Math.max(600, 3 * c.periode_s)) {
    r.muet = `Capteur muet : ${c.nom}. Aucune nouvelle depuis ${Math.round(age / 60)} min.`;
    r.bas = r.anomalie = null;
    return r;
  }
  if (e.anomalie) r.anomalie = maintenant - e.anomalie.depuis > 600e3 ? `Capteur à vérifier : ${c.nom}, ${RAISONS[e.anomalie.type]}.` : null;
  if (e.dernier) {   // 3 points de marge pour ne pas alterner alerte / retour autour du seuil
    const p = e.dernier.pct;
    if (p <= c.seuil_bas_pct + (enCours.has('bas') ? 3 : 0)) r.bas = `Niveau bas : ${c.nom}, ${Math.round(p)} % (${litres(e.dernier.volume_l)}).`;
  }
  return r;
}
const RETOUR = { bas: 'Niveau remonté', muet: 'Capteur de nouveau en ligne', anomalie: 'Capteur de nouveau normal' };

module.exports = { telegram, conditions, RETOUR, actif: !!JETON };
