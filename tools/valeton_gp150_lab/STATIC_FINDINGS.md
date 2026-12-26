# Valeton GP-150 - analyse statique et confrontation aux exports natifs

Date : 22 octobre 2026. Cette note rapporte des observations sur une copie du
snapshot installé, puis leur confrontation à 218 fichiers natifs : 200 exports
de sauvegarde, 17 captures contrôlées et un réexport après restauration.
L'analyse de fichiers reste en lecture seule, sans charger
ou exécuter un binaire Valeton. La capture via la Suite officielle est une
opération séparée, autorisée par l'utilisateur et pilotée par le chef de capture.
Aucun fichier généré par le labo n'est qualifié pour le pédalier.

## Provenance et reproductibilité

| Élément | Valeur vérifiée |
|---|---|
| Source locale | `C:/Program Files/Valeton Suite/Valeton Suite/data/app.so` |
| Taille | 10 797 984 octets |
| SHA256 du snapshot original et de sa copie | `619abb597e40e4040e0682986a055a7a790038988582dfd5bc4ec08869fdd206` |
| AOTopsy | `1.6.0`, build `49529c27fbfce9b7ac237467033ce244eec18501` |
| Archive Windows amd64 | `5a90bcf27f4aaa281ae393bf3038b6e1e2325386fe61c1a18ed089390983fdc1` |
| Exécutable AOTopsy | `ff79e50eb78ef70223d444b5a57e9f120d41d452d9cfbb8de4a99b653fd1feee` |
| Diagnostic du snapshot | ELF, Dart 3.5.0, x64 Windows, pointeurs non compressés de 8 octets |
| Hash de format Dart | `80a49c7111088100a233b2ae788e1f48` |
| Contexte natif, observation UI du chef de capture | GP-150 sur la page Device ; About `V2.1.0` ; Current firmware `V1.1.1` |

