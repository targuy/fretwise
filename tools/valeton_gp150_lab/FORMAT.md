# Recherche du format GP-150

État du 22 octobre 2026 : analyse statique confrontée à **218 fichiers GP-150
natifs** : 200 exports de sauvegarde, 17 captures contrôlées et un réexport
après restauration du slot d'essai.
La campagne suivante ajoute un **writer limité à un template et cinq champs** :
deux candidats ont été importés puis réexportés à l'identique dans Suite.
Portée exacte : [CAPTURE_02_RESULTS.md](CAPTURE_02_RESULTS.md). Aucune écriture
arbitraire de modèle, de chaîne ou de ressource externe n'est qualifiée.

## Niveaux de preuve

| État | Sens |
| --- | --- |
| Observation locale | Valeur lue dans un artefact identifié par hash ou instruction localisée. |
| Source externe | Résultat publié par un tiers, non reproduit sur nos exports. |
| Hypothèse | Interprétation à confronter à un corpus indépendant. |
| Règle corroborée sur corpus | Règle reproduite sur les fichiers identifiés ; portée limitée à leurs variantes et versions. |
| Format confirmé | Règle prédisant des exports natifs réservés à la validation. |

Une décompilation approximative n'est jamais promue seule au rang de format
confirmé. Les adresses concernent uniquement le hash du snapshot analysé.

## État des connaissances

| Sujet | État et limite |
| --- | --- |
| Suite locale | Version PE 2.1.0 et écran About `V2.1.0` observé par le chef de capture ; snapshot `data/app.so` présent et hashé. |
| Catalogue | 12 modules / 348 variantes / 1 701 paramètres observés localement. |
| Modèle | GP-150 identifié sur la page Device par le chef de capture ; champ produit `0x1500` corroboré par `getProductName` dans le snapshot. |
| Firmware capturé | Écran Current firmware `V1.1.1` observé par le chef de capture. Aucun essai d'une autre version. |
| GP-180 | Parenté publiée et code apparent commun ; compatibilité complète non prouvée. |
| Extension `.prst` | 200 fichiers natifs de sauvegarde et premiers exports contrôlés lus localement. |
| Taille 1 128 octets | Mesurée sur les 200 exports de sauvegarde et les premières captures contrôlées ; autres variantes non couvertes. |
| Structures de sérialisation | Marqueurs et sept sous-blocs corroborés par le corpus ; divergence de longueur interne entre export et sérialiseur documentée ci-dessous. |
| Checksum PRST | Recette CRC-16/MODBUS concordante sur 218/218 fichiers ; découverte sur les 200 sauvegardes, soit 103 blocs internes distincts. Fonction propriétaire de calcul non identifiée. |
| Génération limitée | Deux candidats `capture_02` acceptés par Suite, relus après navigation et réexportés byte-identiques ; profil Tweedy / Digital Delay S seulement. |
| Compression | Bibliothèque LZO présente ; aucune déduction automatique de compression PRST. |
| Sauvegarde complète | L'opération observée produit 200 fichiers individuels ; aucun conteneur de banque qualifié. |
| IR/SnapTone | La Suite avertit que les ressources tierces ne sont pas incluses dans les patches ; sauvegarde de presets distincte de sauvegarde des ressources. Correspondance des emplacements à vérifier. |
| EXP/footswitchs | Masque corrélé aux 12 activations à l'offset 1092 ; scènes, autres champs et différences GP-150/180 non qualifiés. |

## Profil natif observé et limites de validation

Offsets absolus, origine zéro. Ce profil décrit les fichiers de 1128 octets de
`samples/capture_01/backup/`, pas une grammaire universelle des fichiers Valeton.

| Offset | Encodage | Observation |
| ---: | --- | --- |
| 0 | uint16 LE | Marqueur `0x3011`. |
| 2 | uint16 LE | 1124, soit taille du fichier moins 4. |
| 4 | uint16 LE | Slot 0 à 199, corrélé aux numéros externes 001 à 200. |
| 6 | 2 octets | Zéro dans le corpus et dans le sérialiseur observé. |
| 8 | uint16 LE | Marqueur interne `0x3010`. |
| 10 | uint16 LE | 1112, soit taille du bloc interne moins 8. |
| 12 | uint16 LE | Produit `0x1500`, associé à GP-150 par le code analysé. |
| 14 | 2 octets BE | Valeur du CRC décrit ci-dessous. |

