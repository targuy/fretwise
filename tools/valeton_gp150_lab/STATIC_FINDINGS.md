# Valeton GP-150 — première analyse statique de la Suite Windows

Date : 22 octobre 2026. Cette note rapporte des observations sur une copie du
snapshot installé. Elle ne valide aucun fichier pour le pédalier et ne décrit
aucun essai matériel. Aucun exécutable Valeton ni aucune DLL Valeton n'a été
chargé ou lancé pendant cette analyse.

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
| `PresetFileStorageHelper.loadPresetFromFile` | `0x694aec` | Lecture d'octets et appel `DataCommPresetOp.fromBytes` |
| `DataCommPresetOp.fromBytes` / `toBytes` | `0x66baa4` / `0x544090` | Enveloppe de preset, marqueur `0x3011` |
| `DataCommPreset.fromBytes` / `toBytes` | `0x66bc68` / `0x5441c8` | Bloc interne, marqueur `0x3010` |
| `DataCommDef.toBytes` | `0x5458ac` | Sous-bloc de 16 octets, marqueur initial `0xffff` |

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

Le parseur donne les tailles candidates suivantes : 16, 84, 832, 16, 116, 8 et
40 octets. Avec les deux en-têtes de 8 octets, elles suggèrent **1128 octets**.
Cette somme est une hypothèse de travail tirée de l'analyse statique ; elle ne
remplace pas la mesure d'un export GP-150 authentique. Les champs internes,
leur sens, leurs plages et les variantes de version restent à qualifier.

## Compression et intégrité : limites des preuves

Des méthodes de décompression existent. La recherche des appels directs trouve
`ReceiveAssembler.handleDataPacket` comme appelant de `decompressData`, et
`_parseHTFWFormat` comme appelant de `decompressDataTo`. Ce résultat situe des
usages dans l'assemblage de paquets et le firmware ; il ne prouve pas que le
fichier `.prst` soit compressé.

La recherche `Crc` retourne notamment des méthodes firmware et ToneCatch.
Aucun checksum propre au `.prst` n'a été identifié par cette première passe.
Cela ne démontre pas son absence : des appels indirects, des contrôles intégrés
ou des champs encore inconnus peuvent échapper à cette recherche.

La validité pour l'éditeur, la compatibilité du pédalier et la qualité sonore
ne sont pas établies. Aucun transfert USB/Bluetooth/MIDI ni réseau vers un
pédalier n'a été effectué.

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

## Prochaines preuves nécessaires

1. Fournir des exports GP-150 authentiques, avec version firmware et version Suite.
2. Répéter un export inchangé, puis modifier un seul paramètre par export.
3. Confronter tailles, marqueurs, ordre des blocs et champs variables aux observations.
4. Exiger une reconstruction byte-identique avant toute modification de paramètres.
5. Garder séparées validation structurelle, acceptation par l'éditeur et qualification matérielle.
