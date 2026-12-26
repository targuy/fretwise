# Capture 01 — résultats natifs GP-150

Campagne du 22 octobre 2026. **Capture terminée : 218 fichiers natifs contrôlés**,
soit 200 sauvegardes, 17 exports de travail et un export de restauration.
Les bases **01, 02, 03 et 17 sont byte-identiques**. L'export 18 est byte-identique
à la sauvegarde originale du slot 200. La fin des opérations d'interface est
confirmée par le chef de capture ; les comparaisons sont contrôlées séparément
par la QA et par lecture locale.
Le corpus contient **214 SHA256 distincts** ; les répétitions de base et le
réexport de restauration sont volontairement conservés.

## Provenance et périmètre

L'utilisateur a explicitement autorisé les sauvegardes et modifications
contrôlées dans la Suite Valeton ouverte avec le GP-150 connecté. L'agent
principal conduit seul l'interface officielle ; les autres agents lisent les
exports. Aucun protocole USB/MIDI propre au labo, aucun firmware ou reset,
aucun import d'un fichier généré ou modifié n'est réalisé dans cette campagne.

- Suite **V2.1.0**, relevée dans **About → Version & Updates** ; concordance
  avec la version PE 2.1.0 de l'inventaire statique.
- Firmware **V1.1.1**, relevé dans **Firmware Update → Current firmware**.
  Aucun clic sur **Check Update**, aucune mise à jour lancée.
- Preset actif initial : slot **001**, nom interne **`New GEN.`**.
- Slot de travail : **200**, nom interne initial **`It's GP-150`**.
- Sauvegarde des **200 presets avant les changements**, fichiers natifs conservés.
- La Suite avertit que les **IR/SnapTone tiers ne sont pas inclus dans l'export**.
  Les fichiers présents ne constituent donc pas une archive complète des
  ressources externes ni des réglages globaux du pédalier.

Les observations d'interface sont celles transmises par le chef de capture.
Les valeurs binaires, tailles, empreintes et différences sont contrôlées
séparément par les analyses QA en lecture seule.

## Corpus et références

| Ensemble | État vérifié en fin de capture |
|---|---|
| `samples/capture_01/backup/` | 200 fichiers, indices 001 à 200, tous de 1128 octets |
| Diversité du backup | 200 SHA256 distincts ; 103 contenus distincts hors numéro de slot |
| `native/01_base`, `02_base_repeat`, `03_base_reopen`, `17_base_final` | Quatre exports byte-identiques |
| `native/04` à `16` | Treize variantes mesurées, sans différence hors champs candidats suivis |
| `native/18_slot_restored` | Export byte-identique au backup original du slot 200 |

SHA256 de la base `01_base/200-LABXAAAA.prst` :
`5e2a1d108a579f92e02fd61ed6f4f0957992c3a709a2b01a920b80702bf67744`.

SHA256 de l'original `backup/200-Its GP150.prst` :
`f364651f7f5257c2b742d3d3e1e983a61cb72b771b10e3e06a4ef8028f2d512a`.
La restauration a été comparée à cet original, pas à la base du laboratoire :
**zéro octet différent**, taille **1128**, CRC **`0x76DB`**.

L'inventaire canonique du backup, avec chaque ligne UTF-8
`nom + NUL + sha256 + LF`, donne
`54bf89d5bb63e62633f98f390e287e8fc3e839092ce2adfab8ee4e91cb66d06d`.
Le rapport d'analyse initiale utilise une autre convention, séparateur TAB ;
les deux empreintes ne doivent pas être comparées sans leur convention.

## Base réellement obtenue

Le nom saisi est **`LABXAAAA`** : `X` remplace l'underscore qui n'a pas pu être
saisi. Les noms des dossiers de capture restent ceux du plan, mais les noms
internes et les octets exportés font autorité.

- AMP **Tweedy**, actif : Gain **50**, Tone **50**, Volume **50**.
- CAB **TWD LUX 1x12**, sélectionné automatiquement par la Suite, **désactivé**.
- DLY **Digital Delay S**, actif : Mix **20**, Time **500 ms**, Feedback **20**,
  Time R% **61.8**, Spread **100**, Level **50**, Sync **OFF**, Trail **OFF**.
- Autres modules **None/OFF**, sauf **VOL Volume actif**.
- Base sauvegardée puis relue après navigation par le slot 199.

La valeur native VOL à l'offset **888**, interprétée en float32 little-endian,
est **99.46805572509766** dans la base et reste stable dans les variantes
contrôlées. L'original du slot 200 contient **100**. Cette différence de
préparation est conservée comme observation, sans correction automatique ni
attribution de cause non vérifiée.

## Variantes contrôlées

Les offsets sont absolus, origine zéro. Les nombres de différences ci-dessous
excluent les deux octets du checksum lorsqu'ils désignent un réglage.