Le bloc interne occupe `[8:1128]`, soit 1120 octets. **Le champ natif 1112 à
l'offset 10 diffère du calcul observé dans `DataCommPreset.toBytes`**, qui écrit
la taille interne moins 4, soit 1116 pour cette taille. Le validateur doit
conserver cette différence et reconnaître le profil natif effectivement observé.
Ni réparation automatique ni acceptation d'une seconde convention non capturée.

Recette concordante : CRC-16/MODBUS, polynôme réfléchi `0xA001`, initialisation
`0xFFFF`, XOR final nul, sur une copie de `[12:1124]` dont les octets absolus
14 et 15 sont remplacés par zéro. Comparer le résultat sur deux octets
**big-endian** à `[14:16]`. Le parseur et le sérialiseur recopient ce champ
comme un mot little-endian ; cela ne change pas l'ordre des octets du résultat
CRC utilisé dans cette comparaison.

Les quatre derniers octets `[1124:1128]`, tous nuls dans les fichiers de
sauvegarde, sont hors de cette recette. Un CRC concordant ne valide donc pas
ces octets ni les douze premiers. La relation `12 + 1112 = 1124` ne suffit pas
à extrapoler la couverture à des fichiers de taille différente. Une autre
valeur de longueur, un autre produit ou une fin de fichier inconnue doivent
rester hors du profil corroboré, même si un calcul CRC concorde.

Les 200 fichiers de sauvegarde ne représentent que 103 blocs internes
distincts ; les copies de presets sur plusieurs slots ne sont pas autant de
preuves indépendantes. Les captures `01_base`, `02_base_repeat`,
`03_base_reopen` et le retour final `17_base_final` sont byte-identiques : SHA-256
`5e2a1d108a579f92e02fd61ed6f4f0957992c3a709a2b01a920b80702bf67744`,
CRC `0x1245`. Les changements de nom, gain et délai doivent être documentés
séparément avec les valeurs effectivement observées, pas les seules consignes
de capture. Captures et rapports restent ignorés par Git.

La capture `18_slot_restored` est comparée à la sauvegarde initiale du slot 200,
pas à la base de travail LAB. Son fichier `200-Its GP150.prst` est strictement
identique à cette sauvegarde, SHA-256
`f364651f7f5257c2b742d3d3e1e983a61cb72b771b10e3e06a4ef8028f2d512a`.
Le chef de capture a ensuite observé le retour au slot `001 New GEN`, sans
astérisque. Cette restauration d'un preset natif ne valide pas l'import d'un
fichier généré par le labo ni une qualification sonore.

Preuves locales : `reports/capture_01_initial_analysis.md`,
`reports/capture_01_checksum_static.md` et journal de capture sous
`samples/capture_01/`. Les hashes et scripts de reproduction permettent de
retrouver le périmètre exact. La validation structurelle et le CRC ne prouvent
ni l'acceptation d'un fichier créé par le labo ni sa persistance matérielle.

## Champs corroborés par les captures contrôlées

Référence : AMP Tweedy et DLY Digital Delay S. Les offsets ci-dessous concernent
ce profil et ces modèles ; ils ne définissent pas une conversion universelle
pour les paramètres du catalogue.

| Champ | Offset et encodage observés | Variations natives |
| --- | --- | --- |
| Nom | Octets ASCII à partir de 44 | `LABXAAAA`, `LABXbAAA`, `LABXAbAA`, puis `LABXAAA` ; dernier `A` remplacé par NUL à 51 pour le nom court. Capacité maximale et autres caractères non établis. |
| AMP Gain | 412, float32 LE | 0, 1, 49, 50, 51 et 100 ; capture de validation séparée à 73. Seul ce flottant et le CRC changent. |
| AMP Tone | 416, float32 LE | 50 puis 51 ; seul ce flottant et le CRC changent. |
| DLY Time | 756, float32 LE | 500, 255 et 256 ms dans les captures 01, 13 et 14. |
| AMP actif | 404, uint16 LE | 1 puis 0 dans la capture 12 ; le masque à 1092 change aussi. Le second uint16 à 406 est distinct et préservé. |

Les dossiers `04_name_BAAA` et `05_name_ABAA` portent les noms du plan, mais
les noms réellement saisis contiennent un `b` minuscule. Les deux variantes ont
même longueur et même somme ASCII, mais des CRC distincts ; les octets natifs
font foi. La valeur VOL à 888 vaut `99.46805572509766` dans la base et reste
une observation distincte de toute consigne d'arrondi à 100.

