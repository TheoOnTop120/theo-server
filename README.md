# Theo Server

Page d'accueil de theoserver.duckdns.org : une carte et une page par service (avec état en direct) et une page « Demander un film » qui t'envoie un mail.

## Installer (sur PC-THEO)

```bash
cd ~/theo-server
cp .env.example .env
nano .env                      # colle le mot de passe d'application Gmail dans SMTP_PASS
docker compose up -d --build
docker compose logs -f         # doit afficher "[mail] SMTP ... -> ..." puis Ctrl+C
```

Test local : `curl http://127.0.0.1:3000/api/services`

## Nginx Proxy Manager (http://192.168.0.12:81)

Proxy Hosts → Add Proxy Host :
- Domain Names : `theoserver.duckdns.org`
- Scheme `http`, Forward Hostname `theo-server`, Forward Port `3000`
- Onglet SSL : Request a new certificate, Force SSL

## Modifier le site

Tout est dans `config/services.json` (nom, icône, couleur, description, lien, adresse de test).
Sauvegarde le fichier : le site le relit tout seul en moins d'une minute. Un service ajouté
obtient automatiquement sa page `/service/<id>`.

- `check` : adresse interne testée toutes les 60 s (nom du conteneur + port). Un service est
  « en ligne » s'il répond (même par une page de connexion). Laisse `""` pour ne pas tester.
- Pour retirer un service de l'accueil : supprime son bloc.

## Mise à jour du code / des pages

`docker compose up -d --build` après avoir modifié `server.js` ou `public/`.

## Limites anti-spam

3 demandes par heure et par IP, 40 par jour au total, champ piège et délai minimum de remplissage.

## SQLite

Theo Server nécessite Node 24.7 ou plus récent et utilise `node:sqlite` avec `DatabaseSync`. La base est persistée dans le volume Docker nommé `theo-server-data` à l'emplacement `/app/data/theo-server.sqlite`.

Le chemin peut être remplacé avec `SQLITE_PATH`. Les migrations numérotées sont transactionnelles; leurs checksums sont conservés dans `schema_migrations`. Une rupture de séquence ou un fichier de migration modifié après application bloque le démarrage.

Les demandes de films sont enregistrées séparément de l'état SMTP : `request_status` suit le traitement de la demande, `mail_status` suit l'envoi du mail. Une panne SMTP ne supprime pas la demande. Les essais sont atomiques et limités à trois; un résultat SMTP ambigu est bloqué pour examen manuel afin d'éviter un double envoi.

## Comptes et services privés

Les inscriptions publiques sont désactivées. Définis `TRUST_PROXY` dans `.env` avec l'adresse IP exacte du conteneur Nginx Proxy Manager sur le réseau Docker `npm`. Compose refuse de démarrer si cette valeur manque; ne mets pas un sous-réseau large.

Après sauvegarde, arrête Theo Server et crée le premier compte administrateur depuis un terminal interactif :

```bash
docker compose stop theo-server
docker compose run --rm theo-server npm run admin:create
docker compose start theo-server
```

Le mot de passe est saisi sans affichage. Aucun mot de passe par défaut n'est créé. Les comptes supplémentaires sont réservés à l'API admin. Les sessions utilisent Argon2id, cookie `HttpOnly; Secure; SameSite=Lax` et protection CSRF.

Seuls les services marqués `"public": true` dans `config/services.json` sont exposés publiquement. Une permission `read` masque l'URL de lancement; `access` et `manage` l'autorisent. Les routes du portail vérifient les droits côté serveur.

Ces contrôles de portail ne remplacent pas une règle Nginx Proxy Manager : les domaines des services privés doivent aussi être restreints par une Access List ou une authentification NPM appropriée. Les profils Chromium isolés par utilisateur restent à concevoir avant d'accorder Chromium à des amis.

Les demandes conservent leurs données de contact jusqu'à 365 jours, puis sont anonymisées. L'historique de disponibilité est conservé 90 jours; les essais de connexion échoués sont nettoyés après un jour.

## Sauvegarde SQLite

Depuis le conteneur en fonctionnement :

```bash
docker compose exec theo-server npm run backup:db
```

Les sauvegardes sont écrites dans le volume nommé `theo-server-backups`, sous `/app/backups`.

Pour restaurer une sauvegarde, le conteneur doit être arrêté :

```bash
docker compose stop theo-server
docker compose run --rm theo-server node scripts/restore-db.js /app/backups/NOM.sqlite --force
docker compose start theo-server
```

Le script refuse la restauration lorsqu'un bail d'instance actif existe, vérifie l'intégrité et les clés étrangères, crée un snapshot `pre-restore`, puis remplace atomiquement la base. Il conserve l'ancienne base pour pouvoir revenir en arrière en cas d'erreur. Ne copie jamais directement `theo-server.sqlite` pendant que le conteneur tourne : les données peuvent être présentes dans le journal WAL.

## Tests

```bash
npm test
npm run lint
```

Les tests SQLite utilisent uniquement des bases temporaires sous `/tmp` et ne touchent ni au fichier de production ni aux volumes Docker.
