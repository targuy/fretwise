# FretWise → Rig Studio

Depuis le bouton **Rig Studio** de l’en-tête, la bibliothèque de morceaux ou
la partition, FretWise propose **Créer dans Rig Studio**, **Rechercher dans
Rig Studio** et **Mes rigs**. Rig Studio 0.4.41 ou ultérieur doit être installé
sur l’ordinateur du navigateur. Le navigateur demande l’autorisation d’ouvrir
l’application. Un serveur FretWise hébergé sur le NAS utilise le même parcours.

La création ouvre un brouillon avec artiste, titre, genre, guitare de référence
disponible et indication de son saisie dans FretWise. L’utilisateur lance ensuite
la conception IA, édite sa chaîne, crée les adaptations et utilise les exports
ou transferts de Rig Studio. La recherche filtre les rigs sauvegardés par titre
(artiste ou genre si le titre manque). Une recherche vide propose la création.
**Mes rigs** ouvre la bibliothèque complète. Les ressources TONE3000 restent
recherchables dans l’espace NAM3000 de Rig Studio.

Les anciennes fiches restent consultables dans un volet replié, avec leurs
commandes de compatibilité GP-180/HeadRush. Les formats `gear.v2`, bindings
HeadRush, dossiers de preuves et API existantes restent séparés. Un rig natif
peut être explicitement associé au morceau et son résumé apparaît dans FretWise.
Il ne remplace pas les données des anciens formats.

## Deux programmes Windows séparés

FretWise ([`FretWiseApp`](../FretWiseApp/README.md)) et Rig Studio
([`RigStudioApp`](../RigStudioApp/README.md)) ont chacun leur installateur et leurs données.
La version installée de FretWise (profil `standalone`) ne garde que le lien : l’ancien volet de
fiches, la configuration IA et les commandes GP-180/HeadRush y sont absents, et les routes
correspondantes répondent 404. Le volet replié décrit ci-dessus existe toujours dans FretWise
lancé depuis le dépôt et sur le serveur. Portage : [étude macOS](portage_macos.md).

## Contrat d’invocation

`rigstudio://fretwise/{create|search|library}` transporte les champs texte
optionnels `artist`, `title`, `genre`, `description` (limites UTF-16 : 200, 200,
120 et 2000 caractères), l’origine FretWise (512 caractères maximum), le nom de
fichier de partition seul (255 caractères maximum) et la révision d’association.
L’URL complète est limitée à 16000 caractères. La description optionnelle est
raccourcie si nécessaire. Aucun chemin, cookie, jeton, code d’appariement ou
ordre matériel ne traverse cette frontière. L’origine sert uniquement de valeur
proposée dans les paramètres : Rig Studio ne la contacte pas avant confirmation
explicite. Les paramètres inconnus, répétés, mal encodés, caractères de contrôle
et actions inconnues sont rejetés par Electron.

L’instance unique reçoit les arguments au démarrage, `second-instance` sous
Windows et `open-url` sous macOS. Une file bornée conserve les demandes jusqu’au
bootstrap de l’interface. La création/recherche attend la fin d’une opération
ou propose une reprise explicite lorsqu’un brouillon existe. Le garde de
modifications protège le remplacement d’un rig. Ouvrir un lien ne déclenche
aucune génération IA, sauvegarde ou écriture matériel.

Le protocole est déclaré dans l’installateur et associé par l’application
packagée. Une exécution de développement n’altère pas les associations système.
Si l’application manque, le panneau FretWise explique l’installation et permet
de copier le contexte. Le message « Ouverture demandée » ne prétend pas vérifier
le lancement de l’application.

## Association distante authentifiée

Le serveur FretWise doit activer l’authentification multi-utilisateur, définir
`FRETWISE_BASE_URL` à l’origine HTTPS publique (sans chemin), et conserver
`FRETWISE_DATA_DIR` sur un volume persistant. Sans ces prérequis, l’appariement
répond `503`. Les associations natives sont stockées dans
`FRETWISE_DATA_DIR/rigstudio/associations.sqlite3`, par utilisateur et nom de
partition, séparément des dossiers `gear.v2` et HeadRush. Dans le déploiement
Docker mblanche, `/data/auth` est le volume persistant correspondant à
`FRETWISE_DATA_DIR`.

Le navigateur connecté demande un code d’appariement à usage unique, valide cinq
minutes (`POST /api/rigstudio/pairing-codes`). Rig Studio l’échange contre un
`deviceId` et un jeton Bearer (`POST /api/rigstudio/native/exchange`). Le serveur
ne conserve que les empreintes du code et du jeton ; Rig Studio chiffre le jeton
avec le stockage sécurisé du système d’exploitation. La page FretWise peut
consulter et révoquer les appareils (`GET /api/rigstudio/devices`, `DELETE
/api/rigstudio/devices/{id}`) ; Rig Studio peut aussi révoquer son appareil
(`DELETE /api/rigstudio/native/device`). Aucun secret n’est inclus dans les
liens `rigstudio://`.

