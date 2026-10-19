# HeadRush Core 5.2 — Observations NAM et scènes existantes

Analyse locale du 19 octobre 2026. Les captures ont été réalisées séparément par
l'opérateur ; cette analyse n'effectue aucune requête Core ni aucune mutation.
Elle complète [les extensions J7](headrush_native_extensions.md) et les règles
PERF-01 à PERF-04 de la [spécification](headrush_performance_rigs_spec.md).

## Sources et état observé

Les premières captures datent de **17:40:35 et 17:40:37 UTC** :
[avant](../output/headrush-workbench/continuation-20261019/passive-20261019T174035Z/state-before.json),
[après](../output/headrush-workbench/continuation-20261019/passive-20261019T174035Z/state-after.json).
La lecture des métadonnées est encadrée par deux autres captures, à
**17:42:26 et 17:42:28 UTC** :
[avant](../output/headrush-workbench/continuation-20261019/nam-metadata/state-before.json),
[après](../output/headrush-workbench/continuation-20261019/nam-metadata/state-after.json).
Le [résumé de collecte](../output/headrush-workbench/continuation-20261019/nam-metadata/summary.json)
consigne **40 GET, zéro mutation** pour ce second encadrement.

Les quatre états concordent hors horodatage/CPU, avec empreinte stable
`a4707e317d1ad1c098f258d5f732b1b34c745e8c472a60bf559792ae1388e545`.
Ils décrivent **Test nam**, GUID `595a80c7-5da8-4430-8fed-6bf3b4f7b8d6`,
Program Change non renseigné, sur `HeadRush Core_3570`, produit `HV01`, firmware
`5.2.0.2a405ee`. `dirty=true`, `dialogOpen=false`.
Le travail utilisateur en mémoire est conservé : aucun chargement, sauvegarde,
discard, déplacement de bloc ou changement de scène n'est inclus ici.

## Deux instances observées, un seul chemin de fichier renseigné

| Élément | NAM, slot 8 | NAM 2, slot 2 |
| --- | --- | --- |
| Nom natif / index | `Neural Amp Modeler` / 19 | `Neural Amp Modeler 2` / 20 |
| Objet Patch | `/Evil/Engine/Patch/Neural_Amp_Modeler` | `/Evil/Engine/Patch/Neural_Amp_Modeler_2` |
| `On` | `false` | `true` |
| `LoadedClone` | `/media/HEADRUSH/Tone3000/NAM/FenderTwinClean.nam` | `__potential_double__` |
| `LoadedClone2` | chaîne vide | `__potential_double__` |
| `FileMissing` / `FileMissing2` | chaîne vide / `No Files` | `No Files` / `No Files` |
| `PresetName` / `PresetName2` | `Fender twin rver` / chaîne vide | deux chaînes vides |
| `Doubling` / `DoubleMode` | `false` / `false` | `false` / `false` |
| `LightMode` / `LightMode2` | `false` / `false` | `false` / `false` |
| `CalibrateInput` / `CalibrateInput2` | `false` / `false` | `false` / `false` |
| `Input` / `Input2`, valeurs natives | `1.0` / `0.5` | `0.5` / `0.5` |
| `Output` / `Output2`, valeurs natives | `0.5` / `0.5` | `0.5` / `0.5` |
| `OutputMode` / `OutputMode2` | `2` / `2` | `0` / `2` |

`__potential_double__` est une valeur spéciale observée, sans sémantique serveur
établie. Elle ne doit pas être convertie en chemin ou ressource résolue.
`On=true` pour NAM 2 ne prouve pas qu'une capture NAM y traite le son.
Le chemin renseigné du slot 8 et `FileMissing=""` ne donnent ni octets du
fichier, ni empreinte de contenu, ni calibration, ni rôle ampli seul/chaîne complète.
Il ne faut pas construire une URL de téléchargement à partir de ce chemin.

