# Ressources HeadRush : inventaire et limites

Contrat `device.resources.v1`, implémenté dans `rig_research/resources.py`.
Références : jalon 3 de l'[architecture de recherche](headrush_rig_research_architecture.md)
et H09/H13/H18 de la [spécification de performance](headrush_performance_rigs_spec.md).

Quatre collections indépendantes : modèles et paramètres, presets de blocs,
rigs complets, fichiers NAM/IR/Clone/convolution. Chaque entrée porte identité,
disponibilité, empreinte de contenu si connu et provenance. Un nom ne devient
jamais un contenu connu. Deux homonymes restent distincts avec leurs identités.

`resources_from_catalog` construit un inventaire local, sans réseau. Les helpers
`preset_resource`, `asset_resource`, `rig_resource_from_snapshot` incorporent
uniquement les informations fournies. Les presets connus conservent valeurs
natives, contrôles affectés et dépendances. Le résolveur suit ces dépendances,
détecte absence, cycles et hash incohérent. Les assets NAM exigent rôle, qualité
et calibration explicités avant résolution complète ; bypass ne retire pas une
ressource du budget résident. Aucun budget DSP n'est déduit du seul firmware.

`collect_resources` accepte un transport de lecture. Il relit identité, table
de modules, bibliothèque et rig courant avant/après la collecte. Seuls lectures
de propriétés et appels `blockPresets` déjà autorisés par le client passif sont
utilisés. Il ne charge aucun autre rig. Une chaîne incomplète bloque la capture.
Deux états cohérents détectent une dérive visible ; ils ne constituent pas une
transaction atomique avec l'appareil.

Le profil `device.capabilities.v1` distingue documentation, observation physique
et simulation. Toute capacité non prouvée reste `unknown`. Un profil importé ou
un champ `supported` n'est pas une autorité de qualification pour le compilateur.
L'évolution du firmware seule n'impose pas une régénération du catalogue.

## Vérification du 14 octobre 2026

32 tests du module couvrent identités, homonymes, empreintes, chaînes, dépendances,
calibration NAM et absence de mutation lors de la collecte factice.
Ruff et mypy strict ciblés sont verts. Relecture QA indépendante : correspondance
GUID/identité des rigs et index/nom de module renforcée avant intégration.

Une collecte réelle **strictement passive** a ensuite réussi : Core firmware
`5.2.0.2a405ee`, table de modèles identique au catalogue local `5.1.0.2a63755` ;
277 modèles, 109 noms de presets pour cinq types de blocs et 138 rigs indexés.
58 lectures au total, dont cinq requêtes de noms `blockPresets`, aucune mutation.
Deux snapshots cohérents, dialogue fermé. Données personnelles et captures
restent hors Git dans `output/headrush-workbench/passive/20261014T045552Z/`.

Ces observations ne qualifient pas les scènes, les footswitches, le contenu des
presets non ouverts, la persistance ou le son. Un rig de travail existant a été
identifié dans la bibliothèque sans être chargé : son contenu demeure inconnu.

## Liste des fichiers sans sélection de bloc

`rig_research.file_inventory` ajoute le contrat séparé
`headrush.file-inventory.v1`. L'éditeur archivé du firmware `5.2.0.2a405ee`
utilise `FileAccess.ls(string, integer)` pour lister les noms. Son navigateur de
sélection peut aussi appeler `serializeBlock`, modifier le sélecteur et restaurer
par `deserializeBlock` : ouvrir ce navigateur ne constitue donc pas une collecte
passive. Le nouveau transport n'expose que les métadonnées, l'identité et `ls`.
Le client historique et sa liste de méthodes autorisées restent inchangés.

Six racines explicitement observées sont disponibles : `Neural Amp Modeler/User`,
`Neural Amp Modeler/Tone 3000`, `Amp Clones/User`, `Amp Clones/HeadRush Cloud`,
`SuperClones/HeadRush Cloud` et `Impulse Responses`. Les cinq premières et leurs
filtres proviennent du bundle d'éditeur épinglé ; IR exige aussi une métadonnée
locale `IR/IR2` avec `startPath` et `fileType` identiques aux lectures actuelles.
Le contrat FileAccess exact et l'identité HV01/firmware observée sont vérifiés
avant le premier appel de liste, puis en fin de collecte. La limitation du
nouveau lecteur à ce contrat observé n'invalide pas le catalogue de modèles.

`CoreFileInventoryTransport` ne fait aucun accès réseau au constructeur. Les
requêtes utilisent un endpoint fixe, sans proxy, redirection, méthode générique,
téléchargement de fichier, répétition ni écriture. Les noms enfants, profondeur,
taille de réponse, nombre d'entrées, requêtes et durée sont bornés par
`FileInventoryLimits`. Une erreur rend la session terminale et conserve un
document partiel explicitement incomplet. Le timeout réseau limite une attente
de socket ; la durée totale est contrôlée autour des réponses, sans prétendre
annuler strictement un flux lent déjà en cours.

`collect_file_inventory` conserve chaque réponse et sa provenance dans le cache
retourné. Il vérifie identité et GUID/nom du rig chargé avant/après. Une paire
de captures complètes séparée est nécessaire pour prouver la stabilité des
réglages du rig ; le collecteur ne prétend pas fournir cette preuve à lui seul.

Un résultat complet porte uniquement sur les racines et la profondeur demandées.
Les dossiers non visités restent listés, `libraryComplete=false`. Noms et chemins
ne donnent ni octets, ni empreinte de contenu, ni calibration, qualité ou coût
résident. Le résultat ne devient pas automatiquement une collection d'assets
résolubles ; tous les indicateurs de qualification restent faux.

### Collecte réelle du 15 octobre 2026

Les 277 modèles du catalogue ont été interrogés : **2 369 noms de presets et
138 rigs** indexés dans `output/headrush-workbench/american-idiot-trial/all-preset-names/`.
352 lectures ; captures complètes avant/après identiques, sans mutation.

Le nouveau lecteur a ensuite parcouru les six racines et leurs sous-dossiers
jusqu'à une profondeur autorisée de trois :

| Racine | Fichiers listés |
|---|---:|
| Neural Amp Modeler/User | 0 |
| Neural Amp Modeler/Tone 3000 | 16 |
| Amp Clones/User | 0 |
| Amp Clones/HeadRush Cloud | 7 |
| SuperClones/HeadRush Cloud | 1 |
| Impulse Responses | 369 |

**393 noms de fichiers, 22 dossiers IR, aucun dossier non visité** dans cette
portée. 64 requêtes de collecte et 44 lectures pour les deux captures complètes ;
aucune mutation. Le résultat conserve `libraryComplete=false`, car seules les
racines explicitement admises sont couvertes. Zéro résultat dans une racine
signifie zéro nom retourné dans ce périmètre, pas absence de fichiers ailleurs.

Les états du rig **21-GTR-British J8 Drive** restent identiques au préflight,
hors horodatage et mesure CPU. Les JSON et réponses sont archivés hors Git dans
`output/headrush-workbench/american-idiot-trial/file-names/`.
Les octets des 393 fichiers n'ont pas été téléchargés : contenu, empreintes,
rôle ampli/chaîne, qualité, calibration et coût résident restent inconnus.

Validation locale : **79 tests métier, 33 contre-tests indépendants**, puis
**145 tests d'intégration** incluant ces deux suites, les 32 tests de ressources
existants et un test de readiness. Ruff et mypy strict conformes. Aucun client
historique modifié, aucun rig chargé ni réglage écrit pendant cet inventaire.
