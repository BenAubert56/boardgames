# Flip 7 — en ligne 🎴

Jeu de cartes *push-your-luck* multijoueur en temps réel, à héberger sur un Raspberry Pi.
Toute la logique de jeu vit côté serveur (Node.js + Socket.IO) ; le navigateur ne fait qu'afficher.
Quand un joueur réalise un **Flip 7**, un petit bonhomme fait le geste **« six seven »** 🕺.

## Règles implémentées
- Paquet officiel : nombres 0–12 (quantité = valeur), modificateurs `+2…+10` et `x2`, actions `Freeze`, `Flip Three`, `Second Chance`.
- *Hit* / *Stay*, doublon = bust, **Flip 7** (7 nombres uniques) = +15 pts et fin de manche immédiate.
- Premier à **200 pts** gagne.

## Développement local
```bash
npm install
npm run build
npm start            # http://localhost:3000
```

## Déploiement sur le Raspberry Pi (Docker)

### Option A — construire directement SUR le Pi (le plus simple)
Copie le dossier sur le Pi, puis :
```bash
docker compose up -d --build
```
Le jeu est dispo sur `http://<ip-du-pi>:3000`.

### Option B — construire l'image multi-arch depuis ton PC
Le Pi est en ARM. Avec `buildx` tu construis une image ARM depuis Windows :
```bash
# une seule fois :
docker buildx create --use

# build ARM64 (Pi 3/4/5 en 64 bits) et chargement / push :
docker buildx build --platform linux/arm64 -t flip7-online:latest --load .
#   (Pi 32 bits : --platform linux/arm/v7)
```
Puis transfère l'image :
```bash
docker save flip7-online:latest | gzip > flip7.tar.gz
# scp vers le Pi, puis sur le Pi :
gunzip -c flip7.tar.gz | docker load
docker run -d --restart unless-stopped -p 3000:3000 --name flip7 flip7-online:latest
```

## Jouer
1. Ouvre `http://<ip-du-pi>:3000`, choisis un pseudo, **Créer une partie**.
2. Partage le code à 4 lettres (bouton *copier le lien*).
3. Les amis ouvrent le lien sur leur téléphone/PC (même réseau, ou via redirection de port pour l'extérieur).

## Architecture
```
src/
  server.ts        # Express + Socket.IO, sert public/ et relaie les actions
  rooms.ts         # gestion des salons (code à 4 lettres -> partie)
  game/
    types.ts       # structures d'état partagées
    deck.ts        # construction + mélange du paquet
    engine.ts      # ARBITRE : toutes les règles, scores, fin de partie
public/            # front statique (HTML/CSS/JS, aucune dépendance externe)
```
