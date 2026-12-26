# HeadRush — suivi de réalisation et preuves

## Réintégration de production et livraison web — 22 octobre 2026

La branche isolée `codex/integrate-production-headrush-20261022` réintègre la
production réelle `96629a27` dans le candidat `892a807e` par le merge `3b2b0f2d`.
La révision produit finale, testée et déployée, est
**`c3c12aca59ccc7e9cacba92f8e67504dc9d243ac`**. Le checkout initial et les données
personnelles restent séparés. L'interface publique M5 ne change pas.

Les cinq régressions bloquant la livraison sont corrigées : ligatures des
croches polyphoniques au-dessus d'une basse tenue ; annotations dégagées des
ligatures et des marges ; libération facultative du `let ring` respectant la
durée écrite ; déplacement de paume après libération avec main opaque ;
diagnostic de répétition sans transparence de la main. Leurs cinq fonctions
de test couvrent huit cas paramétrés, tous réussis. Caméras, maintien des
contacts, cordes ouvertes et absence de calcul des morceaux non sélectionnés
restent également conservés.

Le parcours navigateur a révélé trois lectures incompatibles avec les vrais
objets PyGuitarPro 0.11 : `Duration.isDoubleDotted`, conversion anticipée de
`NoteType` par `int`, et `NoteEffect.pullOff`. Le parseur principal est corrigé,
puis un P1 musical a été reproduit et corrigé : les notes liées GP5 étaient
supprimées sans prolonger la tenue. Les continuations sont maintenant des
`NoteEvent` distincts avec `is_tie_dest=True` et leur propre durée écrite ;
l'origine doit être contiguë sur la même voix et la même corde. Les liaisons
orphelines ou interrompues produisent une `ParseError` explicite. Quinze tests
sur de vrais GP5 synthétiques écrits puis relus couvrent rythmes, tuplets,
liaisons entre mesures, unissons sur deux cordes et origines invalides. La tenue
complète est vérifiée jusqu'à la biomécanique et au document `HandPerformance`.

### Validation finale de la révision produit

Exécution complète fraîche sous Pixi `dev`, sur le code figé : **5 472 identités
uniques, 5 456 réussies, 16 ignorées, aucun échec ni erreur**. L'union des quatre
lots correspond exactement aux 218 fichiers collectés, sans doublon ni omission.
Les tests graphiques historiques passent. La matrice critique contient
16 groupes et 30 cas, tous exécutés et réussis, dont les quinze GP5 réels.

Couverture : **34 144 / 41 471 lignes, soit 82,332232 %**, sur **288 fichiers
source**, avec `sustain.py` ajouté au périmètre mesuré de l'ancien candidat.
Le seuil de 80 %, les 107 lignes exclues existantes et les configurations Pixi
et pytest-cov restent inchangés. Les trois contrôles de combinaison et de
rapport de couverture terminent à zéro. Durée : 1 264,438 s. Les 709 empreintes
source/tests/configuration/Docker et les 16 actifs locaux avec leurs originaux
restent identiques pendant la validation. Aucune tentative de socket extérieur
dans cette suite. Les 16 cas ignorés concernent les fixtures/corpus absents,
un paramétrage vide et le privilège de lien symbolique indisponible sur cet hôte.

Comparaison statique globale contre les deux parents : **109 diagnostics Ruff,
1 418 mypy, aucun nouveau par rapport à leur union**. Deux diagnostics mypy de
`builders.py` proviennent de la production NAS ; ils étaient absents de l'ancien
candidat. Cette dette antérieure n'est pas déclarée résolue. Les correctifs
PyGuitarPro n'ajoutent aucun diagnostic.

Neuf scénarios navigateur locaux passent sur données synthétiques : main
visible et opaque, cinq caméras, contacts stationnaires, vibration et arrêt des
cordes ouvertes, changement de morceau et lecture GP5 réelle. Aucun calcul
pour les morceaux non sélectionnés, aucune erreur JavaScript ou WebGL non gérée.
Les polices volontairement bloquées et un inventaire interdit par le harnais
restent distingués des erreurs du produit. Serveur et navigateur locaux arrêtés.
La relecture de sidecars de doigtés reste limitée au format moderne `.gp` dans
l'API actuelle ; le succès de lecture GP5 ne prétend pas lever cette limite.

### Build Linux et production observée

Image **Linux/amd64** construite depuis `git archive` de la révision figée,
avec Pixi `server --locked` et l'image de modèles existante
`fretwise-models:20260820-181822`. Le canary utilise l'identifiant exact de l'image,
un système de fichiers en lecture seule, `--network none`, `/tmp` temporaire et
aucun montage NAS. Démarrage, modèles ONNX CPU obligatoires, authentification
(inventaire anonyme 401 puis administrateur éphémère 200), vrais GP5 et liaisons
passent. Aucun client HeadRush construit, même avec le drapeau d'écriture activé
dans cet environnement isolé ; aucune connexion extérieure.

