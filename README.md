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
