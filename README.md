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