Les autres blocs présents sont Amp6 (`On=true`), Cab7 (`true`), Cab2 au slot9
(`false`), AIR Reverb11 (`true`) et AIR Delay12 (`false`). `Routing=0`,
`RigIsStereo=true`, `DoubleSwitch=false`, `Tails=true` sont des valeurs lues.
`CanDouble2/6/7/8/9=true` est un indicateur contextuel ; il ne qualifie pas une
opération de Doubling, sa charge ou son résultat sonore. La CPU lue à 35 %
constitue une mesure ponctuelle de ce montage, pas un budget NAM généralisable.

## Contrat de métadonnées 5.2 désormais disponible

Les fichiers [NAM](../output/headrush-workbench/continuation-20261019/nam-metadata/Neural_Amp_Modeler-meta.json)
et [NAM 2](../output/headrush-workbench/continuation-20261019/nam-metadata/Neural_Amp_Modeler_2-meta.json)
ont la même empreinte SHA256
`23ee37face8c41deb15a03a97ef568954c122eed9e8f0467530ef2bb9547320c`.
Ils exposent 49 propriétés, dont `labels`, `order`, `disabled`, et 46 champs de
valeurs conservés par la capture. `x-methods=null` : aucune méthode propre à ces
objets n'est décrite dans ces réponses.

| Champs | Métadonnée lue | Interprétation limitée |
| --- | --- | --- |
| `LoadedClone`, `LoadedClone2` | string ; `fileType=9`, `startPath="Neural Amp Modeler"` | Sélecteurs de fichier documentés ; pas lecteur de contenu. |
| `LightMode`, `LightMode2` | boolean ; libellés `Full`, `Lite` | `false` porte le libellé Full ; pas preuve de deux captures Full réellement chargées. |
| `Doubling` | boolean ; `Single`, `Double` | Valeur observée Single. |
| `DoubleMode` | boolean ; `Stereo`, `Switch` | Valeur observée Stereo ; mécanisme non activé puisque `Doubling=false`. |
| `OutputMode`, `OutputMode2` | integer 0..2 ; `Raw`, `Calibrated`, `Normalize` | Mode 2 du slot8 = Normalize ; mode principal 0 du slot2 = Raw. Aucun équilibrage sonore déduit. |
| `CalibrateInput`, variante 2 | boolean, défaut false | Réglage désactivé ; absence de preuve sur la calibration du fichier. |
| `Input`, variante 2 | number, affichage −20..+20 dB | Avec conversion linéaire existante, 1.0 correspond à +20 dB ; 0.5 à 0 dB. |
| `Output`, variante 2 | number, affichage −40..+40 dB | 0.5 correspond à 0 dB, sans préjuger du niveau réel. |

Le schéma identique des deux objets ne signifie pas contenu identique.
Par rapport au catalogue 5.1 archivé, ces valeurs ajoutent notamment les seconds
côtés, `Doubling`, `DoubleMode`, `CalibrateInput` et `OutputMode` ; l'ancien champ
`Normalize` est absent. Aucun alias `Normalize` → `OutputMode` ni équivalence
de conversion n'est introduit. Le catalogue historique n'est pas remplacé.

## Scènes 6 et 8 : configuration lue, gestes inconnus

`ModeNew6=2`, `SceneNumberOfStates6=1`, libellé `SCENE 6`.
`ModeNew8=2`, `SceneNumberOfStates8=2`, libellé `Scene 8`, `SceneState8=0`.
Les valeurs de mode 0/1/2 sont interprétées selon le contrat éditeur déjà archivé
comme NO CHANGE/ON/OFF ; cela ne prouve pas leur exécution dans ce rig.

| Bloc | Scène 6 | Scène 8, état 1 | Scène 8, état 2 |
| --- | --- | --- | --- |
| Amp, slot6 | OFF (`2`) | ON (`1`) | OFF (`2`) |
| Cab, slot7 | OFF (`2`) | ON (`1`) | OFF (`2`) |
| NAM, slot8 | ON (`1`) | OFF (`2`) | ON (`1`) |
| Cab 2, slot9 | ON (`1`) | OFF (`2`) | NO CHANGE (`0`) |
| NAM 2, slot2 ; Reverb11 ; Delay12 | NO CHANGE | NO CHANGE | NO CHANGE |
| Presets des blocs chargés | tous `No Preset` | tous `No Preset` | NAM8 : `Fender twin rver` ; autres `No Preset` |
| Couleur de scène | `MacroColour6=1` | `MacroColour8=1` | `State2MacroColour8=2` |

