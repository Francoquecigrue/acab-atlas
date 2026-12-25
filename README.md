# Atlas ACAB

Carte mondiale participative des tags et autocollants ACAB. Node 22.13 ou plus, aucune dépendance à installer.

    npm start     # http://localhost:3112
    npm test

- `/` : la carte et l'ajout de photos
- `/moderation` : validation des envois. Mot de passe dans `data/admin-token.txt`, créé au premier lancement.
- `data/` : base SQLite et photos. C'est le dossier à sauvegarder, et à ne jamais publier.

## Réglages (variables d'environnement)

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | 3112 | Port |
| `HOST` | 127.0.0.1 | Mettre `0.0.0.0` chez un hébergeur |
| `DATA_DIR` | `./data` | Disque persistant |
| `ADMIN_TOKEN` | généré | Mot de passe de modération (12 caractères minimum) |
| `TRUST_PROXY` | non | Mettre `1` seulement derrière un proxy, pour limiter les abus par visiteur |

## Mise en ligne

Il faut un hébergeur Node avec un disque persistant et le HTTPS : sans HTTPS, les téléphones refusent la géolocalisation.
Vérifier aussi que les journaux du proxy ou de l'hébergeur ne gardent pas les adresses IP plus que nécessaire.
Les tuiles d'openstreetmap.org conviennent à un trafic modéré ; au-delà, prendre un fournisseur de tuiles
(adresse à changer dans `public/app.js` et dans la CSP de `server.js`).

## Licence

[AGPL-3.0](LICENSE) : tu peux reprendre et modifier ce code, à condition de partager tes modifications sous la même licence, y compris pour un site en ligne.
