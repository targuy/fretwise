# Valeton GP-150 Lab

Laboratoire autonome pour comprendre les exports du GP-150 et préparer, à terme,
des rigs sous forme de fichiers. Première version : catalogue, inspection/diff
binaire, inventaire de Valeton Suite et analyse statique Dart.

**Commandes du labo hors ligne côté pédalier.** Elles ne lancent pas Valeton Suite,
ne chargent pas ses DLL et ne réalisent aucune opération USB/MIDI. L'accès
Internet sert uniquement à installer les dépendances et AOTopsy.

La campagne native du 22 octobre 2026 utilise séparément l'interface officielle
de Valeton Suite, avec autorisation utilisateur : 200 presets sauvegardés,
17 exports contrôlés et un export de restauration. Le slot 200 est restauré
octet par octet et le preset initial 001 réactivé. Voir [bilan](CAPTURE_RESULTS.md).

## Installation et lancement

Depuis ce dossier dans PowerShell :

```powershell
rtk proxy pixi install --locked
rtk proxy pixi run install-aotopsy
rtk proxy pixi run lab --help
rtk proxy pixi run check
```

Le manifeste et `pixi.lock` sont propres au labo. Le code est suivi dans le Git
FretWise ; il n'existe pas de dépôt Git imbriqué. Aucun import de FretWise et aucune
modification de son environnement ne sont nécessaires.

Outils installés : Python 3.12, pefile, Construct, pytest, Hypothesis, Ruff, mypy,
et AOTopsy **v1.6.0 Windows amd64** dans `.tools/`. Construct est disponible pour
les futurs codecs ; aucun encodeur PRST n'est encore implémenté.

L'installeur AOTopsy épingle l'URL de version, les empreintes SHA-256 de l'archive,
du fichier de sommes fournisseur et de l'exécutable. Une installation existante
est vérifiée avant réutilisation. Cette vérification n'est pas une validation
cryptographique de signature éditeur. Aucun outil n'est installé globalement.

## Commandes disponibles

Ces commandes utilisent des chemins d'entrée explicites. Les sorties sont créées
exclusivement : un fichier existant n'est jamais remplacé, même s'il s'agit d'un
alias d'une entrée. Choisir un nouveau nom pour répéter une analyse.

```powershell
# Inventaire statique : hashes, versions PE, sections, imports et exports.
rtk proxy pixi run lab inventory --suite-root 'C:\Program Files\Valeton Suite\Valeton Suite' --output reports/suite-inventory.json

# Catalogue normalisé + source JSON complète + anomalies et provenance.
rtk proxy pixi run lab catalog 'C:\Program Files\Valeton Suite\Valeton Suite\data\flutter_assets\assets\data\module150_data.json' --output reports/catalog.json

# Inspection générique : pas de format PRST supposé.
rtk proxy pixi run lab inspect samples/base.prst --output reports/base-inspect.json

# Validation du profil PRST natif GP-150 de 1128 octets, structure et CRC.
rtk proxy pixi run lab prst samples/base.prst --output reports/base-prst.json

# Comparaison par positions ; tailles différentes signalées explicitement.
rtk proxy pixi run lab diff samples/base.prst samples/gain-plus-one.prst --output reports/gain-diff.json

# Analyse statique sur une copie vérifiée du snapshot, jamais sur le processus Suite.
rtk proxy pixi run analyze-aot --source 'C:\Program Files\Valeton Suite\Valeton Suite\data\app.so' --action doctor
rtk proxy pixi run analyze-aot --source 'C:\Program Files\Valeton Suite\Valeton Suite\data\app.so' --action names --query Preset150
```

`pixi run lab`, comme les autres tâches nommées, s'exécute dans le dossier du
manifeste. Pour lancer depuis la racine FretWise, ajouter
`--manifest-path tools/valeton_gp150_lab/pixi.toml` après `pixi run` ; les chemins
relatifs des tâches restent relatifs au labo. Les commandes Python ad hoc ne sont
pas des tâches nommées : leur dossier courant dépend du lieu d'appel.

`inspect`/`diff` limitent chaque entrée à 64 MiB et bornent les extraits affichés.
Les totaux restent explicites lorsque l'affichage est tronqué. L'inventaire Suite
couvre neuf artefacts nommés, pas toute l'installation. Les types des paramètres
et conversions d'affichage ne sont jamais assimilés à leur représentation PRST.

`prst` vérifie le profil mesuré sur les 200 exports de `capture_01` : taille,
marqueurs, longueurs, slot 0 à 199, produit `0x1500`, sept sous-blocs et CRC.
Le CRC-16/MODBUS couvre `[12:1124]`, avec les octets 14 et 15 mis à zéro dans
une copie en mémoire ; sa valeur est stockée en big-endian dans `[14:16]`.
La longueur native interne est **1112**, sans normalisation en 1116.

