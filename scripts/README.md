# scripts/ — Tous les CLI FretWise

Ce répertoire regroupe **tous les points d'entrée en ligne de commande** du projet :
le CLI principal `fretwise` (installé via pixi), les wrappers des trois domaines
consolidés (`partitions_*`, `gears_*`, `dataset_*`) et les utilitaires de
développement historiques.

Tout s'exécute depuis la racine du repo, dans l'environnement pixi :

```powershell
pixi run python scripts/<script>.py [args]
# ou pour les tâches courantes définies dans pixi.toml :
pixi run partitions-daily
pixi run gears-validate
```

Les wrappers sont autonomes : si `fretwise` n'est pas installé dans
l'environnement, ils ajoutent `src/` au `sys.path` automatiquement.

---

## CLI principal

Le point d'entrée `fretwise` (défini dans `pyproject.toml`) n'est pas dans ce
répertoire mais reste le CLI central :

| Commande | Rôle |
|---|---|
| `fretwise parse <fichier>` | Affiche la séquence de notes d'un fichier GP/MusicXML/MIDI |
| `fretwise solve <fichier>` | Calcule les doigtés optimaux → JSON/PDF/ASCII |
| `fretwise finger <fichier.gp>` | Annote un `.gp` en place avec les doigtés |
| `fretwise convert <in> <out>` | Conversion GP/MIDI → MusicXML, réannotation GP |
| `fretwise info` / `formats` | Métadonnées / formats supportés |
| `fretwise web` / `gui` | Interface web FastAPI |
| `fretwise hash-password` | Aide à la configuration multi-utilisateurs |

---

## Bibliothèque de partitions — `partitions_*` (→ `fretwise.partitions`)

