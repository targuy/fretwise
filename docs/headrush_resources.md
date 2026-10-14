# Ressources HeadRush : inventaire et limites

Contrat `device.resources.v1`, implémenté dans `rig_research/resources.py`.
Références : jalon 3 de l'[architecture de recherche](headrush_rig_research_architecture.md)
et H09/H13/H18 de la [spécification de performance](headrush_performance_rigs_spec.md).

Quatre collections indépendantes : modèles et paramètres, presets de blocs,
rigs complets, fichiers NAM/IR/Clone/convolution. Chaque entrée porte identité,
disponibilité, empreinte de contenu si connu et provenance. Un nom ne devient
jamais un contenu connu. Deux homonymes restent distincts avec leurs identités.

`resources_from_catalog` construit un inventaire local, sans réseau. Les helpers
`preset_resource`, `asset_resource`, `rig_resource_from_snapshot` incorporent
uniquement les informations fournies. Les presets connus conservent valeurs
natives, contrôles affectés et dépendances. Le résolveur suit ces dépendances,
détecte absence, cycles et hash incohérent. Les assets NAM exigent rôle, qualité
et calibration explicités avant résolution complète ; bypass ne retire pas une
ressource du budget résident. Aucun budget DSP n'est déduit du seul firmware.

`collect_resources` accepte un transport de lecture. Il relit identité, table
de modules, bibliothèque et rig courant avant/après la collecte. Seuls lectures
de propriétés et appels `blockPresets` déjà autorisés par le client passif sont
utilisés. Il ne charge aucun autre rig. Une chaîne incomplète bloque la capture.
Deux états cohérents détectent une dérive visible ; ils ne constituent pas une
transaction atomique avec l'appareil.

Le profil `device.capabilities.v1` distingue documentation, observation physique
et simulation. Toute capacité non prouvée reste `unknown`. Un profil importé ou
un champ `supported` n'est pas une autorité de qualification pour le compilateur.
L'évolution du firmware seule n'impose pas une régénération du catalogue.

## Vérification du 14 octobre 2026

32 tests du module couvrent identités, homonymes, empreintes, chaînes, dépendances,
calibration NAM et absence de mutation lors de la collecte factice.
Ruff et mypy strict ciblés sont verts. Relecture QA indépendante : correspondance
GUID/identité des rigs et index/nom de module renforcée avant intégration.

Une collecte réelle **strictement passive** a ensuite réussi : Core firmware
`5.2.0.2a405ee`, table de modèles identique au catalogue local `5.1.0.2a63755` ;
277 modèles, 109 noms de presets pour cinq types de blocs et 138 rigs indexés.
58 lectures au total, dont cinq requêtes de noms `blockPresets`, aucune mutation.
Deux snapshots cohérents, dialogue fermé. Données personnelles et captures
restent hors Git dans `output/headrush-workbench/passive/20261014T045552Z/`.

Ces observations ne qualifient pas les scènes, les footswitches, le contenu des
presets non ouverts, la persistance ou le son. Un rig de travail existant a été
identifié dans la bibliothèque sans être chargé : son contenu demeure inconnu.
