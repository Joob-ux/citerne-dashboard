# Suivi des cuves (capteurs ultrason)

ESP32 + AJ-SR04M → `POST /api/v1/mesures` → PostgreSQL → tableau de bord web (une carte par cuve).

Le capteur envoie seulement la **distance** ; le serveur calcule hauteur, volume et % selon la forme de chaque cuve
(cylindre couché, cylindre debout, rectangulaire, ou table de jauge).

## Variables d'environnement
| Nom | Rôle |
|---|---|
| `DATABASE_URL` | base PostgreSQL |
| `ADMIN_PASSWORD` | mot de passe admin (≥ 10 car.) ; sans lui la connexion reste fermée |
| `SESSION_SECRET` | secret de session (≥ 32 car. aléatoires) |
| `VIEW_PASSWORD` | optionnel : accès lecture seule (client) |

Les tables `cuves` et `mesures` sont créées au démarrage.

## Capteur
1. Dans l'appli, toucher la cuve → « Créer la clé capteur » (affichée une seule fois).
2. La coller dans `arduino/esp32_cuve/esp32_cuve.ino` (`CLE_CAPTEUR`, Wi-Fi) et téléverser.
3. Moniteur série : `Envoi -> HTTP 201` = OK. ECHO du capteur via pont diviseur (5 V -> 3,3 V).

## Sécurité
- Une clé par capteur, seule son empreinte SHA-256 est stockée ; mesure refusée sans clé valide.
- Entrées validées (bornes, types), corps limité à 4 Ko, 30 mesures/min max par cuve.
- Tableau de bord protégé par mot de passe (cookie HttpOnly, SameSite=Strict, signé), 5 essais / 15 min.
- En-têtes CSP stricte, anti-iframe, HSTS ; HTTPS vérifié côté ESP32 (certificats racine dans le code).

## Hébergement gratuit sur Vercel (sans serveur qui dort)
Render gratuit garde le serveur réveillé tant que le capteur envoie chaque minute : ~744 h/mois, presque toutes les heures gratuites.
Sur Vercel, chaque envoi lance une petite fonction (`api/index.js`), gratuite à ce volume. La base Neon ne change pas.
1. Vercel → Add New → Project → importer `citerne-dashboard` (Framework : Other, rien d'autre à régler).
2. Environment Variables : `DATABASE_URL` (la même que sur Render, de préférence l'adresse « pooled » de Neon), `ADMIN_PASSWORD`, `SESSION_SECRET`, `VIEW_PASSWORD` si besoin. Deploy.
3. Dans le code ESP32, remplacer `API_URL` par `https://<adresse-vercel>/api/v1/mesures`, puis téléverser sur chaque carte. La clé capteur ne change pas.
4. Quand les mesures arrivent sur Vercel, suspendre `citerne-dashboard` sur Render.

Les essais de connexion sont comptés en base (table `essais_login`), donc la limite de 5 essais / 15 min tient aussi en serverless.
