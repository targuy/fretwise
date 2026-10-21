# HeadRush Core — API HTTP locale : la surface réellement exercée

> Relevé du 21 octobre 2026, établi en lisant le code et les journaux d'opérations,
> pas la documentation d'intention. Complète la carte d'objets de
> [headrush_core.md](headrush_core.md) §4 et corrige une affirmation trop prudente :
> **les écritures de pédalier ne sont pas une inconnue, elles sont routinières.**
>
> Le manuel constructeur ([faits et pages](headrush_manual_5_2.md)) décrit l'écran
> tactile ; ce document décrit ce que FretWise et ses scripts d'opérateur ont
> effectivement envoyé sur le réseau, avec les dates et les volumes.

## 1. Points d'entrée

Aucune authentification. Pas de WebSocket dans le code : tout passe par `urllib`.

| Verbe et chemin | Usage | Où |
|---|---|---|
| `GET /api/v1/subtree/<path>` | méta + valeurs d'un sous-arbre entier | `catalog.build_catalog`, snapshots de campagne |
| `GET /api/v1/object-meta/<path>` | type, bornes, `x-options` d'un objet | `catalog`, `compatibility`, `file_inventory` |
| `GET /api/v1/object-properties/<path>` | valeurs courantes | partout |
| `PUT /api/v1/object-properties/<path>` | écriture de propriétés | `pusher`, `native_application`, scripts de campagne |
| `POST /api/v1/object-method/<path>/<m>` | appel de méthode, corps `{"arguments": [...]}`, réponse `{"methodReturnValue": …}` | `pusher`, `qualification`, campagnes |
| `GET /files/<chemin>` | fichiers statiques servis par l'appareil | `client.file`, images de blocs |

`client.CoreClient` **n'expose aucun PUT** et refuse toute méthode hors de
`PURE_METHODS`. L'écriture vit dans `CoreWriteClient` et dans les adaptateurs
bornés (`CoreSceneTrialTransport`, `CoreNativeApplicationTransport`), de sorte
qu'un module typé `DeviceTransport` est statiquement incapable d'écrire.

## 2. Méthodes appelées, et ce qu'elles rendent

| Objet et méthode | Arguments observés | Retour | Exercée par |
|---|---|---|---|
| `Rigs.loadRigConfirm` | `[guid, ""]` | booléen | `provision`, `qualification`, `scene_transport`, campagnes (18 + 18 + 14 appels) |
| `Rigs.saveRig` | `[]` | booléen | `pusher`, campagnes (16 + 12 + 11) |
| `Rigs.saveRigAs` | `["#MAM FenderDRRIClean", 9]` | booléen | `pusher.promote_loaded_rig`, campagnes (16 + 11 + 12) |
| `Rigs.makeNewRigConfirm` | `[-1]` | booléen | **campagnes seulement** (16 + 11 + 11) |
| `Chain.setModuleTypeInternal` | `[slot0, typeId]` — **slot 0-indexé** | — | `plan`/`pusher`, campagnes (79 + 56 + 53) |
| `Blocks.loadBlockPreset` | `["Amp", "+64 Black Lux Vib", 0]` | booléen | **campagne mam-bank seulement, 22 appels, tous `true`** |
| `FileAccess.ls` | `[path, fileType]` | liste de noms | `file_inventory` (lecture seule) |
| lectures pures | `categoryBlocks`, `categoryBlocksFlags`, `categoryOfBlock`, `blockPresets`, `getSetlist`, `numSetlistsContainingRig`, `getSortMode`, `getSortIsAscending`, `canSaveNewRig` | — | `PURE_METHODS` de `client.py` |

Deux méthodes utilisées par les campagnes **manquent au code produit** :

- **`makeNewRigConfirm(-1)`** crée un rig vide. La campagne enchaîne
  `makeNewRigConfirm` → configuration → `saveRigAs`, alors que `provision.py`
  charge le bac à sable `#FW - SCRATCH` puis `saveRigAs`. Le chemin de campagne ne
  dépend d'aucun rig fait main préexistant ; celui du produit survit à un appareil
  sans bac à sable, mais pas à sa suppression. À arbitrer, pas à trancher ici.
