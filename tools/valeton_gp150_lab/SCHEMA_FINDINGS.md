# Schéma des effets GP-150 : preuves et codec de lecture

Recherche du 22 octobre 2026 sur Suite 2.1.0 / firmware 1.1.1 et le corpus
`capture_01` de 218 fichiers. Aucun nouveau pilotage de la Suite ou du pédalier
n'est effectué par cette recherche. Rapport détaillé et sorties AOT locaux :
`reports/capture_02_schema_research.md`.

Le résultat est un décodeur des effets et un codec de reconstruction du bloc
en mémoire. Il ne qualifie pas la création arbitraire de rigs ou le remplacement
d'un modèle. Les blocs non étudiés restent opaques.

## Disposition corroborée

Offsets absolus, origine zéro. Le bloc `DataCommPresetfx` occupe `[116:948]`,
soit 832 octets : en-tête de 4 octets, ordre de 12 octets, 12 entrées de 68 octets.

| Position | Taille | Lecture |
| --- | ---: | --- |
| 116 | 2 | Marqueur uint16 LE `0x3030` |
| 118 | 2 | Longueur uint16 LE 828 |
| 120 | 12 | Tableau `fxSlot`, ordre de chaîne |
| `132 + 68*i` | 68 | Entrée `FxMode` pour l'indice de module `i`, de 0 à 11 |

Dans chaque entrée :

| Offset relatif | Taille | Lecture / preuve |
| ---: | ---: | --- |
| 0 | 2 | `fxEn`, uint16 LE ; 0/1 dans les 2616 entrées natives |
| 2 | 2 | Second uint16 LE, champ associé au nom fournisseur `fxmoduleInvialid` ; toujours zéro dans le corpus, sens et polarité non qualifiés |
| 4 | 4 | `fxUID`, uint32 LE |
| 8 | 60 | `fxParaVal`, **15 float32 LE**, sans compteur variable dans cette entrée |

Le sérialiseur `FxMode.toBytes` à `0x545428` écrit les deux mots de 16 bits
séparément (`0x54547A`, `0x545494`), l'UID à `0x5454A2`, puis boucle quinze
fois avec conversion float32 et écriture à `0x54554E`–`0x545556`.
Le parseur `FxMode.fromBytes`, `0x66D2AC`, lit les mêmes offsets et quinze
float32. Les noms de champs proviennent de `FxMode.toJson`, `0x542FBC`.

**Rectification de l'observation initiale :** lire quatre octets pour l'activation
donnait les bons nombres uniquement parce que le second mot est nul partout.
Ce n'est pas un champ d'activation uint32 général. Une modification du premier
mot doit préserver les deux octets suivants.

## Ordre et modules

Les indices d'entrée correspondent aux modules du catalogue installé :

| i | Module | Offset entrée | Offset UID | Premier paramètre |
| ---: | --- | ---: | ---: | ---: |
| 0 | PRE | 132 | 136 | 140 |
| 1 | WAH | 200 | 204 | 208 |
| 2 | DST | 268 | 272 | 276 |
| 3 | N->S | 336 | 340 | 344 |
| 4 | AMP | 404 | 408 | 412 |
| 5 | NR | 472 | 476 | 480 |
| 6 | CAB | 540 | 544 | 548 |
| 7 | EQ | 608 | 612 | 616 |
| 8 | MOD | 676 | 680 | 684 |
| 9 | DLY | 744 | 748 | 752 |
| 10 | RVB | 812 | 816 | 820 |
| 11 | VOL | 880 | 884 | 888 |

Les 218 tableaux d'ordre sont des permutations de 0 à 11, avec sept ordres
distincts. L'ordre de base est `[5,0,1,2,3,4,6,7,8,9,10,11]`. Les entrées
d'effets gardent leur position de module, même pour les presets dont l'ordre
diffère. `swapEffect` (`0x8259E8`) et `insertEffect` (`0x825DF0`) modifient
la liste d'ordre stockée au champ objet `+0x17`, distincte de la liste des effets
au champ `+0x1F`. Aucun essai contrôlé de permutation arbitraire n'a été réalisé.

## Jointure catalogue, paramètres et inconnues

Sur **2616 entrées**, tous les UID natifs trouvent au moins un `fxid` dans le
module de même `moduleId` que l'indice d'entrée : 2400 correspondances uniques
et 216 correspondances ambiguës. Ces dernières viennent du doublon `None`
dans N->S, UID `0x06000003`. Le décodeur conserve chaque candidat ; il ne choisit
pas le premier arbitrairement. La jointure porte sur **(module, UID)**,
pas sur l'UID seul ni sur une position dans la chaîne.

`Module150Provider.getAlgsByModuleIdAndFxId` (`0x543098`) contient deux recherches
successives dans le modèle du catalogue, cohérentes avec cette jointure ; les
prédicats des closures n'ont pas été reconstruits ici. Les indices de module et
les UID d'algorithme restent deux identifiants distincts.

