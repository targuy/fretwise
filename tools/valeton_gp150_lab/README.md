# Valeton GP-150 Lab

Laboratoire autonome pour comprendre les exports du GP-150 et préparer, à terme,
des rigs sous forme de fichiers. Première version : catalogue, inspection/diff
binaire, inventaire de Valeton Suite et analyse statique Dart.

**Aucune connexion au pédalier.** Les commandes ne lancent pas Valeton Suite,
ne chargent pas ses DLL et ne réalisent aucune opération USB/MIDI. L'accès
Internet sert uniquement à installer les dépendances et AOTopsy.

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

## Résultats de cette première analyse

- [Catalogue local](CATALOG_FINDINGS.md) : 12 modules, 348 variantes et 1 701
  paramètres, avec un identifiant de variante répété conservé et signalé.
- [Analyse statique](STATIC_FINDINGS.md) : identification du snapshot Dart,
  méthodes GP-150, structures de sérialisation et limites de la décompilation.
- [Contrat de recherche du format](FORMAT.md) : faits, hypothèses et conditions
  nécessaires avant de produire un fichier rig.
- [Validation exécutée](VALIDATION.md) : tests, revue croisée et limites.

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

## Prochaine expérience sur exports natifs

Conserver les originaux dans `samples/` avec un relevé du modèle, firmware,
version d'éditeur et opération réalisée. Préparer :

1. Deux exports identiques du même preset pour repérer les octets instables.
2. Une variante avec seulement un nom changé.
3. Une variante avec un seul paramètre changé d'un incrément, puis min/milieu/max.
4. Une sauvegarde complète native, étudiée séparément du preset individuel.

Tester ensuite bypass, modèle, ordre des blocs, tempo, EXP et footswitchs.
IR/NAM peuvent être référencés par un emplacement externe au preset : ne pas
considérer un preset comme un paquet autonome avant vérification.

Le futur writer devra conserver les champs inconnus et expliquer chaque octet
modifié, y compris longueurs et intégrité. L'acceptation par l'éditeur, la
persistance matérielle et la qualité sonore exigent des validations distinctes.
Le présent incrément n'effectue aucune de ces opérations matérielles.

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
