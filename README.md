# Citerne 40 000 L — Dashboard + historique

Arduino Yún → `POST /api/mesures` (1/min) → PostgreSQL → dashboard web.

## 1. Serveur (Render)
1. Créer une base **PostgreSQL** sur Render → copier l'*Internal Database URL*.
2. Créer un **Web Service** depuis ce repo (Build : `npm install`, Start : `npm start`).
3. Variables d'environnement :
   - `DATABASE_URL` = URL de la base
   - `API_KEY` = un secret (ex. `cit-8f3k2...`)
   - `SEUIL_L` (optionnel, défaut 200) = variation min. comptée comme conso/remplissage
4. La table `mesures` est créée automatiquement au démarrage.

Local : `PGSSL=false DATABASE_URL=postgres://... API_KEY=test npm start` → http://localhost:3000

## 2. Arduino Yún
Dans `arduino/citerne_yun.ino`, renseigner `API_URL` et `API_KEY`, puis téléverser.
Le Yún doit être connecté au Wi-Fi (interface web du Yún). Moniteur série : `Envoi -> HTTP 201` = OK.

Test sans Arduino :
```
curl -X POST https://citerne-dashboard.onrender.com/api/mesures -H "Content-Type: application/json" \
  -H "x-api-key: VOTRE_CLE" -d '{"d":1.2,"h":106,"v":17500,"pct":43.8,"lpc":2050}'
```

## API
| Route | Rôle |
|---|---|
| `POST /api/mesures` | réception capteur (header `x-api-key`) |
| `GET /api/derniere` | dernière mesure |
| `GET /api/serie?periode=24h\|7j\|30j\|1an` | courbe moyennée |
| `GET /api/conso?jours=30` | consommé / rempli / min / max par jour |
| `GET /api/export.csv?jours=365` | données brutes pour analyse |

`?cuve=citerne2` sur chaque route pour gérer plusieurs cuves (changer `CUVE_ID` dans le sketch).

## Notes
- Render gratuit s'endort : 1er envoi après pause ≈ 30–50 s (timeout curl à 60 s). Plan Starter recommandé en production.
- Volume stocké = 1 ligne/min ≈ 525 000 lignes/an (~50 Mo) — sans souci pour PostgreSQL.