Exemples recoupés avec les captures et le catalogue :

| Module | Modèle catalogue | UID natif | Paramètres identifiés |
| --- | --- | --- | --- |
| AMP | `Tweedy`, titre `Tweed Lux` | `0x07000001` à 408 | Gain/Tone/Volume : indices 0/1/2, offsets 412/416/420 |
| DLY | `Digital Delay S` | `0x0B00001F` à 748 | Time : index 1, offset 756 ; Sync : index 6 |
| CAB | `TWD LUX 1x12` | `0x1A0000E0` à 544 | Volume/Low Cut/High Cut/Precision : indices 1/5/6/7 |

**`algId` n'est pas le rang dans la liste JSON.** 64 variantes du catalogue
ont des indices dispersés. L'offset candidat est `140 + 68*i + 4*algId`.
Cette liaison est corroborée par les captures de Gain, Tone et Time et par les
valeurs CAB ; elle ne qualifie pas toutes les conversions d'affichage.

Les 15 mots sont toujours conservés. Le catalogue utilise des `algId` jusqu'à
9, mais **790 valeurs natives non nulles occupent des positions non exposées
par le catalogue du modèle courant**. Elles peuvent refléter des champs internes
ou un état antérieur ; leur origine n'est pas déterminée. Les remettre à zéro
ou reconstruire uniquement la liste visible perdrait des données. Les positions
10 à 14 sont nulles dans ce corpus, sans règle générale imposée par le codec.

Les bornes du catalogue ne constituent pas un validateur universel :
`072-Clean SYNC.prst`, DLY `Pure` / UID `0x0B000000`, contient Time = 6 à
l'indice 1 alors que la plage nominale est 20–4000 ms. Son indice Sync 3 vaut 1
et le catalogue relie Time à cet indice via `sync: "3"`. L'unité et les valeurs
de Time dépendent donc du mode ; la table de conversion n'est pas reconstruite.

## Informations de preset et nom

Le bloc `DataCommPresetInfo` commence à 32 et occupe 84 octets. Les adresses
de sérialisation `0x5455D4`, parsing `0x66D568` et JSON `0x5276BC` étayent :

| Offset absolu | Taille | Champ fournisseur / observation |
| ---: | ---: | --- |
| 36 | 2 | `presetBpm`, lecture signée LE ; 120 ou 122 dans le corpus |
| 38 | 2 | `patchVol`, lecture signée LE ; 30, 40, 50, 55 ou 65 |
| 40 | 2 | `currentMode`, uint16 LE ; zéro dans le corpus |
| 42 | 2 | `presetNam`, uint16 LE ; 0 ou 1, sens non qualifié |
| 44 | 16 | `presetName`, zone de 16 octets |
| 60 | 16 | `authorName`, vide dans les 218 fichiers |
| 76 | 40 | `presetNotes`, vide dans les 218 fichiers |

Les helpers `writeString` (`0x545740`) et `readString` (`0x66D8F0`) utilisent
UTF-8 ; lecture bornée et arrêt au premier NUL, écriture bornée en **octets**.
Les noms natifs observés occupent 6 à 13 octets. Une zone de 16 octets n'est
pas la preuve d'une limite UI à 16 caractères ni d'un nom Unicode importable.
Les captures contrôlées du labo restent des noms ASCII de 7 ou 8 octets.

## API et validation du codec

- `decode_effects(data, catalogue=None)` : décodage brut de 1128 octets ; pas
  de contrôle CRC implicite. Conserve source complète, bloc, ordre, deux mots
  de statut, UID, tous les mots de paramètres et document catalogue optionnel.
- `inspect_effects(path, catalog_path=None)` : lectures bornées, profil PRST et
  CRC exigés, catalogue analysé par le parseur JSON strict existant, identités
  SHA-256 attachées. Aucun accès matériel ou écriture de source.
- `rebuild_effects_block(report)` : recompose les 832 octets depuis les entiers
  décodés, pas depuis une copie `raw_hex`. Pas d'enveloppe, de CRC ni de fichier
  preset généré. Les valeurs flottantes affichées ne remplacent jamais les bits.

NaN et infinis sont représentés par `value: null`, classification explicite et
`raw_u32` intact. Cela permet un rapport JSON strict et préserve les payloads
NaN ainsi que le zéro négatif lors de la reconstruction.

Résultats : **24 tests synthétiques**, reconstruction byte-identique des
**218 blocs natifs**, sources relues inchangées ; revue croisée sans blocage.
Vérification globale à cette étape : Ruff conforme, mypy strict sur 12 fichiers,
**211 tests réussis et 1 ignoré**. Les contrôles de paramètres, ressources,
scènes et comportement matériel restent séparés du codec binaire.