La capture `16_validation_gain_073`, réservée après fixation des offsets et
du CRC, contient bien 73 en float32 LE à 412. Elle ne diffère de la base qu'aux
octets 14, 15 et 414 ; CRC `0x7B06`, SHA-256
`7038ee52404d0959b0d25567cf9b9f76beb763911d3ce3148f408c6aabccbcc8`.
Cette prédiction correcte qualifie ce champ pour le modèle testé ; elle ne
qualifie ni les autres AMP ni la génération d'un fichier importable.

### Activation AMP et masque associé

La capture `12_amp_disabled`, SHA-256
`463aa0badf20153467ba2dc3a2720e99a51a734459a400279a2ccf2e7114b2d4`,
ne diffère de la base qu'aux octets 14, 15, 404 et 1092 : CRC, état AMP et
masque. Le uint16 LE à 404 passe de 1 à 0 ; le uint32 à 1092 passe de `0x0A10`
à `0x0A00`, soit suppression du bit 4. Gain, Tone et délai restent inchangés.

Sur les **200 sauvegardes et les captures 01 à 18**, soit 218 fichiers,
les 12 uint16 LE aux offsets `132 + 68*i`, pour `i` de 0 à 11, valent chacun
0 ou 1. Le mot de 16 bits suivant est nul partout ; la lecture initiale en
uint32 donnait ainsi les mêmes valeurs. L'analyse de `FxMode` distingue bien
deux champs : voir [SCHEMA_FINDINGS.md](SCHEMA_FINDINGS.md).
La relation des activations avec le uint32 LE à 1092 est exacte :

```text
activation[i] = uint16_le(file, 132 + 68*i)
uint32_le(file, 1092) = somme(activation[i] << i, i = 0..11)
```

Le corpus présente 41 masques distincts. L'indice `i` désigne l'entrée du tableau
observé, distinct du tableau d'ordre de chaîne `[120:132]`. La désactivation
contrôlée établit le lien AMP/bit 4 ; les autres bits sont corrélés au corpus,
sans manipulation contrôlée individuelle. Le mot à 1092 appartient au sous-bloc
`0x3080`, nommé `DataCommPresetFsSetting` dans le snapshot. Cette correspondance
ne démontre pas le comportement après changement de scène ou reconfiguration
des footswitchs, ni quel champ ferait autorité en cas de désaccord.

Conséquence pour le writer : une modification d'activation ne peut pas
être réduite au seul champ 404. Le masque associé et le CRC constituent des
dépendances observées ; la règle de mise à jour générale reste à qualifier.
Le validateur actuel de structure/CRC ne revendique pas cette validation
sémantique. Détails, valeurs réellement observées et identités des variantes :
`reports/capture_01_variants_qa.md`.

## Corpus et expériences

Chaque fichier reçoit un SHA-256, une taille, un type d'export, le modèle et les
versions déclarées, ainsi que le changement exact effectué depuis son parent.
Conserver les octets originaux et travailler sur copies. Un seul changement par
expérience ; garder plusieurs fichiers distincts pour valider les prédictions.

Commencer par stabilité de sérialisation, nom, gain, bypass, modèle, ordre, tempo,
EXP et footswitch. Pour un scalaire : minimum, un incrément, milieu, maximum,
puis retour à la valeur initiale. Établir explicitement taille et endianness,
conversion affichage/valeur, sentinelles et dépendances.

Ne pas supposer qu'une banque est une concaténation de presets. Ne pas réutiliser
un index du catalogue comme numéro de bloc persistant. Ne pas confondre CRC de
transport, intégrité firmware et intégrité d'un fichier PRST.

## Conditions de génération et extensions

1. Décodage explicable, conservation des octets inconnus, reconstruction sans
   modification byte-identique. Une simple copie seule ne prouve pas un décodeur.
2. Modifications bornées aux champs démontrés et métadonnées dépendantes.
3. Longueurs, intégrité et ressources référencées résolues pour le cas traité.
4. Réimport officiel : valeurs affichées vérifiées, réouverture et réexport
   comparés. Si l'éditeur exige le pédalier, cette validation n'est plus offline.
5. Chargement/persistance sur GP-150 et qualification audio traités ultérieurement,
   dans un périmètre explicitement autorisé.

Tout champ inconnu reste inconnu. Les commandes `inspect`, `diff`, `catalog` et
`inventory` demeurent utiles sans revendiquer de compatibilité d'écriture.
Le writer actuel applique ces conditions au profil `gp150_capture01_lab_v1`.
Le décodeur des 12 entrées reconstruit les 832 octets du bloc d'effets sur
218 fichiers, sans qualifier pour autant les paramètres de tous les modèles.
