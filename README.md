# Suivi des cuves (capteurs ultrason)

Arduino Yún + AJ-SR04M → `POST /api/v1/mesures` → PostgreSQL → tableau de bord web (une carte par cuve).

Le capteur envoie seulement la **distance** ; le serveur calcule hauteur, volume et % selon la forme de chaque cuve
(cylindre couché, cylindre debout, rectangulaire, ou table de jauge).

## Variables d'environnement
| Nom | Rôle |
|---|---|
| `DATABASE_URL` | base PostgreSQL |
| `ADMIN_PASSWORD` | mot de passe admin (≥ 10 car.) |
| `SESSION_SECRET` | secret de session (≥ 32 car. aléatoires) |
| `VIEW_PASSWORD` | optionnel : accès lecture seule (client) |

Les tables `cuves` et `mesures` sont créées au démarrage.

## Capteur
1. Dans l'appli, toucher la cuve → « Créer la clé capteur » (affichée une seule fois).
2. La coller dans `arduino/citerne_yun.ino` (`CLE_CAPTEUR`) et téléverser.
3. Moniteur série : `Envoi -> HTTP 201` = OK. `HTTP 000` = certificats manquants sur le Yún : `opkg update && opkg install ca-certificates`.

## Sécurité
- Une clé par capteur, seule son empreinte SHA-256 est stockée ; mesure refusée sans clé valide.
- Entrées validées (bornes, types), corps limité à 4 Ko, 30 mesures/min max par cuve.
- Tableau de bord protégé par mot de passe (cookie HttpOnly, SameSite=Strict, signé), 5 essais / 15 min.
- En-têtes CSP stricte, anti-iframe, HSTS ; TLS vérifié côté Yún (plus de `curl -k`).
