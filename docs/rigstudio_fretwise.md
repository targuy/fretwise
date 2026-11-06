# FretWise → Rig Studio

Depuis le bouton **Rig Studio** de l’en-tête, la bibliothèque de morceaux ou
la partition, FretWise propose **Créer dans Rig Studio**, **Rechercher dans
Rig Studio** et **Mes rigs**. Rig Studio 0.4.40 ou ultérieur doit être installé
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
HeadRush, dossiers de preuves et API existantes sont conservés. Les fiches ne
sont pas converties automatiquement en rigs natifs : ces modèles ont des
contrats différents. Les nouveaux rigs restent dans la bibliothèque Rig Studio ;
ils ne sont pas réécrits automatiquement dans les fiches du serveur FretWise.

## Contrat d’invocation

`rigstudio://fretwise/{create|search|library}` transporte uniquement les champs
texte optionnels `artist`, `title`, `genre`, `description`. Limites UTF-16 :
200, 200, 120 et 2000 caractères ; URL complète limitée à 16000 caractères.
Le navigateur raccourcit la description optionnelle pour respecter le budget
d’encodage Unicode. Aucun nom de fichier, chemin, secret, session web ou commande
matériel ne traverse cette frontière. Les paramètres inconnus, répétés, mal
encodés, caractères de contrôle et actions inconnues sont rejetés par Electron.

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

## Validation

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
des brouillons et absence de sauvegarde/génération automatique. Le navigateur
local vérifie les liens réels, le contexte et les présentations ordinateur/mobile.
Ces contrôles ne qualifient ni un son ni un transfert matériel.