Version promue : **`20261022-093251-c3c12aca`**, sous
`/volume2/docker/fretwise/releases/20261022-093251-c3c12aca`.
Image : `fretwise-web:20261022-093251-c3c12aca`, identifiant
`sha256:1a3125c144a792ae5b0f0d6c5812ff21f7b1b25e53c9a0388fe1c3bfa03e16d2`.
Les 464 fichiers source dans l'image puis dans le conteneur actif correspondent
aux octets archivés du commit ; empreinte du manifeste :
`d0850cc3d4eb5a7c3ea61fd393906dcd3e7fccc0ca643ed07ce9243f05874d79`.
Conteneur `healthy`, `/health/ready` à 200 avec `onnxruntime-cpu` disponible,
y compris depuis [l'URL LAN](https://fretwise.mblanche.direct.ug.link/health/ready).
Quatre fichiers servis (`main.js`, `hand_v2.js`, `headrush.js`, `hand_viz.html`)
correspondent exactement au commit. Sept montages persistants conservés avec
leurs champs et leurs droits ; tunnel Cloudflare non recréé. `current` est
promu atomiquement après ces contrôles, puis revérifié indépendamment.
Le navigateur LAN observe aussi la santé et la page de connexion à 200,
sans erreur JavaScript ni WebGL. Ce contrôle reste anonyme et en lecture seule :
aucune ouverture de partition, aucun calcul ni appel appareil.

La première tentative avait déclenché un retour arrière sain avant promotion :
le contrôle comparait l'ordre non stable de la liste de montages Docker.
Le helper compare désormais les listes triées sans retirer de champ ni de
doublon. Dix simulations du contrôle des montages et six du retour arrière
passent ; la seconde tentative utilise la même image et le même code produit.
Les preuves de la première tentative sont conservées séparément.

Retour arrière conservé :
`/volume2/docker/fretwise/releases/20261020-200305-96629a27`.
**Aucun accès ni aucune écriture HeadRush dans ces opérations.** Cette livraison
web ne qualifie ni comportement au pied, ni persistance matérielle, ni son.

Preuves locales : `output/production-integration-qa-20261022/`, notamment
`final-execution.json`, `coverage-final.json`, `full-suite-final.xml`,
`static-parent-comparison.json`, `browser-final.json`, `linux-build.log`,
`linux-canary.log`, `production-final.json`, `production-runtime-final.json`,
`lan-browser-final.json`, `mount-guard-simulation.json`, `rollback-simulation.json`
et `deployment-attempt-1/`.

## Suite de l'audit — rendu et couverture globale, 21 octobre 2026

Branche `codex/fix-graphics-coverage-80`, issue de `cd13bb60`. Code et tests figés
à `38b668dd` pour une nouvelle validation globale sous Pixi `dev`. Les seuils,
les exclusions et le périmètre de mesure restent ceux de `pyproject.toml` ;
aucune donnée de couverture de l'exécution précédente n'entre dans le résultat
final de cette suite.

### Corrections et nouveaux contrats vérifiés

- Les deux échecs graphiques venaient d'oracles antérieurs au zoom central
  ×1,25 : limite de percussion calculée avec 8 px fixes, référence multiline
  à cinq systèmes au lieu de sept. Le zoom est déjà explicite dans
  [defaults.yaml](../src/fretwise/config/defaults.yaml) (`standard_staff_spacing=10`),
  introduit par `ccfb7753` ; cette configuration n'est pas modifiée. La borne
  utilise maintenant l'espacement
  réel de la portée. La référence multiline seule est actualisée après
  comparaison visuelle : les vingt mesures restent présentes. De nouveaux
  invariants vérifient positions relatives, absence de chevauchement et
  conservation des notes/silences pour plusieurs espacements et largeurs.
- Le rendu des percussions avait aussi un défaut réel : les identifiants GM
  des cymbales produisaient des dièses chromatiques. Le correctif retire ces
  accidentels uniquement en clé de percussion ; comparaison SVG avant/après :
  deux glyphes retirés, notes, positions et durées conservées.
- Les exports PDF sont ouverts et rasterisés dans les tests : dimensions et
  pagination, silences, têtes ouvertes/pleines, points, articulations et
  techniques guitare sont vérifiés sur de vrais documents locaux.
- L'ingestion dataset GP3/4/5 évaluait `int(NoteType)` dans la valeur par défaut
  de `getattr`, même lorsque `.value` existait. Suppression de cette évaluation
  invalide ; des fichiers synthétiques réellement écrits puis relus vérifient
  notes, accords et durées en GP3/4/5, ainsi que les doigtés en GP4/5. Le producteur
  PyGuitarPro GP3 utilisé pour les tests ne sérialise pas ce dernier champ.
  Autres formats et bridges sont couverts
  par des invariants musicaux. La préservation PIMA depuis MusicXML n'est pas
  annoncée : l'import music21 ne restitue pas ce texte dans les objets utilisés.
- L'import de plusieurs versions d'une partition conservait en mémoire le
  chemin déjà archivé après remplacement. L'index est maintenant actualisé ;
  les deux ordres d'arrivée conservent la version la plus grande et archivent
  les autres. L'import Markdown retire seulement les paires `**`, en préservant
  les noms littéraux tels que `*NSYNC` et les astérisques terminaux.
- Un pool de workers Ollama composé uniquement de séparateurs produisait des
  chaînes au lieu de `OllamaWorkerSpec`. Cette entrée suit désormais la branche
  par défaut typée. Les tests couvrent également décisions musicales, erreurs
  fournisseur, reprise/checkpoints et artefacts persistés ; les fournisseurs
  et Notion sont intégralement simulés, sans appel extérieur.

**195 nouveaux cas de test** complètent le corpus. Les tests utilisent des
partitions synthétiques, des répertoires temporaires et des frontières réseau
factices. Les originaux personnels restent intacts. Aucun changement de
l'interface M5, aucun accès HeadRush ni déploiement.

Exemples de contrats : [géométrie du rendu](../tests/test_core_rendering_policy_regressions.py),
[PDF vectoriel](../tests/test_core_pdf_contract_e2e.py),
[export PDF guitare](../tests/test_export_pdf_performance_e2e.py),
[round-trip Guitar Pro](../tests/test_dataset_guitarpro_coverage_contracts.py),
[bibliothèque locale](../tests/test_partitions_workflow_contracts.py),
[production avec fournisseurs factices](../tests/test_gears_production_workflows.py).

### Validation globale de cette suite

Préflight local sur application ASGI complète en profil serveur, modèles
obligatoires : `/health/live`, `/health/ready` et `/api/runtime` répondent 200 ;
ONNX Runtime CPU disponible, sorties MIDI désactivées, aucune connexion
extérieure détectée. Dockerfile et Compose inspectés, aucun conteneur construit
ou déployé. Ce contrôle local ne qualifie pas la configuration de production.

**Suite et couverture globales conformes.** Exécution complète et indépendante
sur `38b668dd` : **5 420 identités uniques, 5 404 réussis, 16 ignorés, aucun
échec ni erreur**. Les résultats des quatre lots correspondent exactement au
corpus collecté (214 fichiers), sans doublon ni omission. Les deux échecs
graphiques historiques passent désormais dans cette suite complète.

Couverture fraîche : **33 867 / 41 244 lignes, soit 82,113762 %**, sur les mêmes
**287 fichiers source**. Le seuil de **80 % est conservé** ; combinaison, rapport
JSON et contrôle du seuil terminent tous avec un code de sortie nul. Les
configurations `pixi.toml`, `pixi.lock` et `pyproject.toml` sont identiques à
`cd13bb60` : aucune exclusion ou réduction de périmètre ajoutée. Durée murale :
1 032,281 s (environ 17 min 12 s).

Les 699 fichiers d'entrée source/tests/configuration gardent leurs empreintes
pendant l'exécution, ainsi que les 16 actifs locaux et leurs originaux. Aucune
tentative de connexion extérieure détectée. Les 16 tests ignorés restent liés
aux fixtures/corpus absents, au paramétrage vide et au privilège de lien
symbolique indisponible ; ils ne sont pas présentés comme exécutés.

Ruff conforme sur les nouveaux tests et correctifs vérifiés, mypy strict conforme
sur les modules de bibliothèque modifiés. Comparaison statique globale avec
`cd13bb60` : dette inchangée, **121 diagnostics Ruff et 1 416 diagnostics mypy**,
aucun ajouté ni retiré. La conformité de la suite et de sa couverture ne signifie
pas que cette dette statique globale est résolue.

Preuves locales : `output/coverage-80-qa/final-execution.json`,
`coverage-final.json`, `full-suite-final.xml`, `static-comparison.json` et
`local-preflight.json`. Comparaisons visuelles :
`output/graphics-fixes-20261021/`. Aucun accès au HeadRush, aucun déploiement.

## Corrections de l'audit du 21 octobre 2026 — logiciel uniquement

Branche isolée `codex/fix-headrush-scenes-and-files`. L'état de travail antérieur
est conservé séparément ; aucune écriture HeadRush, aucun déploiement.

- Sélecteurs NAM/IR interdits dans `params`, y compris binding v1 ; admission par
  inventaire et chargement contrôlé exigés via `files`.
- Scènes : couverture totale des blocs pilotés, `On` initial explicite, cohérence
  avec la première scène ; omission ambiguë et second état refusés.
- Assignations : contrôle de configuration native complète et des actions cachées,
  puis comparaison au manifeste local avant toute mise à jour ou suppression.
  Aucun transfert implicite de propriété d'une scène manuelle ou ancienne.
- Relecture : différences hors plan refusées, dérivés et observations classés
  explicitement ; acquittement de sauvegarde et état après rechargement exigés.
- Archives : chaque état, résultat de correspondance et catalogue consommé est lu
  depuis des octets authentifiés ; dépendance manquante ou altérée refusée.
- Web : import local d'inventaire NAM/IR avec contrôle administrateur, puis même
  liste utilisée par prompt, validation, génération et aperçu. Fichiers/scènes
  visibles ; hypothèse Stomp et qualification physique absente restent explicites.

Les validations et reproductions sont hors matériel, sur fixtures et transports
factices. Elles ne qualifient ni comportement au pied, ni qualité sonore, ni
persistance réelle sur le Core. Le pont complet des assets de performance (L3),
les presets et le niveau de solo par scène restent hors de ce correctif.

### Vérifications de l'audit

Tests adverses : [admission des fichiers](../tests/test_headrush_plan_safety.py),
[application et persistance des scènes](../tests/test_headrush_scene_application_regressions.py),
[cycle CLI](../tests/test_headrush_scene_cli.py),
[inventaire web](../tests/test_headrush_library_web.py),
[archives authentifiées](../tests/test_headrush_campaign_admission.py).

- Préflight local : `/health/live` et `/health/ready` répondent 200 en profil
  serveur, avec modèles ML facultatifs absents et moteur de règles. Ce contrôle
  ne qualifie pas la configuration de production.
- Navigateur local sur données synthétiques : import JSON de bibliothèque,
  affichage NAM/IR et scènes, écriture appareil désactivée. Aucun défaut JavaScript
  observé ; images et favicon absents produisent des 404 attendus dans ce harnais.
  À 390 px, largeur du document et fenêtre toutes deux de 390 px.
- Archive réelle `foot-bank-20261020` relue sans appareil après correction :
  147/147 empreintes conformes, 16 ressources reconstruites. Aucune admission
  supplémentaire ni modification d'archive.
- Ruff et mypy strict : périmètre corrigé conforme ; comparaison globale avec
  `b83f2d5e` retrouve exactement les 121 diagnostics Ruff et 1 416 diagnostics
  mypy préexistants, sans ajout ni retrait.
- Les deux régressions de gravure déjà signalées ont été reproduites : bande de
  percussion trop haute (`45 > 40`) et image standard/tab de dimensions différentes
  de l'instantané (`1600×2078` contre `1600×1387`). Aucun instantané régénéré.

### Bilan final de validation — 21 octobre 2026

Code produit figé à `84b4ee61`, validé sous Pixi, environnement `dev`. Quatre lots
ont exécuté les 5 217 tests initiaux ; huit compléments sur les frontières de
persistance, les archives et l'inventaire concurrent ont ensuite été exécutés
sans modification du produit. L'union des résultats correspond exactement au
corpus final collecté : **5 225 identités uniques, aucun doublon ni cas omis**.

- **5 207 réussis, 16 ignorés, 2 échecs, aucune erreur d'exécution.** Les seuls
  échecs sont les deux défauts graphiques préexistants décrits ci-dessus ; aucun
  nouvel échec fonctionnel observé. Quinze ignorés dépendent de fixtures/corpus
  GP absents ou d'un paramétrage vide ; un dépend du privilège de lien symbolique
  indisponible sur cet hôte Windows.
- Couverture combinée : **29 311 / 41 241 lignes, soit 71,0725 %**. Le seuil
  global de **80 % reste inchangé et échoue**. Les lignes exécutables ajoutées
  par les correctifs sont couvertes à **426 / 467, soit 91,22 %** ; ce taux ne
  remplace pas le critère global. La validation globale reste **non conforme**.
- Ruff conforme sur les fichiers corrigés et nouveaux tests ; mypy strict
  conforme sur les modules corrigés. La dette globale reste celle constatée
  face à `b83f2d5e` : 121 diagnostics Ruff, 1 416 diagnostics mypy, aucun ajout.
- Les 550 fichiers source/tests/configuration présents au début de la validation
  gardent leur empreinte ; seuls trois nouveaux fichiers de tests s'ajoutent. Les 16 actifs
  locaux nécessaires aux tests, hors Git, sont identiques aux originaux. Aucune
  tentative de connexion extérieure détectée dans les cinq exécutions gardées.

Compléments : [persistance et restauration du niveau](../tests/test_headrush_persistence_boundary_regressions.py),
[inventaire remplacé pendant l'import manuel](../tests/test_headrush_manual_inventory_race.py),
[ambiguïté et lecture impossible des archives](../tests/test_headrush_campaign_boundary_regressions.py).
Preuves locales conservées dans `output/headrush-audit-qa/` :
`suite-summary-final.json`, `full-suite-final.xml`, `coverage-final.json`,
`changed-line-coverage.json` et `final-execution.json`.

Aucune écriture ni lecture en direct du Core, aucun appel de fournisseur IA,
aucun déploiement. Les essais matériels et l'écoute restent à autoriser et
réaliser séparément ; ces tests logiciels ne les remplacent pas.

> État initial audité le 13 octobre 2026, checkout `9bef4c41`.
> P0 / jalon 1 : réalisé et validé localement le 13 octobre 2026.
> Branche d'intégration : `codex/headrush-performance-p0`, issue de `9bef4c41`.
> Jalon 2 : réalisé et validé localement le 14 octobre 2026, branche
> `codex/headrush-musical-dossier`, issue du commit P0 `0e479e28`.
> Jalons 3–8 : atelier intégré sur `codex/headrush-complete-workflow`, preuves §7.
> Ce document sépare code disponible, cible et qualification physique restante.
> L'audit initial était hors appareil ; observations et essai IA réels des 14–15 octobre
> sont consignés séparément au §7.

Références : [architecture de recherche](headrush_rig_research_architecture.md),
[spécification de performance](headrush_performance_rigs_spec.md),
[conception historique](headrush_core.md), [qualité du prompt](headrush_prompt_quality.md)
et [fournisseurs IA](rig_ai_providers.md). Le domaine HeadRush reste distinct du
contrat public M5. Les développements et validations passent par Pixi et Git.

## 1. Matrice initiale confrontée au code

**Disponible** signifie implémenté dans le code inspecté ; cela ne prouve ni
déploiement ni qualification sur le firmware actuellement installé.
**Partiel** indique un socle réutilisable avec une limite précise. **Absent**
signifie non implémenté dans le flux HeadRush inspecté. **Inconnu** exige une
preuve supplémentaire, sans valeur par défaut optimiste.

Les lignes ci-dessous référencent le checkout initial ; les noms de fonctions
restent les repères après évolution.

| Capacité | État initial | Preuve et limite | Dépendance / suite |
|---|---|---|---|
| Recherche Web pendant la génération | Disponible | `rig_ai/providers.py:78–119` construit les outils de recherche ; `:206–299` collecte les résultats/citations natifs. Une URL ne prouve pas chaque affirmation. | Réutiliser les fournisseurs, ajouter preuves par affirmation. |
| Contexte musical précis | Partiel | `prompt.py:74–86` reçoit artiste, titre, catalogue, rig existant et `guidance`. `web/rig_ai_routes.py:196–199` accepte seulement artiste/titre/consignes. | Dossier version, partie, arrangement et contraintes joueur. |
| Données Guitar Pro dans le flux HeadRush | Absent | `web/rig_ai_routes.py:81` et `web/device_routes.py:503` construisent le prompt sans analyse GP. Les lecteurs existent indépendamment. | Jalon 2 : adaptateur structuré, sans réécrire les parsers. |
| Extraction GP7/8 | Partiel | `parser/gpif_adapter.py:315–424` expose pistes/accordages/partie ; `:630–686` sections et tempo ; `:1773–1781` diagnostics dont reprises non dépliées. Aucun lecteur d'automations sonores RSE dans cette voie. | Porter limites par champ. Position écrite, occurrence jouée et timecode restent distincts. |
| Extraction GP3/4/5 | Partiel | `parser/guitarpro_adapter.py:80–130` choisit une piste ; `:178–217` tempo par mesure et dynamique forcée à MF ; `:251–259` tempo d'en-tête. | Ne pas annoncer lecture de `mixTableChange` ni dynamique réellement extraite. |
| Provenance persistée | Partiel | `web/rig_ai_routes.py:118–144` conserve les URLs dans le binding ; fournisseur/modèle/statut de recherche restent dans la réponse HTTP `generation`. | Contrat de preuves durable avec source, portée, contradictions, inconnues et producteur. |
| Budget et correction IA | Partiel | `providers.py:92,109,116,150–175` borne sortie/recherche/délai ; `web/rig_ai_routes.py:84–114` autorise une correction technique. | Réutiliser ces bornes ; ajouter cache, reprise et invalidation par dépendance. |
| Catalogue modèles/paramètres | Disponible | `catalog.py:248–282` lit ModuleTypes, catégories et métadonnées Patch. `params.py` valide les valeurs convertibles. | Catalogue distinct des presets, rigs et fichiers. |
| Compatibilité après changement de firmware | Disponible | `compatibility.py:28–75` compare produit, table de modules et paramètres effectivement utilisés sans exiger égalité de firmware live. | Étendre seulement aux nouvelles capacités utilisées ; aucune régénération fondée sur la version seule. |
| Noms de presets et disponibilité contextuelle | Partiel | `client.py:46–57` autorise `blockPresets` et `categoryBlocksFlags` comme lectures ; `build_catalog` ne constitue pas cet inventaire. | Jalon 3 : collecteur qualifié et identité ; nom seul = contenu inconnu. |
| Inventaire des rigs | Partiel | `client.py:337–352` liste GUID/nom/couleur ; `snapshot.py:135` capture seulement le rig chargé. | Indexer exports et snapshots. Charger un autre rig est une mutation, exclue d'un inventaire passif. |
| NAM, IR, clones et convolutions présents | Absent | `prompt_catalog.py:143` annonce absence d'inventaire des fichiers ; les sélecteurs texte non énumérés ne sont pas importables par `device_value`. | Résolution exacte des assets, empreinte, calibration et rôle ampli seul/chaîne complète. |
| Plan de chaîne et paramètres | Disponible | `plan.py:133–240` résout modèles, placement et paramètres ; `chain.py:36–49` impose profil de slots. | Profil de placement FretWise, pas limite universelle du Core ; nouveaux layouts demandent contrat distinct. |
| Rejet des options ignorées | Absent au départ | `prompt.py:257–308` vérifie formes connues sans fermer les objets ; `plan.py:143–225` ignore champs supplémentaires de performance et placement. | **Jalon 1 / H01 prioritaire** : rejet localisé avant stockage ou application, bindings valides préservés. |
| Programmation scènes / footswitches | Absent | `plan.py` ne compile pas Hardware Assign ; `pusher.py:50` exclut `/Evil/Engine/FootSwitch` des racines d'écriture. | Qualification puis compilation de bypass simples ; conserver exclusion tant que contrat non qualifié. |
| Capture des assignations | Disponible | `snapshot.py:36,45–62,135` capture FootSwitch ; son diff sert de preuve d'état. | Capturer ne prouve ni compréhension des enums ni persistance des scènes. |
| Consentement et dérive matérielle | Partiel | `pusher.py:105–128` lie jeton aux opérations, puis compare ID/nom/ModuleTypes ; aucun paramètre ou FootSwitch dans `device_token`. | H10/H17 : préconditions complètes, comparaison à l'aperçu, nouvelle revue si dérive. |
| Application, relecture, sauvegarde | Partiel | `pusher.py:293–315` applique puis relit chaîne/paramètres et peut sauvegarder. Aucun journal durable de reprise après réponse perdue. | H11/H12 : distinguer effectué/inconnu/persisté, relecture avant reprise ; aucune relance aveugle. |
| Simulation musicale, groupes, conflits de presets | Absent | Aucun contrat de performance ni compilateur dédié dans `devices/headrush_core/`. | Jalons 4–7 après contrats d'intention et capacités. |
| Jouabilité autonome et qualité sonore | Inconnu pour les futurs rigs | Aucun essai de scènes, commandes au pied ou audio dans cette session. | H12–H16 sur rig de test autorisé ; aucune mention « prêt à jouer » avant ces preuves. |

## 2. Décisions et ordre de réalisation

Un responsable unique intègre. Développement senior possède le contrat et son
raccordement ; QA vérifie les entrées adverses et la non-régression ; métier
vérifie l'intention musicale et les messages ; intégration vérifie Pixi, Git et
les limites de livraison. Les rigs personnels et changements étrangers restent
hors incréments.

| Jalon demandé | Travail et condition de sortie | Dépendances | État |
|---|---|---|---|
| 1 — Fermer les faux succès (P0) | Contrat du binding existant fermé ; erreurs localisées ; aucune scène/assignation/option inconnue acceptée puis oubliée ; corpus valide conservé. | H01, routes import/génération et accès direct au plan. | Réalisé, preuves §5 |
| 2 — Dossier musical et preuves | Contrats versionnés : version/partie/arrangement, champs GP extraits et limitations, affirmations et sources, provenance des appels. | Socle parsers et recherche existants ; cas adverses recherche ci-dessous. | Réalisé localement, preuves §6 ; recherche modulaire et appel OpenAI explicite intégrés §7 |
| 3 — Capacités et inventaires (P1) | Modèles, presets, rigs, assets séparés ; contenu connu/inconnu ; lectures sans chargement implicite ; profils mode/banque/gestes. | Catalogue, snapshots, exports locaux ; qualification matérielle distincte. | Terminé dans la portée observée : 277 modèles, 2 369 noms de presets, 138 rigs, 393 fichiers dans six racines ; provenance et capacités établies/refusées/inconnues explicites. Les contenus sont à résoudre lorsqu'un candidat les exige |
| 4 — Intentions et candidats | Besoins par passage et variantes comparables : simplicité, référence, ergonomie. Arrangement multipiste explicite. | Jalons 2–3 ; aucun NAM par défaut. | Générateur bypass et comparaison livrés ; demandes de gain/niveau non représentées refusées explicitement |
| 5 — Schéma, simulation et aperçu (P2) | État initial, propriétaires de contrôles, rappels déterministes, ressources résidentes, gestes et transitions simulés. | Jalons 1–4 ; H01–H11, H17–H18 hors appareil. | Livré et testé hors appareil ; préparation native locale raccordée à l'atelier dans le sous-ensemble observé |
| 6 - Scènes simples (P3) | Compilation bypass, plan exact, sauvegarde, relecture, persistance et essai physique. | Profil qualifié, rig de test et autorisation de session. | Scènes Scratch qualifiées et application RAM raccordée à l'atelier/CLI dans ce sous-ensemble ; transaction regroupée de six champs testée hors appareil, pas encore exécutée sur le Core |
| 7 — Groupes, presets, NAM, plusieurs configurations (P4/P5) | Identités/empreintes d'assets, effets indirects des presets, alternances et ressources vérifiées. | Scènes simples éprouvées ; qualification propre à chaque extension. | Contrats, résolution, simulation et import des fichiers TONE3000 locaux livrés ; métadonnées NAM 5.2 et scène existante à deux états observées. Application native intégrée des groupes, rappels de presets et variantes NAM encore absente |
| 8 — Retours et historique | Conditions d'écoute, variantes, préférences et invalidation ciblée conservées. | Candidats/versionnements ; preuve documentaire séparée de préférence sonore. | Livré ; essais d'interface synthétiques distincts d'écoutes réelles |

Les trois usages sont accessibles dans l'atelier hors appareil : **Passages**,
**Pédales et groupes**, **Mixte**.
P0 n'ajoute aucun de ces comportements ; il empêche de les annoncer comme
importés lorsque seul un rig statique est produit. Le premier MVP matériel peut
être utile avec les modules actuels, sans attendre NAM.

## 3. Plan de validation H01–H18

Cette table indique les preuves à produire, pas des tests déjà réussis.

| Cas | Preuve hors appareil | Preuve matérielle restante |
|---|---|---|
| H01 Champs ignorés | Refus localisé à chaque frontière : réponse LLM, import, plan, bibliothèque. Corpus existant valide. | Aucune pour le rejet. |
| H02 Résidu solo | Couplet → Solo → Couplet retrouve tous les contrôles possédés. | Relecture et écoute des niveaux/queues. |
| H03 Répétition libre | Solo direct, refrain → couplet et rappel répété déterministes. | Idempotence du rappel réellement adressé. |
| H04 Effet libre | Conservation ou remise à zéro conforme à la politique. | Vérifier interactions scène/commande manuelle. |
| H05 Groupes | Deux états explicites ; autres contrôles inchangés. | Alternance après commandes intercalées. |
| H06 Chevauchement | Refus des propriétaires concurrents au MVP. | Aucun chevauchement autorisé sans qualification future. |
| H07 Maintien | Refus des séquences sans sémantique qualifiée, dont release absent. | Appui/release et interactions réelles. |
| H08 Adressage | Instance ≠ slot ≠ scène ≠ bouton ; résolution après déplacement. | Correspondance banque/mode/gestes. |
| H09 Presets/assets | Dépendance absente, renommée ou homonyme refusée. | Présence et contenu exacts des dépendances. |
| H10 Consentement | Tout changement des opérations invalide l'aperçu. | Plan appliqué identique au plan approuvé. |
| H11 Panne partielle | Panne injectée après chaque mutation, réponse perdue ; état incertain, pas de rejeu aveugle. | Relecture/récupération sur rig de test. |
| H12 Persistance | Transport factice séparant RAM et stockage. | Sauver, charger ailleurs, recharger ; redémarrage seulement si autorisé. |
| H13 Ressources | Résidents comptés même bypassés ; fichiers et contraintes Full/Lite. | DSP et compatibilité de chaîne observés. |
| H14 Audio | Contrat distinct pour bypass, preset, scène, Doubling et changement de rig. | Niveau, clics, latence et queues mesurés séparément. |
| H15 Autonomie | Aucun besoin réseau/LLM dans le plan de jeu. | Jeu avec FretWise déconnecté. |
| H16 Jeu humain | Compter banques, gestes et utilitaires ; secours accessibles. | Passage rapide, erreur d'appui et retour libre. |
| H17 Dérive | Mutation de paramètres/assignations après aperçu invalide préconditions. | Modification tactile avant application refusée. |
| H18 Portée presets | Empreinte, contrôles indirects, propriétaire partagé ; refus si portée inconnue. | Pas d'écrasement implicite d'un preset partagé. |

Pour le jalon 2, ajouter les cas de recherche de la spécification : bonne URL
mais mauvaise version ; affirmation absente de la source ; copies d'une même
interview regroupées ; RSE non lu et reprise non dépliée visibles comme limites ;
deux guitares simultanées exigeant arrangement ; provenance révisée sans prétendre
améliorer le son. Pour les jalons suivants : presets homonymes/absents, candidat
impossible au pied, solo amélioré mais couplet dégradé, comparaison à niveau égal,
invalidation ciblée après modification GP/preset/monitoring.

## 4. Qualification matérielle et inconnues

Les [notes officielles 5.2, p.3](https://cdn.inmusicbrands.com/Software/SGEE/52/READ%20ME%20-%20HeadRush%20Core%20Firmware%20Update%20Instructions%20v5.2.0.pdf#page=3)
ont été relues le 13 octobre 2026 : deux captures NAM A2 Full par rig ou quatre
A2 Lite via deux blocs doublés, avec prise en charge des métadonnées de
calibration. Ce plafond constructeur ne démontre ni la présence des fichiers
ni le contrat API du Core de l'utilisateur, ni un budget DSP garanti.

La [FAQ constructeur, scènes et presets de blocs](https://support.headrushfx.com/en/support/solutions/articles/69000844379-headrush-core-frequently-asked-questions)
confirme leur existence et la réutilisation des presets entre rigs. Elle ne
qualifie pas les propriétés HTTP, l'adressage direct du deuxième état ou
l'empreinte des contenus. Le manuel 5.2 reste la référence prévue par la
spécification ; sa relecture Web a échoué pendant cet audit. Aucune affirmation
supplémentaire n'en est présentée comme revérifiée ici.

À isoler dans le profil de capacités : rappel direct versus alternance, mémoire
d'alternance, geste momentané de groupe, portée de Doubling avec plusieurs blocs,
mode/banque persistés ou transitoires, écrasements indirects d'un preset et
préservation des queues par type de transition. Les observations historiques
décrites dans `headrush_core.md` restent bornées à leur expérience d'origine.

Alternative vérifiable tant que ces points restent inconnus : conception et
simulation hors ligne ; rig statique via le contrat existant ; fiche de montage
et prérequis explicites. Aucune simulation ne vaut une validation au pied.

## 5. Journal d'incréments

| Incrément | Décision | Preuves | Limites / prochaine étape |
|---|---|---|---|
| État initial — 2026-10-13 | Priorité H01 avant enrichissement du prompt ou des écritures. | Lecture code/configuration et sources constructeur ci-dessus. | Ni fournisseur IA appelé, ni HeadRush contacté, ni déploiement. |
| P0 — 2026-10-13 | Contrat v1 fermé ; imports, plan et chargement refusent les options non compilées. Une correction IA ne peut pas supprimer silencieusement une fonction non prise en charge. | 458 tests ciblés réussis, dont 64 nouveaux cas P0 ; Ruff et mypy ciblés réussis ; contrôle navigateur et readiness local ci-dessous. | Non déployé. Aucun contact HeadRush ni appel fournisseur réel. Ensuite dossier musical/provenance et inventaire passif. |

### P0 — contrat effectivement livré

Le module [binding_contract.py](../src/fretwise/devices/headrush_core/binding_contract.py)
est partagé entre import, chargement CLI, lecture du rig enregistré et construction
du plan. Les champs acceptés restent ceux du format historique :

- Racine : `schemaVersion`, `device`, `rig`, `song`, `tone`, `confidence`, `sources`, `blocks`.
- `device` : `deviceId`, `appVersion` ; `rig` : `name`, `programChange`.
- `song` : `artist`, `title` ; `tone` : `summary`, `mustHave`, `avoid`.
- Bloc : `module`, `why`, `params` ; chaque paramètre est résolu contre le catalogue.

Les champs descriptifs sont conservés comme documentation, sans effet matériel.
Une fonction de performance n'est pas ajoutée à ce contrat : même `scenes: []`
est refusé, avec le chemin concerné. Les formes invalides, valeurs non finies ou
non représentables et clés JSON dupliquées sont refusées. Le décodage HTTP de
l'import contrôle les doublons avant toute perte de clé par le lecteur JSON.
Les réparations historiques des champs absents et noms de rigs restent disponibles.
Les plans d'allocation Program Change sans blocs restent possibles ; un import
de proposition musicale exige toujours une chaîne non vide.

La génération IA peut encore corriger une erreur technique de module/paramètre,
une seule fois. Un champ non supporté ou une clé dupliquée interrompt ce chemin :
aucune suppression automatique de l'intention pour rendre la réponse acceptable.
Si un fichier enregistré existe mais est invalide, sa lecture renvoie
`422 stored_rig_invalid` ; aucun repli silencieux vers le rig embarqué et aucun
écrasement du fichier. La liste des rigs reste un index descriptif, pas une
validation complète de chaque fichier ; la lecture effective applique le contrôle.

### Preuves exécutées

- **64 nouveaux tests** : [contrat](../tests/test_headrush_binding_contract.py) et
  [API](../tests/test_headrush_binding_api.py). Rejets racine/sections/blocs,
  doublons texte/objet HTTP/fichier, préservation octet pour octet, absence de
  remplacement par le bundle, réparation IA qui ne retire pas une scène,
  cas Program Change seul et quatre fixtures de bindings historiques.
- **458 tests de régression réussis** : cœur HeadRush, prompt, compatibilité,
  import/API, Studio, images, fournisseurs simulés, préférences/secrets et UI.
  Rapport local : `output/headrush-p0/pytest.xml` (hors Git).
- **Ruff** : cinq modules Python modifiés et deux fichiers de tests, sans erreur.
  **mypy strict** : cinq modules, `--follow-imports=silent`, sans erreur.
  Ce résultat ciblé ne constitue pas une validation complète du dépôt.
- **Pixi** : `pixi lock --check` réussi, aucune dépendance changée.
- **Préflight serveur local** : Dockerfile/Compose inspectés ; application en
  profil `server`, stockage temporaire et modèles ML requis ; `/health/ready`
  renvoie `200`, `status: ready`, moteur `onnxruntime-cpu`, bundle
  `fingering-production-2026-08-20`. Aucun conteneur de production modifié.
- **Navigateur réel local** : Studio et formulaire partagés servis à
  `127.0.0.1:8876`, stockage isolé, réseau sortant interdit dans le harness.
  Import d'une chaîne valide augmentée de `scenes` : `422`, message
  « Refusé : rien n'a été enregistré », chemin `scenes` affiché ; rig existant
  conservé octet pour octet. Capture : `output/playwright/headrush-p0-refused.png`.
  Images appareil neutralisées pendant ce contrôle ; aucune preuve d'affichage
  des images live ou de disponibilité de l'instrument.
- **Protection des travaux étrangers** : empreintes SHA-256 des deux fichiers
  personnels initialement modifiés inchangées après tests ; ni ces fichiers ni
  les artefacts de test ne font partie du commit. M5 inchangé.

Relectures croisées : métier a confronté le contrat aux cinq rigs locaux valides
(dont un personnel, lu seulement) ; QA a identifié et testé les pertes d'intention
par réparation automatique et par doublons HTTP/stockage. Intégration a corrigé
ces frontières avant validation finale.

### Tranche annoncée après P0 — réalisée au §6

Jalon 2 : introduire `song.context.v1` et `research.evidence.v1` séparément du
binding matériel. Première sortie : dossier local consultable avec identité de
référence, empreinte GP, pistes/accordages/sections/tempos effectivement extraits,
limitations RSE/reprises, provenance fournisseur et affirmations non encore
étayées marquées comme telles. Réutiliser lecteurs et routes existants. Tester
mauvaise version, copies d'une même source et données non extraites avant de
transmettre ce dossier à la génération. Les scènes attendent leur profil de
capacités ; aucune écriture FootSwitch n'est ouverte par P0.

Les comptes rendus doivent conserver séparément : **contrat valide**, **plan
applicable**, **état relu**, **persistance vérifiée**, **jeu/audio vérifiés**.

## 6. Jalon 2 — dossier musical et preuves, 2026-10-14

**Livré localement** : contrats `song.context.v1`, `research.evidence.v1` et
`rig.research.dossier.v1` dans `src/fretwise/rig_research/` ; commande
`fretwise rig-dossier` ; page `/headrush-research` partagée web/Studio, extraction,
consultation, téléchargement et variantes de preuves. Voir
[guide d'utilisation et contrat](headrush_musical_dossier.md).

Décisions :

- Une référence possède version et partie explicites ; sans piste, inventaire
  seulement. Piste choisie par ID source, autres parties déclarées omises.
- GP7/8 réutilise `GpifAdapter` ; positions écrites uniquement. RSE, déroulé joué
  et timecodes restent inconnus. Capo/tempo absent ne devient pas défaut observé.
- GP3/4/5 reste aux métadonnées : anomalies d'attributs du lecteur historique
  empêchent de revendiquer notes/techniques fiables. M1 et M5 inchangés.
- Preuves validées par affirmation/portée ; sources copiées regroupables via
  origine déclarée ; URL seule, mauvaise version et contradiction hors portée
  ne peuvent promouvoir un statut documentaire. Vérification **déclarée**, sans
  consultation automatique ni certificat de vérité.
- Dossiers adressés par empreinte, anciennes variantes préservées ; cache lié
  aux octets GP, sélection, référence et versions. Budget GP 16 Mio, GPIF 32 Mio,
  ZIP 4 096 entrées, JSON 2 Mio. Aucune relance automatique après erreur.
- Import et consultation réservés administrateur en mode multi-utilisateur.
  Rendu texte et sauvegarde atomique ; contenu GP temporaire, données dérivées
  persistées hors Git. Aucun fournisseur ni appareil appelé par ce parcours.

### Preuves exécutées

- **147 tests J2 réussis** : 55 contexte, 36 preuves, 15 cache/stockage/CLI et
  41 routes. Rapport `output/headrush-j2/pytest-dossier.xml`.
  Cas : deux pistes GPIF IDs17/42, GP3/4/5 binaires synthétiques, fichier original
  modifié pendant lecture, fingerprint stable, ZIP/DTD/nombres adverses,
  mauvaise version, origine copiée, absence de support, limites non extraites,
  nouvelles variantes et corruption conservée sans écrasement.
- **548 tests** dans la campagne de régression principale : premiers 83 tests
  J2, 458 tests HeadRush existants et 7 conversions CLI. Les 147 tests J2 finaux
  remplacent ces 83 : **612 cas distincts validés** au total sur ces campagnes.
  Rapport `output/headrush-j2/pytest.xml`. Avertissement connu sur fixture MIDI
  contenant un tempo hors piste zéro ; aucun échec. Le senior a aussi exécuté
  extraction + lecteur GPIF historique : 161 réussis, 1 ignoré avant ajout des
  derniers cas adverses QA.
- **Ruff** : modules et tests modifiés sans erreur. **mypy strict** : huit
  modules du contrat/raccordement, `--follow-imports=silent`, sans erreur.
  Commande `fretwise rig-dossier --help` disponible ; `pixi lock --check` réussi.
- **Sécurité relecture croisée** : correction avant intégration d'un mauvais
  argument passé à la garde admin ; 12 combinaisons réel garde/utilisateur/route
  vérifient refus avant lecture du corps ou accès au stockage. Noms Windows
  réservés refusés ; versions de schéma et normalisation intégrées au cache.
- **Navigateur local** : Studio isolé `127.0.0.1:8877`, fixture synthétique,
  sortie réseau bloquée dans le serveur de contrôle. Inventaire → piste 42 →
  tempo/techniques → cache → import variante → refus mauvaise version →
  réouverture original et variante réussis. Texte `<img ... onerror>` affiché
  littéralement, aucun élément image injecté, aucune erreur JavaScript.
  Capture inspectée : `output/playwright/headrush-j2-dossier.png`.
- **Préflight web** : Dockerfile/Compose et stockage persisté inspectés.
  Application locale profil `server`, modèles requis, `/health/ready` :
  `200 ready`, `onnxruntime-cpu`, bundle `fingering-production-2026-08-20`.
  Page J2 également disponible sur application web complète. **Non déployé**.
- **Préservation** : empreintes des deux fichiers personnels inchangées :
  `bindings.json` `5112d85b6127c9c94210d2aac77664a84c35cc27b3792c9cca61c1dac980ec26` ;
  rig Muse `15af6faa23da893129d2417ee756bcc24adbb3eb17983ec08aa10775fe0a9712`.

### Limites à la clôture historique de J2 et tranche suivante

Le dossier n'est pas encore transmis automatiquement à la génération IA.
`provider_evidence` consigne des métadonnées fournies sans inventer affirmation
ou consultation ; aucun appel réel effectué ici. Pas de scènes, programmation
FootSwitch, qualification matérielle ou écoute. L'import de preuves ne vérifie
pas leur authenticité. Le cache n'impose pas de quota global de stockage.

**Jalon 3** : construire profil de capacités et inventaires distincts modèles,
presets de blocs, rigs, fichiers NAM/IR ; conserver connu/inconnu et empreintes.
Commencer exports/fixtures et transports factices. Tout chargement implicite
d'un autre rig reste exclu d'une collecte passive ; qualification réelle et
écritures demanderont le protocole et les autorisations de session appropriés.

## 7. Atelier intégré, recherche et qualification — 2026-10-14

### Fonctions livrées localement

La page `/headrush-workbench`, partagée web et Studio, relie dossier musical,
recherche modulaire, inventaire, contraintes joueur, candidats, simulation des
commandes, variantes et comptes rendus d'écoute. Même orchestration disponible
via `fretwise rig-workbench`. Le [guide de l'atelier](headrush_workbench.md) décrit
contrats, champs et limites ; le [moteur de performance](headrush_performance_engine.md)
sépare commandes sémantiques et mapping natif à qualifier.

- Inventaires séparés modèles, presets de blocs, rigs et fichiers ; identité,
  contenu connu/inconnu, dépendances et calibration NAM explicites.
- Intentions par passage et variantes utiles, scènes de bypass, groupes libres,
  usage mixte, états ON/OFF complets et retour à tous les contrôles possédés.
  Le générateur refuse explicitement un gain ou niveau demandé qu'il ne représente
  pas. Les intentions avancées acceptent paramètres/presets/sélecteurs seulement
  lorsque leurs effets et propriétaires sont décrits complètement.
- Compilation complète, aperçu, simulation hors ordre et conflits transitifs.
  Plusieurs configurations possibles ; gestes de changement de rig/banque
  inconnus ne deviennent jamais un coût arbitraire respectant le budget.
- Banc d'exécution simulé avec sauvegarde, consentement lié au plan et à sa
  persistance, journal avant effet, état incertain sans rejeu, relecture et
  comparaison après sauvegarde/rechargement factices.
- Historique immuable, réouverture des ressources exactes, préférences et
  observations par passage. Invalidation ciblée : une nouvelle source documentaire
  ne constitue pas une amélioration sonore. Aucun score de fidélité inventé.
- Recherche en trois modules, import manuel strict et appel OpenAI explicite.
  Reçu durable avant appel, cache lié au modèle et aux prompts, aucun nouvel appel
  automatique après réponse incertaine ou refusée. Configuration manuelle conservée.

Commits de socle : `5dabe76b` (inventaires), `e1658bb4` (conception, compilateur,
simulation et historique), après J2 `6aa25f19` et P0 `0e479e28`. Les incréments
suivants du même périmètre sont identifiés dans l'historique Git de la branche.

### Preuves exécutées hors appareil

- **361 tests de l'atelier et des nouveaux contrats** réussis : ressources 32,
  conception 40, performance 48, exécution simulée 61, historique 42, recherche
  modulaire 29, fournisseur 18, orchestration/routes 72, CLI 19.
  Rapport : `output/headrush-workbench/pytest-new.xml`.
- **612 tests de régression** réussis, couvrant HeadRush existant, fournisseurs,
  accès, J2 et conversions CLI. Un avertissement connu sur fixture MIDI, aucun
  échec. Rapport : `output/headrush-workbench/pytest-regression.xml`.
- **66 tests de qualification load-only** réussis, dont 34 adverses QA indépendants.
  Cas : GUID/noms modifiés, bibliothèque absente/renommée/dupliquée, scratch modifié
  malgré `dirty=false`, échec à chaque lecture, réponse perdue, acquittement ambigu,
  disque plein, reprise interdite même avec autre dossier de journal.
- Après l'essai réel, quatre tests de diagnostic fournisseur ont été ajoutés :
  **142 tests** recherche/fournisseur/atelier/CLI réussis sur la version finale,
  dont 22 fournisseur. Ils remplacent les 138 mêmes tests de la campagne initiale :
  **1 043 cas distincts validés**, en incluant régression et qualification factice.
  Rapports finaux : `pytest-research-final.xml` et `pytest-qualification.xml`
  dans `output/headrush-workbench/`.
- Ruff et mypy strict ciblés réussis ; verrou Pixi à jour. Aucun changement de
  dépendance ni d'interface M5. Vérification du dépôt entier non revendiquée.
- Navigateur réel local, stockage synthétique isolé, sortie réseau du serveur
  de contrôle interdite : référence précise, conception, deux candidats,
  Couplet → Solo → Couplet, réouverture d'écoute/historique, import JSON à clé
  répétée refusé, changement de dossier effaçant l'ancien aperçu, texte HTML
  malveillant inerte, export des recherches. Aucune exception JavaScript ; deux
  réponses HTTP 422 attendues pendant les essais adverses. Capture inspectée :
  `output/playwright/headrush-workbench-candidates.png`.
  Le diagnostic de rejet OpenAI est aussi affiché en français dans le navigateur,
  vérifié avec réponse interceptée factice, sans second appel fournisseur.
- Préflight web : Dockerfile/Compose inspectés, application complète profil
  `server`, modèles requis ; `/health/ready` renvoie `200 ready`, moteur
  `onnxruntime-cpu`, bundle `fingering-production-2026-08-20`. Page atelier et
  inventaire de 277 modèles accessibles. Preuve locale `readiness.json` sous
  `output/headrush-workbench/`. **Aucun déploiement mblanche effectué.**

### Observations réelles, sans qualification abusive

Collecte passive à 04:55 UTC : Core_3570, produit HV01, firmware
`5.2.0.2a405ee`, 277 modèles, 138 rigs, 109 noms de presets sur cinq types.
58 lectures (53 GET et cinq requêtes `blockPresets` autorisées en lecture),
deux snapshots cohérents. Table de modules inchangée depuis le catalogue 5.1 :
`f7650e599ccb72090693545cb991a35d008471c71a1488a06667772857cdfe97`.
Aucun chargement implicite ni valeur NAM/IR inventée.
Traces : `output/headrush-workbench/passive/20261014T045552Z/`.

Essai OpenAI unique, clé existante et dossier précis autorisés par le musicien :
référence studio « American Idiot (2004) », piste source 4 (guitare rythmique),
11 sections, autres pistes explicitement omises. Dossier dérivé uniquement ;
fichier GP et notes complètes non envoyés. Modèle `gpt-5.6-terra`, une recherche,
17 106 tokens d'entrée et 2 652 de sortie : **résultat refusé**, plafond total
12 000 dépassé (19 758 consommés) ; 37 sources natives dépassent aussi la limite
de 32 par appel. Neuf affirmations brutes conservées, sans promotion en preuves
ni contrôle complet après le premier refus. Aucun second appel. Le plafond total
est vérifié après réponse ; il ne constitue pas une garantie de coût maximal.
Reçu durable :
`output/headrush-workbench/real-case/research/provider-runs/63ee67530d9e26eb43b1c84bda853531e2ffe7f3827ad61bbecb81f07f30723d.json`.

Deux chargements seulement avaient été autorisés : « #FW - SCRATCH », puis
retour « #FW - Green Day - American Idiot ». Exécution à 05:16 UTC : refus
**avant tout chargement**, car « #FW - beatles - yesterday » était désormais
actif. `loadCalls=[]`, aucune écriture de paramètre/sauvegarde, aucune correction
implicite. Le journal et la réservation anti-rejeu sont conservés. Une nouvelle
double lecture a préparé un plan pour Scratch puis retour Yesterday, soumis à
nouvel accord et confirmation de sauvegarde du rig courant. Ce plan n'est pas
une autorisation ni une preuve d'exécution.

L'utilisateur a ensuite approuvé ce nouveau plan et confirmé Yesterday sauvegardé.
À 05:39:37 UTC, le premier chargement Scratch a été tenté et acquitté. Le journal
est resté `unknown` après détection d'une divergence entre chaîne brute et snapshot ;
le second chargement n'a pas été tenté par cet exécuteur. Une capture enregistrée
affichait déjà l'identité Scratch mais encore les blocs de Yesterday. La lecture
discordante suivante n'a pas été conservée par ce premier harnais.

Deux captures passives à 05:40:19 UTC sont ensuite cohérentes : Scratch contient
Amp au slot 3 et Cab au slot 4, Program Change 112, dialogue fermé, `dirty=false`.
Elles soutiennent l'hypothèse d'une identité publiée avant stabilisation des blocs,
sans prouver un mécanisme interne du firmware. Le journal initial reste immuable.
La reprise préparée porte uniquement sur le retour Yesterday déjà autorisé,
jamais tenté ; elle ne rejoue pas le chargement Scratch.
Preuves : `output/headrush-workbench/passive/reconciliation-20261014T054019Z/` et
`load-only-journals/081abed9ce40ab4b4449c8530ae131b5e3568528fe211f1a2880fb2e19b47df5/`
dans le même dossier `passive`.

La reprise a été revue et testée : **151 tests de qualification réussis**, dont
85 nouveaux cas de retour, portant le cumul à **1 128 cas distincts** sur ces
campagnes. Ruff et mypy strict du module réussis. Retour exécuté à 05:51:05 UTC :
les deux chargements autorisés ont été consommés, aucun autre changement envoyé.
Yesterday est revenu (GUID exact, PC 6), puis deux lectures à 05:54:35 UTC ont
confirmé son état stable. Chaîne canonique, blocs, réglages et FootSwitch concordent
avec l'état avant ; seul `EffectType4` passe de 0 à 3 sur un slot toujours vide.
Cette catégorie correspond à Cab dans les métadonnées actuelles. L'hypothèse d'une
catégorie résiduelle après libération est étayée par d'autres slots vides, mais son
innocuité audio/DSP n'est pas démontrée. Aucun champ ignoré pour contourner l'écart :
le journal de retour reste `unknown`, restauration intégrale non déclarée.

Le bundle éditeur actuel a également été lu par deux GET statiques, sans exécution :
`main.d6006a0b.js`, SHA-256
`b15c551f19e30684eea4968a7e8b91045f535f61cea494628e48702285d5e8f8`.
Il confirme les valeurs de scènes `NO CHANGE=0`, `ON=1`, `OFF=2` et leur nommage.
Cette preuve de code éditeur ne qualifie pas le rappel physique ni le résultat audio.
Traces : `passive/editor-contract-20261014T054529Z/` sous le même dossier de travail.

### Essai de scènes préparé hors appareil

Le retour borné et ses preuves sont versionnés dans `c225e6e2`. Le module suivant,
`scene_qualification.py`, définit une campagne expérimentale avec consentement
distinct, captures et journal, gestes humains liés à des défis, relectures complètes
et état `unknown` sans rejeu. L'adaptateur `scene_transport.py` restreint les appels
aux deux GUID et aux propriétés exactes du plan. Aucun déclencheur de scène inventé,
aucun accès matériel depuis une fixture, aucune sauvegarde/discard implicite.

Le protocole vise Amp.On au slot 3, déjà présent sur Scratch : OFF → ON, configuration
de deux scènes, trois appuis OFF → ON → OFF, inverse exact puis rechargements gardés.
Limites : trois chargements, cinq PUT, trois appuis, zéro sauvegarde. Un écart dérivé
non prévu, un `dirty` restant ou un indicateur de scène résiduel peut empêcher la
restauration ; ce premier harnais ne promet pas une compensation automatique.
Le [protocole détaillé](headrush_hardware_qualification.md#banc-expérimental-de-scènes-en-ram)
présente les six valeurs et les frontières de preuve.

Le prochain plan repose sur les captures source fraîches de 05:54:35 UTC, pas sur
l'ancienne valeur `EffectType4=0`. Banque, mode physique et correspondance des boutons
restent à constater par le musicien ; les dix tuiles de l'éditeur ne les démontrent pas.
L'accès incomplet garde le plan `ready=false`. Aucune des écritures de cet essai n'a
été autorisée ou exécutée. L'ancien accord des deux chargements est entièrement consommé.

Constat humain ultérieur : « Prev Rig » à gauche, « Next Rig » à droite, boutons
centraux vides et aucune indication de banque. Cette disposition correspond au mode
Hybrid décrit dans le [guide officiel 5.2, p.30](https://cdn.inmusicbrands.com/Software/SGEE/52/HeadRush%20Core%20-%20User%20Guide%20-%20v5.2.0.pdf#page=30),
sans identifier la banque active ou la correspondance des indices natifs.
L'absence d'indication est conservée comme inconnue, sans redemander une valeur
invisible. Note locale : `output/headrush-workbench/physical-access-observation.json`.
Le plan préparé `scene-trial-plan.prepared.json`, hash
`3338f994c5d4b2de8f9f01de6a86c3643cd9ce8f779153b6c70576b51decb989`,
est structurellement validé contre les captures réelles ; son exécution reste refusée
par `ready=false`. Une hypothèse explicite « aucun autre delta » ne vaut pas qualification.

Après arbitrage métier/QA, la revue expérimentale suivante propose les boutons centraux
2 et 3 comme **cibles à vérifier**, avec banque « non affichée ». Elle évite d'exiger
l'affichage de labels encore non configurés : le défi après configuration doit prouver
leur présence et leur position avant tout appui. `ready=true` signifie admissible à
ce protocole expérimental, jamais correspondance physique qualifiée. Une absence ou
divergence arrête l'essai, éventuellement avec Scratch encore modifié en RAM ; ce risque
figure dans la demande d'accord. Revue : `output/headrush-workbench/scene-trial-review.md` ;
plan `scene-trial-plan.review.json`, hash
`3e4ed4a8db3513557ef5375be448b45e0c025141bd661a1be2ebc659ab176d4c`.
Ce plan n'est ni une autorisation ni une exécution.

Validation finale hors appareil : **101 tests réussis** (41 harnais, 39 cas adverses QA,
21 adaptateur), rapport `output/headrush-workbench/pytest-scene-trial-final.xml`.
Un premier passage avait reproduit une reprise de défi après interruption de lecture ;
le correctif invalide tout défi dont les lectures ont commencé. Les autres cas couvrent
PUT partiel, réponse perdue, journal copié ou altéré, modification d'une preuve pendant
lecture, champ étranger modifié, métadonnées incohérentes et retour résiduel interdit.
Ruff et mypy strict des deux modules passent. Cumul des campagnes décrites :
**1 229 cas distincts validés**, sans revendiquer une suite globale du dépôt.

### Premier départ réel de l'essai scènes : aucun effet

L'utilisateur a autorisé le plan `3e4ed4a8…d4c`, confirmé les deux rigs sauvegardés
et sa disponibilité. Départ à **06:38:34 UTC (08:38:34 Paris)** : arrêt pendant la
garde source, avant toute tentative. Compteurs : `loads=0`, `puts=0`, `gestures=0`.
Les deux captures concordent ; seul écart avec la référence : `EffectType4: 3 → 0`
sur le slot vide. Yesterday, ses réglages et tous les autres champs comparés concordent.
Le journal conserve `unknown`, aucun défi humain, aucun drapeau de qualification.
La QA a confirmé hors ligne journal, empreintes et absence d'événement `attempt`.

Une seconde revue hors ligne compare les deux nouvelles captures aux deux captures
initiales de Yesterday à 05:39 UTC : égalité complète, en excluant uniquement
`capturedAt` et `cpuPercent`. Empreinte canonique commune
`0e2021c47730f667d4e5f36c144d377586798cd7c17152270f4ae6952800c940`.
C'est une preuve de l'état relu à 06:38 UTC, pas une attribution du changement au
chargement précédent ; ses journaux restent `unknown` et ne sont pas réécrits.

Un nouveau plan remplace seulement les deux captures source et leurs empreintes,
sans changer code, actions, budget ou sauvegardes Scratch :
`output/headrush-workbench/scene-trial-plan.review-v2.json`, hash
`9b7eddc005d29e7eed90470a585d3dd9267f4c725fae132191aa35741d8dc5e4`.
Ancien journal et réservation conservés ; aucune relance automatique.
Ce nouveau plan a ensuite été explicitement autorisé par l'utilisateur.

### Essai v2 : bypass vérifié, publication des scènes observée

Départ à **06:45:06 UTC (08:45:06 Paris)** : Scratch chargé et état complet vérifié,
puis `Amp.On=false` à 06:45:08 et `true` à 06:45:10, chacun corroboré par deux
relectures complètes. À 06:45:11, les six propriétés FootSwitch prévues ont été
envoyées en un PUT. La double lecture suivante est instable : `dirty=true` apparaît
d'abord, puis les deux textes et couleurs sont publiés. L'essai s'arrête `unknown`.
Compteurs exacts : **un chargement, trois PUT, zéro geste**. Aucun inverse,
rechargement, retour, sauvegarde ou discard n'a été tenté.

La réconciliation passive liée au journal confirme ensuite un état stable : les
six valeurs demandées concordent, Amp.On=true, Scratch PC112, dialogue fermé.
Exactement cinq différences avec l'hypothèse initiale de configuration : `dirty`
faux → vrai, `FootSwitchText1/2` vides → `FW QA OFF/ON`, `FootSwitchColour1/2`
−1 → 1. Aucun autre écart. Ce sont des effets observés pour cet essai, pas des
invariants généraux du firmware. Textes présents dans l'API ne prouvent pas encore
leurs positions physiques ; un constat sans appui a été demandé au musicien.

Preuves : sous `output/headrush-workbench/passive/scene-trial-journals/9b7eddc0…c5e4/`,
journal SHA-256 `be44da45337621fe3ff0d6852f7e29eb5438b60dd3835a197891732db6cbfc3d`,
réconciliation `reconciliation-1438417a692a440ea6915ee7ce33ec2b.json`, état stable
`e3d577d1f348b476403c6aa7878f9b614b898fb982f7951ac0fac0c727bcd2bc`.
La QA confirme les empreintes et le journal immuable. Le Core est laissé sur
Scratch modifié en RAM, ampli ON ; aucune restauration ni qualification des gestes
ou de la persistance n'est déclarée.

### Suivi des trois appuis : lecteur validé, constat physique attendu

`scene_reader.py` expose uniquement la capture complète par `CoreClient`.
`scene_witness.py` lie une campagne de lectures à l'accord v2 et aux trois
gestes encore inutilisés. Il vérifie le journal parent et ses preuves, les neuf
fichiers logiciels, les deux captures de départ et l'égalité du périmètre des
gestes. Une réservation unique empêche d'ouvrir un second budget depuis une
copie du plan. Les défis et captures sont persistés ; les différences admises
restent une hypothèse expérimentale explicitement enregistrée. Un résultat
complet ne positionne ni `nativeReady` ni `hardwareQualified` à vrai.

Validation commune : **73 tests réussis** (21 métier, 47 QA adverses,
5 lecteur), Ruff et mypy strict propres. Rapport :
`output/headrush-workbench/pytest-scene-witness-final.xml`.
Plan local validé sans contact appareil :
`output/headrush-workbench/scene-witness-plan.review.json`, empreinte
`29a822ee740e1531b888ac276e28427a47c6f6f7598cd38841c2f19dd4bf577a`.
Revue lisible : `output/headrush-workbench/scene-witness-review.md`.
La préparation antérieure au dernier durcissement logiciel est conservée comme
`scene-witness-plan.superseded-before-start.json` ; elle n'a jamais été démarrée.

Cette campagne n'a pas démarré : aucun nouveau contact matériel, aucune
réservation ni aucun appui. Le relevé humain des cinq étiquettes physiques reste
nécessaire ; leur position ne peut pas être déduite des textes de l'API.
L'accord v2 couvre déjà les trois appuis prévus et n'est pas redemandé.
Le lecteur ne contient aucun chargement, PUT, sauvegarde, discard ou retour.
Ces nouveaux modules servent le suivi local ; aucune route ni interface web
n'est modifiée et aucun déploiement de production n'est effectué.

### Constat physique négatif : boutons centraux vides

L'utilisateur rapporte ensuite : « page scratch, rien sur les boutons à part
prev rig et next rig ». L'accès physique OFF/ON n'est donc pas corroboré ; aucun
appui n'est guidé et les trois gestes autorisés restent inutilisés. La campagne
du lecteur n'est pas démarrée et aucune réservation n'est créée.

Deux captures passives du **14 octobre à 07:51:23 UTC (09:51:23 Paris)**
confirment Scratch, ampli ON, dirty=true, et exactement le même état complet que
la référence configurée : zéro différence, empreinte stable
`e3d577d1f348b476403c6aa7878f9b614b898fb982f7951ac0fac0c727bcd2bc`.
Preuves : `output/headrush-workbench/passive/physical-access-20261014T075123Z/`.
Ces lectures GET n'ajoutent aucun chargement, PUT, sauvegarde ou geste.

`Module1/2=Unassigned` est observé, mais ne suffit pas à expliquer les boutons
vides : le bundle de l'éditeur affiche une tuile si `ModeNew=SCENE`, y compris
avec Unassigned. Le manuel p.33 n'exige pas d'assignation de bloc préalable.
Aucune modification de Module/Operation n'est donc justifiée sur cette base.
L'illustration officielle p.32 place la banque B en haut, A en bas ; son
rapprochement avec les dix tuiles ordonnées du bundle suggère que 1–5 appartiennent
à B et 6–10 à A. **Cette correspondance reste une inférence**, et la banque
active n'est pas connue. En Hybrid, les deux boutons extrêmes servent à la
navigation de rigs. Les textes API ne prouvent donc pas leur accessibilité.

Le musicien est invité à ouvrir uniquement Hardware Assign par son icône pour
relever rangée, position et repères A/B des deux textes, sans toucher les cases,
les réglages ou les boutons au pied. Cette consultation ne modifie pas le
périmètre d'actions déjà autorisé. Aucun changement de banque ou de mode n'est
exécuté ni demandé dans cette vérification.

### Banque B confirmée puis retrait manuel des deux scènes

L'utilisateur confirme voir `FW QA OFF` et `FW QA ON` dans la banque B de
Hardware Assign, puis rapporte les avoir retirées par erreur. Le premier
constat établit leur banque dans cette interface ; il ne prouve toujours pas
la banque active de l'écran principal ni le mapping de chaque indice physique.
Le plan précédent n'est pas relancé et le témoin reste non démarré.

Deux lectures GET à **08:19:11 UTC (10:19:11 Paris)** sont concordantes : Scratch
reste sélectionné, dirty=true. `ModeNew1/2` est passé de 2 à 0 ; les deux textes
natifs sont vides et leurs couleurs valent -1. `UserFootSwitchText1/2` et les
actions `Scene1_3_Mode=2`, `Scene2_3_Mode=1` sont encore mémorisés. **Amp.On est
désormais false** ; le rapport humain n'établit pas la cause de ce changement.
Zéro autre différence avec la référence configurée. Aucune de ces lectures ne
produit de PUT, chargement ou appui guidé.

Preuves : `output/headrush-workbench/passive/scenes-removed-20261014T081911Z/`,
état stable `1f4f42bfae991f7befaf02d62fce80fceae6e3b15ca3c19d8756c72a7568daa2`.
La remise en place se prépare depuis ces nouvelles captures, avec accord
matériel distinct avant toute écriture : rétablir Amp.On=true, nettoyer les
quatre champs utilisateur/scène résiduels de 1/2 suivant le backup original,
et configurer deux scènes sur 7/8. Leur correspondance avec les cases centrales
de A reste une hypothèse à corroborer après configuration. Aucun changement de
banque, mode, modèle, preset, MIDI, sauvegarde, discard ou chargement n'est prévu.

Le module local `scene_repair.py` et son adaptateur ont été validés sur
**62 tests** (18 métier, 44 QA adverses), avec Ruff et mypy strict propres.
Empreinte du module testé :
`7d18b01fc3fdddeefafe5927ee58fbc12485c8e8c60039e98376d830f25e953b`.
La revue locale `output/headrush-workbench/scene-repair-plan.review.json`
porte l'empreinte
`9bcf092d70b58d283fc77eb005d2ca153cfcda6cebe5ee9830c148b3f634df75`.
Compilation des preuves réelles et validation du lanceur : aucune erreur,
aucun contact matériel. L'adaptateur ne permet que les deux payloads ordonnés,
une fois chacun ; perte de réponse ou dérive donne `unknown` sans compensation.
Ce plan reste **non autorisé et non exécuté**. L'accord v2 n'est pas transposé
implicitement aux nouvelles cibles 7/8.

Le lecteur accepte désormais une campagne issue uniquement d'un journal de
réparation réel, vérifié et complet. Ses deux références initiales doivent être
les dernières captures après la seconde écriture ; aucun état synthétique ou
ancien journal `unknown` ne peut les remplacer. Les positions physiques des
deux noms restent à relever après réparation, avant tout appui.

La suite commune du lecteur passe **134 tests** : 73 existants et 61 nouveaux
(31 fonctionnels, 30 QA indépendants), avec Ruff et mypy strict propres.
Rapport : `output/headrush-workbench/pytest-scene-repaired-witness-final.xml`.
L'enveloppe nouvelle conserve chaque variation de `LastScene` dans {-1, 6, 7},
et des vingt booléens `SceneActive1..10` / `FootSwitchOn1..10`, sans leur prêter
une sémantique qualifiée. Les autres champs restent gardés, sauf Amp.On attendu,
horodatage et charge CPU. Le lecteur ne réalise aucune écriture.

Deux nouvelles lectures à **08:41:52 UTC (10:41:52 Paris)** confirment exactement
l'état post-retrait : Scratch modifié, ampli OFF, même empreinte stable.
Preuves : `output/headrush-workbench/passive/scenes-removed-20261014T084152Z/`.
La revue `output/headrush-workbench/scene-repair-review.md` regroupe les deux
écritures et les trois appuis conditionnels pour un nouvel accord unique.
En cas de réussite complète, Scratch restera modifié en mémoire, ampli OFF.
Aucun chargement, sauvegarde, discard, retour à Yesterday ou changement de
banque/mode n'est inclus ; aucune qualification globale n'est déclarée.

### Remise en place autorisée, arrêt avant toute écriture

Le musicien autorise explicitement les deux phases de la session
`4c5f2cc2e9e31e2236b5834803489b88da793f0ec9e590dec052b1693de1b680`.
L'essai du **14 octobre à 08:47:30 UTC (10:47:30 Paris)** s'arrête durant la
première lecture de garde : `puts=0`, `completed=0`, `pending=null`, `reads=1`.
Aucun événement capture ou tentative PUT n'est enregistré. Le journal est
terminal `unknown` ; sa cause exacte n'a pas été conservée par le gestionnaire
d'erreur et n'est pas établie. Il reste intact avec sa réservation.

Journal : `output/headrush-workbench/passive/scene-repair-journals/9bcf092d70b58d283fc77eb005d2ca153cfcda6cebe5ee9830c148b3f634df75/journal.json`.
Deux lectures passives à 08:48:05 UTC puis deux captures avec le même adaptateur
et archivage à 08:50:08 UTC réussissent et correspondent exactement au plan.
Ce diagnostic n'emploie aucun client capable d'écrire et ne reprend pas l'essai.
Preuves : `output/headrush-workbench/passive/repair-read-diagnostic-20261014T085008Z/`.

Une proposition distincte conserve les mêmes actions, états et code testé,
avec les captures fraîches et le lien vers l'essai arrêté sans écriture :
`output/headrush-workbench/scene-repair-review-v2.md`.
Elle n'est pas exécutée ; la revue initiale imposant l'arrêt sans répétition,
un nouvel accord est requis pour recommencer cet essai précis.

### Deuxième arrêt avant écriture et diagnostic des exceptions

Après accord explicite pour recommencer, l'essai du **14 octobre à 09:05:29 UTC
(11:05:29 Paris)** s'arrête également avant la première capture : une lecture
tentée, zéro PUT, zéro chargement, zéro geste, aucune opération en attente.
Journal terminal conservé sous
`output/headrush-workbench/passive/scene-repair-journals/34de710fbcfc475e02cac4eaea10a52b1e87482d6df900316a242b24d13ee778/journal.json`.

Le contrôle complet avec verrou, vérification des preuves et archivage passe
ensuite en lecture seule à 09:07:11 UTC : 28 GET, deux captures conformes.
Le lanceur exact, dont l'appel d'exécution est remplacé par ce seul contrôle,
passe aussi à 09:08:36 UTC. L'audit QA rejoue le chemin complet hors ligne et
atteint la garde validée avant l'écrivain factice volontairement interdit.
Aucun défaut déterministe n'est reproduit ; les deux causes réelles restent
inconnues. Les délais proches de 2,7 secondes ne prouvent pas un timeout.

Preuves : `output/headrush-workbench/passive/guard-diagnostic-20261014T090711Z/`
et `output/headrush-workbench/passive/launcher-diagnostic-20261014T090836Z/`.
Ces diagnostics ne réservent ni ne reprennent une réparation.

Le correctif local ajoute seulement une journalisation d'exception avec cause
et pile, **après** enregistrement du journal terminal. Aucun contrôle, schéma,
budget, appel natif ou comportement de reprise n'est modifié. Le contexte ajouté
est limité à étape/index ; les messages d'exception ne sont pas présentés comme
bornés ou expurgés. Ils restent dans les journaux locaux.

Validation : suite commune de **199 tests réussis**, puis **66 tests de réparation
réussis sur la version finale**, incluant quatre tests de diagnostic et la panne
d'un gestionnaire de logs. Ruff et mypy strict propres. Les 134 tests du lecteur
appartiennent à la suite commune ; le dernier ajustement déplace seulement le
log après l'enregistrement terminal. Aucun déploiement web n'est concerné.

Une troisième proposition conserve les mêmes deux écritures et les trois
appuis conditionnels, avec le diagnostic corrigé et deux lectures complètes
de préflight immédiatement avant l'essai. Un préflight non conforme arrête
avant toute réservation ou écriture. Aucune troisième tentative n'est exécutée.
Revue : `output/headrush-workbench/scene-repair-review-v3.md` ; accord distinct
requis conformément à l'arrêt sans répétition des revues déjà approuvées.

### Remise en place réellement exécutée et vérifiée

Après accord explicite sur la revue v3, deux lectures de préflight concordantes
à **09:43:47 UTC (11:43:47 Paris)** valident l'état attendu, sans mutation.
L'exécution démarre à 09:44:01 UTC et se termine vérifiée à **09:44:11 UTC
(11:44:11 Paris)** : **deux PUT, neuf captures, deux opérations terminées**.
Aucun chargement, sauvegarde, discard, compensation ou appui n'a été effectué.

L'ampli est ON. Les quatre champs résiduels 1/2 sont neutralisés ; les scènes
7/8 portent `FW QA OFF` et `FW QA ON`, avec actions ampli OFF/ON. La première
lecture après la seconde écriture montre seulement le retard de publication
prévu des textes et couleurs 7/8. Les deux suivantes correspondent exactement
à l'état complet attendu. Scratch reste modifié en mémoire.

Journal : `output/headrush-workbench/passive/scene-repair-journals/e805e3a663be79d79e399894d0eae507efde2d8058fdf563831bb50bc04ed7f6/journal.json`.
Empreinte du journal : `8bdfff3dff0100ef546b0ad37d365415bd348c39a167872aae8fb609364f2351`.
Captures finales : `capture-07.json` et `capture-08.json` dans ce répertoire.
État complet stable : `41891a1cc786d0da2273b026eb615fbba802611aa745d1fdb33017a33834fdb5`.

`configurationVerified=true` décrit ce résultat limité. `physicalMappingQualified`,
`nativeReady` et `hardwareQualified` restent false. Les deux journaux antérieurs
restent `unknown` et ne sont pas promus ni modifiés ; leur cause demeure inconnue.

L'accord v3 couvre déjà les trois appuis conditionnels. Le relevé humain des
noms et positions sur l'écran principal est demandé avant de préparer puis
démarrer le lecteur. Aucun nouvel accord n'est requis pour ces mêmes gestes ;
aucun geste ne sera demandé tant que les deux noms ne sont pas accessibles.

### Premier appui OFF observé ; indicateur dirty différent du contrat

Le musicien confirme **OFF en position 2, ON en position 3** sur l'écran principal.
Le témoin démarre avec deux captures conformes à **09:45:36 UTC** puis demande
un seul appui court OFF, relâché. Le musicien confirme ce geste ; aucun second
appui n'est demandé.

La capture de **09:46:30 UTC (11:46:30 Paris)** montre seulement quatre différences :
`Amp.On=true→false`, `LastScene=-1→6`, `SceneActive7=false→true`, et
**`dirty=true→false`**. Les trois premières sont conformes à l'essai ; la dernière
sort du contrat initial. Le témoin s'arrête `unknown`, gestes=1, lectures=3,
nextStep=0, challenge=null. Il n'est ni repris ni promu en succès.

Journal : `output/headrush-workbench/passive/repaired-scene-witness-journals/05e978cc7c56e9fa9ccf5e5023ac9d1c5800771cea52580dbf2063d0ccdf3c69/journal.json`.
Empreinte fichier : `f1daa2595d430f2fb4178b83f3bce5d9788e64ad0a3a4fedd907c0632585d054`.
Deux lectures passives indépendantes à **09:47:21 UTC** sont stables et exactement
identiques à la capture après appui. Preuves :
`output/headrush-workbench/passive/scene-off-observation-20261014T094721Z/`.
État stable : `50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.

La corrélation locale bouton 2 / assignation 7 / ampli OFF est donc documentée,
avec rapport humain et état relu. Aucun résultat global de trois gestes,
persistance ou qualification sonore n'en découle. `dirty=false` ne démontre
aucune sauvegarde ; aucune commande de sauvegarde n'a été envoyée par le suivi.
Le contenu reste différent du Scratch initial et sa persistance n'est pas prouvée.

À ce stade, les deux gestes ON puis OFF restent non effectués. Un suivi distinct est préparé
depuis ces observations, avec `dirty` conservé comme booléen observé et sans lui
attribuer de sens de sauvegarde. Aucun premier appui OFF ne sera rejoué et aucun
nouveau geste ne sera guidé avant revue de ce contrat actualisé.

### Lecteur des deux derniers appuis livré

Le module autonome `scene_finish.py` traite uniquement ON puis OFF. Il audite
le témoin arrêté et ses preuves, exige deux captures de réconciliation distinctes
et postérieures, puis un nouvel accord lié au plan et au parent. Une marque
unique auprès du parent interdit un nouveau budget par copie. Le journal initial
reste inchangé ; le premier OFF n'est pas rejoué. Aucun écrivain natif n'est utilisé.

Deux lectures de départ doivent égaler entièrement l'état OFF réconcilié. Après
chaque rapport humain, deux états stables doivent corroborer ON puis OFF, sous
un budget de 26 captures et deux gestes. dirty est consigné comme booléen, sans
inférence de sauvegarde. Tous les autres réglages restent gardés ; les indicateurs
FootSwitch explicitement déclarés et Amp.On font seuls partie de l'enveloppe.
Les indicateurs de qualification native, matérielle et de persistance restent false.

Validation commune : **79 tests réussis** (18 fonctionnels, 61 QA adverses),
Ruff et mypy strict propres. Rapport :
`output/headrush-workbench/pytest-scene-finish-final.xml`.
Le plan réel et son lanceur passent la validation locale sans aucun contact Core :
`output/headrush-workbench/scene-finish-plan.review.json`, empreinte
`522facdae315f65e953c35c27623281944ca3848c7f06946a4f84dd26e74f9a6`.
Revue lisible : `output/headrush-workbench/scene-finish-review.md`.
Au terme de cette préparation, le suivi est **non autorisé et non démarré** ; aucune réservation
`scene-finish` ni aucun nouvel appui n'a été créé. Les fichiers personnels sont
inchangés. Aucun changement web ni déploiement n'est concerné.

### Deux derniers appuis autorisés, exécutés et observés

Après accord explicite sur le plan `522facdae315f65e953c35c27623281944ca3848c7f06946a4f84dd26e74f9a6`,
version testée `a0cd7b17b661bcdf28a57bf9a4f4eddec18be351`, un préflight passif
à 12:01:19 UTC confirme l'état OFF réconcilié sans différence. Le nouveau suivi
est ensuite démarré. Le musicien déclare séparément chaque appui court relâché :
ON bouton 3, puis OFF bouton 2. Aucun premier OFF n'est rejoué.

| Observation du 14 octobre 2026 | Heure Paris | Amp.On | LastScene | Scène active |
|---|---|---|---|---|
| Départ, deux captures | 14:01:28–29 | false | 6 | 7 |
| Après ON bouton 3, deux captures | 14:07:24–25 | true | 7 | 8 |
| Après OFF bouton 2, deux captures | 14:08:17–18 | false | 6 | 7 |

Journal `complete` : **deux gestes, six lectures, zéro PUT, chargement,
sauvegarde, discard ou compensation**, aucun défi ni échec restant.
`dirty=false` est observé dans les six captures, sans inférence de sauvegarde.
Les quatre différences à chaque transition sont uniquement Amp.On, LastScene,
SceneActive7 et SceneActive8. FootSwitchOn1..9 restent false et FootSwitchOn10
reste true, comme avant. Tous les autres champs stables sont inchangés.

État ON : `66fa1d734094918faf9c30eaeb8896d3944ec04f9edc631e7b5c21b48004addb`.
État final OFF égal au départ :
`50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.
Journal : `output/headrush-workbench/passive/scene-finish-journals/522facdae315f65e953c35c27623281944ca3848c7f06946a4f84dd26e74f9a6/journal.json`.
Empreinte fichier : `ea9473575886695f77e1ea6a1f28f5fc238efc26d8cdaae6a2b75aa5375e1012`.
Audit QA hors appareil : six captures, événements, réservations et dépendances
conformes. Le parent reste `unknown`, empreinte inchangée `f1daa259…585d054`.

Les trois gestes OFF → ON → OFF sont ainsi corroborés localement, à travers
le premier témoin arrêté, ses deux lectures de réconciliation et ce suivi complet.
Ce constat ne transforme pas le premier journal en succès et ne généralise pas
la correspondance à d'autres modes, rigs, boutons ou versions du firmware.
Scratch reste chargé, ampli OFF, scènes temporaires présentes. Aucune restauration
du Scratch initial ni aucun retour à Yesterday n'a été exécuté.
`nativeReady`, `hardwareQualified` et `persistenceQualified` restent false.

### Export audité des preuves de scènes

`scene_evidence.py` consolide hors appareil la réparation, le premier OFF
réconcilié et les deux derniers gestes. La commande locale
`fretwise rig-workbench scene-evidence JOURNAL --output NOUVEAU_FICHIER`
est décrite dans le [guide de l'atelier](headrush_workbench.md).
Le rapport ne contacte pas le Core, ne modifie aucune preuve et n'active aucun
profil du compilateur natif. Les données de fixture sont explicitement séparées
des observations matérielles : `simulated_only` contre `observed_only`.
Appareil, firmware, GUID, contrôle, positions humaines et affectations natives
restent dans la portée déclarée. La banque A est une cible du plan, pas une
lettre prétendument lue sur l'écran. Le parent reste `unknown`.

Validation : **54 tests ciblés réussis** (16 fonctionnels, 38 QA indépendants),
**19 tests de régression CLI réussis**, Ruff et mypy propres. Aucun ancien
auditeur ni fichier logiciel lié aux campagnes matérielles n'a été modifié.
Le véritable export a été exécuté sans contact matériel :
`output/headrush-workbench/scene-evidence.real.json`, identifiant
`90d3b119a02f5d9454069af7d54ee379432931a508024bb214fc0f1be0d28203`.
Il porte `mode=hardware`, `status=observed_only` ; les quatre indicateurs de
qualification native, matérielle, de persistance et audio restent false.

### Préparation H12 : sauvegarder Scratch puis vérifier son rechargement

Le module local `scene_persistence.py` prépare et contrôle une unique sauvegarde
du Scratch courant, un chargement de Yesterday puis un retour à Scratch.
Le [protocole H12](headrush_hardware_qualification.md) précise les gardes, le
journal avant effet, la réservation unique, les captures et l'arrêt sans rejeu.
L'accord devra couvrir explicitement l'écrasement du Scratch sauvegardé par
la configuration QA actuelle, ampli OFF, ainsi que les deux chargements.

La préparation réelle a confronté les quatre captures historiques de Yesterday :
deux à 05:54:35 UTC avec EffectType4=3, deux à 06:38:28–34 UTC avec EffectType4=0.
Seul ce champ diffère, sur l'emplacement 4 vide. Les deux configurations complètes
connues sont explicitement admises pour la destination ; le contrôle final de
Scratch reste inchangé. La cause de cette variation n'est pas déduite.
Comparaison locale : `output/headrush-workbench/yesterday-backup-comparison.json`.

Une nouvelle lecture passive à **12:31:11 UTC (14:31:11 Paris)** retrouve deux
captures stables exactement égales au dernier OFF observé, dialogue fermé.
Aucun chargement ni aucune sauvegarde n'a été effectué.
Plan préparé et validé hors appareil :
`output/headrush-workbench/scene-persistence-plan.review.json`, empreinte
`906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475`.
Revue lisible : `output/headrush-workbench/scene-persistence-review.md`.
Le lanceur `run_scene_persistence.py validate` confirme `errors=[]`, `deviceIO=false`.
Validation finale commune : **72 tests réussis** (55 fonctionnels, 17 QA indépendants),
rapport `output/headrush-workbench/pytest-scene-persistence-final.xml` ; Ruff et
mypy strict propres. Le module figé a pour SHA256
`c9ecc67af94ed0029310053035c7c049b8ebbd011d81aac148ee5491c1854ba3`.
Relecture fonctionnelle et audit indépendant du plan réel conformes : 52 preuves
intactes, aucune réservation H12 créée. Les rigs et bindings personnels sont inchangés.
Au terme de cette préparation, l'essai réel était **non autorisé et non exécuté** ;
aucun indicateur de persistance ou de qualification globale n'était promu.

### H12 autorisé : sauvegarde et rechargement observés

Accord explicite reçu pour le plan `906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475`,
version testée `22a4f64106ab763183be487b7a90837ed36a5f7f`. Le préflight passif
de 14:44:22 Paris retrouve l'état OFF attendu. L'essai termine `complete` à
**14:44:48 Paris**, avec **une sauvegarde, deux chargements et quatorze captures**.
Les trois appels sont acquittés puis corroborés par deux captures stables.

| Opération du 14 octobre 2026 | Heure Paris | Résultat observé |
|---|---|---|
| Sauvegarde de Scratch | 14:44:35 | Configuration complète inchangée, deux relectures |
| Chargement de Yesterday | 14:44:37 | Deux captures stables horodatées 14:44:39–40 ; variante historique EffectType4=3 |
| Retour à Scratch | 14:44:42 | Deux captures stables horodatées 14:44:45–46 ; configuration complète égale au départ |

Les deux publications intermédiaires des chargements sont archivées, sans être
retenues comme preuves finales. Yesterday correspond exactement à sa variante
historique autorisée ; aucune troisième configuration n'a été admise. Scratch
retrouve aussi ses indicateurs initiaux : l'empreinte stable finale reste
`50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.
Scènes `FW QA OFF` / `FW QA ON` sur assignations 7/8 et ampli OFF sont conservés.

Journal : `output/headrush-workbench/passive/scene-persistence-journals/906fcca44a6f9c2277f441c210e0985306ec15e70783b8b9b162bb8a37e63475/journal.json`.
Scellé du journal : `acabdb91c21099f745f27260572e034b38c0c233849dd0b12e60e37f3327f8b2`.
SHA256 fichier : `3fce25ab94282c04ac87dd52f514092202338b823be743627375a54f45b8753b`.
Audit QA indépendant conforme : 52 fichiers référencés, 44 événements, 14 captures,
réservation et parents inchangés. Aucun rappel au pied après rechargement n'a
encore été demandé ou observé.
`persistenceAfterReloadObserved=true` décrit cette seule configuration après
sauvegarde et aller-retour. Aucun PUT de paramètre, discard, geste, compensation
ou redémarrage n'a été effectué. Les indicateurs globaux `nativeReady`,
`hardwareQualified`, `persistenceQualified`, `audioQualified` et
`powerCycleQualified` restent false. Les journaux précédents restent conservés.

**Scratch est désormais enregistré avec la configuration QA, ampli OFF.** Son
ancienne version n'a pas été restaurée, conformément au plan approuvé.

### Préparation native raccordée aux intentions de l'atelier

`native_preparation.py`, les méthodes locales `Workbench.native_candidate` /
`native_intent` et la commande `native-prepare` relient désormais intention,
ressources, catalogue, deux captures locales et chaîne de preuves de scènes.
Le [guide de l'atelier](headrush_workbench.md) décrit les deux origines distinctes.
Le plan sémantique existant est réutilisé ; aucun ancien module épinglé aux essais
matériels ni aucun contrat public de M5 n'a été modifié.

Le rapport séparé `headrush.native-preparation.v1` couvre chaque commande par
une assertion vérifiée, une différence de propriété proposée, ou un refus.
Une configuration conforme ne produit pas d'écriture artificielle. Une paire
de colonnes entièrement neutres peut produire les six différences nécessaires
aux scènes observées ; cela ne qualifie ni six PUT séparés ni leur atomicité.
Tout refus supprime les opérations proposées et la configuration attendue,
et marque toutes les couvertures refusées. Aucune application partielle.

Les preuves restent limitées au même appareil/firmware/rig et à Amp.On slot 3,
avec les accès et libellés observés. L'état initial doit déjà correspondre aux
captures. Une position d'ampli ou un layout incompatibles dans un candidat sont
refusés sans remappage implicite. Le plan de base est recalculé depuis le binding
et comparé ; les méthodes de placement restent refusées, même à valeur égale.
`preserve_current` conserve l'accès, sans affirmer un mode natif ou une banque
visuellement constatée. Aucun preset, groupe, NAM, changement de gain/niveau ou
effet indirect n'est promu par ces seules preuves.

Validation exécutée : **138 tests réussis** (19 nouveaux fonctionnels, 91
régressions atelier/CLI, 28 QA indépendants), Ruff et mypy strict propres ;
relecture métier favorable. Les adverses couvrent faux rapports de preuve,
dérive/colonnes mixtes, contrôles aliasés, boutons inversés, basePlan falsifié,
modification de fichiers pendant le calcul et sortie CLI protégée. Préflight
Docker/Compose/Pixi effectué ; contrôle local readiness réussi séparément.
Le dispatch HTTP n'expose pas cette commande à chemins locaux. Aucun déploiement.

Démonstration CLI hors appareil sur les captures réelles H12 archivées :
`output/headrush-workbench/native-preparation-real/preview.json`.
Résultat `prepared_offline`, origine `loaded_rig`, **sept assertions, zéro
opération et zéro refus** : la configuration demandée est déjà présente.
Empreinte de revue : `3ac771bea1963d283e9cd8f248387a4a48ae9942270a10e9734bb88dfdd3eb12`.
Les captures sont explicitement des fichiers fournis, horodatés 14:44:45–46 Paris,
pas des lectures fraîches. Cette intention QA n'est pas un candidat American Idiot.
Les indicateurs d'application, autorisation et qualification restent false.
Un exécuteur matériel consommant ces propositions reste à intégrer et qualifier.

Le musicien a indiqué une Fender Telecaster ’72 Thinline et une enceinte de
monitoring reliée au Core ; la position du sélecteur reste inconnue. Le protocole
humain `output/headrush-workbench/post-reload-listening-review.md` est préparé
et relu : quatre appuis ON → ON → OFF → OFF, dix lectures maximum, aucun autre
effet. Il couvre un sous-cas H03 et des constats sonores qualitatifs, pas H03
général ni H15. Au terme de cet incrément, l'accord est demandé et l'essai
n'est pas exécuté. Aucune nouvelle mutation du Core après H12.

### Correction du repérage après le premier rappel post-rechargement

Le protocole de quatre appuis a reçu un accord explicite. Ses deux captures
initiales retrouvent l'état OFF attendu. Après la première consigne, le musicien
corrige le repérage : **1 Prev, 2 vide, 3 FW QA OFF, 4 FW QA ON, 5 Next rig**.
Il confirme ensuite un seul appui court et relâché sur ON4. Le plan nommait ON3
et OFF2 : la séquence reste arrêtée, sans exécuter les trois gestes suivants.

Deux lectures de réconciliation à **14:01:19 et 14:01:22 UTC**, le 14 octobre,
retrouvent Scratch stable, ampli ON, dialogue fermé. Empreinte stable :
`66fa1d734094918faf9c30eaeb8896d3944ec04f9edc631e7b5c21b48004addb`.
Les seuls écarts depuis le préflight sont Amp.On, LastScene 6→7,
SceneActive7 true→false et SceneActive8 false→true. Le budget consommé est de
quatre captures et un geste déclaré ; aucune mutation logicielle, sauvegarde,
chargement ou déconnexion. `dirty=false` ne prouve aucune sauvegarde.

Un **clic audible dans l'enceinte** est déclaré. Ce retour qualitatif ne donne
ni sa cause ni une mesure de latence ou de niveau. Aucun constat de coupure
ou de retard n'est fourni. L'ampli est ON en mémoire ; H12 avait enregistré OFF.
Compte rendu : `output/headrush-workbench/post-reload-listening-result.md`.

Le repérage historique OFF2/ON3 est désormais contesté. Les journaux, captures,
export de scènes et aperçu natif antérieurs restent inchangés ; les observations
natives et H12 conservent leur portée, mais l'ancien accès physique ne doit plus
servir à préparer une action. La déclaration corrigée OFF3/ON4 n'est pas
substituée rétroactivement dans la chaîne de preuves.

Une nouvelle séquence distincte ON4→OFF3→OFF3 a reçu un accord explicite sous la
revue `ecb20c1a3310a0bb8cbe49c1f830a94ff367ecf93473ac3b458f171b0bd4d96b`.
Budget propre : trois gestes, huit captures, aucune mutation logicielle,
sauvegarde, chargement ou déconnexion. Ses deux lectures initiales retrouvent
exactement ON stable. Le rappel ON4, déclaré court et relâché, est corroboré
à 17:42:33–34 Paris par deux captures identiques au préflight hors temps/CPU.
Le musicien décrit alors une absence de clic et de retard ; ce retour qualitatif
ne démontre pas un changement sonore isolé lors de ON→ON.

Après la consigne OFF3, la première lecture à 17:46:04 Paris retrouve exactement
ON. La garde arrête la séquence sans deuxième lecture OFF ni dernière consigne.
Le musicien précise ensuite avoir alterné plusieurs fois les deux boutons,
avec changement sonore. Le nombre réel et le dernier geste sont inconnus :
l'ancienne interprétation d'un OFF unique est remplacée dans le journal courant,
et sa version antérieure reste archivée. ON est compatible avec ces alternances ;
aucune panne du rappel OFF n'est établie.

Bilan : cinq captures sur huit, un premier geste isolé confirmé puis plusieurs
gestes non dénombrés ; respect du budget de trois gestes non établi. Aucun
chargement, sauvegarde ou changement logiciel. L'essai corrigé reste `stopped`.
Compte rendu : `output/headrush-workbench/post-reload-listening-corrected-result.md`.
Un contrôle séparé limité à OFF puis OFF a ensuite été préparé ; sa réalisation
distincte est décrite ci-dessous.

### Contrôle OFF isolé puis répété : résultat observé

La revue `f7ad9bd714213eec686ffac8d47371840cedaea3f8723d657f6863b4654f0b21`
reçoit un accord pour deux appuis guidés sur le même OFF central 3/5, six
captures maximum, aucun autre effet. Le départ à 17:56:44–45 Paris retrouve ON.
Le premier appui, confirmé « fait et oui », est corroboré par deux captures OFF
à 17:58:50–51. Les quatre différences sont exactement Amp.On, LastScene et
SceneActive7/8. Le second appui reçoit le retour « identique » ; les captures
à 18:01:46/49 sont strictement égales au premier OFF hors temps/CPU.

Journal opérateur `complete`, six captures et deux appuis rapportés :
`output/headrush-workbench/passive/off-only-listening-f7ad9bd714213eec686ffac8d47371840cedaea3f8723d657f6863b4654f0b21/operator-log.json`.
SHA256 fichier : `440295803bf10717f47cdb678cf9211bebec83fa9db8d34a5b50b88dfd2a5938`.
Audit QA indépendant conforme, budget consommé, aucune consigne suivante.
Zéro écriture logicielle, sauvegarde, chargement, discard ou déconnexion.
Scratch reste OFF, empreinte stable
`50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.

ON→OFF et le rappel OFF répété sont corroborés dans ce sous-cas. Son changé
puis identique restent des perceptions, sans mesure de latence ni preuve
d'absence de clic ou coupure déduite du dernier retour. Le rapport humain
position 3/5 ne remplace pas les anciennes preuves en place : son intégration
automatique exige une nouvelle chaîne auditée. Le conflit historique reste actif.
H03 général, H15 sans réseau et les qualifications globales restent non validés.
Compte rendu : `output/headrush-workbench/off-only-listening-result.md`.

### Invalidation ciblée d'une preuve d'accès contestée

La préparation native lit désormais obligatoirement un registre embarqué strict
`headrush.evidence-disputes.v1`. Le conflit est lié au scellé du journal de scènes
historique, pas à son nom de fichier ni à l'identifiant d'export. Les deux chemins
atelier, candidat et intention explicite, passent par le même contrôle.
`mapping_disputed` refuse l'ensemble, retire toutes les opérations et la
configuration attendue, même lorsque l'ancien aperçu ne proposait aucune écriture.
Un registre absent, invalide ou modifié pendant le calcul empêche tout aperçu.
Son empreinte est incluse dans les dépendances et les preuves du producteur v2.

La vraie commande CLI, rejouée **hors appareil** avec les mêmes archives H12,
produit `refused`, sept couvertures refusées, zéro opération :
`output/headrush-workbench/native-preparation-real/preview-mapping-disputed.json`.
Empreinte de revue : `38ee25930c431aa119438d33f35f941b2caf01c91a31957b6d2d78cabcdc1dc9`.
Les preuves historiques, l'ancien aperçu et les modules figés restent inchangés.
Le nouveau rapport humain 3/4 est conservé sans remappage ni levée automatique.
Ce correctif réalise l'invalidation ciblée pour ce type de preuve ; il ne qualifie
pas une nouvelle commande matérielle et n'applique aucune action au Core.

Validation : **80 tests réussis** (37 fonctionnels et régression, 15 QA du registre,
28 QA de préparation), Ruff et mypy strict propres ; revue métier favorable.
La readiness locale passe séparément, un test. Configuration Docker/Compose/Pixi
relue, aucune route HTTP ni interface web modifiée et aucun déploiement effectué.
Les deux fichiers personnels étrangers au chantier conservent leurs empreintes.

### H15 : préparation historique de l'essai Wi-Fi

Le musicien déclare une connexion Wi-Fi du Core, sans câble Ethernet. Une nouvelle
proposition bornée part de Scratch OFF : un ON connecté, coupure manuelle du Wi-Fi,
puis OFF → ON → OFF guidés séparément et remise Wi-Fi ON. Maximum : quatre appuis,
deux basculements Wi-Fi, six tentatives de capture complète et une probe séparée.
Après arrêt, seule la remise Wi-Fi ON reste permise ; aucune reprise ni capture
supplémentaire. Aucun chargement, sauvegarde ou envoi de réglage n'est prévu.

Revue : `output/headrush-workbench/wifi-autonomy-review.md`, SHA256
`37abaa1208c553eab8fa132a0705828f8b89a1b6958f832d1c205be4d1a00905`.
Plan exact : `wifi-autonomy-plan.review.json`, SHA256
`34af1286e6243cb598e7a51146a50ba0090ce953bf0ce5e19b47b6b5c8f2739b`.
Suivi opérateur local : `h15_wifi_session.py`, SHA256
`63ea03d7360917d19447d3327d89bc498ca1bb887fb1bfcf53475b8e7ba3b037`.
Ses 21 références sont validées hors appareil, sans réservation de campagne.

Validation : **42 tests simulés réussis**, Ruff et mypy strict conformes ;
contre-tests QA indépendants favorables. La probe distingue panne avant connexion
et erreur après connexion ; cette dernière arrête toujours l'essai. Pas de
redirection, proxy, lecture du corps HTTP ou reconnexion implicite. Les rapports
humains rejetés sont conservés, avec nombre réel de gestes inconnu.

Cette préparation ne démontre pas H15. Les états intermédiaires hors Wi-Fi restent
des témoignages ; une LED de scène ne prouve pas Amp.On. USB/MIDI/Bluetooth ne sont
pas vérifiés. Les anciennes preuves et la contestation du repérage restent intactes.
Aucune action sur le Core n'a été réalisée pour préparer cette proposition.

### H15 : essai Wi-Fi borné exécuté, 2026-10-15

Accord explicite reçu pour cette revue. Deux captures OFF de départ, puis un
appui ON physique 4/5 déclaré et deux captures ON stables : seuls Amp.On,
LastScene et SceneActive7/8 changent. Le musicien confirme ensuite Wi-Fi OFF,
sans Ethernet. L'unique probe échoue en résolution DNS avant connexion TCP ;
elle complète cette déclaration sans prouver seule une isolation totale.

Les trois gestes hors Wi-Fi OFF3 → ON4 → OFF3 sont déclarés séparément. Le
musicien rapporte changement sonore, bon son puis fonctionnement normal.
Aucun accès Core pendant ces gestes ; états natifs intermédiaires non observés.
Après confirmation de reconnexion, deux captures à **10:30:33 Paris** retrouvent
l'état complet OFF de départ, hors date/CPU, dirty=false et dialogue fermé.
État stable : `50e4b1dc616adb2b9b0bdab08ee9abc04ee0b62b1f1989de2da4bc5d203d60ca`.

Journal local `passive/h15-wifi-34af1286e6243cb598e7a51146a50ba0090ce953bf0ce5e19b47b6b5c8f2739b/operator-log.json`
sous `output/headrush-workbench/`, SHA256
`9df6d015f450b599be913b6a15d7273c72c13184a4adaf46bf0fcd03282b7090`.
Scellé local : `3fc56170704b6857d7600255f4b54eff721610531f3c668cacbc7761c7a2918f`.
Captures finales 05/06, SHA256 identique :
`baf3a1d9a376750e385c43aaa39039197dfb14ee2d99f4be5e8d2bef5c9e9075`.
Deux appels distincts consignés à 08:30:33.656 et .955 UTC, même date à la seconde.

Suivi terminal `complete` : **6/6 captures, 1/1 probe, 4/4 appuis déclarés,
2/2 basculements Wi-Fi**. Zéro écriture logicielle, sauvegarde, chargement ou
discard. Contre-revue QA indépendante conforme : réservation, 21 références,
six captures, compteurs et témoignages. Rapport :
`output/headrush-workbench/wifi-autonomy-result.md`.

Cet essai corrobore le fonctionnement rapporté de ces deux scènes Scratch durant
la coupure Wi-Fi déclarée et leur état OFF final après reconnexion. Il ne mesure
ni latence ni niveaux audio, ne contrôle pas USB/MIDI/Bluetooth et ne qualifie pas
les autres fonctions ou rigs. Les indicateurs globaux restent false et le conflit
historique d'adressage reste actif. Aucune nouvelle manipulation demandée pour
cet essai ; son budget est entièrement consommé.

### Base sonore archivée vers dossier musical : import local livré

`snapshot_brief.py` ajoute un adaptateur pur `build_snapshot_brief`, exposé par
`Workbench.snapshot_template` et la commande locale
`fretwise rig-workbench template-from-snapshot DOSSIER_ID CAPTURE --catalog CATALOGUE --store STOCKAGE --output SORTIE`.
Le template générique et les routes HTTP restent inchangés. L'entrée est une
capture `RigSnapshot` nue, pas l'enveloppe d'un témoin de qualification.

Le rapport versionné `tone.snapshot-brief.v1` contient le brief éditable, les
empreintes du dossier, du catalogue et de la capture, les valeurs natives et
converties ainsi que chaque exclusion. Les valeurs ON/OFF sont conservées pour
tous les passages. Normaliseurs inconnus, bornes absentes/ambiguës, valeurs hors
domaine, instances ambiguës et paramètres inconnus sont refusés. Les entiers
natifs non énumérés et autres valeurs non représentables sont explicitement exclus.
Placement, routage, réglages du rig, scènes et boutons ne sont pas clonés.

Cas réel exécuté uniquement sur archives : capture American Idiot du 14 octobre
2026 à 04:55:53 UTC, Amp/Cab/Para EQ, dossier piste 4. La CLI produit **11 passages,
122 paramètres importés et 14 exclusions**. Rapport local
`output/headrush-workbench/real-case/snapshot-base-proposal.json`, identifiant
`3ca138651913f671ce52d952c7d67febaa76e01dda900b5ba6c008c8efeeb36b`, SHA256 fichier
`dc810d6af290d16024fc6a2207a264620c27aef2fd0fc23a6b7622a1cf16ed63`.
`allWritableParametersRepresented=false` : base partielle à réviser, sans preuve
de son identique. Conserver l'enveloppe avec le brief ; une conception ultérieure
peut reproposer des valeurs par défaut pour les champs exclus.

Un brouillon distinct `real-case/american-idiot-musical-draft.json` reprend les
faits déjà déclarés : Fender Telecaster 72 Thinline et enceinte reliée au Core.
Sélection des micros inconnue ; « pas de micro » n'est pas interprété comme une
position de sélecteur. Les onze passages conservent la même base : aucune variation
musicale inventée. Ce brouillon reste à réviser avant génération d'un candidat.

Validation : **174 tests réussis**, dont 43 nouveaux, Ruff et mypy strict conformes.
QA indépendante favorable : recalcul réel identique et 11 contre-cas refusés.
Test local de readiness réussi séparément ; Docker/Compose/Pixi relus, aucun
déploiement. Aucun accès Core ou fournisseur IA pour cet incrément. Les archives,
modules historiques figés, bindings personnels et rig Muse restent préservés.

### Adressage OFF3/ON4 : archives admises et réemploi local

`scene_addressing.py` produit `headrush.scene-addressing-evidence.v1` depuis les
deux journaux opérateur H15 et OFF-only. Leur paire d'empreintes est explicitement
admise dans `scene_addressing_admissions.json` ; un checksum recalculé par le
demandeur ne constitue pas une admission. Aucun script opérateur n'est exécuté.
Captures, déclarations, chronologies, budgets et dépendances sont réaudités.
La précision à la seconde des captures est conservée, sans ordre sub-seconde
inventé. L'ancre H12 apporte la configuration, jamais son ancien accès contesté.

L'atelier et la CLI proposent `--addressing-archive`, exclusivement pour une
intention explicite `loaded-rig`, à la place de `--scene-journal`. Le producteur
de préparation passe en version 3 et conserve `addressingEvidence`, la politique
de contestation et les empreintes de l'adaptateur/manifeste. L'ancien chemin reste
refusé `mapping_disputed`. Une intention 2/3 n'est jamais convertie silencieusement
en 3/4 ; les candidats musicaux ne peuvent pas prendre ce raccourci.

Vraie CLI exécutée hors appareil sur une **nouvelle intention explicite 3/4**,
avec les deux captures finales H15 et un stockage local séparé :
`output/headrush-workbench/addressing-preview-real/preview.json`,
`prepared_offline`, **7 couvertures, 10 assertions, zéro opération ni refus**.
Empreinte de revue :
`2accdd74d252ed0bb67c87613665e8b63f33db27d6099973cabe56ec64112be5`.
Preuve d'adressage :
`c3a970f3233131c7d3d3d793b86cac8d15ed9a7cc2e4e9cd2ef583c72d72736c`.
Les 82 fichiers épinglés correspondent à leurs empreintes après calcul.

La même CLI reçoit séparément l'ancienne intention 2/3 inchangée : six refus,
zéro opération et aucune configuration attendue, rapport `refused-old-intent.json`.
Empreinte : `a8142e8496bb3c6ad149a8b4e10bd1f6571b7e33aca2b2b009328bb8f8eca9a6`.
Cette démonstration ne relit pas le Core. Le repérage accepté couvre seulement
ces archives, ce Scratch, son Amp.On et les deux rappels courts constatés ; aucun
profil global, exécuteur, accord matériel ou état actuel n'est produit.

Validation : **29 nouveaux tests et 99 régressions réussis**, Ruff conforme sur
les sources et nouveaux tests ; mypy strict conforme sur les quatre modules
modifiés, avec `follow-imports=silent` pour borner les dépendances historiques.
Contre-revue QA indépendante : **18 contre-tests réussis**, dont fausse admission,
rescellage, déplacement de campagne, descripteur invalide, dérive pendant lecture
et nouvelle contestation visant H15/OFF. Readiness locale : un test réussi.
Aucune route HTTP ni vue web modifiée. Préflight Docker/Compose/Pixi relu ;
aucun déploiement production. Les sources historiques figées restent intactes.

### Cas American Idiot : revue musicale locale, 2026-10-15

Revue `output/headrush-workbench/real-case/american-idiot-musical-review.json`,
statut `review_required`, ID
`bf14491ad0b24be7b3e749a8ddc8993883a4280eb33536efb63d8aba8e00cf06`, SHA256
`bc29465d054496ba0117144ac1dbd3e13b1f5d09123f8366c2c9033a68fd20c7`.
Vue lisible voisine `american-idiot-musical-review.html`, huit sources locales
revérifiées par empreinte, aucun accès appareil ou fournisseur.

Onze intentions suivent les repères écrits de la piste rythmique 4. Le repère
Guitar Solo ne sélectionne pas la piste solo 3, explicitement omise. Les objectifs
de jeu sont des hypothèses d'arrangement, sans affirmation documentaire promue.
Une seule base sonore est conservée : 122 paramètres et 14 exclusions. Les modèles
interprétés depuis le catalogue sont les choix du rig archivé, pas des preuves du
matériel studio.

Deux organisations comparées : base fixe sans commande de passage, proposée en
premier ; rappel optionnel des trois bypass Amp/Cab/EQ sur ON. Ce rappel ne
restaure pas les 122 paramètres après édition et son adressage natif n'est pas
qualifié sur ce rig. Aucun troisième son artificiel ni boost présumé ajouté.

Le moteur valide le brief et résout les trois modèles, puis refuse explicitement
la génération tant que `player.pickups` reste inconnu. Aucun `tone.candidates`
produit, aucun contournement de ce contrôle. L'expression « pas de micro » n'est
pas transformée en position de sélecteur ; les indicateurs de qualification restent
false. Cette revue fait avancer l'arrangement sans solliciter de nouveaux gestes.

### Cas American Idiot : génération avec micro chevalet, 2026-10-15

Le musicien précise ensuite « chevalet ». Une nouvelle variante locale conserve
le brouillon et la revue précédents ; seul `brief.player.pickups` change. Les
contraintes `maxGestures=1` et `allowBankChange=false` restent des propositions
du modèle, sans nouvelle préférence attribuée au musicien.

`Workbench.design` est exécuté sur le dossier et l'inventaire archivés dans un
stockage séparé `output/headrush-workbench/real-case/bridge-pickup/` :

- brief `musical-draft.json`, ID
  `e616159e69969785deeeebaaa10f035479252acebb66e8d79518ec3792aea129` ;
- artefact `design-artifact.json`, ID
  `fd8fac677c6da621083b1dadeab6bcf54dcaa83fbf4a558eed781e001393ff82` ;
- bilan `generation-review.json`, SHA256 fichier
  `889d38db24db2151c1adadbec283013ad4061a4e3430b954ed01466ccf18fc41` ;
- fiche lisible `american-idiot-chevalet.html` ; audit indépendant
  `qa-review.json`, SHA256 fichier
  `931e83fdef8dec9571558201c89390f6612cb60292dc36b7d80419eb7477fc81`.

Résultat : **un candidat `offline_candidate`, une configuration, trois blocs,
onze passages, aucune erreur de validation**. Les 122 paramètres importés et
leurs valeurs natives calculées sont conservés ; les 14 exclusions accompagnent
la variante. Le moteur ajoute uniquement `Cab.Colour=13.0` depuis le catalogue
(payload calculé `1.0` flottant). Cette valeur ne vient pas de l'import ; sa
conversion native n'est pas qualifiée. Aucune écriture de couleur n'est autorisée
ou justifiée par cet essai musical.

Les onze passages partagent une scène logique, nommée `Intro` par le moteur.
Le libellé générique du candidat « Contrastes demandés » n'ajoute aucun contraste.
Le coût logique de transition est zéro parce que l'état sonore est identique ;
deux rappels simulés restent idempotents. Les propositions Stomp/banque A/bouton 1
ne correspondent pas à un accès physique qualifié sur ce rig et ne constituent
aucune consigne d'appui. La fiche réutilise les onze objectifs d'arrangement de
la revue musicale ; le brief généré conserve ses textes génériques antérieurs.

Validation locale : schémas conformes, relecture du stockage immuable et seconde
génération identique ; QA indépendante favorable, six empreintes d'entrée et
trois de sortie vérifiées. Aucun code de production modifié pour cette génération.
Aucun appel fournisseur ni accès Core ; anciens fichiers et changements personnels
préservés. Le plan de performance conserve zéro opération native, avec le refus
« Profil natif qualifié et observation complète requis ». `nativeReady`,
`hardwareQualified` et `audioQualified` restent false.

L'export existant `Workbench.qualification` est aussi exécuté et reproduit :
`bridge-pickup/qualification-request.json`, ID
`5e50f39aba50a43c3d9fe88ff12ebce5b7d82bc833ebf933e3807cac78f00d5e`.
Il contient six étapes de base et sept commandes sémantiques, mais zéro opération
native de performance, aucune cible physique ni sauvegarde et
`authorizationReady=false`. Ce dossier de revue ne permet pas d'autoriser une
application ; l'aperçu local ne résout ni les exclusions ni le mapping réel.

La première écoute de la base existante avec guitare chevalet/monitoring est la
suite musicale proposée. Chargement, sauvegarde et programmation exigent toujours
un plan borné et l'accord correspondant ; les accords des essais Scratch sont
consommés. La génération locale ne clôture pas les qualifications restantes.

### Correction de l'initialisation des entiers et nouvelle variante

La contre-revue du candidat précédent détecte une conversion non représentable :
le défaut entier natif `Cab.Colour=1` devenait une valeur d'affichage `13.0`, puis
un payload flottant `1.0`. Le contrat de l'importeur snapshot excluait déjà ce
cas ; le générateur musical ne doit pas le réintroduire.

`headrush-design.2` exclut ces défauts de l'initialisation et consigne le chemin,
la valeur d'origine et la raison dans les limitations `catalogue_default`.
Les champs concernés restent inconnus. Une valeur explicite ou provenant d'un
preset produit un refus localisé, conserve la demande et empêche toute compilation
partielle du plan de base. Les convertisseurs et bindings historiques ne changent
pas. Les archives du producteur v1 restent lisibles avec leur propre empreinte ;
une variante v2 n'écrase ni leur contenu ni leurs résultats historiques.

Le même brief chevalet est régénéré avec le parent v1 conservé :
`output/headrush-workbench/real-case/bridge-pickup/corrected/`.
Nouveau design ID
`05c78238312461afe983dc6496ef2ef8c794d43da763e6195eef7cb7cbe0967a` ; bilan
`generation-review.json`, SHA256
`39a17a17d34fa9435f2b661b6eda07fa658c99384bb37184b0e13c6e7994f55a`.
La fiche à consulter est désormais `corrected/american-idiot-chevalet.html`.
Un candidat, une configuration, onze passages, **122 paramètres inchangés,
aucun défaut ajouté**. La comparaison des payloads ne relève que le retrait de
`Cab.Colour` et de sa mention dans le descriptif ; les trois couleurs exclues
figurent explicitement dans les limitations. Les 14 exclusions d'import restent
annexées. Le recalcul est identique et les deux artefacts parent/enfant se relisent.

Le dossier de qualification est exporté à nouveau. Son protocole générique
« deux scènes / retour après solo » n'est pas adapté à ce candidat à état unique
et ne constitue pas un essai planifié. Cible physique et sauvegarde restent nulles,
`authorizationReady=false`, opérations natives de performance vides. L'écoute
du rig existant, si préparée puis autorisée, évaluera ce rig identifié ; elle ne
qualifiera pas automatiquement sa reconstruction proposée.

Validation : **195 tests ciblés**, dont 21 nouveaux, **47 régressions de préparation
native** et **18 contre-tests QA indépendants** réussis ; Ruff et mypy strict
conformes. La QA vérifie notamment le refus avant `build_plan` des valeurs
explicites/presets non représentables, la conservation des enums/booléens simples/
valeurs continues, les producteurs inconnus et les archives réelles parent/enfant.
Un test local de readiness réussit séparément. Préflight Docker/Compose/Pixi relu,
aucun déploiement ni accès Core/fournisseur. Les fichiers personnels conservent
leurs empreintes. Source `design.py` validée : SHA256
`be0c49f21ed5384f4baab29b497c8c022115a39b79f097cc6b4b383b7bd9ce9b`.

Limite préexistante alors distinguée : certains booléens de presets possédant aussi des
options d'affichage (`Cab.DoubleMode`, `Cab.Doubling`) sont encore refusés comme
index d'énumération. Ce faux refus reste explicite et sans plan partiel ; il n'est
pas présenté comme une prise en charge complète des presets et n'affecte pas
le candidat sans preset de cet essai.

### Presets booléens — producteur v3, 15 octobre 2026

Le producteur `headrush-design.3` corrige ce faux refus : le type booléen natif
prime sur les libellés d'interface de `Cab.DoubleMode` et `Cab.Doubling`. Seuls
`true` et `false` sont acceptés ; nombres et chaînes restent refusés. Les enums,
paramètres continus et refus des entiers sans options gardent leur contrat.
Un preset invalide ne produit toujours aucun plan partiel, même si une valeur
explicite tente ensuite de masquer son défaut.

Les archives des producteurs v1/v2 restent lisibles avec leurs propres empreintes.
Les nouvelles variantes conservent leur parent ; aucune archive réelle ni fiche
American Idiot v2 n'est régénérée en place. Cette correction de J7 porte sur la
résolution hors appareil, sans qualifier le rappel matériel des presets.

Validation Pixi : **241 tests**, dont 46 nouveaux couvrant booléens avec options,
presets complets, types invalides et filiation v1/v2/v3 ; Ruff et mypy strict
conformes. La contre-revue indépendante ajoute **27 cas adverses** réussis avec
réseau interdit, dont archives réelles inchangées et refus avant compilation.
Readiness locale vérifiée séparément. Préflight Docker/Compose/Pixi
relu ; aucun déploiement. La qualification des ressources et du matériel reste
distincte de ces résultats logiciels.

### Inventaire étendu et essai regroupé American Idiot — 15 octobre 2026

Préflight passif `american-idiot-trial/preflight-20261015T175859Z` : Core
`5.2.0.2a405ee`, rig **21-GTR-British J8 Drive**,
GUID `804a2c3a-abb1-4a65-b3af-0af080edb022`. Deux états complets stables,
aucun dialogue, `dirty=false` ; 56 lectures, aucune mutation. Ce rig est le
retour proposé, pas Yesterday ni Scratch. La confirmation humaine qu'il est
sauvegardé/exporté reste nécessaire avant les chargements.

Collecte étendue `american-idiot-trial/all-preset-names` : **277 modèles
interrogés, 2 369 noms de presets, 138 rigs**, 352 lectures en 12,968 secondes,
aucune mutation. Les deux captures d'encadrement restent identiques au préflight
(empreinte stable `e2511d7a12c0c035d79c82b3374b2d39c205b9edcbc7f72cf1de6566b509654c`).
Chaque réponse est archivée. Ce sont des noms ; les contenus et empreintes des
presets restent inconnus. L'absence d'assets dans ce document signifie non
collectés, pas absents de l'appareil. Les métadonnées FileAccess et IR sont
lues séparément, sans appel de méthode de chargement.

Le nouveau parcours `existing_rig_trial` prépare British → American Idiot
(`f24f2325-51ce-4790-acfc-1d65379fa9b1`) → British avec **un seul accord**,
une pause pour jouer et **un seul compte rendu regroupé**. Il ne reconstruit
pas le candidat, ne programme pas de scène et n'effectue aucune sauvegarde.
Les deux chargements maximum sont réservés et journalisés avant émission ;
états complets contrôlés avant/après, arrêt définitif sans rejeu sur écart.
Limites détaillées dans [l'atelier](headrush_workbench.md).

Validation : **50 tests métier + 21 contre-tests QA**, Ruff et mypy strict
conformes. Le plan des vrais GUID passe aussi un aller/pause/retour simulé
isolé, réseau interdit, en huit captures. La fixture est explicitement
synthétique ; le préflight réel n'est pas réservé. Code SHA256
`0f52da5ddae0fe02bf45be144d8aa80ed3e8454f335c67d088a83115b5c80c15`.
Plan/revue : `output/headrush-workbench/american-idiot-trial/review-v1/`,
empreinte de revue `eec263134b6c0b8df8db5c3dab327b439e67e319dfe5680bc5543a59ddccba74`.
À ce stade historique : **préparé, pas encore autorisé ni exécuté**.
L'accord reçu et l'arrêt réel sans chargement sont consignés ci-dessous.

### Inventaire des fichiers NAM, clones et IR — 15 octobre 2026

Le nouveau module `file_inventory.py` expose uniquement le contrat observé
`FileAccess.ls`, sans élargir le client historique ni ouvrir un sélecteur de bloc.
Six racines justifiées par le bundle d'éditeur et la métadonnée IR fraîche sont
admises. Les métadonnées et l'identité sont relues avant/après ; chemins,
profondeur, réponses, entrées, requêtes et durée sont bornés. Toute erreur
conserve un cache incomplet et termine la session, sans répétition.

Collecte réelle `american-idiot-trial/file-names/` : **16 NAM, 7 clones,
1 SuperClone, 369 IR**, soit 393 noms de fichiers et 22 dossiers. Aucun dossier
non visité dans les six racines sélectionnées. 64 requêtes de collecte et
44 GET d'encadrement, zéro mutation. Les deux états complets gardent exactement
l'empreinte du British du préflight. `libraryComplete=false` reste explicite :
les emplacements non sélectionnés, contenus, empreintes des octets, calibrations
et coûts ne sont pas déduits des noms. Ces listes ne sont pas promues en assets
résolus ni en variantes NAM applicables.

Module validé par **79 tests métier + 33 contre-tests QA** ; intégration
**145 tests** avec les ressources existantes et la readiness, Ruff/mypy strict
conformes. SHA256 source
`504a083c1537aec74abf8f4a20bff89a13f588042748844691dff1d65fb9845d`.
Le [contrat de ressources](headrush_resources.md) détaille couverture et limites.
Cette collecte clôture J3 dans sa portée observée, avec les inconnues explicites.
Il n'est pas nécessaire d'ouvrir chaque preset ou fichier pour fermer l'inventaire.
Elle ne livre pas l'application native de performance encore manquante en J6/J7.
L'accord American Idiot n'est pas élargi par ces nouvelles lectures.

### Essai American Idiot arrêté avant chargement et retour seul préparé

Le musicien confirme le British sauvegardé/exporté et autorise le plan complet
`eec263134b6c0b8df8db5c3dab327b439e67e319dfe5680bc5543a59ddccba74`.
La première lecture du 15 octobre 2026 à 18:57:47 UTC trouve déjà
**#FW - Green Day - American Idiot**, GUID
`f24f2325-51ce-4790-acfc-1d65379fa9b1`, au lieu du British attendu.
L'essai s'arrête : **une capture, 15 GET, zéro chargement**. Son journal reste
`unknown`, sans reprise ni transformation de cet arrêt en aller réussi.

Une confirmation passive à 19:00:34 UTC retrouve exactement American Idiot,
hors date et mesure CPU. Les deux fichiers `already-loaded/` représentent
l'observation initiale et cette confirmation ultérieure, pas deux nouvelles
captures. La tentative suivante échoue dès le premier GET sur la résolution
de `headrushcore.local` ; aucun état plus récent n'est affirmé.
Le contrôle DNS du 15 octobre à 19:42:05 UTC résout de nouveau le nom.
Ce contrôle ne contacte pas l'API et ne confirme donc pas l'état du rig.
Deux captures passives à 19:47:58 et 19:47:59 UTC confirment ensuite
American Idiot inchangé, `dirty=false`, aucun dialogue : 30 GET, zéro mutation.
Leur empreinte stable
`d2def3b57b0f95ce3859691dfdfe7d7687b95a6bdf765e3b01d8bfc37eb6cdaa`
égale celle de la préparation du retour.
Preuves : `american-idiot-trial/return-availability-20261015/`.

Comparaison locale indépendante : **122/122 paramètres natifs du candidat
identiques**, Amp6/Cab7/ParaEQ8 actifs. Les 14 exclusions d'import restent
explicites. La scène théorique Intro/A1 n'est pas programmée dans ce rig.
Le musicien peut évaluer cette base sans appliquer les six opérations du
plan de reconstruction. Compte rendu d'écoute encore attendu ; aucun résultat
sonore n'est déduit de l'égalité des paramètres.

`existing_rig_return.py` prépare séparément un seul retour au British.
Il exige le parent arrêté sans chargement, une confirmation stable, les captures
British d'origine, un compte rendu et un accord exact de retour. Il ne reprend
pas l'ancien journal. Budget : un chargement, 14 captures, 500 GET, 120 secondes ;
stabilisation limitée à 12 captures/huit secondes, timeout quatre secondes.
Réservation avant effet, arrêt définitif sur écart et comparaison intégrale du
British final. Aucun réglage, appui, sauvegarde ou compensation automatique.

Plan local : `american-idiot-trial/return-review-v1/`, revue
`7371f683abf675a3032f172469179b07a875c1b51d6de30c717443b094eb1ee5`.
La confirmation de sauvegarde British déjà reçue reste acquise. Compte rendu,
accord du retour seul et disponibilité réseau sont regroupés en une demande.
**Préparé, pas encore autorisé ni exécuté** ; réseau et état retrouvés lors des
lectures ci-dessus. Les deux contrôles avant chargement restent obligatoires.

Validation : **120 tests d'intégration réussis** (32 nouveaux tests métier,
16 contre-tests de retour, 71 régressions du parcours précédent et une readiness
locale), Ruff et mypy strict conformes. Préflight Docker/Compose/Pixi inspecté ;
aucun déploiement. Les fichiers personnels et le journal parent restent inchangés.
La contre-revue finale porte les tests adverses à **19/19**, dont trois cas
supplémentaires sur la provenance des captures ; le plan réel est admis hors réseau.
Source de retour SHA256
`953298f7d62246f1c8a2905206000506d662f88c58d75a9f209a07854b183a3f`.

### Application RAM reliée aux artefacts de l'atelier

`native_application.py`, `Workbench.native_application` et les commandes
`native-application-prepare` / `native-apply` remplacent le manque de
raccordement local pour le sous-ensemble Scratch observé. Le simulateur historique
reste distinct ; aucune route HTTP d'écriture n'est ouverte. Les entrées
immuables de l'atelier sont relues, les archives admises réauditées et l'aperçu
recompilé intégralement avant préparation et application.

Portée : Scratch observé, Amp au slot 3, scènes 7/8 et noms QA exacts.
Zéro PUT si la configuration est présente ; sinon un PUT regroupant les six
propriétés revues, uniquement si les deux colonnes sont entièrement neutres.
Le cas partiel et toute extension groupe/preset/NAM sont refusés. Cette
transaction de six champs reste expérimentale : elle n'est pas identique aux
deux écritures de la campagne historique. Aucun transfert vers American Idiot.

Deux contrôles complets précèdent toute écriture. Deux états finaux identiques
sont requis ; les quatre libellés/couleurs publiés sont relus, pas écrits.
L'indicateur `dirty` reste une observation, jamais une preuve de sauvegarde.
Tous les autres paramètres et indicateurs sont invariants. Accord exact,
réservation durable, état inconnu terminal ; aucun chargement, geste, sauvegarde
ou compensation automatique. Le [guide](headrush_workbench.md) décrit le contrat.

La démonstration utilise les vrais artefacts d'intention/inventaire et les
captures H15 archivées, sans lire le Core. Elle trouve les scènes déjà présentes
et prépare **zéro PUT**. Les horodatages à la même seconde sont conservés ;
aucune date artificielle ni état actuel n'est inventé. 88 fichiers de preuve
vérifiés. Le premier export de 5,15 Mo a révélé un dépassement avant exécution :
il reste archivé comme non exécutable. L'export compact et le journal référençant
le plan corrigent ce point sans modifier les plafonds historiques. Les plans
RAM ont un décodeur strict dédié borné à 4 Mio ; les anciens documents restent
bornés à 2 Mio. Aucun plan réel n'a été réservé ni appliqué.

Validation locale : **107 tests d'intégration**, **42 tests métier** et
**22 contre-tests QA** réussis. Après l'ultime garde du décodeur JSON contre
les nombres non finis, neuf tests métier ciblés et deux contrôles QA repassent
sur la source finale ; Ruff, format et mypy conformes. Les suites complètes
précèdent cette seule garde, les contrôles ciblés la suivent. Préflight et
readiness locale exécutés ; aucun déploiement ni accès matériel par ces tests.

Plan compact final :
`output/headrush-workbench/native-application/real-archive-plan-v3.json`,
2 364 958 octets, 88 empreintes vérifiées, zéro PUT attendu. Revue
`e437057fb971e03bd15850793dd471c9902b46622fb9cf26a53060f4484a60f5`,
fichier SHA256
`7ddcbe8dd795d73259a87e5a80872977fe04b950b39dcb66cf4d6da128e03523`,
source `native_application.py` SHA256
`5864e461c6393e234403732723200136c766c9794cb132ba0dcc825dca2e6b94`.
Il démontre la préparation depuis les archives H15, pas une application
actuelle : `nativeReady`, `hardwareQualified`, `persistenceQualified` et
`audioQualified` restent faux. Les deux exports précédents restent conservés
avec leurs limites ; seul v3 référence la source finale.

### Qualifications matérielles restant ouvertes

J3 est terminé dans sa portée d'inventaire et de capacités documentées. J6 et J7
restent **partiels** : la nouvelle transaction RAM de six propriétés n'a pas
encore été exécutée ; les applications natives propres aux groupes, presets et
NAM restent absentes. Le raccordement logiciel local J6 est désormais disponible.
La [fiche des extensions J7](headrush_native_extensions.md) distingue les quatre
extensions, leurs preuves et la prochaine expérience ciblée. L'initialisation
du second état via `createNewSceneState(6,0)` reste inconnue ; cette proposition
n'est ni exécutable ni autorisée. Deux scènes distinctes restent l'alternative
éprouvée sur Scratch. L'écoute American Idiot n'exige aucune de ces extensions.
Il ne s'agit pas d'exiger une qualification universelle de l'appareil. Les scènes natives
7/8, les réglages et les états d'ampli ont été observés sur ce Scratch, puis
retrouvés après sauvegarde et rechargement. Leur ancien repérage physique 2/3
est contredit par les nouveaux constats 3/4 ; ceux-ci disposent désormais d'une
chaîne d'archives admises distincte pour les aperçus locaux. Le refus de l'ancien
repérage et l'absence d'exécuteur matériel général restent explicites.
Leur généralisation, la charge DSP, les transitions audio mesurées et le redémarrage
restent à qualifier. Le jeu durant une coupure Wi-Fi a désormais été rapporté
normal sur ces deux scènes Scratch, avec retour OFF relu ; cette preuve limitée
ne qualifie pas l'autonomie de tous les parcours. Ni fixture, ni profil JSON,
ni sauvegarde simulée ne suffit pour déclarer `nativeReady`.

La [campagne H01–H18](headrush_hardware_qualification.md) précise ces limites.
Scratch a été observé ; le plan des deux scènes vise désormais Amp.On au slot 3,
avec valeurs avant/après et inverse exacts, sans changement de modèle ou preset.
Les trois appuis prévus sous l'ancien essai v2 n'ont pas été consommés et leur
référence a été invalidée par le retrait manuel. La remise en place sur 7/8 est
maintenant exécutée et vérifiée sous la revue de réparation v3. Les deux
étiquettes sont physiquement confirmées et le premier appui OFF est corroboré
par les lectures, mais le suivi s'est arrêté sur la variation de `dirty`.
La campagne historique `scene_finish` a corroboré ON puis OFF ; elle ne valide
plus le repérage physique 2/3. La séquence corrigée reste arrêtée après
le rapport d'alternances multiples. Le contrôle OFF séparé a ensuite corroboré
OFF isolé et répétition, sans transformer cet ancien essai en réussite.
Les anciens journaux `unknown` sont conservés ; le lecteur ne restaure pas l'appareil.
Le jugement sonore restera une écoute du musicien, consignée avec guitare,
micros, monitoring, version et niveaux comparés.

## 8. Reprise du 19 octobre 2026

### État relu à 17:40–17:42 UTC : Test nam, travail utilisateur conservé

Quatre captures complètes encadrent une lecture des métadonnées des deux objets
NAM : **78 GET, zéro mutation** au total. Rig `Test nam`, GUID
`595a80c7-5da8-4430-8fed-6bf3b4f7b8d6`, `dirty=true`, aucun dialogue.
Les états du 19 octobre à 17:40:35, 17:40:37, 17:42:26 et 17:42:28 UTC sont
identiques hors date/CPU, empreinte stable
`a4707e317d1ad1c098f258d5f732b1b34c745e8c472a60bf559792ae1388e545`.
L'état utilisateur en mémoire reste intact ; `dirty` ne prouve pas la sauvegarde.

L'ancien retour American Idiot → British et le plan d'application Scratch ne
correspondent pas à cet état. Aucun de ces plans n'a été exécuté ni réservé
pendant cette reprise. L'ancien accord de sauvegarde British ne concerne pas
Test nam. Aucun chargement ou nettoyage destiné à forcer un essai n'est proposé.

Les [observations NAM détaillées](headrush_nam_observations.md) apportent les
métadonnées 5.2 complètes des deux instances, dont les seconds sélecteurs,
`OutputMode`, `CalibrateInput`, `Doubling` et `DoubleMode`. Un chemin de fichier
est renseigné au slot 8 ; la seconde instance porte `__potential_double__` et
`No Files`. Deux instances ne prouvent donc pas deux captures NAM chargées.
Le catalogue historique est conservé ; aucun alias de paramètre n'est inventé.

Une scène à deux états existe déjà, ce qui évite une création pour les besoins
de l'étude. Son état 2 rappelle toutefois un preset et conserve Cab2 : son effet
nominal dépend de l'état précédent. L'alternative proposée est un seul rappel
de **SCENE 6**, sans preset, avec Amp6/Cab7 OFF et NAM8/Cab2 ON. Ce n'est encore
qu'une proposition : sauvegarde, libellé physique, disponibilité humaine et
revue exacte doivent être établis avant appui. L'entrée NAM étant réglée à
+20 dB, aucun niveau équivalent n'est supposé. Aucun geste n'a été demandé.

### Bibliothèque TONE3000 reliée à l'atelier, sans installation

Le nouvel adaptateur `tone3000_assets.py` relit les sidecars explicitement
sélectionnés et les octets locaux : tailles et SHA256 sont recalculés, puis les
sources revérifiées. Les déclarations de la bibliothèque ne sont pas des preuves
matérielles. Le parent reste intact ; `Workbench.import_tone3000_assets` archive
rapport et inventaire enfant avec filiation et dépendances. La commande locale
`rig-workbench import-tone3000` est documentée dans le [guide](headrush_workbench.md).

Les créateurs, licences, URL publiques et métadonnées déclarées sont conservés.
La présence Core, le rôle, la qualité et la calibration restent inconnus ;
`nativeReady=false`. Aucun téléchargement, authentification, installation,
sélection de fichier sur le Core ou appel IA n'est inclus. Aucun chemin local
n'est exposé par une nouvelle route HTTP. Un rapport archivé ne promet pas que
les fichiers existent encore à la prochaine consultation.

La bibliothèque configurée `C:\Users\benoit\iCloudDrive\Tone3000` n'existe pas
lors du contrôle local de cette reprise. Aucune importation de fichier musical
réel n'est donc revendiquée : essais sur fixtures explicitement synthétiques.
Le pont reste directement utilisable avec une bibliothèque existante sélectionnée.

Validation : **211 tests d'intégration réussis** en 14,19 s, dont 41 du pont,
13 du raccordement Workbench/CLI, 32 ressources, 18 bibliothèque TONE3000,
72 atelier, 19 CLI historiques, 15 CLI scènes et une readiness locale.
Après la dernière garde de sélection bornée, 91 tests pont/ressources/bibliothèque
repassent et **25 contre-tests QA indépendants** réussissent. Ruff et mypy
strict ciblés conformes ; relecture de l'intégration favorable.
Source du pont SHA256
`0bc7e4e86d95f889012db7c4b176ffb78b80d869b8ce88f4e45bb16348a1f0d6`.
Les cas adverses couvrent notamment fichiers altérés, changements pendant la
lecture, chemins ADS/liens/hardlinks, tailles cumulées, métadonnées incohérentes
et fausses déclarations d'installation. Préflight Docker/Compose/Pixi inspecté ;
aucun déploiement production, aucun appel de fournisseur et aucun téléchargement.
Bindings et rig personnel Muse conservent leurs empreintes antérieures.

Les jalons ne sont pas renommés pour masquer les manques : J3 reste clos dans
sa portée observée, J6 et J7 restent partiels côté application matérielle.
La question de préparation matérielle est regroupée : choix de Test nam,
sauvegarde/export et visibilité du libellé SCENE 6, ou poursuite logiciel seul.

### Départ actualisé à 17:55 UTC

Deux nouvelles captures encadrent la métadonnée FootSwitch : 41 GET, aucune
mutation, paire stable. Le rig contient désormais NAM EVH actif au slot 2 et
IR EVH actif au slot 3 ; les deux NAM déclarent Lite. Amp6 et Cab7 sont déjà
OFF. Les [observations datées](headrush_nam_observations.md) conservent les deux
configurations et leurs empreintes distinctes, sans inférer l'origine du changement.

SCENE 6 conserve quatre cibles de bypass mais ne provoquerait ici que deux
transitions : NAM Fender8 et Cab2 passent ON, tandis que NAM EVH et IR restent
actifs. L'utilisateur accepte Test nam et confirme le libellé SCENE 6. Il n'a
pas encore confirmé la sauvegarde/export de cet état ni approuvé le plan final.
Aucun appui ou retour n'est déduit de cette réponse de préparation.

### Observation bornée de SCENE 6 préparée puis exécutée

`existing_scene_observation.py` fournit préparation, accord exact, deux captures
avant, rapport d'un appui court puis deux captures après. Plafonds : un appui,
quatre captures, 104 GET, aucune mutation logicielle. Les quatre cibles de bypass
sont vérifiées ; tous les autres paramètres restent invariants, avec une
enveloppe explicite pour les indicateurs de scène et `dirty` observé aux deux
phases. Deux états postérieurs stables restent obligatoires. Les diagnostics
locaux bornés et les marqueurs durables empêchent la répétition après échec ou
altération d'une preuve. Le [guide détaillé](headrush_nam_observations.md)
distingue paramètres relus, attribution au geste et jugement sonore.

Une nouvelle paire réelle à 18:08:19 UTC retrouve le départ de 17:55 inchangé
hors dirty/date/CPU : 40 GET et zéro mutation. La préparation locale du plan
n'effectue ni réservation ni lecture matérielle. Le replay sur copies des vraies
archives utilise un état postérieur et un rapport humain synthétiques : parcours
complet, quatre lectures simulées, zéro GET réel, aucune qualification matérielle.
Les 39 tests fonctionnels, 25 contre-tests QA indépendants, Ruff/format, mypy
strict et la readiness locale passent. Trois variantes QA de restauration des
preuves sont ensuite renforcées et repassent sur la source inchangée. Les revues
métier et QA sont favorables. Source finale SHA256
`3c4bb64d5600bbb78cef2ae77a3499905ead7f52061048ef460ab976bdfcf286` ;
plan de revue
`5a5e18f26dfe68cbd5334133d7dfc367d232335150c3cc5788b12be424512276`,
dans `output/headrush-workbench/continuation-20261019/scene6-observation/review-v1/`.
L'utilisateur confirme ensuite « Test nam sauvegardé/exporté ; j'autorise ce plan ».
L'accord regroupe la sauvegarde et un seul appui guidé, sans nouvelle série de
confirmations. La version testée est enregistrée au commit `7e3e278d`.

### Résultat réel : SCENE 6 corroborée dans ce montage

Deux captures initiales à 18:11:50–51 UTC admettent le départ. Après l'unique
consigne, l'utilisateur rapporte « fait relaché son changé car il a actvé NAM
aussi ». Les deux captures finales de 18:13:48–49 UTC sont stables hors
dirty/date/CPU. Le journal termine **complete**, quatre captures et **80 GET**,
un appui déclaré, zéro mutation logicielle, chargement ou sauvegarde.

NAM Fender8 et Cab2 passent ON. Amp6 et Cab7 restent OFF ; NAM EVH2 et IR3 restent
ON. Tous les autres paramètres, presets, références de fichiers, routage et
assignations restent identiques. `LastScene=5`, `LastSceneState=0` et
`SceneActive6=true` corroborent le rappel ; `FootSwitchOn6=false` confirme qu'il
ne faut pas traiter ce voyant comme synonyme de scène active. Les quatre
observations `dirty=true` ne prouvent aucune sauvegarde. CPU ponctuelle :
43/41 % avant et 60/68 % après, sans budget soutenu ni coût NAM isolé déduits.

`parametersObserved=true` et `sceneAttributionCorroborated=true` concernent ce
seul essai. Les quatre qualifications globales restent fausses. Le son changé
est rapporté ; absence de clic, coupure, retard ou inconfort non établie.
Aucun retour ni appui supplémentaire n'est demandé. Le Core reste dans le
montage final observé, sans sauvegarde par l'agent.

Le rapport local `scene6-observation/result.json` conserve treize preuves et
leurs empreintes, hash
`87af06ba19cae2b75f40a90da9aa480de6fddc18f58b355729bbbe96ac03e38a`.
Cette expérience renforce J6 et la lecture de variantes NAM pour J7 ; elle ne
clôt ni la transaction RAM nouvelle, ni groupes à deux états, presets, chargement
NAM/Doubling ou persistance. J3 reste clos dans sa portée d'inventaire ; J6/J7
restent partiels avec une preuve matérielle supplémentaire précisément bornée.
L'audit QA indépendant des fichiers locaux confirme les scellés, les captures,
les marqueurs d'appui et les seuls deltas admis. Journal SHA256
`84e1f01359c30107436bae0599bba9ea9c6b82fb871789a0cb15d8b685968d3d`.
Le bilan utilisateur est `scene6-observation/result.md` ; aucun test logiciel
n'est présenté comme preuve audio ou matérielle universelle.

## 9. Reprise du 21 octobre 2026

### L1 — campagne du 20 octobre admise par ses octets

Le journal s'arrêtait au 19 octobre alors qu'une campagne d'écriture réelle a eu
lieu le 20. Ses artefacts vivent dans `output/headrush-foot-bank-20261020/`,
répertoire **non versionné** : rien dans le dépôt n'en prouvait le contenu.
Le lot L1 du [plan de création de rigs](headrush_rig_creation_plan.md) ferme cet
écart sans rien revendiquer de plus.

Ce que l'archive montre, désormais citable :
**16 rigs `#foot …` créés, réglés, sauvegardés et vérifiés après rechargement**,
dont **15 avec un NAM et un IR choisis parmi les fichiers déjà présents sur le
Core**, Program Change 33–48 relus dans un M-Wave Chocolate (4 banques × 4 boutons).
Appareil `HeadRush Core_3570`, produit `HV01`, firmware **5.2.0.2a405ee**.
Fenêtre du 20 octobre 2026, 14:15:11 à 14:45:58 UTC. CPU ponctuelle de **20 % à
70 %** selon le rig. `physicalFootswitchTested=false`, `audioQualified=false`
dans le rapport de la campagne elle-même.

Nouveau module [campaign_admission.py](../src/fretwise/rig_research/campaign_admission.py)
et commandes `rig-workbench campaign-record` / `campaign-verify`, décrites dans le
[guide de l'atelier](headrush_workbench.md#admission-dune-campagne-décriture-archivée).
Descripteur : `data/devices/headrush-core/campaigns/foot-bank-20261020.json`,
**147 fichiers** listés avec taille et SHA256, empreinte de fichier
`2eeb361fde12e9b3005e73f4ea9242bf2fa2f3cca3fd14ba7dbbb240825448a1`, admise le
21 octobre dans `campaign_admissions.json`. Vérification exécutée le même jour :
**147/147 octets concordants**, zéro fichier manquant, modifié ou non listé.

L'archive ne s'admet pas elle-même : son descripteur est épinglé dans une source
revue, donc un octet modifié produit un descripteur qui n'est plus admis. Une
réécriture équivalente mais réindentée est refusée au même titre.

Les 16 états rechargés sont rejoués derrière le contrat lecture seule
`DeviceTransport`, donc `capture_rig` les reconstruit avec le code déjà testé :
**16 ressources `rigs` de capture `complete`**, provenance `device_read`,
horodatées par le `completedAt` de la campagne et non par la date du jour.
Exemple relu : `#foot Clean`, GUID `b5ee8593-08d6-4fbd-9254-62ac6695b2b2`, PC 33,
chaîne `DynIII Comp` / `Neural Amp Modeler` / `IR` / `Spring Reverb`, CPU 61 %.
Un état absent de l'admission, ou modifié depuis, est refusé avant tout usage.

Les 16 rigs **ne sont pas** injectés dans `bindings.json` : ils ne viennent pas du
chemin binding et leur nom n'a pas le préfixe `#FW - `, que `pusher` exige.
Ils restent des ressources d'inventaire portant leur GUID.

Validation : **37 tests** du module, Ruff et mypy strict conformes, **233 tests**
avec les suites atelier/ressources/appareil adjacentes. Aucun accès réseau, aucune
écriture, aucun chargement : les quatre drapeaux restent faux et le descripteur
refuse de les lever. Admettre des archives ne qualifie rien — ni le pied, ni
l'écoute, ni la persistance après redémarrage, ni l'origine des captures.

La recette d'écriture que portent ces scripts jetables est reproduite au §1.1 du
plan ; son portage dans `src/` est le lot L2, pas un acquis de cette admission.

### L2 — sélecteurs NAM/IR dans le chemin de production

Le lot L2 porte la recette admise au §9 précédent dans `src/`, sans l'élargir.
**Logiciel livré, étape matérielle non autorisée et non exécutée.**

Contrat de détection, pas de devinette de nom : un sélecteur est un paramètre
`object-meta` de `type: "string"` portant `x-options.fileType` et
`x-options.startPath`. `ParamSchema` les conserve (`file_type`, `start_path`,
`is_file`) et le catalogue les sérialise ; un catalogue généré avant cette lecture
n'expose donc aucun sélecteur et le plan le dit explicitement, en nommant
`device_catalog_dump` comme correction.

Chemin d'écriture :

| Étape | Mécanisme livré |
| --- | --- |
| Déclaration | `fretwise.device.binding.v2`, nouveau champ `blocks[].files` ; v1 reste lisible mais refuse `files` plutôt que de les ignorer |
| Valeur | `params.file_value` : seule porte par laquelle une chaîne devient écrivable ; racine du sélecteur obligatoire, segments vides/relatifs, `\`, `%`, `?`, `#`, caractères de contrôle et dépassement de 400 caractères refusés |
| Présence | `plan.file_inventory_index` : le chemin doit figurer dans un inventaire `headrush.file-inventory.v1` **du même firmware**, sous le `fileType` du sélecteur ; sans inventaire, aucune sélection n'est planifiée |
| Ordre | `Step(kind="file")` émis avant le PUT des paramètres du même bloc |
| Confirmation | `pusher` écrit le sélecteur puis attend `FileMissing == ""` (10 s, sondage 0,5 s) ; un délai dépassé lève `FileNotLoaded` et déclare l'état incertain, sans réessai |
| Sécurité d'écoute | `Output.RigVolume` mis à 0 avant la séquence et rétabli à sa valeur exacte dans un `finally`, y compris sur échec |
| Relecture | chaque sélecteur est relu avec son indicateur ; `catalog_compatibility_errors` couvre désormais les pas `file` et compare `fileType`/`startPath` avant toute écriture |

Côté prompt, `library_section` n'offre que les fichiers réellement listés par
l'inventaire fourni, groupés par filtre, avec le nom exact de chaque sélecteur.
Sans inventaire, le prompt interdit explicitement le champ `files`. Au-delà de
500 chemins l'offre est **retirée** plutôt que tronquée : une liste coupée se lit
comme une permission de deviner un nom. Les listes ne disent rien du rôle, de la
qualité, de la calibration ni du coût de calcul d'une capture.

Portée initiale : `device_plan`, `device_push`, `device_provision` et `device_prompt`
acceptent `--file-inventory`. Depuis la correction de l'audit décrite en tête de
ce journal, l'interface web permet aussi l'import local d'un inventaire JSON,
puis partage cet inventaire entre prompt, génération, validation, aperçu et
application. Le pont complet des assets de performance L3 reste distinct.

Validation : **63 tests** du lot, **208** avec la suite appareil, Ruff et mypy

strict conformes. Deux attentes de tests existants ont été corrigées par le
changement de version (message de refus de `load_binding`, `sheet_schema` du
sélecteur d'appareil, désormais lié à la constante). Les documents v1 des suites
web/API restent valides tels quels et prouvent la compatibilité descendante.

Rien de ce lot n'a touché un appareil. L'étape matérielle de sortie reste à
autoriser séparément : régénérer le catalogue 5.2 par `device_catalog_dump`
(lecture seule), relever un inventaire, puis créer un rig `#FW - ` avec une
capture et une IR du Core, sauvegarder, recharger et mesurer la CPU.

### Manuel v5.2.0 lu page par page — 21 octobre 2026

Le musicien a fourni la [fiche Notion du manuel](https://app.notion.com/p/Manuel-headrush-3c6d399a325b81d68931ef179bd6a8df),
qui pointe le guide officiel v5.2.0 et archive le 5.1.0. Le PDF, document du
constructeur, n'est pas versionné (copie locale ignorée par git :
`docs/HeadRush_Core_User_Guide_v5.2.0.pdf`), 12 468 324 octets,
SHA256 `15ef7bcb8a5c60485c5fc63db6eb5db51536d748022cd2d6960225356fa0d206`,
81 pages. Les citations des spécifications deviennent vérifiables hors ligne.
Relevé complet : [faits et pages](headrush_manual_5_2.md).

Ce que la lecture change, par ordre d'importance pour les lots restants :

| Fait, avec sa page | Effet |
| --- | --- |
| Queues indisponibles au changement de rig dès qu'un bloc NAM est présent, quel qu'en soit le type (p. 24) | Les 15 rigs `#foot` à NAM coupent leurs queues à chaque appui du Chocolate. Rester dans le rig devient l'argument central des scènes |
| Scènes 1–10 adressables en CC 21–30, banque A/B en CC 20 (pp. 71–72) | Le Chocolate peut rappeler des scènes sans changer de rig. L5 n'est plus « PC seulement » |
| Une scène porte aussi un preset par bloc, `Doubling Switch`, `Path Switch`, 5 messages MIDI Out, couleur et nom (p. 33) | La surface réelle dépasse le bypass ; le schéma L4 doit nommer ces champs comme non compilés plutôt qu'inexistants |
| Les dix cases d'assignation sont les **deux banques** de cinq boutons (p. 32) | Ancre l'adressage `N = 1..10` au couple (banque, bouton) ; cohérent avec SCENE 6 relevée en banque B |
| Second état : fonction officielle, bouton « + » à côté de `Switch State 1` (p. 33) | La bascule à deux états cesse d'être une hypothèse ; son initialisation par l'API reste inconnue |
| `Doubling: A <Switch> B` et `Both: A-B-C-D` en round-robin (p. 12) | Règle l'inconnue « portée du Doubling avec plusieurs blocs » de la spécification |
| Budget NAM : 2 A2 Full, 4 A2 Lite par Doubling sur 2 blocs, 1 A1 ; bascule Lite forcée au-delà de 2 captures ou si un effet stéréo précède 2 blocs NAM séparés (p. 24) | Le contrôle L3 compte les captures chargées, pas les blocs, et doit regarder l'ordre de la chaîne |
| Chaque bloc expose `Output Gain` −12 à +12 dB sur sa seconde page (p. 28) | Donne au « solo plus fort » son levier documenté, distinct du drive |
| Les cinq appuis simples sont libres ; ce sont les maintiens et les paires qui sont réservés (pp. 29, 32) | La réservation du bouton 5 par `design.py` n'est pas une contrainte matérielle |
| Hardware Assign fait partie du rig et exige une sauvegarde (p. 31) | Confirme le `scope: "rig"` du compilateur |
| Blocs 1–14 en CC 75–88 (pp. 71–72) | Confirme `CC_BYPASS_BASE = 74` sur le firmware courant, et non plus seulement sur le 5.1 |

Ce que la lecture ne change pas : le manuel décrit l'écran tactile, pas l'API
HTTP locale. `createNewSceneState`, le rappel direct de l'état 2, la mémoire de
l'alternance, la correspondance exacte des index 1..10 avec les banques, la
charge DSP et les transitions audio restent à qualifier sur l'appareil. Aucune
capacité n'est déclarée acquise par cette lecture, et les quatre drapeaux restent
faux. Aucun appareil n'a été contacté : un téléchargement et une lecture locale.

### Correction : l'API HTTP n'est pas une inconnue — 21 octobre 2026

Le musicien a relevé que l'API HTTP est déjà utilisée par le code. Exploration
faite, et elle corrige une prudence excessive de la section précédente. Carte
complète : [surface HTTP exercée](headrush_http_api.md).

Ce qui est **réellement exercé**, journaux d'opérations à l'appui :

- six points d'entrée : `subtree`, `object-meta`, `object-properties` en GET et en
  **PUT**, `object-method` en POST, et `/files/` ; aucune authentification, aucun
  WebSocket dans le code ;
- méthodes acquittées : `loadRigConfirm`, `saveRig`, `saveRigAs`,
  **`makeNewRigConfirm(-1)`**, `setModuleTypeInternal`,
  **`loadBlockPreset(["Amp", "+64 Black Lux Vib", 0])`** et `FileAccess.ls` ;
- **902 mutations réelles** sur les trois campagnes d'opérateur
  (344 + 333 + 225), chacune suivie d'une relecture des clés écrites.

Le point décisif pour le lot L4 : **les écritures `/Evil/Engine/FootSwitch` sont
déjà faites, des deux manières.**

1. **102 écritures Latch vérifiées** le 20 octobre, campagne `mam-bank` :
   `Module{N}` par nom de bloc, `Operation{N}`, `ModeNew{N}=0`, pour 34 assignations
   sur 11 rigs. 102 intentions, 102 retours, zéro échec.
2. **Une écriture de scènes réussie** le 14 octobre, essai v2. Le diff des deux
   relectures qui l'encadrent montre `ModeNew1/2 = 2` (mode `Scene`),
   `Scene1_3_Mode = 2`, `Scene2_3_Mode = 1`, et les deux libellés `FW QA OFF` /
   `FW QA ON` posés sur les assignations **1 et 2**.

L'essai v2 a pourtant conclu `configuration_or_readback_failed` et `unknown`. La
cause est son **contrat de relecture**, pas l'appareil : l'état attendu ignorait
ce que l'appareil dérive seul — `FootSwitchText{N}` recopié depuis
`UserFootSwitchText{N}`, la couleur passée de `-1` à `1`, plus `dirty` et la CPU
(33 → 38 %). `core_ops.put`, qui ne compare que les clés écrites, a réussi 102 fois
là où le moteur strict s'est arrêté. `native_application.py` encode déjà la leçon.

Conséquences portées dans le plan : L4 devient un travail de contrat de relecture
et non une expérience d'écriture à inventer ; L6 se réduit, le chargement de
preset étant acquis et seul `Scene{N}Slot{M}Preset` restant inconnu ; L1 gagne un
prolongement, l'admission des archives `mam-bank-20261020` et `nam-bank-20261019`,
d'où viennent ces preuves et qui ne sont **pas encore scellées**.

Restent inconnus, et la liste est maintenant courte : `createNewSceneState`,
`Scene{N}Slot{M}Preset`, le Doubling et le Path d'une scène, le rappel direct de
l'état 2, la mémoire de l'alternance, la correspondance exacte des index 1..10
avec les banques, la charge DSP soutenue et les transitions audio mesurées.

## Dette Ruff/mypy et validation complète — 22 octobre 2026

La dette statique a été corrigée sans modifier les seuils ni les règles de
configuration. `ruff check src/ tests/` passe; `mypy src/fretwise` passe en
strict sur 289 fichiers. Les seuils `coverage.fail_under = 80` et mypy strict
restent inchangés.

La suite complète collecte 5 480 cas après suppression de trois tests
strictement dupliqués de reconnaissance d'accord, déjà exercés dans
`test_patterns.py`. Résultat : 5 464 réussis, 16 ignorés, couverture 82,40 %.
Build Docker Linux/amd64 réussi sur `mblanche`, puis release `20261022-115731-90066998`
promue. `/health/ready` répond `ready` en local et sur le LAN; rollback conservé
sur `/volume2/docker/fretwise/releases/20261022-093251-c3c12aca`. Aucun write
HeadRush n'a eu lieu.
