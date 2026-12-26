# FretWise pour Windows

Programme autonome : l'installateur embarque l'interface, le moteur Python, les modèles de
doigtés et une banque de sons. Ni Python, ni pixi, ni navigateur, ni Rig Studio requis.

## Construire

```powershell
cd FretWiseApp
npm install
npm run package     # moteur (PyInstaller) puis installateur (NSIS)
```

Résultat : `release/<version>/FretWise Setup <version>.exe`. `npm run installer` seul réutilise
le moteur déjà construit dans `native-dist/`. `npm start` lance la coque sur le code du dépôt.

L'installateur n'est pas signé : Windows SmartScreen affiche « Windows a protégé votre
ordinateur » sur un poste qui ne le connaît pas (**Informations complémentaires**, puis
**Exécuter quand même**). Seul un certificat de signature de code supprime cet avertissement.

## Données de l'utilisateur

| Quoi | Où |
|---|---|
| Partitions | `Documents\FretWise` (modifiable dans les réglages) |
| Réglages, sons, annotations | `%APPDATA%\FretWise\config` |
| Journal du moteur | `%APPDATA%\FretWise\logs\server.log` |

Désinstaller FretWise conserve ces dossiers.

## Différences avec FretWise lancé depuis le dépôt

Le profil `standalone` (`src/fretwise/runtime.py`) retire ce que Rig Studio fait déjà :
configuration IA, fiches et recherche de rigs, conception, pédaliers GP-180/HeadRush. Le bouton
**Rig Studio** transmet l'artiste et le titre du morceau par `rigstudio://fretwise/…`
([contrat](../docs/rigstudio_fretwise.md)). Si Rig Studio manque, un message l'explique.

## Fonctionnement

- `electron/main.mjs` : fenêtre, instance unique, liens externes, permissions (micro seulement).
- `electron/server.mjs` : lance le moteur ; il annonce son port sur sa sortie standard et
  s'arrête quand son entrée se ferme, même si l'application est tuée.
- `electron/splash.mjs`, `public/splash.html` : écran de démarrage, mêmes durées que RigStudio.
- `native/fretwise-server.spec`, `scripts/build-native.py` : moteur figé et licences tierces.
- `src/fretwise/standalone.py` : premier démarrage et serveur local (127.0.0.1 uniquement).

## Tests

```powershell
npm test                                    # coque
pixi run pytest tests/test_standalone.py    # moteur (depuis la racine du dépôt)
```