Depuis Rig Studio, l’utilisateur choisit d’envoyer le rig ouvert. Le rig doit
être sauvegardé dans la bibliothèque locale et l’utilisateur confirme les
données envoyées. Les binaires natifs d’appareils, chemins locaux et traces de
génération sont retirés. L’envoi passe par HTTPS sortant du poste vers
`POST /api/rigstudio/native/association` avec `filename`, `rig`,
`expectedRevision` et `operationId`. Charge utile limitée à 2 MiB. Le contrôle de
révision évite les écrasements silencieux ; une révision obsolète retourne `409`.
FretWise lit le résumé via `GET /api/rigstudio/association?filename=...`.
Rig Studio n’ouvre aucun port local et FretWise n’a pas à joindre le réseau
privé du poste. Les routes natives ne suivent aucune origine fournie par le
client et n’acceptent pas de redirection HTTP.

## Contrôles avant installation

```powershell
rtk pixi run -e dev pytest tests/test_web_rig_studio.py -q
rtk pixi run -e dev ruff check tests/test_web_rig_studio.py

# Depuis RigStudioApp
rtk pixi run test
rtk pixi run check-translations
rtk pixi run build
rtk pixi run test-fretwise-launch-ui
```

Le smoke Electron utilise une bibliothèque isolée et interdit le réseau. Il
vérifie recherche, création, démarrage avec URL, seconde instance, conservation
des brouillons et absence de sauvegarde/génération automatique. Il ne couvre pas
l’appariement distant. La vérification navigateur ↔ serveur doit être faite sur
une instance FretWise HTTPS avant installation de cette version. Ces contrôles
ne qualifient ni un son ni un transfert matériel.

## Un seul moteur HeadRush, deux exécutions

Rig Studio ne contient plus de copie de FretWise. `RigStudioApp/native/worker.py`
importe `fretwise.*` directement depuis `src/` ; le conteneur web exécute ces
mêmes fichiers. Il n’y a ni portage, ni instantané à rafraîchir : une modification
de `src/fretwise/devices/headrush_core/` vaut pour les deux.

| Exécution | Ce qui tourne | Comment le moteur y arrive |
|---|---|---|
| Conteneur FretWise (NAS) | FastAPI + `fretwise` complet | `COPY src ./src` (le `Dockerfile` n’embarque pas `RigStudioApp/`) |
| Rig Studio en développement / tests | `python native/worker.py` | `sys.path` pointe sur `<dépôt>/src` |
| Rig Studio installé | `headrush-worker.exe` (PyInstaller) | `pathex=<dépôt>/src` : seuls les modules importés sont embarqués |

Le seul contrat à tenir : **les modules importés par le worker ne dépendent que
de la bibliothèque standard** (pas de FastAPI, numpy, music21, PyGuitarPro).
C’est pourquoi `FretwiseError` vit dans `fretwise/errors.py`, `DossierError` dans
`rig_research/errors.py` et `content_hash` dans `rig_research/hashing.py` ; leurs
anciens emplacements les réexportent.

Garde-fous, sans étape CI/CD propre à Rig Studio :

- `python RigStudioApp/scripts/shared-core.py --check` importe le moteur avec
  `python -I -S` (aucun site-packages) et échoue au premier import tiers. La CI
  l’exécute, et `tests/test_rigstudio_shared_core.py` aussi, avec en plus la suite
  HeadRush du worker (`native/test_worker.py`, `test_file_inventory.py`).
- `pixi run -e native build-native` (depuis `RigStudioApp`) refait ce contrôle et
  écrit dans `build-manifest.json` l’identité du moteur (`sharedCore` : commit et
  arbre Git de `src/fretwise`, propreté, empreinte des fichiers chargés).
- `verify-release` / `verify-installed` exigent que l’application et le worker
  proviennent du même arbre `src/fretwise` committé.

Espaces de noms sur l’appareil : `#FW - ` (FretWise) et `#RS ` (Rig Studio),
déclarés une seule fois (`OWNED_PREFIXES` dans `headrush_core/plan.py`). Tout autre
rig est fait main et n’est jamais modifié.

`RigStudioApp/native/catalog.json` est le catalogue firmware livré avec le worker :
`pixi run -e native project-catalog` le projette depuis la capture
`data/devices/headrush-core/catalog/<firmware>.json`, sans le nom de l’unité ni
ses fichiers sélectionnés. Un catalogue sans nom d’unité décrit un firmware : le
moteur exige alors que l’inventaire nomme son unité, et vérifie ce nom sur
l’appareil au moment d’écrire.