Les modes des autres slots sont 0. Path, Doubling et Ext Amp des trois colonnes
sont 0 ; MIDIOut est vide. Les captures ne prouvent ni envoi MIDI ni action sur
une sortie externe. `LastScene=-1`, `LastSceneState=0`, `SceneActive8=false` et
`FootSwitchOn8=true` restent des indicateurs lus, sans causalité d'un appui déduite.
La position physique et la banque de ces assignations ne sont pas établies.

Pour la scène 6, les 14 modes sont exactement
`[0,0,0,0,0,2,2,1,1,0,0,0,0,0]`. Les 14 modes de son état 2 sont 0 ; cet état
n'est pas activé (`SceneNumberOfStates6=1`). `Module6="Cab"` et
`Operation6="On"` subsistent dans l'assignation, avec `ModeNew6=2` : ils ne sont
pas transformés en commande supplémentaire. Aucune propriété de rappel
`Snapshot` n'est exposée dans la métadonnée FootSwitch archivée, et le bundle ne
contient aucun `SceneSnapshot` ; cela ne démontre pas l'absence universelle
d'effets internes. Les réglages de rig et les autres assignations/utilitaires
restent des invariants à comparer. Seul un appui court puis relâché pourrait
être inclus dans le futur essai, sans maintien ni second appui.

Deux limites concrètes interdisent de réduire la scène 8 à un simple test de bypass :

- L'état 2 rappelle un preset NAM dont le contenu et les effets indirects restent
  inconnus. Le nom courant identique du bloc ne prouve pas l'égalité des réglages.
- Cab2 est NO CHANGE dans cet état. Depuis l'état 1, qui éteint Cab2, un rappel
  de l'état 2 ne promet donc pas de rallumer Cab2. Depuis la scène 6, qui allume
  Cab2, la conservation serait différente. L'historique du jeu compte.

## Proposition initiale à 17:42 UTC, remplacée par l'actualisation ci-dessous

La configuration existante évite de créer un second état pour les besoins de
l'étude. **Aucun appel `createNewSceneState` n'est proposé sur ce rig modifié.**
La prochaine étape musicale la plus simple serait une écoute courte du son
courant, puis **un seul rappel de la scène 6 existante**, après identification
humaine de son accès et revue/autorisation propres. Cette proposition ne constitue
ni une consigne d'appui ni une autorisation.
Le libellé exact **SCENE 6**, confirmé unique sur la page affichée, peut identifier
l'accès sans imposer un indice physique supposé. Tant que ce repérage manque,
l'aperçu demeure non exécutable.

La cible nominale serait exactement les quatre bypass
`Amp.On=false`, `Cab.On=false`, `Neural_Amp_Modeler.On=true`, `Cab_2.On=true`.
Elle utilise le fichier déjà référencé, sans rappel de preset de scène, sans
réglage, création, sauvegarde ou chargement logiciel. Les autres paramètres
resteraient comparés intégralement. Le niveau peut changer : l'entrée NAM est
actuellement réglée à +20 dB et le mode de sortie à Normalize ; aucun niveau
égal entre les deux sons n'est présumé. Le futur plan demandera un volume
d'écoute bas et l'arrêt immédiat en cas d'inconfort, sans changement logiciel
du gain ou du volume.

Un futur plan pourrait borner cette observation à un appui et quatre captures
complètes (deux avant, deux après), sans retry ni retour automatique. Ce montage
requiert 19 GET par capture dans l'état observé, soit 76 GET nominaux ; un plafond
de 104 couvre quatre captures à 26 GET si la chaîne diverge. Délais, garde
`dirty=true` inchangée avant l'appui, enveloppe exacte des indicateurs de scène,
état final et arrêt sur écart restent à fixer dans ce plan. Le résultat sonore
serait un constat qualitatif avec guitare et monitoring, pas une mesure de
latence, d'égalité de niveau ou une qualification NAM générale.

