# HeadRush — Extensions natives J7

État au 15 octobre 2026. Préparation locale ; aucune opération Core autorisée ou
exécutée par ce document. Les archives décrivent leur date de capture, pas le rig
actuellement chargé. Cette fiche complète les exigences **PERF-01 à PERF-08** et
les étapes **P4/P5** de la [spécification de performance](headrush_performance_rigs_spec.md).
Elle suit le principe de livraison incrémentale du [plan projet](fretwise_plan_projet.md).

Actualisation du 19 octobre : les [observations NAM et scènes existantes](headrush_nam_observations.md)
complètent les preuves ci-dessous. Deux instances NAM 5.2, leurs métadonnées et
une scène à deux états sont désormais capturées sur `Test nam`. L'application
native reste non qualifiée ; la création d'un nouvel état n'est plus la prochaine
expérience privilégiée. Le [pont TONE3000 local](headrush_workbench.md#fichiers-tone3000-locaux-vers-linventaire-de-conception)
relie les octets vérifiés à un inventaire enfant, sans prouver leur présence Core.

## Livré, observé et restant à appliquer

| Extension | Code déjà livré | Preuves disponibles | Application native manquante |
| --- | --- | --- | --- |
| **Groupes à deux états** | `performance.intent.v1` exprime `off`/`on`, propriétaires et contrôles conservés. `performance.py` vérifie conflits et simule les commandes. | Métadonnées des états de scène ; séquence d'édition dual-scene dans le bundle 5.2. Les scènes distinctes 7/8 de Scratch ont commandé Amp.On au slot 3. | Initialisation et alternance d'une même assignation à deux états ; portée de `createNewSceneState` ; conservation des contrôles hors groupe. Ni deux bypass coordonnés ni groupe momentané matériellement établis. |
| **Presets de blocs** | `resources.py` représente identité, contenu, empreinte, dépendances et contrôles affectés. Résolution stricte et simulation des effets. `headrush-design.3` traite les booléens typés des presets avant les enums ; les archives v1/v2 restent lisibles. | 2 369 noms inventoriés ; signatures natives de chargement/création ; propriétés de preset de scène. | Contenu exact des presets choisis, effets directs et indirects, compilation et application du rappel. Aucun écrasement de preset partagé permis par les noms ou le correctif booléen. |
| **Variantes NAM** | Contrat d'assets, dépendances et sélection simulée ; inventaire passif borné des noms de fichiers. | 16 noms NAM dans les racines observées ; catalogue historique partiel ; branche NAM du navigateur de fichiers 5.2. | Octets/empreinte, rôle ampli seul ou chaîne complète, calibration, métadonnées 5.2 des instances et sélecteurs, chargement et Doubling, coût DSP et transitions du montage choisi. |
| **Configurations multiples** | `design.py` peut répartir les passages en configurations lorsque les accès ne suffisent pas ; matrice des gestes et simulation séparées. `existing_rig_trial.py` prépare un trajet entre deux rigs existants ; `existing_rig_return.py` prépare un retour indépendant. | Chargements ponctuels sauvegardés/rechargés dans H12 ; identités et captures de rigs existants. L'essai American Idiot concerné s'est arrêté avant tout chargement logiciel. | Création/déploiement des configurations du candidat, association durable à des GUID, puis accès musical de l'une à l'autre. Aucun sélecteur autonome de configurations, setlist ou parcours de footswitches compilé et qualifié par ces trajets ponctuels. |

Sources du code : [performance.py](../src/fretwise/rig_research/performance.py),
[resources.py](../src/fretwise/rig_research/resources.py),
[design.py](../src/fretwise/rig_research/design.py),
[file_inventory.py](../src/fretwise/rig_research/file_inventory.py),
[existing_rig_trial.py](../src/fretwise/rig_research/existing_rig_trial.py),
[existing_rig_return.py](../src/fretwise/rig_research/existing_rig_return.py).
Le résultat `ready` du résolveur désigne des données exploitables, jamais une
performance native ou sonore qualifiée.

## Socle utilisable sans extension J7

L'alternative aux scènes doubles est **deux scènes distinctes de rappel direct**.
Sur le Scratch observé (`1ae29be3-1685-4dfd-a7c6-ab310896e55a`, PC112), les scènes
natives 7/8 portent `FW QA OFF` / `FW QA ON` et ciblent Amp.On au slot 3.
Leur configuration et les états d'ampli ont été relus après sauvegarde et
rechargement. Les archives corrigées rattachent les constats physiques à OFF3/ON4,
en comptant les cinq boutons ; l'ancien repérage 2/3 reste rejeté.

Cette preuve concerne ce Scratch et cette chaîne. Elle ne programme pas American
Idiot, dont l'ampli est au slot 6, et ne constitue pas un groupe alternant sur un
seul bouton. La banque `A` des aperçus est une cible historique du plan, avec
`displayConfirmed:false` ; elle ne prouve pas la banque actuellement affichée.

Le raccordement [native_application.py](../src/fretwise/rig_research/native_application.py)
reste limité à ce socle : assertion sans PUT si conforme, ou reconstruction RAM
proposée de six champs si les deux colonnes sont entièrement neutres. Le cas
mixte et les extensions de cette fiche sont refusés. Cette nouvelle transaction
de six champs n'est pas assimilée aux écritures de la campagne historique.

Preuves : [descripteur des archives corrigées](../output/headrush-workbench/addressing-preview-real/inputs/archives.json),
[aperçu corrigé](../output/headrush-workbench/addressing-preview-real/preview.json),
[journal H12](../output/headrush-workbench/passive/scene-persistence-journals/906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475/journal.json).

## Prochaine expérience minimale : comprendre l'initialisation dual-scene

**Proposition non exécutable et non autorisée.** La prochaine étape utile est
l'étude bornée d'une seule assignation à deux états sur le Scratch déjà connu,
avec Amp3 seul. Elle prépare le mécanisme des groupes ; elle ne prétend pas
qualifier un groupe de plusieurs effets. Aucun nouveau rig, boost, délai, preset
ou contraste musical n'est ajouté pour les besoins du test.

L'[archive de métadonnées FootSwitch](../output/headrush-workbench/passive/20261014T045552Z/footswitch-meta.json)
et le [bundle de l'éditeur](../output/headrush-workbench/passive/editor-contract-20261014T054529Z/main.js)
établissent les éléments suivants. Les offsets ci-dessous sont des positions de
caractères Unicode à base zéro dans le bundle SHA256
`b15c551f19e30684eea4968a7e8b91045f535f61cea494628e48702285d5e8f8`.

| Élément | Contrat archivé | Limite de preuve |
| --- | --- | --- |
| `createNewSceneState` | Méthode de `/Evil/Engine/FootSwitch`, arguments `(integer, integer)`, résultat `null`. | Signification complète du second argument et étendue des copies/changements non observées. `null` ne constitue pas un accusé booléen. |
| Passage à deux états | À l'offset 806209, l'éditeur appelle `createNewSceneState(e,0)`, puis écrit `SceneNumberOfStates{e+1}=2`. Pour l'assignation 7, `e=6`. | L'appel n'est pas explicitement attendu dans ce callback JavaScript : aucun ordre de publication, délai ni atomicité ne peut en être déduit. |
| Nombre et sélection d'états | `SceneNumberOfStates7` : entier 1..2 ; `SceneState7` : entier 0..1. | Modifier `SceneState7` ne peut être assimilé à une simple sélection d'écran sans preuve de ses effets. |
| Valeurs du bloc | `Scene7_3_Mode` et `State2Scene7_3_Mode` : entiers 0..2. Le code éditeur construit ces noms. | OFF/ON/NO CHANGE des scènes simples ne prouve ni l'initialisation du second état ni l'alternance au pied. |

Les captures H15 admises ont `SceneNumberOfStates7=1`, `SceneState7=0`,
`Scene7_3_Mode=2`, `State2Scene7_3_Mode=0`, et les deux références de preset
`No Preset`. Elles fournissent un état initial historique ; aucune scène double
fonctionnelle n'y a été observée.

### Actions et budgets à établir avant un éventuel plan exécutable

1. **Préparation hors appareil, réalisable maintenant :** conserver ces entrées
   avec empreintes, extraire les champs des deux états, décrire l'expérience
   isolée de `createNewSceneState(6,0)` et les inconnues. Ne pas fabriquer un état
   final complet depuis les seules métadonnées. Budget actuel : **zéro RPC,
   zéro PUT, zéro chargement, sauvegarde, geste ou compensation**.
2. **Plan distinct de qualification de la méthode :** sa portée de modification
   et ses conséquences acceptables restent à borner avant autorisation. Cible
   envisagée : un seul appel de cette méthode, sans second appel automatique ni
   PUT de `SceneNumberOfStates`, `SceneState` ou `State2…` dans la même tentative.
   Deux captures complètes fraîches avant, paire stable après. Plafonds GET,
   lectures, durée, timeout et publication devront être calculés et inscrits
   dans ce plan ; les budgets du lecteur J6 ne sont pas hérités implicitement.
   Scratch devra déjà être chargé par une action séparément encadrée ; aucun
   chargement n'est inclus dans cette proposition.
3. **Seulement après portée établie :** préparer la configuration explicite de
   deux états et son accès, puis une alternance limitée OFF → ON → OFF sur Amp3.
   Fixer valeurs initiales, libellé, nombre exact de gestes et état final dans
   une revue propre. Les nombres de PUT et de captures dépendent du résultat
   précédent ; aucun plafond artificiellement certain n'est annoncé ici.

Critères nécessaires : identité/chaîne inchangées ; paramètres Amp/Cab conservés
hors Amp.On lors des gestes ; état 1/2 et tous champs modifiés enregistrés ;
autres assignations, presets, MIDI, Ext Amp, Path et Doubling conservés. Une
paire stable prouve la configuration lue, pas l'absence de clic ni une
persistance générale. Tout écart ou résultat incertain reste terminal, avec
journal conservé, sans retry, restauration, discard ou retour de rig implicite.
Les autorisations des expériences antérieures ne s'étendent pas à ces actions.

## Presets : contrat identifié, contenu encore manquant

La [métadonnée Blocks du 15 octobre](../output/headrush-workbench/american-idiot-trial/preflight-20261015T175859Z/blocks-meta.json)
décrit `loadBlockPreset(string,string,integer) -> boolean` et
`createPreset(string,integer,string,boolean) -> boolean`.
L'éditeur écrit aussi les chaînes `Scene7Slot3Preset` et
`State2Scene7Slot3Preset` (autour de l'offset 802000).
Ces signatures identifient des opérations, sans prouver les effets de leur
exécution sur un bloc, ses deux côtés ou les autres réglages.

Le [contrat de lecture des ressources](../output/headrush-workbench/american-idiot-trial/resource-read-contract.md)
et l'[inventaire des presets](../output/headrush-workbench/american-idiot-trial/all-preset-names/resources.json)
conservent les contenus inconnus. `serializeBlock` concerne un bloc courant ;
ce n'est pas une lecture démontrée d'un preset arbitraire. Aucun endpoint de
lecture de son contenu n'a été établi par cette archive.

Prochaine action utile lorsque le candidat exige réellement un preset : résoudre
**ce preset précis** depuis un export local identifié, ou préparer une étude
séparée de ses effets. Exiger contenu/empreinte et liste des contrôles affectés
avant compilation du rappel. Ne pas charger tous les presets, créer un preset
partagé, ni transformer un nom en preuve de contenu. `No Preset` n'ordonne pas
de rappel de preset ; il ne restaure pas automatiquement un son de base.

## NAM : résoudre une dépendance choisie avant toute variante native

L'inventaire J3 donne des noms et chemins, sans octets ni empreintes de contenu.
Le [catalogue historique 5.1](../data/devices/headrush-core/catalog/5.1.0.2a63755.json)
contient `Neural_Amp_Modeler`, notamment `LoadedClone`, `LightMode`, `Normalize`,
`Input`, `Output` et `On`. Il ne démontre pas le contrat complet NAM A2/5.2, une
seconde instance résolue ni sa sélection par Doubling. Le navigateur de fichiers
de l'éditeur peut modifier un bloc à la sélection : ce n'est pas un lecteur
passif de contenu.

Les métadonnées réelles 5.2 des deux instances ont depuis été archivées dans les
[observations NAM](headrush_nam_observations.md). L'essai SCENE 6 du 19 octobre
corrobore l'activation d'une instance existante, avec l'autre NAM et l'IR conservés.
Deux instances Lite sont ON, Doubling reste false ; aucun chargement de fichier,
changement Full/Lite, calibration ou mode Doubling n'a été exécuté.

Prochaine action utile seulement si une variante musicale choisie l'exige :
identifier un fichier local exact, établir empreinte, format et calibration
connue/inconnue, puis le relier à la configuration demandée. La présence d'un
nom ne renseigne ni rôle ampli seul/chaîne complète ni unités résidentes.
Métadonnées actuelles du bloc, capacité contextuelle, sélecteur, Full/Lite et
mesures du montage restent des exigences propres à cette variante. J7 groupes
et presets ne sont pas retardés par une qualification de tous les NAM.

## Configurations multiples : trois fonctions séparées

- **Concevoir plusieurs configurations :** livré hors ligne. La répartition des
  passages signale explicitement un changement de rig manuel à qualifier.
- **Charger des rigs existants nommés :** parcours séparés, gardés par GUID,
  captures, journal et accord exact. Le retour seul ne transforme pas un aller
  arrêté en trajet complet. [Cas American Idiot](headrush_implementation_status.md#essai-american-idiot-arrêté-avant-chargement-et-retour-seul-préparé).
- **Sélectionner les configurations d'un candidat pendant le jeu :** absent.
  Il faut d'abord lier chaque configuration à un rig effectivement créé et
  vérifié, puis définir un accès et des transitions. Un chargement API ponctuel
  ne prouve ni sélecteur au pied, ni setlist, ni changement autonome en rythme.

Aucun candidat nouveau à plusieurs rigs n'est créé par cette fiche. La prochaine
action dépend d'un besoin existant : résoudre les GUID de configurations déjà
présentes et préparer un seul trajet explicite. Sans ces identités ou sans
demande de changement pendant le jeu, aucun déploiement ni sélecteur n'est ajouté.

## Statut de sortie J7

**Contrats, résolution et simulation livrés ; applications natives des extensions
ci-dessus partielles ou absentes selon le tableau.** L'expérience SCENE 6 sur
Test nam est maintenant terminée : un appui humain, quatre captures et 80 GET,
quatre cibles de bypass corroborées, deux transitions réelles, autres paramètres
conservés. Aucun preset n'est rappelé. Cette preuve limitée ne qualifie pas les
applications des extensions. L'étude de création dual-scene ci-dessus reste
archivée, sans autorisation d'exécution.
Aucun `nativeReady`, résultat audio, sauvegarde persistante
ou qualification matérielle globale n'est produit par ce document.
