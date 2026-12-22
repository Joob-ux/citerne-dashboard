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
| `VIEW_PASSWORD` | optionnel : lecture seule de toutes les cuves (voir « Accès ») |
| `TELEGRAM_BOT_TOKEN` | optionnel : jeton du robot Telegram pour les alertes sur téléphone |

Les tables sont créées au démarrage.

## Base gratuite
Neon gratuit : 100 CU-h par mois, soit environ 400 h d'activité. Le serveur garde donc les mesures en mémoire et les écrit
toutes les 30 min (et à l'arrêt), pour laisser la base dormir. Conséquences : un seul exemplaire du serveur, et jusqu'à
30 min de mesures perdues en cas de plantage brutal. Après 7 jours, le détail est remplacé par une moyenne par heure.

## Mesures écartées
- `422` : distance plus grande que la cuve. `202` : mesure instable, ou grand saut pas encore confirmé (3 mesures de suite).
- `{"echo": false}` : la carte est allumée mais le capteur ne voit rien ; la page le signale au lieu d'afficher « capteur muet ».
- Moins de 23 cm : mesure gardée, mais le capteur est signalé « à vérifier » (zone aveugle de l'AJ-SR04M).

## Historique
Niveau sur 24 h, 7 jours, 30 jours ou 1 an. Consommation par jour et remplissages sur 30 jours (`bilan.js`) :
une remontée de plus de 4 % de la cuve est un remplissage, une plus petite est du bruit. Ce qui est consommé pendant un
remplissage ne se voit pas ; après une coupure du capteur, la baisse est comptée le jour où il revient.

## Alertes Telegram
1. Dans Telegram, écrire à `@BotFather` : `/newbot`, puis copier le jeton dans Render (`TELEGRAM_BOT_TOKEN`).
2. Dans l'appli, en bas : « Relier un téléphone », appuyer sur Démarrer dans Telegram, puis « C'est fait ».

## Accès
- **Admin** (`ADMIN_PASSWORD`) : voit et règle tout. **Lecture** (`VIEW_PASSWORD`) : voit **toutes** les cuves, à ne pas donner à un client.
- **Client** : créé dans l'appli (section « Clients »), se connecte avec son code et ne voit que les cuves qui lui sont attribuées.
  Changer le code ou supprimer le client le déconnecte tout de suite. Il peut relier son téléphone aux alertes de ses cuves.

## Capteur
1. Dans l'appli, toucher la cuve → « Créer la clé capteur » (affichée une seule fois).
2. La coller dans `arduino/esp32_cuve/esp32_cuve.ino` (`CLE_CAPTEUR`, Wi-Fi) et téléverser.
3. Moniteur série : `Envoi -> HTTP 201` = OK. ECHO du capteur via pont diviseur (5 V -> 3,3 V).

## Sécurité
- Une clé par capteur, seule son empreinte SHA-256 est stockée ; mesure refusée sans clé valide.
- Entrées validées (bornes, types), corps limité à 4 Ko, 30 mesures/min max par cuve.
- Tableau de bord protégé par mot de passe (cookie HttpOnly, SameSite=Strict, signé), 5 essais / 15 min.
- En-têtes CSP stricte, anti-iframe, HSTS ; HTTPS vérifié côté ESP32 (certificats racine dans le code).