| Capture | Réglage réellement observé | Différence utile mesurée / état |
|---|---|---|
| 01, 02, 03 | Base, répétition, relecture | Identiques sur les 1128 octets |
| 04 `name_BAAA` | **`LABXbAAA`**, b minuscule | Octet 48 ; trois octets modifiés avec CRC |
| 05 `name_ABAA` | **`LABXAbAA`**, b minuscule | Octet 49 ; trois octets modifiés avec CRC |
| 06 `gain_000` | Gain 0 | Champ float32 LE à 412 |
| 07 `gain_001` | Gain 1 | Champ float32 LE à 412 |
| 08 `gain_049` | Gain 49 | Champ float32 LE à 412 |
| 09 `gain_051` | Gain 51 | Champ float32 LE à 412 |
| 10 `gain_100` | Gain 100 | Champ float32 LE à 412 |
| 11 `tone_051` | Tone 51, Gain remis à 50 | Champ float32 LE à 416 |
| 12 `amp_disabled` | AMP désactivé | Mot uint32 LE à 404 : 1 → 0 ; mot à 1092 : `0xA10` → `0xA00` |
| 13 `delay_0255` | Time 255 ms | Champ float32 LE à 756 |
| 14 `delay_0256` | Time 256 ms | Champ float32 LE à 756 |
| 15 `name_short` | **`LABXAAA`**, sept caractères | Octet 51 remplacé par NUL ; trois octets modifiés avec CRC |
| 16 `validation_gain_073` | Gain **73**, réservé à la validation | Champ float32 LE à 412 ; prédiction QA byte-identique au natif |
| 17 `base_final` | Retour complet à la base ; relecture 199 → 200 avant export | Byte-identique à 01, 02 et 03 |
| 18 `slot_restored` | Import du backup original du slot 200, sans action Save, puis export | Byte-identique au backup200 ; CRC `0x76DB` |

Les noms 04 et 05 ont la même longueur et la même somme ASCII, mais des CRC
différents : **`0x1BFA`** et **`0x6D58`**. La simple somme des octets ne rend
donc pas compte de ce champ d'intégrité.

L'extinction AMP entraîne aussi l'effacement du bit 4 du mot à 1092. La QA
observe, sur les **218 fichiers du contrôle final**, la corrélation
`u32LE(1092) = somme(u32LE(132 + 68*i) << i)` pour les 12 activations.
Ces activations valent 0 ou 1 dans les fichiers contrôlés, avec **41 masques distincts**.
Cela étaye un masque d'activations pour ce corpus ; scènes, affectations
footswitch et autres configurations ne sont pas qualifiées par cette relation.

## Intégrité et portée des conclusions

La recette CRC a été fixée à partir du backup **avant** les variantes :
CRC-16/MODBUS réfléchi, polynôme `0xA001`, initialisation `0xFFFF`, XOR final
nul, sur `[12:1124]` avec les octets 14 et 15 neutralisés ; résultat stocké
en **big-endian** dans `[14:16]`.

Elle correspond aux **218/218 fichiers** : 200 backups, 17 exports de travail
et un export de restauration. La QA utilise une table de 256 entrées indépendante de la boucle
bit à bit du validateur, avec le vecteur `123456789 → 0x4B37`.
Cette recette ne couvre pas les quatre derniers octets ni l'enveloppe extérieure ;
cela ne démontre pas l'absence d'autres contrôles propriétaires.

Pour la variante 16, la QA rapporte avoir calculé en mémoire, **avant sa
première lecture de ce fichier natif**, le changement Gain 50 → 73 et le CRC
suivant la recette déjà fixée : **`0x7B06`**, SHA256
`7038ee52404d0959b0d25567cf9b9f76beb763911d3ce3148f408c6aabccbcc8`.
La lecture suivante retrouve exactement cette empreinte. Le fichier natif
existait déjà sur disque avant cette prédiction ; ce protocole ne constitue
pas une prédiction antérieure à sa création. Aucun fichier candidat n'a été
écrit ni importé : la comparaison porte sur des octets calculés en mémoire.

Les preuves portent sur la famille native **1128 octets, produit `0x1500`**.
Elles ne valident pas un writer, les autres modèles Valeton, l'import d'un
fichier transformé, les ressources externes, la persistance après coupure
électrique ni le rendu sonore. La fonction propriétaire qui calcule le CRC
n'a pas été identifiée. Voir [FORMAT.md](FORMAT.md) et
[STATIC_FINDINGS.md](STATIC_FINDINGS.md) pour le profil et ses limites.

## Restauration et état final de l'interface

Le chef de capture a importé **le fichier original non modifié** du slot 200,
puis l'a réexporté sans action **Save** intermédiaire. La QA et une lecture
indépendante retrouvent le SHA256 original et les mêmes 1128 octets. Ce contrôle
prouve l'identité du contenu réexporté ; aucun test de coupure électrique n'a
été effectué pour qualifier séparément la persistance.

Le slot initial **001 — `New GEN.`** a ensuite été réactivé. La Suite a été
laissée sur **Edit**, sans astérisque de modification, selon l'observation
finale du chef de capture. Aucun fichier synthétique ou corrigé n'a été importé.

## Preuves locales conservées

Les PRST, données fournisseur et rapports détaillés restent ignorés par Git.
Ce bilan versionné ne contient que des observations, empreintes et limites.

- `samples/capture_01/manifest.json` : inventaire final et contrôle individuel
  des 218 sources, snapshot `2026-10-22T13:17:32.644121Z`, SHA256
  `9351cff05b507b2cdfc250171a466a95ae704357ef823312a48a9e2e14796d76`.
- `samples/capture_01/notes.txt` et `capture_journal.md` : valeurs observées,
  écarts au plan et opérations rapportées par le chef de capture.
- `reports/capture_01_backup_qa.md` : état initial du backup ; son ancien
  statut « checksum inconnu » est supersédé par les analyses suivantes.
- `reports/capture_01_checksum_static.md` : découverte et vérification CRC.
- `reports/capture_01_variants_qa.md` : bilan final `2026-10-22T13:17:57Z`,
  comparaisons, champs candidats, retour à la base et restauration native.
- `reports/capture_01_initial_analysis.md` : structure native et vérification
  indépendante du checksum après identification de la plage correcte.