Le rapport conserve tous les octets en `raw_hex` et les charges utiles des blocs
en hexadécimal, sans interpréter les paramètres inconnus. Les octets réservés
à l'offset 6 et les quatre derniers octets sont hors CRC : une différence avec
la capture fait échouer un contrôle de constante observée, même si le CRC passe.
`valid: true` signifie uniquement que le profil mesuré et son CRC correspondent ;
cela ne valide ni les paramètres, ni un import éditeur, ni le fonctionnement du
pédalier. Un écart au profil peut désigner une variante encore inconnue.

Codes retour de `prst` : `0` contrôles réussis, `1` profil ou CRC non conforme,
`2` erreur de lecture/sortie ou taille supérieure aux 1128 octets pris en charge.
Les fichiers tronqués produisent un rapport non conforme sans décodage partiel.
La commande n'écrit aucun preset et ne corrige jamais l'entrée.

## Résultats de cette première analyse

- [Catalogue local](CATALOG_FINDINGS.md) : 12 modules, 348 variantes et 1 701
  paramètres, avec un identifiant de variante répété conservé et signalé.
- [Analyse statique](STATIC_FINDINGS.md) : identification du snapshot Dart,
  méthodes GP-150, structures de sérialisation et limites de la décompilation.
- [Contrat de recherche du format](FORMAT.md) : faits, hypothèses et conditions
  nécessaires avant de produire un fichier rig.
- [Validation exécutée](VALIDATION.md) : tests, revue croisée et limites.
- [Captures natives et restauration](CAPTURE_RESULTS.md) : 218 fichiers,
  recette CRC corroborée, champs contrôlés et preuve de restauration.

Rapports locaux reproductibles dans `reports/` : inventaire Suite, catalogue,
inspection du snapshot et dossiers AOTopsy contenant commande, hashes, sortie et
code retour. Les noms exacts de sessions AOTopsy sont référencés dans le rapport
statique. Ces données restent locales ; seules les conclusions sont versionnées.

## Organisation

```text
src/valeton_gp150_lab/   CLI, lecture bornée, inspection, catalogue, inventaire
scripts/                installation épinglée et runner AOTopsy
tests/                  données synthétiques, invariants et régressions
samples/                exports natifs privés, ignorés par Git
reports/                sources copiées et analyses locales, ignorées par Git
.tools/                 outil portable vérifié, ignoré par Git
```

## Corpus natif et suites de recherche

Les originaux de cette campagne se trouvent dans `samples/capture_01/backup/`
et `samples/capture_01/native/`. `manifest.json`, `notes.txt` et
`capture_journal.md` consignent identités, versions et opérations. Les exports
répétés, noms, Gain/Tone, bypass AMP et Time du delay ont été comparés.

Étendre ensuite aux modèles, ordre des blocs, tempo, EXP et footswitchs.
IR/NAM peuvent être référencés par un emplacement externe au preset : ne pas
considérer un preset comme un paquet autonome avant vérification.

Le futur writer devra conserver les champs inconnus et expliquer chaque octet
modifié, y compris longueurs et intégrité. L'acceptation par l'éditeur, la
persistance matérielle et la qualité sonore exigent des validations distinctes.
La campagne a réimporté des exports natifs intacts ; aucun fichier généré par
le labo n'a été importé, aucun test audio ni redémarrage électrique effectué.

## Sources et traçabilité

La demande utilisateur autorise explicitement ce sous-programme indépendant.
Les principes d'adaptateur, de corpus et de validation sont cohérents avec
[`fretwise_architecture.md`](../../docs/fretwise_architecture.md),
[`fretwise_conception_donnees.md`](../../docs/fretwise_conception_donnees.md) et
[`fretwise_plan_projet.md`](../../docs/fretwise_plan_projet.md). Ces spécifications
ne définissent pas le format Valeton ; les hypothèses propres au labo sont dans
`FORMAT.md`. M5 et les interfaces FretWise restent hors périmètre.

- [AOTopsy](https://github.com/BroNils/aotopsy), analyse statique Flutter/Dart.
- [Construct](https://construct.readthedocs.io/en/latest/intro.html), codec déclaratif Python.
- [Recherche GP-150/180](https://github.com/drewmerc302/valeton-gp50/blob/master/design/GP150_GP180_SUPPORT.md).
- [Recherche GP-180](https://github.com/majabojarska/Valeton-GP180-Rev-Eng).
- [VLTN Tone Studio](https://github.com/grzmol/VLTN-Tone-Studio#devices), implémentation
  communautaire dont la documentation reconnaît un checksum PRST non résolu.

Les dépôts communautaires sont des pistes, pas des preuves du comportement de
notre GP-150. Aucun code de ces projets ni catalogue fournisseur complet n'est
intégré aux sources du labo.