Le retour via scène 8 n'est pas ajouté implicitement : son alternance et le
preset de l'état 2 demandent une portée distincte. Aucun essai n'est lancé par
ce document, et aucun état modifié n'est sauvegardé ou abandonné.

## Apport pour J7

Deux instances NAM 5.2 et leurs métadonnées complètes sont maintenant observées ;
un second état de scène et une référence de preset y sont effectivement
configurés. Les captures deviennent des fixtures de lecture concrètes pour le
futur raccordement. Elles ne qualifient ni chargement de fichier, contenu de
preset, alternance, Doubling, persistance, audio ni création logicielle de scène.
Tous les indicateurs de qualification globale restent faux.

Le [rapport structuré local](../output/headrush-workbench/continuation-20261019/nam-observations.json)
conserve les empreintes des six fichiers sources, les valeurs des deux instances,
les deux états des scènes 6/8 et la proposition d'observation non autorisée.

## Actualisation à 17:55 UTC : nouveau départ, archives conservées

La paire [avant](../output/headrush-workbench/continuation-20261019/scene6-inputs/state-before.json)
et [après](../output/headrush-workbench/continuation-20261019/scene6-inputs/state-after.json)
encadre les métadonnées FootSwitch : **41 GET, zéro mutation**, états concordants
hors date/CPU, empreinte stable
`12e4cfde9932ad7184004d17d36bb5790daa964c68d833380fe4af7cb99c0703`.
Ces captures remplacent le départ proposé, pas les observations historiques.
Leur écart avec 17:42 est réel ; son origine n'est pas déduite des captures.

- NAM2 au slot 2 référence maintenant `Neural Amp Modeler/User/EVH5150IIIRed.nam`,
  `FileMissing=""`, et reste ON.
- IR (1024) occupe maintenant le slot 3, ON, avec
  `Impulse Responses/User/EVH5150III412.wav`.
- Les deux instances NAM ont `LightMode=true`, libellé Lite dans la métadonnée.
- Amp6 et Cab7 sont déjà OFF. NAM8 et Cab2 sont toujours OFF.

SCENE 6 conserve les quatre cibles de bypass, mais seulement **deux transitions**
sont attendues depuis ce nouveau départ : NAM8 et Cab2 passent ON. Amp6 et Cab7
restent OFF ; NAM2 et IR restent ON et leurs paramètres sont invariants.
Il ne s'agit donc plus d'une comparaison Amp/Cab contre NAM/Cab2. Le niveau
résultant n'est pas établi ; l'entrée NAM8 reste à +20 dB.
Les chemins renseignés ne prouvent toujours ni les octets ni le rôle des fichiers.

L'utilisateur autorise l'emploi de Test nam et confirme voir **SCENE 6**.
La sauvegarde/export de cet état n'est pas confirmée ; l'accord final sur un
appui borné n'est pas encore recueilli. Aucun appui n'est demandé à ce stade.
Le futur observateur consignera `dirty` comme booléen aux deux phases, sans
en déduire une sauvegarde ni bloquer sur sa seule variation.

## Observateur local d'un appui existant

Le module [existing_scene_observation.py](../src/fretwise/rig_research/existing_scene_observation.py)
implémente un parcours distinct de l'application RAM. Il ne crée ni ne modifie
les scènes : `prepare_existing_scene_observation` épingle deux captures, trois
métadonnées et les sources ; `start_existing_scene_observation` vérifie l'accord
exact, réserve la tentative et relit deux états ; `finish_existing_scene_observation`
consomme le rapport humain avant les deux lectures finales. Son lecteur n'expose
que des GET, avec un plafond de 104 requêtes pour quatre captures et un délai
de 60 secondes par phase. Une requête déjà bloquée peut dépasser ce délai de son
timeout de quatre secondes ; son résultat n'est alors pas admis.