- **`loadBlockPreset(bloc, preset, index)`** charge un preset de bloc. 22 appels
  réels, tous acquittés `true`. Le lot L6 la présentait comme à qualifier : le
  chargement l'est désormais. Reste inconnu le **rappel par une scène**, qui passe
  par la propriété `Scene{N}Slot{M}Preset` et non par cette méthode.

## 3. Propriétés écrites, avec leurs volumes réels

Relevé des trois journaux `operations.jsonl` des campagnes d'opérateur, qui
enregistrent chaque mutation en `intent` puis `returned` :

| Objet | Propriétés | foot-bank 20 oct | mam-bank 20 oct | nam-bank 19 oct |
|---|---|---|---|---|
| `Patch/<Bloc>` | paramètres, dont **`LoadedClone`** et **`IR`** | 31 + 31 + 14… | 12 + 8… | 23 + 23 + 8… |
| `Patch/Chain` | `Routing`, `RigIsStereo`, `Tails` | 17 | 11 | 13 |
| `Patch/Input`, `Patch/Output` | niveaux, `RigVolume` | 17 + 33 | 11 + 22 | 12 + 20 |
| `API/Rigs` | `loadedProgMIDICC` | 16 | — | — |
| **`Engine/FootSwitch`** | **`Module{N}`, `Operation{N}`, `ModeNew{N}`** | 0 | **102** | 0 |

Totaux : **344, 333 et 225 mutations**, chacune suivie d'une relecture par
`core_ops.put`, qui compare les clés écrites aux valeurs relues.

## 4. Les écritures de pédalier, en détail

### 4.1 Assignations Latch — 102 écritures vérifiées, 20 octobre

La campagne `mam-bank` a programmé, sur 11 rigs, **34 assignations** en mode
Latch, à raison de trois propriétés chacune :

```json
{"Module1": "C2 Chorus"}
{"Operation1": "On"}
{"ModeNew1": 0}
```

Indices touchés : 1 à 4. `ModeNew = 0` correspond à `Latch`, conformément à
l'énumération `Toggle`/`Hold`/`Scene` de la métadonnée. Le bloc est désigné **par
son nom** dans `Module{N}` et son paramètre par `Operation{N}` — c'est bien la
mécanique du manuel p. 32, « any switch-based parameters … regardless of their
location in the signal chain ». 102 intentions, 102 retours, zéro échec.

### 4.2 Scènes — une écriture réelle, 14 octobre

L'essai de scènes v2 (journal `9b7eddc0…`, 3 PUT, 1 chargement, 0 geste) a envoyé
**un** PUT sur `/Evil/Engine/FootSwitch`. Diff des deux relectures qui l'encadrent
(`observation-026.json` → `observation-030.json`) :

| Propriété | Avant | Après |
|---|---|---|
| `ModeNew1`, `ModeNew2` | `0` | `2` — mode `Scene` |
| `Scene1_3_Mode` | `0` | `2` — slot 3 **Off** |
| `Scene2_3_Mode` | `0` | `1` — slot 3 **On** |
| `UserFootSwitchText1` / `2` | `''` | `FW QA OFF` / `FW QA ON` |
| `FootSwitchText1` / `2` | `''` | idem — **dérivé par l'appareil** |
| `FootSwitchColour1` / `2` | `-1` | `1` — **dérivé par l'appareil** |
| `dirty` | `false` | `true` |
| `cpuPercent` | 33,0 | 38,0 |

L'écriture a donc **abouti** : deux scènes à un état, en mode `Scene`, ciblant le
bypass du slot 3, nommées, sur les assignations 1 et 2. Le moteur a pourtant
conclu `configuration_or_readback_failed` et `state=unknown`.

**La cause est son contrat de relecture, pas l'appareil.** L'état final attendu
ne prévoyait pas les propriétés que l'appareil dérive tout seul : `FootSwitchText`
recopié depuis `UserFootSwitchText`, la couleur passée de `-1` à `1`, `dirty` et
la CPU. Un contrat exigeant l'égalité stricte échoue sur un succès.
`native_application.py` encode déjà la leçon — « les quatre libellés/couleurs
publiés sont relus, pas écrits » — et `core_ops.put`, qui ne compare que les clés
écrites, a réussi 102 fois là où le moteur strict s'est arrêté.