Gestion de la bibliothèque de partitions Songsterr (racine : `FRETWISE_PARTITIONS_ROOT`,
défaut `C:\Users\benoit\iCloudDrive\partitions`). L'index `songs_index.tsv` est la
source de vérité locale ; le téléchargement Songsterr se fait via un prompt généré
pour Claude-in-Chrome (pas d'API Songsterr).

| Script | Rôle |
|---|---|
| `partitions_daily_sync.py` | **Orchestrateur quotidien** : move → rebuild → enrich → propose → archive |
| `partitions_move_downloads.py` | Déplace les `.gp` de Downloads vers la bibliothèque, dédup par identité |
| `partitions_rebuild.py` | Régénère `songs_index.tsv` + `liste_partitions.txt` (préserve les colonnes Notion) |
| `partitions_propose.py` | Propose N morceaux (anti-dup, équilibrage artistes/genres) + prompt Songsterr |
| `partitions_check.py` | Filtre une liste de candidats contre le TSV avant téléchargement |
| `partitions_songsterr_prompt.py` | Régénère le prompt de téléchargement Songsterr (IDs DOM stables) |
| `partitions_curate_beginners.py` | Prompt Songsterr depuis le pool "débutants" intégré |
| `partitions_tag_genres.py` | Auto-tag genre/guitare dans le TSV (table artiste→genre) |
| `partitions_enrich_notion.py` | Construit la file `_notion_queue/` pour l'agent d'enrichissement (aucun appel réseau) |
| `partitions_notion_sync.py` | Sync directe vers Notion (nécessite `NOTION_TOKEN`, dép. `requests`) |
| `partitions_sync_songs.py` | rebuild/diff/fetch-missing/propose-writes/sync avec un export Notion |
| `partitions_sync_gdrive.py` | Copie la bibliothèque vers Google Drive (`FRETWISE_GDRIVE_DIR`) |
| `partitions_archive_old.py` | Archive les artefacts datés dans `_archive_logs/` |

Variables d'environnement : `FRETWISE_PARTITIONS_ROOT`, `FRETWISE_DOWNLOADS_DIR`,
`FRETWISE_GDRIVE_DIR`, `NOTION_TOKEN`.

## Fiches gears — `gears_*` (→ `fretwise.gears.production`)

Production des fiches « son » par chanson (schémas `songsgear.fretwise.rig.v1` /
`gear.v2`), stockées dans `data/gears/<artiste>__<titre>.json` et servies par
l'interface web (`/api/rig`). La clé canonique vient de `fretwise.gears.naming`.

| Script | Rôle |
|---|---|
| `gears_run.py` | Batch : CSV/TSV de chansons → payloads Notion + `rigs.jsonl` |
| `gears_recommend.py` | Génère un rig pour une chanson (providers mock/ollama/openai/claude) |
| `gears_prompt.py` | Émet le prompt LLM (complet ou par étage) sans appel API |
| `gears_assemble_stages.py` | Assemble 3 JSON d'étages en un rig complet (sans API) |
| `gears_production_batch.py` | **Pipeline de production économique** : draft Ollama → juge OpenAI → escalade Claude ; reprise par checkpoint |
| `gears_export.py` | Extrait le bloc `fretwiseExport` (rig.v1) des sorties verboses |
| `gears_compact.py` | Compacte les sorties verboses en fiches `gear.v2` |
| `gears_normalize.py` | Normalise les exports existants |
| `gears_validate.py` | Valide les fiches contre le schéma |
| `gears_supersede.py` | Fait des fiches gears la source unique (purge `curated_facts` + `.md` legacy) |

Variables d'environnement : `FRETWISE_GEARS_DIR` (défaut `data/gears`), clés API
via `.env` (voir `fretwise.gears.production.env`).

## Dataset & entraînement doigtés — `dataset_*` (→ `fretwise.dataset`)

Usine de données et d'entraînement des modèles ONNX consommés par `fretwise.ml`
(finger_classifier, transition_cost, phrase_window). Nécessite l'environnement
`train` : `pixi run -e train python scripts/dataset_*.py`. Les données brutes
restent sous `FRETWISE_DATASET_ROOT` (défaut `D:\DocumentsBenoit\pythonProject\GuitarDataSet`).

| Script | Rôle |
|---|---|
| `dataset_build_chords.py` | Construit le dataset d'accords unifié |
| `dataset_build_transitions.py` | Features de transition (X/y .npy) |
| `dataset_build_phrase_window.py` | Dataset fenêtres de phrase (74 features) |
| `dataset_build_sequential.py` | Set d'entraînement séquentiel depuis les sources annotées |
| `dataset_build_calibration.py` | Exemples de calibration (parité train/inférence) |
| `dataset_build_specs.py` | Génère les specs JSON des modèles |
| `dataset_train_finger_classifier.py` | Entraîne le classifieur de doigts d'accords (XGBoost) |
| `dataset_train_transition_cost.py` | Entraîne le coût de transition v3 |
| `dataset_train_phrase_window.py` | Entraîne le modèle phrase-window (6 têtes) |
| `dataset_export_onnx.py` | Export XGBoost → ONNX vers `data/models/` |
| `dataset_eval_fretwise.py` | Évalue le pipeline fretwise contre le dataset annoté |
| `dataset_eval_phrase_window.py` | Évaluation du modèle phrase-window |
| `dataset_validate_quality.py` | Contrôle qualité des doigtés du dataset |

Variables d'environnement : `FRETWISE_DATASET_ROOT`, `FRETWISE_HANDOFF_DIR`.

---

## Rig Studio (application Electron)

| Script | Rôle |
|---|---|
| `rigstudio.ps1` | Lance Rig Studio depuis le dépôt en **recompilant seulement ce qui est périmé**. Le moteur HeadRush embarqué (`RigStudioApp/native-dist/headrush-worker/`) est celui qu'Electron exécute **même en dev**, donc une modification de `native/worker.py` ou de `src/fretwise` reste invisible tant qu'il n'est pas recompilé : c'est ce piège que le script ferme. La péremption se décide sur le contenu (sha256 de chaque source dans `build-manifest.json` + arbre `src/fretwise`), pas sur les dates. `-Force` recompile tout, `-SkipBuild` lance tel quel en signalant la péremption, `-NoLaunch` construit sans lancer, `-Installed` démarre Rig Studio installé |

```powershell
pixi run rigstudio                 # chemin normal
pixi run rigstudio -- -Force       # tout recompiler
```

Rig Studio installé et la version du dépôt partagent `%APPDATA%\RigStudio` :
table des rigs, connexion et journal d'incertitude sont les mêmes des deux côtés.

---

## Matériel — `device_*` (→ `fretwise.devices`)

Pilotage des multi-effets physiques sur le réseau local. Conception, carte des
objets de l'API et questions ouvertes : **`docs/headrush_core.md`**.

| Script | Rôle |
|---|---|
| `device_probe.py` | Inventaire **lecture seule** du HeadRush Core : firmware, rig chargé, chaîne des 14 slots avec leur CC de bypass, réglages MIDI, compteur CPU, alertes de configuration. `--rigs` liste les rigs, `--json` sort la structure brute |
| `device_catalog_dump.py` | Génère le catalogue complet de l'appareil (278 module types, blocs, paramètres avec bornes/unités/pas/énumérations) dans `data/devices/headrush-core/catalog/<AppVersion>.json` |
| `device_push.py` | Applique un rig sur l'appareil. **Simule par défaut** : l'écriture exige les trois verrous — variable `FRETWISE_HEADRUSH_ALLOW_WRITE`, `--confirm`, et `--apply`. N'écrit que dans un rig nommé `#FW - …`, refuse si un dialogue de sauvegarde est ouvert ou si le firmware ne correspond pas au catalogue, relit chaque valeur écrite, et n'appelle `saveRig` qu'avec `--save` |
| `device_prompt.py` | Émet le **prompt LLM** d'un rig pour une chanson, contraint par le catalogue réel de l'appareil (noms de blocs et libellés d'énumération exacts). `--ingest` valide la réponse collée et écrit un binding. **Aucun appel API** : le prompt va dans le LLM que tu as déjà ouvert |
| `device_plan.py` | Construit **hors ligne** le plan d'écriture d'un rig depuis un document `fretwise.device.binding.v2` (v1 encore lu) : résout chaque module et chaque valeur contre le catalogue, place les slots, valide l'ordre, et émet la suite exacte d'appels. Ne touche pas l'appareil. Code de sortie 2 si le plan porte des erreurs. `--file-inventory` fournit l'inventaire `headrush.file-inventory.v1` de l'appareil, exigé dès qu'un bloc sélectionne une capture NAM, un clone ou une IR dans `files` ; même option sur `device_push.py`, `device_provision.py` et `device_prompt.py` |
| `device_backup.py` | Sauvegarde **lecture seule** du rig chargé (chaîne, tous les paramètres de bloc, réglages rig, scènes) dans `data/devices/headrush-core/backups/<rigId>.json`. `--diff AVANT APRÈS` compare deux sauvegardes et sort en code 2 s'il y a des différences |
| `headrush_studio.py` | **HeadRush Studio**, l'application autonome de conception et d'envoi des rigs : liste des rigs par morceau, prompt LLM + validation, vue slot par slot, création/mise à jour sur l'appareil (aperçu puis confirmation), liste des rigs du Core avec chargement pour écoute. Serveur local sur `127.0.0.1:8765`, ouvre le navigateur. Double-clic : `tools/headrush_studio.cmd` |
| `device_images.py` | Récupère **en lecture seule** les images des blocs servies par le Core (`/files/Evil/Web/Blocks/img/…` : une par pédale, par modèle d'ampli, par baffle) dans le cache local `data/devices/headrush-core/images/` (non suivi par git, hors image Docker). Facultatif : les apps les récupèrent à la première demande ; le préchargement les rend disponibles appareil éteint |

```powershell
pixi run headrush-studio                      # HeadRush Studio, http://127.0.0.1:8765
pixi run python scripts/device_probe.py
pixi run python scripts/device_probe.py --rigs
pixi run python scripts/device_catalog_dump.py
pixi run python scripts/device_backup.py
pixi run python scripts/device_backup.py --diff avant.json apres.json
pixi run python scripts/device_plan.py data/devices/headrush-core/rigs/mon-morceau.json
pixi run python scripts/device_push.py data/devices/headrush-core/rigs/mon-morceau.json

# flux LLM copier-coller
pixi run python scripts/device_prompt.py "AC/DC" "Highway To Hell" > prompt.md
#   ... coller prompt.md dans son LLM, recuperer le JSON ...
pixi run python scripts/device_prompt.py "AC/DC" "Highway To Hell" --ingest reponse.txt
```

**Choix de l'appareil** : le réglage `gear_device` (`~/.fretwise/config.json`, ou
`FRETWISE_GEAR_DEVICE`) vaut `valeton_gp180` ou `headrush_core`. Les deux ne sont pas
interchangeables — le GP-180 s'adresse en Program Change MIDI depuis le PC et ses fiches
sont des `gear.v2` ; le Core n'a aucune entrée MIDI depuis le PC et se pilote en HTTP avec
des `fretwise.device.binding.v1`. Le réglage évite d'afficher des commandes inopérantes.

`device_backup.py` ne sauvegarde que le rig **chargé** : l'API n'expose que
celui-là, et en charger un autre serait une écriture. C'est néanmoins la pièce
qui compte en premier — c'est elle qui permettra de remettre en état un rig
bac à sable avant que la phase d'écriture n'y touche.

Variables d'environnement : `FRETWISE_CORE_HOST` (nom ou IP ; défaut
`headrushcore.local`). **Préférer une IP littérale** : `*.local` est usurpable sur
un réseau partagé.

> **Ces deux scripts n'écrivent jamais sur l'appareil.** `CoreClient` n'expose
> aucun PUT, et son appel de méthode est restreint à une liste blanche de lectures
> pures (`PURE_METHODS`) — tenter `loadRig`, `saveRigAs` ou `setModuleTypeInternal`
> lève `UnsafeMethodError` avant même d'ouvrir une connexion.

---

## TONE3000 — `tone3000_*` (→ `fretwise.tone3000`)

Socle PC de l'intégration TONE3000 (captures NAM et IR). Étude de faisabilité,
cadre légal et découpage : **`docs/tone3000.md`**. Ces scripts **ne touchent
aucun appareil** : ils lient le compte, lisent l'API et rangent les fichiers
demandés dans la bibliothèque locale.

| Script | Rôle |
|---|---|
| `tone3000_link.py` | Lie le compte TONE3000 par **Device Authorization Grant** (RFC 8628) : affiche le code d'activation et l'URL, attend la validation, stocke le jeton hors git. `--status` n'affiche que l'état du jeton (aucun appel réseau), `--force` refait l'appairage |
| `tone3000_list.py` | Affiche une **liste bornée** de tones (`trending`, `latest`, `favorited`, `downloaded`, `created`) avec `--page`, `--per-page`, `--format {nam,ir}`, `--json` |
| `tone3000_download.py` | Télécharge les modèles d'un `tone_id` dans la bibliothèque locale (sidecar licence/créateur, déduplication par sha256 et par `model_id`). `--format`, `--size lite`, `--dry-run` |

```powershell
$env:FRETWISE_TONE3000_CLIENT_ID = "<cle publiable TONE3000>"
pixi run python scripts/tone3000_link.py
pixi run python scripts/tone3000_link.py --status
pixi run python scripts/tone3000_list.py trending --format nam
pixi run python scripts/tone3000_download.py 4242 --size lite --dry-run
pixi run python scripts/tone3000_download.py 4242 --size lite
```

**Palier gratuit, et le code le fait respecter.** `GET /tones/search` (palier
commercial) et `GET /tones/{id}/download` (partenaires) sont refusés
*localement*, avant tout appel réseau — cf. `COMMERCIAL_TIER_PATHS` dans
`fretwise/tone3000/client.py` et les tests `tests/test_tone3000_client.py`. La
découverte plein catalogue passe donc par le sélecteur hébergé de TONE3000
(`prompt=select_tone`, P2), pas par une barre de recherche interne. Le catalogue
n'est jamais caché : seuls les fichiers explicitement demandés sont écrits, avec
leur créateur et leur licence. Toute restitution doit porter la mention
« Powered by TONE3000 ».

Variables d'environnement : `FRETWISE_TONE3000_CLIENT_ID` (clé *publiable*,
jamais committée), `FRETWISE_TONE3000_TOKEN_FILE` (défaut
`~/.fretwise/tone3000_token.json`), `FRETWISE_TONE3000_DIR` (défaut : dossier
`Tone3000` frère de `FRETWISE_PARTITIONS_ROOT`), `FRETWISE_TONE3000_BASE_URL`
(base d'API, utile en test).

---

## Utilitaires historiques (dev / QA / assets)

| Groupe | Scripts | Rôle |
|---|---|---|
| Install / run | `install.{sh,ps1,bat}`, `run.{sh,ps1,bat}`, `run_local.{sh,ps1,bat}`, `pixi-helpers.{ps1,bat}`, `validate_p0.sh` | Wrappers d'installation et de lancement multi-OS |
| Audits doigtés | `audit_finger_distribution.py`, `audit_ring_pinky_measures.py`, `audit_fingering_consistency_views.py`, `audit_full_corpus_compare.py`, `quality_scan_corpus.py`, `compare_partition_fingerings.py` | Audits qualité sur le corpus |
| Diagnostics notation | `check_tuplet_brackets.py`, `diag_tab_rhythm_tuplets.py`, `debug_beams.py` | Diagnostics de gravure |
| Éval ML (golden set) | `eval_phrase_window_golden.py`, `eval_phrase_window_triplet.py`, `export_golden_to_jsonl.py`, `prototype_delta1.py`, `validate_delta1_on_real_errors.py`, `validate_feature_extraction.py`, `validate_phase2_active.py` | Évaluations historiques des modèles |
| Drivers | `run_fingering.py`, `validate_concordance.py` | Benchmarks batch (antérieurs au CLI) |
| Assets | `build_leather_icons.py`, `slice_wood.py`, `generate_hand_viz.py`, `bake_hand_scale.cjs`, `sf2_to_sf3.mjs`, `sf3_validate.mjs`, `docx_to_md.py` | Génération d'assets web/soundfonts/docs (`build_leather_icons.py` et `slice_wood.py` : ancien habillage cuir/bois, plus utilisé par l'interface) |

Voir aussi `tools/` pour l'outillage opérationnel lourd (batch de doigtés
`finger_batch.py`, génération de rigs legacy, profils Loupedeck/GP-180) et
[docs/usage.md](../docs/usage.md) pour les workflows complets.