L'accord porte sur le hash du plan, le scope `existing_scene_single_observation`,
un opérateur, la sauvegarde confirmée, un appui unique à faible volume et le
libellé physique confirmé. Le libellé SCENE 6 doit être unique dans les dix
assignations lues. Le rapport précise le libellé, le nombre d'appuis, leur durée
courte, le relâchement, le volume faible et le constat libre. `reportedPressCount`
conserve le nombre déclaré même si le rapport est refusé ; `gestures` compte
les rapports d'appui admis, pas une mesure physique du nombre réel de pressions.

Tous les paramètres restent invariants sauf les quatre cibles `On`, les vingt
booléens `SceneActive`/`FootSwitchOn`, `LastScene` dans {-1, 5}, et `dirty` booléen.
Les deux captures finales doivent être identiques hors dirty/date/CPU, y compris
les voyants et LastScene. Tous les `FootswitchHeld` restent faux ; `LastSceneState`
et les dix `SceneState` restent zéro. `parametersObserved` distingue les valeurs
relues de `sceneAttributionCorroborated`, qui exige LastScene=5 dans les deux
captures. Aucun voyant n'est supposé exclusif ni preuve du son.

Un écart ou une lecture incomplète termine sur `unknown`, sans répétition ni
compensation. Un marqueur durable empêche de consommer deux fois le rapport.
Le mode fixture ne reçoit jamais de qualification matérielle ; même un essai
réel réussi laisse les quatre qualifications globales false. Seules les
observations bornées et le compte rendu sonore séparé peuvent être revendiqués.

## Essai réel terminé à 18:13:49 UTC

Après accord groupé sur le plan et confirmation de sauvegarde/export, un seul
appui court est demandé. Le rapport utilisateur est conservé tel quel :
« fait relaché son changé car il a actvé NAM aussi ». Quatre captures et 80 GET
composent l'essai, avec zéro mutation logicielle, sauvegarde ou chargement.
La version exécutée est `7e3e278d`, source SHA256
`3c4bb64d5600bbb78cef2ae77a3499905ead7f52061048ef460ab976bdfcf286`.

| Observation | Avant (deux lectures) | Après (deux lectures) |
| --- | --- | --- |
| Amp6 / Cab7 | OFF / OFF | OFF / OFF |
| NAM Fender8 / Cab2 | OFF / OFF | ON / ON |
| NAM EVH2 / IR3 | ON / ON | ON / ON |
| LastScene / LastSceneState | -1 / 0 | 5 / 0 |
| SceneActive6 / FootSwitchOn6 | false / false | true / false |
| dirty | true / true | true / true |
| CPU, mesures ponctuelles | 43 %, 41 % | 60 %, 68 % |

Les autres paramètres, modèles/fichiers sélectionnés, presets, routage et
assignations restent identiques ; les deux captures finales concordent hors
dirty/date/CPU. L'état observé et l'attribution à SCENE 6 sont corroborés.
Le voyant FootSwitchOn6 reste false alors que la scène est active : il ne permet
pas à lui seul de déterminer l'activation de la scène.

Les deux instances NAM sont ON et portent le libellé Lite, sans preuve nouvelle
sur leurs fichiers ou leur calibration. La CPU n'est ni une mesure de pic ni
un budget soutenu ou un coût isolé des NAM. Le son changé est rapporté ; aucune
absence de clic, coupure, retard ou inconfort n'est déduite. Ni égalité de niveau,
ni latence, persistance, Doubling, chargement de fichier ou groupe à deux états
ne sont qualifiés par cet essai.

Le [résultat local](../output/headrush-workbench/continuation-20261019/scene6-observation/result.json)
épingle le journal, l'accord, le compte rendu, le plan et les quatre captures.
Le Core reste dans ce montage après essai ; aucune restauration ou sauvegarde
n'est exécutée. Les qualificatifs globaux restent faux, distincts de cette
observation bornée réussie.