L'installateur utilise les URL fixes de la [release officielle v1.6.0](https://github.com/BroNils/aotopsy/releases/tag/v1.6.0).
Il vérifie le SHA256 de l'archive, celui de `SHA256SUMS.txt`, la présence du
checksum attendu dans ce fichier, puis le SHA256 de l'exécutable extrait.
La signature Sigstore n'a pas été vérifiée ; le manifeste le précise.
La [documentation de cette version](https://github.com/BroNils/aotopsy/blob/v1.6.0/README.md)
et sa [politique de vérification](https://github.com/BroNils/aotopsy/blob/v1.6.0/SECURITY.md)
ont été consultées avant exécution.

Le seul programme tiers exécuté par le runner est cet analyseur épinglé.
Il reçoit une copie locale hashée du snapshot. La copie, les désassemblages,
les pseudocodes et les journaux restent dans `reports/aotopsy/`, ignoré par Git.
Chaque exécution possède `run.json`, `stdout.txt`, `stderr.txt` et les hashes des
sorties. Les versions, commandes, adresses et identités des entrées sont conservées.

Commandes reproductibles depuis la racine FretWise :

```powershell
rtk proxy pixi run --manifest-path tools/valeton_gp150_lab/pixi.toml python tools/valeton_gp150_lab/scripts/install_aotopsy.py
rtk proxy pixi run --manifest-path tools/valeton_gp150_lab/pixi.toml python tools/valeton_gp150_lab/scripts/analyze_aot.py --source "C:/Program Files/Valeton Suite/Valeton Suite/data/app.so" --action doctor
rtk proxy pixi run --manifest-path tools/valeton_gp150_lab/pixi.toml python tools/valeton_gp150_lab/scripts/analyze_aot.py --source "C:/Program Files/Valeton Suite/Valeton Suite/data/app.so" --action disasm --address 0x5441c8
```

Le runner vérifie l'identité de l'original et de la copie avant et après chaque
analyse. Le SHA256 final est identique à celui du tableau. Ses actions sont
limitées à `doctor`, `names`, `find`, `strings`, `decompile`, `disasm`, `callers`.
Les logs sont surveillés avec un seuil de 32 Mio, contrôlé aussi après la sortie
du processus ; le délai maximal est de 300 secondes. `GOMEMLIMIT=2GiB` constitue
une limite mémoire souple du runtime Go, pas une isolation du système.

## Observations propres à la branche GP-150

Le snapshot contient des bibliothèques `model150`, `preset150_utils.dart` et des
méthodes `Device150DataProvider`. Cette branche est distincte des méthodes
`PresetUtils` également présentes. La présence d'un éditeur commun ne prouve pas
que les données GP-180 soient interchangeables avec celles du GP-150.

| Fonction résolue | Adresse virtuelle | Observation |
|---|---|---|
| `Preset150Utils.requestExport` | `0x66870c` | Références `.prst`, décodage `DataCommPresetOp.fromBytes`, écriture de fichier |
| `Preset150Utils.pickePreset` | `0x68dfd8` | Référence à l'extension `prst` |
| `Preset150Utils.importPreset` | `0x694c6c` | Appels `DataCommPresetOp.fromBytes`, `toBytes`, puis `checkPreset` |
| `Preset150Utils.checkPreset` | `0x6969e0` | Appels `getProductName`, `isNotGP150`, contrôle des IR utilisateur |
| `DataCommPreset.getProductName` | `0x697020` | Convertit le champ produit en hexadécimal et utilise les trois premiers caractères après `GP-` |
| `PresetFileStorageHelper.loadPresetFromFile` | `0x694aec` | Lecture d'octets et appel `DataCommPresetOp.fromBytes` |
| `DataCommPresetOp.fromBytes` / `toBytes` | `0x66baa4` / `0x544090` | Enveloppe de preset, marqueur `0x3011` |
| `DataCommPreset.fromBytes` / `toBytes` | `0x66bc68` / `0x5441c8` | Bloc interne, marqueur `0x3010` |
| `DataCommDef.toBytes` | `0x5458ac` | Sous-bloc de 16 octets, marqueur initial `0xffff` |
| `DataCommPresetFsSetting.toBytes` | `0x54467c` | Marqueur `0x3080` et mot de 32 bits à l'offset relatif 4 |

Les noms et références de chaînes sont des sorties de l'analyseur. Les adresses
ci-dessus s'appliquent uniquement au SHA256 indiqué, pas à toutes les versions.

## Structure étayée par les instructions x64

Les pseudocodes produits sont incomplets et comportent des champs non résolus,
des arguments incohérents et des blocs orphelins. Les faits suivants ont été
recoupés avec le désassemblage ciblé, plutôt qu'acceptés depuis le pseudocode.

| Bloc | Offset relatif au bloc | Observation dans le sérialiseur |
|---|---:|---|
| `DataCommPresetOp` | 0 | Entier 16 bits little-endian `0x3011`, soit octets `11 30` |
| `DataCommPresetOp` | 2 et 4 | Deux champs 16 bits, signification métier non établie ici |
| `DataCommPresetOp` | 6 et 7 | Deux octets écrits à zéro |
| `DataCommPresetOp` | 8 | Début du résultat de `DataCommPreset.toBytes` |
| `DataCommPreset` | 0 | Entier 16 bits little-endian `0x3010`, soit octets `10 30` |
| `DataCommPreset` | 2 | Entier 16 bits : taille totale de ce bloc moins 4 |
| `DataCommPreset` | 4 et 6 | Deux champs 16 bits, signification métier non établie ici |
| `DataCommPreset` | 8 | Début de la concaténation des sous-blocs |

Le sérialiseur `DataCommPreset` appelle, dans l'ordre : `DataCommDef`,
`DataCommPresetInfo`, `DataCommPresetfx`, `DataCommPresetQuickKnob`,
`DataCommPresetExpCtrl`, `PresetChangeStruct`, `DataCommPresetFsSetting`.

Le parseur donne les tailles suivantes : 16, 84, 832, 16, 116, 8 et 40 octets.
Avec les deux en-têtes de 8 octets, elles suggéraient **1128 octets**. Les
200 exports natifs de `samples/capture_01/backup/` mesurent maintenant tous
1128 octets et corroborent les positions suivantes :

| Sous-bloc | Offset absolu | Taille totale | Marqueur uint16 LE | Longueur stockée |
| --- | ---: | ---: | --- | ---: |
| `DataCommDef` | 16 | 16 | `0xffff` | 12 |
| `DataCommPresetInfo` | 32 | 84 | `0x3020` | 80 |
| `DataCommPresetfx` | 116 | 832 | `0x3030` | 828 |
| `DataCommPresetQuickKnob` | 948 | 16 | `0x3050` | 12 |
| `DataCommPresetExpCtrl` | 964 | 116 | `0x3060` | 112 |
| `PresetChangeStruct` | 1080 | 8 | `0x3070` | 4 |
| `DataCommPresetFsSetting` | 1088 | 40 | `0x3080` | 36 |

Chaque sous-bloc stocke sa taille moins 4 ; la concaténation atteint exactement
la fin du fichier. Les champs internes, leur sens, leurs plages et les variantes
de version restent à qualifier.

### Longueurs : différence native à conserver

L'enveloppe native porte 1124 à l'offset 2, soit taille du fichier moins 4.
Le bloc interne commence à l'offset 8 et mesure 1120 octets. Son champ de
longueur, à l'offset absolu 10, vaut **1112**, soit taille interne **moins 8**.
Le sérialiseur observé écrit pourtant taille interne **moins 4**
(`0x5442FC`–`0x544304`), ce qui donnerait 1116 pour la même taille.

Cette divergence est un résultat à préserver, pas un champ à corriger.
`requestExport` semble écrire les octets reçus sans passer par `toBytes` ;
cela pourrait expliquer la différence, mais le parcours n'a pas été instrumenté.
Le profil natif du validateur doit s'appuyer sur 1112. Une valeur 1116 ne devient
pas un export qualifié parce qu'une instruction du sérialiseur la suggère.

### Produit et slot

Le champ natif à l'offset 12 vaut `0x1500` en uint16 LE. Dans
`getProductName`, lecture du champ à `0x69705B`, radix 16 à `0x697077`, puis
préfixe `GP-` et trois premiers caractères : `0x1500` devient `GP-150`.
Cela corrobore l'identité du produit, sans prouver version firmware ou modèle
d'un fichier qui ne partage pas ces valeurs.

Le champ uint16 LE à l'offset 4 parcourt 0 à 199 et correspond au numéro externe
001 à 200 moins 1. Le parcours `importPreset` remplace le champ de slot avant
resérialisation (`0x695076`), corroborant cette interprétation. Les octets 6 et 7
sont distincts, à zéro ; le champ slot n'est pas assimilé à un uint32 général.

### Activation contrôlée et champ du bloc footswitch

Les captures de base et `12_amp_disabled` diffèrent uniquement aux octets 14,
15, 404 et 1092. Le contrôle AMP OFF fait passer le uint32 LE à 404 de 1 à 0
et le uint32 LE à 1092 de `0x0A10` à `0x0A00`, avec CRC concordant dans les
deux fichiers. Les identités SHA-256 et limites sont détaillées dans `FORMAT.md`
et `reports/capture_01_variants_qa.md`.

Une vérification indépendante sur 218 fichiers, les 200 sauvegardes et les
captures 01 à 18, retrouve la même relation pour les 12 entrées : le bit `i`
du mot à 1092 égale le uint32 LE à `132 + 68*i`, tous ces états valant 0 ou 1.
Les 41 masques distincts du corpus respectent cette relation. Le changement
contrôlé corrobore particulièrement AMP à l'indice 4 ; les autres entrées
n'ont pas chacune fait l'objet d'une bascule isolée.

Le désassemblage ciblé de `DataCommPresetFsSetting.toBytes` corrobore le
stockage, sans suffire à prouver cette sémantique : `0x5446B4`–`0x5446B9`
écrit le marqueur `0x3080`, puis `0x5446CC`–`0x5446E8` extrait un champ
d'objet et écrit ses 32 bits à l'offset relatif 4. Ce sous-bloc commençant à
1088 dans les exports, il s'agit bien de l'offset absolu 1092. Aucun chemin de
calcul de ce champ à partir des 12 états n'a été démontré statiquement ici.

Le sens complet des réglages de scène/footswitch et la priorité entre les
deux représentations en cas de désaccord restent inconnus. Aucune règle
d'écriture universelle n'est déduite de cette corrélation ; modifier uniquement
l'état AMP produirait un fichier différent de tous les couples natifs observés.

Les autres captures contrôlées corroborent des champs locaux détaillés dans
`FORMAT.md` : nom ASCII à partir de 44, Gain/Tone Tweedy en float32 LE à
412/416, DLY Time en float32 LE à 756. La capture 16 réservée à la validation
prédisait Gain 73 au premier offset : résultat exact, avec seuls changements
aux octets 14, 15 et 414. Le retour final de la capture 17 restitue exactement
les octets de la base 01, déjà identiques aux exports 02 et 03.
Cette preuve expérimentale est distincte d'une
reconstitution statique exhaustive du format ou de ses conversions d'affichage.

La capture 18 après restauration restitue exactement la sauvegarde initiale
du slot 200, SHA-256
`f364651f7f5257c2b742d3d3e1e983a61cb72b771b10e3e06a4ef8028f2d512a`.
Elle doit être comparée à ce preset d'origine, pas à la base de travail LAB.
Le retour final au slot `001 New GEN` sans astérisque est une observation UI
du chef de capture. La comparaison binaire est vérifiée indépendamment en
lecture seule ; aucune de ces preuves ne concerne un fichier généré par le labo.

## Compression et intégrité : limites des preuves

Des méthodes de décompression existent. La recherche des appels directs trouve
`ReceiveAssembler.handleDataPacket` comme appelant de `decompressData`, et
`_parseHTFWFormat` comme appelant de `decompressDataTo`. Ce résultat situe des
usages dans l'assemblage de paquets et le firmware ; il ne prouve pas que le
fichier `.prst` soit compressé.

La première recherche `Crc` retournait notamment des méthodes firmware et
ToneCatch, sans routine de calcul PRST identifiée. Cette limite de recherche
statique reste valable ; elle ne décrit plus l'état de connaissance du checksum
dans les exports.

Une recherche différentielle sur les fichiers natifs a trouvé une recette
**CRC-16/MODBUS concordante sur 200/200 exports**, soit 103 blocs internes
distincts : polynôme réfléchi `0xA001`, init `0xFFFF`, xorout nul ; plage absolue
`[12:1124]`, octets 14 et 15 mis à zéro avant calcul ; résultat stocké à
`[14:16]` en **big-endian**. Les 18 fichiers de capture, y compris le réexport
après restauration, concordent également : **218/218 au total**. Les bases
01, 02, 03 et le retour 17 sont byte-identiques ; voir `FORMAT.md` et les
rapports locaux pour leur identité. Cette vérification concerne Suite 2.1.0
et firmware 1.1.1 observés lors de la capture, sans généralisation de version.

Le parseur interne lit le champ à l'offset relatif 6 ; le sérialiseur le recopie
(`0x544318`–`0x544320`) sans calcul CRC identifié. Le fait que ces opérations
utilisent des mots little-endian n'implique pas un checksum numérique little-endian.
Les deux routines ToneCatch directement appelantes de `ToneCatchCrcUtils.crc16`
ne fournissent aucun lien direct avec le PRST. La recette reste issue du corpus,
pas d'une fonction propriétaire de calcul retrouvée.

Les 12 premiers et 4 derniers octets sont hors de la plage concordante. Ces
quatre derniers octets sont tous nuls dans la sauvegarde ; la raison de cette
limite et sa généralisation restent inconnues. Le champ natif de longueur 1112
égale la longueur de la plage testée, sans que des fichiers d'autres tailles
aient permis de démontrer une règle variable. Un CRC correct ne suffit pas à
déclarer un fichier compatible.

L'acceptation par l'éditeur d'un fichier créé par le labo, sa persistance sur le
pédalier et sa qualité sonore ne sont pas établies. Aucun transfert matériel
n'est réalisé par ces analyseurs offline ; les captures autorisées via la Suite
officielle possèdent leur propre journal.

## Index des preuves locales non versionnées

Tous les chemins ci-dessous sont relatifs à `reports/aotopsy/`.

| Répertoire d'exécution | Contenu utile |
|---|---|
| `20261022T082509284753Z-doctor-12effee7` | Diagnostic Dart et architecture |
| `20261022T082530749831Z-find-4ac7d5d8` | Fonctions contenant `Preset` et adresses |
| `20261022T082530762345Z-strings-83742e3a` | Chaînes PRST et références aux fonctions GP-150 |
| `20261022T082606664466Z-decompile-3bc33664` | Export GP-150 ciblé |
| `20261022T082636025015Z-decompile-65c2978e` | Import GP-150 ciblé |
| `20261022T082606669470Z-decompile-f62fb484` | Contrôle GP-150, produit et IR |
| `20261022T082813104742Z-disasm-02477466` | Sérialiseur de l'enveloppe `0x3011` |
| `20261022T082912918559Z-disasm-248e5835` | Sérialiseur `0x3010`, ordre des sous-blocs, taille moins 4 |
| `20261022T082813101743Z-disasm-76f5f28c` | Parseur interne et tailles candidates |
| `20261022T083046556632Z-disasm-f7570caf` | Sous-bloc DataCommDef, 16 octets |
| `20261022T082813095742Z-callers-1eec037f` | Appelant direct de `decompressData` |
| `20261022T082813116149Z-callers-f5772f9c` | Appelant direct de `decompressDataTo` |
| `20261022T082544094412Z-find-3b91e14c` | Recherche de méthodes CRC |
| `20261022T122221375841Z-disasm-2ab730c5` | Parseur d'enveloppe, champs et appel du parseur interne |
| `20261022T122416337700Z-disasm-ef9abf4b` | Décodage du produit par getProductName |
| `20261022T122416347702Z-disasm-443b0a07` | Import GP-150 et remplacement du slot |
| `20261022T122221387856Z-callers-46573d55` | Appelants directs du CRC ToneCatch |
| `20261022T130335767627Z-disasm-efe27151` | Sérialiseur du bloc footswitch et champ uint32 relatif 4 |

Résultats de confrontation : `reports/capture_01_initial_analysis.md` et
`reports/capture_01_checksum_static.md`. Les scripts de reproduction lisent les
originaux et calculent leurs SHA-256 ; aucune fixture native n'est versionnée.

## Prochaines preuves nécessaires

1. Qualifier séparément les autres versions de Suite ou de firmware ; le profil
   actuel reste lié à Suite 2.1.0 et firmware 1.1.1.
2. Étendre les variantes contrôlées au-delà des champs de nom, AMP et DLY déjà
   observés pour qualifier ensuite les scènes et les footswitchs.
3. Tester les champs variables et les octets de fin,
   sans élargir le profil reconnu à des variantes non capturées.
4. Exiger une reconstruction byte-identique avant toute modification de paramètres.
5. Garder séparées validation structurelle, acceptation par l'éditeur et qualification matérielle.
