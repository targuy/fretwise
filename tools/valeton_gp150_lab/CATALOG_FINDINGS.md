# Catalogue installé : observations du 22 octobre 2026

Cette analyse porte sur les métadonnées du logiciel local. Elle ne qualifie ni
l'encodage PRST, ni l'import dans le GP-150, ni le son d'un rig.

## Provenance

- Source lue : `C:/Program Files/Valeton Suite/Valeton Suite/data/flutter_assets/assets/data/module150_data.json`.
- Taille : **2 219 472 octets**.
- SHA-256 : `a9336803a8ec9739e7f009a854d98fcd6a6645e0c1158368a0ac06617d0d0536`.
- Empreinte identique après analyse ; aucune modification du fichier fournisseur.
- Le nom du fichier n'établit pas à lui seul le modèle matériel ou la version de Suite.
- Aucune donnée fournisseur n'est copiée dans les fixtures versionnées.

## Contenu observé

| `moduleId` du catalogue | Nom | Variantes |
| --- | --- | ---: |
| 0 | PRE | 24 |
| 1 | WAH | 5 |
| 2 | DST | 27 |
| 3 | N->S | 122 |
| 4 | AMP | 59 |
| 5 | NR | 4 |
| 6 | CAB | 56 |
| 7 | EQ | 5 |
| 8 | MOD | 18 |
| 9 | DLY | 15 |
| 10 | RVB | 12 |
| 11 | VOL | 1 |

Total : **12 modules, 348 variantes, 1 701 paramètres**. Les variantes incluent des
entrées `None` ; ce total n'est pas un décompte d'effets distincts utilisables.
Les identifiants du catalogue ne sont pas assimilés aux indices MIDI ou PRST.

Le catalogue contient 31 codes de conversion d'affichage, 29 paramètres dont
`sync` diffère de `-1`, et 137 paramètres présentant des listes candidates de
libellés. Ces libellés ne constituent pas une table de valeurs PRST démontrée.

Champs normalisés : `fxid`, `algId`, minimum, maximum, valeur par défaut, pas,
`sync`, type de widget, codes de conversion et descriptions des plages affichées.
Les chaînes numériques et nombres JSON sont traités ; `bool` n'est jamais accepté
comme nombre. `signalProcessing`, `audioChannel` et `associationId` restent des
métadonnées brutes dont la sémantique n'est pas déduite.

Une anomalie est signalée : dans N->S, `fxid=100663299` apparaît deux fois, aux
indices 0 et 101, avec `name=None` et `fxtitle=Volume`. Les deux enregistrements
sont conservés. Ne pas bâtir un dictionnaire qui écraserait l'un d'eux.

Les bornes observées vont de -100 à 20001 selon le paramètre : aucune plage
universelle 0–100 ne doit être appliquée. Par exemple, les champs CAB Low Cut et
High Cut incluent les valeurs numériques 19 et 20001 avec des descriptions
d'affichage contenant `Off`. L'analyse conserve ces données sans inventer leur
transformation en octets.

## Méthode et contrat

`analyze_catalog(path: Path) -> dict[str, object]` lit au maximum 32 MiB via
`read_bounded`, identifie les octets lus via SHA-256, puis parse le JSON UTF-8
(BOM accepté). Racine non objet, clés JSON répétées, nombres non finis,
dépassement de taille, plus de 100 000 nœuds JSON, profondeur supérieure à 64
ou plus de 10 000 anomalies sont rejetés sans résultat partiel. Ces budgets
bornent aussi l'amplification du rapport à partir d'un fichier malformé.

Les incohérences de structure, identifiants répétés, bornes inversées, valeurs par
défaut hors plage et pas non positifs sont signalés avec leur chemin source.
Le rapport conserve **tout le document JSON source**, y compris les champs inconnus
et enregistrements invalides. La vue normalisée n'est donc pas un remplacement
avec perte de l'original. Le hash identifie les octets ; `source_document` conserve
les valeurs JSON, sans prétendre préserver espaces ou mise en forme d'origine.

Validation effectuée : 23 cas de test synthétiques, Ruff et mypy strict ; analyse
du catalogue installé et sérialisation du rapport avec `allow_nan=False`.
Ni MIDI, ni USB, ni lancement de l'éditeur, ni écriture matérielle.
