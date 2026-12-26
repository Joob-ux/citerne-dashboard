// Point d'entrée Vercel : l'appli Express tourne comme une fonction gratuite (pas de serveur qui dort).
const { app, init } = require('../server');
let pret = null;
module.exports = async (req, res) => {
  if (!pret) pret = init().catch(e => { pret = null; throw e; });   // tables créées au premier appel
  try { await pret; } catch (e) { console.error('Init base', e.message); return res.status(500).json({ error: 'base indisponible' }); }
  return app(req, res);
};
