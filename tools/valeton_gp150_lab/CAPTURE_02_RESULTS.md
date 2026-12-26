# Premiers PRST générés — 22 octobre 2026

Deux fichiers PRST de 1128 octets, produits par le labo depuis un template natif,
ont été importés via Valeton Suite, relus après changement de preset, puis
réexportés **strictement identiques**. La restauration du slot 200 est également
identique à sa sauvegarde préalable. Le preset 001 `New GEN.` est de nouveau actif,
sans astérisque ; Suite reste ouverte.

Ce résultat valide un premier générateur borné, pas encore des rigs complexes
arbitraires. La CLI travaille hors ligne ; les contrôles ci-dessous ont utilisé
la Suite officielle avec le GP-150 connecté, dans le périmètre autorisé.

## Génération et comparaison

Template : `samples/capture_01/native/01_base/200-LABXAAAA.prst`, SHA-256
`5e2a1d108a579f92e02fd61ed6f4f0957992c3a709a2b01a920b80702bf67744`.
Profil `gp150_capture01_lab_v1`, AMP Tweedy, DLY Digital Delay S, Sync OFF.
Le code conserve tous les autres octets, notamment la longueur interne 1112,
les modèles, le CAB désactivé et le volume exact de la base.

| Fichier sous `samples/capture_02/generated/` | Modifications | CRC | Résultat officiel |
| --- | --- | --- | --- |
| `gain73.prst` | Gain 73 | `7B06` | Réexport identique, zéro octet différent |
| `multifield.prst` | Nom `LABXTEST`, Gain 49, Tone 51, Time 256 ms, AMP OFF | `6BB3` | Réexport identique, zéro octet différent |

SHA-256 du candidat et du réexport correspondants :

- Gain 73 : `7038ee52404d0959b0d25567cf9b9f76beb763911d3ce3148f408c6aabccbcc8`.
- Combinaison : `96062b633ce63435641dbaafe0166b15bc6448f43bd4f5721432aaca4012e04b`.

Gain 73 reproduit aussi l'export natif réservé à la validation dans `capture_01`.
Pour la combinaison, la QA a calculé indépendamment le résultat avant sa première
lecture du candidat généré :
octets modifiés 14, 15, 48, 49, 50, 51, 404, 414, 418, 758 et 1092.
Le fichier produit et son réexport concordent avec cette prédiction.

L'activation AMP est un uint16 à 404 ; le second uint16 à 406 reste inchangé.
Le bit 4 du masque à 1092 est mis à jour avec l'activation, puis le CRC est recalculé.
Les variations de checksum ne changent aucune autre donnée opaque.

## Contrôles dans Suite et restauration

Les versions relevées lors de `capture_01` sont Suite V2.1.0 et firmware V1.1.1.
Aucune mise à jour ni redémarrage n'a été effectué entre ces campagnes.

1. Export frais de 200 vers `preflight/200-Its GP150.prst`, identique à la sauvegarde
   d'origine de `capture_01`.
2. Import du candidat Gain 73 dans 200 uniquement ; affichage Gain 73, Tone 50,
   Volume 50, Tweedy ON. Navigation 199 → 200, puis réexport officiel.
3. Import de la combinaison dans 200 uniquement ; nom, Gain 49, Tone 51,
   Volume 50 et Tweedy OFF observés. Time 256 ms, Sync OFF, Trail OFF relus
   après navigation 199 → 200, puis réexport officiel.
4. Import du préflight frais dans 200 ; navigation 199 → 200 ; réexport vers
   `native/03_slot_restored/200-Its GP150.prst`.
5. Comparaison de restauration : 1128 octets identiques, SHA-256
   `f364651f7f5257c2b742d3d3e1e983a61cb72b771b10e3e06a4ef8028f2d512a`,
   CRC `76DB`. Retour au preset 001, sans astérisque.

Incident conservé : pendant l'inspection DLY du second candidat, un astérisque
est apparu après ouverture/fermeture du sélecteur et sélection de l'icône.
Sa cause n'est pas établie. Une demande de sauvegarde est apparue au changement
de preset ; `Cancel` a été choisi, puis 199 et 200 ont été observés successivement.
Aucun `Save` n'a été utilisé. Le réexport ultérieur identique prouve l'absence
de différence dans le fichier final, sans supposer la sémantique de `Cancel`.

## Contrat actuel et preuves locales

`patch` accepte uniquement la famille du template identifiée par empreinte des
octets immuables, après validation de la structure, des modèles, du mode Sync,
des activations, du masque et du CRC. Les cinq champs sont strictement typés.
Les sorties sont nouvelles, avec rapport de provenance et diff ; une entrée
inconnue ou incohérente est refusée, jamais réparée silencieusement.

Les plages 0–100 pour Gain/Tone et 20–4000 ms pour Time bornent les candidats
d'après le catalogue. Les valeurs non capturées restent des extrapolations.
Le nom est limité à 1–8 caractères ASCII imprimables. La zone native de 16 octets
et UTF-8 ne suffisent pas à qualifier des noms longs ou Unicode.

Le statut automatique du rapport reste `offline_candidate_not_device_validated` :
la CLI n'observe pas le matériel. La présente campagne rattache une preuve
d'import/réexport aux deux SHA-256 précis, sans valider tous les futurs fichiers.

Fichiers privés et rapports, ignorés par Git :

- `samples/capture_02/` : préflight, deux recettes JSON, deux candidats et trois
  réexports officiels dans `native/`, journal `notes.txt` et manifeste `manifest.json`.
- `reports/capture_02_gain73_generation.json` et `capture_02_multifield_generation.json`.
- `reports/capture_02_gain73_roundtrip_diff.json`, `capture_02_multifield_roundtrip_diff.json`
  et `capture_02_restoration_diff.json`.
- `reports/capture_02_writer_qa.md` : vérifications indépendantes et limites.
- `reports/capture_02_complex_template_effects.json` : décodage du preset natif
  `001-New GEN.prst`, exemple de chaîne complexe lue, pas de rig complexe généré.

Le [codec des effets](SCHEMA_FINDINGS.md) reconstruit les 832 octets du bloc
sur les 218 fichiers de `capture_01`, en conservant 15 mots de paramètres par
module et les ambiguïtés du catalogue. Cela prépare les extensions aux autres
modèles, à l'ordre des effets, au tempo et aux commandes ; ces modifications
exigent encore des captures contrôlées et des aller-retours dédiés.

Aucune qualification audio, persistance après coupure électrique, gestion des
IR/SnapTone externes ou équivalence fonctionnelle HeadRush n'est revendiquée.