### 4.3 Ce que cela change pour le lot L4

Le compilateur de scènes n'a pas à **découvrir** l'écriture : elle est faite, des
deux manières. Son travail réel est le **contrat de relecture** :

1. comparer les clés écrites, et traiter séparément les propriétés dérivées
   (`FootSwitchText{N}`, `FootSwitchColour{N}`) comme observées et non écrites ;
2. placer `dirty` et la CPU hors de la comparaison, en observations ;
3. refuser sur toute **autre** différence, c'est-à-dire tout ce qui n'était ni
   écrit ni connu comme dérivé.

C'est précisément l'enveloppe que `native_application` applique déjà au couple
7/8. Le généraliser à un N quelconque et à des slots quelconques devient un
travail de contrat, pas une expérience matérielle à inventer.

### 4.4 État logiciel après correction de l'audit du 21 octobre 2026

Le chemin courant `plan` → `pusher` généralise désormais ce contrat aux scènes
de bypass à un état. Il valide la configuration native complète, compare les
assignations existantes au manifeste local `sceneProperties` pour les modifier
ou les supprimer, puis refuse toute différence hors écritures prévues et
observations explicitement admises. Une scène manuelle identique n'est pas
adoptée comme propriété de FretWise.

`saveRig`, `saveRigAs` et `loadRigConfirm` doivent acquitter strictement `true`.
Après sauvegarde, le code demande un rechargement du même GUID puis contrôle
chaîne, paramètres, fichiers, scènes et assignations préservées. Le GUID attendu
est revérifié aux frontières des opérations ; lecture et mutation restent deux
appels distincts, sans garantie de transaction dans cette API.

Ces contrôles ont été exercés sur transports factices. Ils n'ajoutent aucune
preuve matérielle à celles citées plus haut : persistance réelle après
rechargement, rappel au pied, ordre des banques et résultat audio restent à
qualifier. Détail : [journal de l'audit](headrush_implementation_status.md).

## 5. Ce qui reste réellement inconnu

Court, maintenant que la surface est cartographiée :

- **`createNewSceneState(int, int)`** : jamais appelée. Le second état d'une
  assignation est une fonction officielle du manuel (p. 33), mais son
  initialisation par l'API, la portée du second argument et l'ordre de publication
  avec `SceneNumberOfStates{N}=2` n'ont aucune preuve.
- **`Scene{N}Slot{M}Preset`**, `Doubling` et `Path` d'une scène : jamais écrits.
  `loadBlockPreset` prouve le chargement d'un preset, pas son rappel par une scène.
- **Rappel direct de l'état 2** et mémoire de l'alternance après un autre rappel.
- **Correspondance des index 1..10 avec les banques A/B** : le manuel dit « deux
  banques de cinq » (p. 32), la SCENE 6 a été observée en banque B, mais l'ordre
  exact reste une déduction.
- **Charge DSP soutenue et transitions audio mesurées.** Les sauts de CPU relevés
  (33 → 38 % après une écriture de scènes ; 43/41 → 60/68 % après le rappel de la
  SCENE 6) sont ponctuels.
- **`dirty` ne prouve aucune sauvegarde**, et `FootSwitchOn{N}` ne vaut pas
  « scène active » : la SCENE 6 du 19 octobre était active avec
  `FootSwitchOn6 = false`.

## 6. Limite d'admission des preuves citées ici

Seule la campagne `foot-bank-20261020` est **admise** par ses octets
(`data/devices/headrush-core/campaigns/foot-bank-20261020.json`, 147 fichiers
vérifiés). Les journaux `mam-bank-20261020` et `nam-bank-20261019`, dont viennent
les 102 écritures de pédalier et les 22 `loadBlockPreset`, **ne sont pas encore
admis** : ils sont cités ici comme lecture directe de fichiers non versionnés.
Les admettre par le même mécanisme est un prolongement immédiat du lot L1, et la
condition pour que le lot L4 s'appuie sur eux comme sur des preuves scellées.
