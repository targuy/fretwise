# CLAUDE.md — FretWise

> Optimisation des doigtés guitare : plus court chemin dans un graphe d'états, résolu par Viterbi.
> Ce fichier ne garde que l'essentiel. Détails dans `docs/claude-ref/` (lire à la demande). Original complet : `docs/archive/CLAUDE.full-2026-11-17.md`.

## Documentation : quand lire quoi

Règle : toute décision d'implémentation doit être traçable à une spec. Ambiguïté : demander, ne pas inventer.

| Besoin | Fichier |
|---|---|
| Architecture fonctionnelle M1–M6, modèle de données, coût, roadmap | `docs/fretwise_architecture.md` |
| Datasets externes (DadaGP, GuitarSet, GAPS, Iino 2025), parsing | `docs/fretwise_conception_donnees.md` |
| Plan projet, sprints, risques | `docs/fretwise_plan_projet.md` |
| Code réel : grandes classes, pipeline `core/`, export, API web, front | `docs/architecture-classes.md` |
| Architecture globale : `partitions/`/`gears/`/`dataset/`, contrats, envs pixi | `docs/architecture.md` |
| Workflows par domaine + variables d'environnement | `docs/usage.md` |
| Chanson de bout en bout (téléchargement → gears → doigtés) | `docs/Chansons_creation_workflow.md` |
| Rig Studio ↔ FretWise : invocation, association, moteur HeadRush partagé | `docs/rigstudio_fretwise.md` |
| Écoute : capture navigateur, YIN, parité Python↔worklet, accordeur | `docs/ecoute.md` |
| Inventaire des CLI | `scripts/README.md` |
| Arborescence détaillée, stack et versions | `docs/claude-ref/structure-stack.md` |
| Style, nommage, imports, erreurs, convention de nommage des tests | `docs/claude-ref/conventions-python.md` |
| Branches, commits (Conventional Commits), workflow git, `.gitignore`, `pyproject.toml` minimal | `docs/claude-ref/git-config.md` |
| `NoteEvent`/`FingeringState`, CLI cible, phases et plan d'interopérabilité formats | `docs/claude-ref/modeles-cli-phases.md` |

## Architecture

Six modules dans `src/fretwise/` :
`parser/` M1 (GP, MusicXML, MIDI) · `generator/` M2 (états corde/fret/doigt) · `patterns/` M3 (accords, gammes) · `scoring/` M4 (coût composite) · `optimizer/` M5 (Viterbi) · `profile/` M6 (profil joueur).

Trois domaines consolidés (juillet 2026) : `partitions/` (bibliothèque Songsterr, index TSV source de vérité), `gears/` (fiches « son » ; `naming.py` = UNIQUE source de la clé `artiste__titre`, `adapter.py` consommateur, `production/` producteur LLM), `dataset/` (usine d'entraînement, XGBoost→ONNX). Autres : `core/` notation, `export/`, `ml/` inférence ONNX, `web/` FastAPI, `auth/` OIDC, `storage/` cloud.

**Règle CLI :** tout point d'entrée est un wrapper fin dans `./scripts/` (`partitions_*.py`, `gears_*.py`, `dataset_*.py`). La logique vit dans `src/fretwise/`, jamais dans le wrapper. Chemins machine via variables d'environnement (`FRETWISE_PARTITIONS_ROOT`, `FRETWISE_GEARS_DIR`, `FRETWISE_DATASET_ROOT`… tableau dans `docs/usage.md` §1).

### Règle d'or : contrats à ne pas casser

**M5 (Viterbi) ne change jamais.** La fonction de coût est **injectée**, jamais codée en dur. Chaque module évolue librement s'il respecte son contrat d'entrée/sortie.

- `fretwise.gears.naming.gears_key` : clé partagée producteur/consommateur — toute modification casse la correspondance avec les 1980+ fichiers `data/gears/`.
- Parité features entraînement↔inférence : `fretwise.dataset.features.*` et `fretwise.ml` produisent des vecteurs identiques (calibrations JSON de `data/models/`, vérifiées par `tests/test_ml_phrase_window.py` / `test_dataset_port.py`).
- Moteur HeadRush partagé avec Rig Studio : `RigStudioApp/native/worker.py` importe `src/fretwise` tel quel (aucune copie). Les modules qu'il charge (`devices/headrush_core/*`, `errors.py`, `rig_research/{errors,hashing,file_inventory}.py`, `gears/__init__` et ses imports) restent **stdlib-only** ; vérifié par `tests/test_rigstudio_shared_core.py`. Détail : `docs/rigstudio_fretwise.md`.
- Schémas `songsgear.fretwise.rig.v1` / `gear.v2` : producteur (`gears/production`) et adapter (`gears/adapter.py`) évoluent ensemble.

### Fonction de coût

```
C(s1, s2) = α·C_méca(s1, s2) + β·C_music(s1, s2) + γ·C_joueur(s1, s2) + δ·C_péda(s1, s2)
```

Modes (α, β, γ, δ) :
- **Performance** : (1, 0.5, 2, 0) — concert/enregistrement
- **Musical** : (1, 2, 1, 0) — travail d'interprétation
- **Apprentissage** : (1, 0.5, 1, 1.5) — travail technique
- **Référence** : (1, 1, 0, 0) — benchmark pur

## Conventions (essentiel)

Détail : `docs/claude-ref/conventions-python.md`.

- Type hints obligatoires sur les fonctions publiques (`mypy --strict`), pas de `Any` sans justification commentée.
- Docstrings Google sur classes et méthodes publiques ; dataclasses pour les modèles.
- Ligne max 100 caractères (`pyproject.toml`).
- Exceptions spécifiques au domaine (`FretwiseError`) ; ne jamais les avaler en silence, logger avant de re-raise.
- Tests : couverture cible 80 %+, un `test_<module>.py` par module, fixtures GP dans `tests/fixtures/`, intégration = pipeline parse → generate → score → optimize. Nommage `test_<quoi>_<condition>_<résultat>`.
- Commits : Conventional Commits `type(scope): description` (détail et scopes : `docs/claude-ref/git-config.md`).

## Setup Windows et commandes

pixi est l'environnement de référence (`pixi.toml` : envs `default`, `dev`, `train`) :

```powershell
pixi install              # runtime + web + inférence ML
pixi install -e train     # + XGBoost/sklearn/onnxmltools (entraînement)
```

Alternative sans pixi :

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev,ml,partitions,train]"
```

Erreur d'exécution de scripts PowerShell : `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser`.

```powershell
# Tests
pixi run test                          # pytest -v
pixi run pytest tests/test_gears.py -q
pixi run pytest --cov=fretwise --cov-report=html
pixi run pytest -m "not slow"

# Lint + types (env dev)
pixi run -e dev ruff check src/ tests/
pixi run -e dev mypy src/fretwise

# Workflows consolidés (cf. docs/usage.md et scripts/README.md)
pixi run partitions-daily              # pipeline quotidien bibliothèque
pixi run gears-validate                # validation des fiches gears
pixi run -e train python scripts/dataset_train_phrase_window.py

# Nouvelle dépendance
pixi add --pypi <package>              # met à jour pixi.toml + pixi.lock
# Puis répercuter dans pyproject.toml (groupe optionnel adapté)
```

CLI existante : `fretwise parse, solve, finger, info, formats, convert, web, gui`. ⚠️ `fretwise calibrate` est un usage **cible** (Phase 5), **pas implémenté** : ne pas s'y fier.

## État du projet

Phase 1 (MVP) terminée et largement dépassée : notation/gravure `core/`, web FastAPI + OIDC, stockage cloud, ML ONNX, biomécanique. Priorité actuelle : interopérabilité MusicXML ↔ Guitar Pro. Restent à faire : **export Guitar Pro from scratch** (bloque MusicXML → GP). Détail des tâches et critères : `docs/claude-ref/modeles-cli-phases.md`.

## Interdits

- Ne jamais modifier l'interface publique de M5 (`ViterbiOptimizer`) sans valider l'impact sur tous les modules.
- Ne jamais coder α, β, γ, δ en dur dans le scoring (paramètres injectables).
- Ne jamais committer de `.gp5` personnels ni de profils joueur JSON (`data/profiles/*.json`), ni de datasets volumineux (DadaGP, GuitarSet) : liens/instructions d'accès.
- Ne pas merger sur `main` sans passer par `develop` et la CI.
- Activer l'environnement avant d'installer des paquets.

## Contexte métier

- FretWise ≈ **moteur d'échecs** : patterns (ouvertures) + scoring heuristique (évaluation) + Viterbi (recherche).
- **Fingering gap** : la plupart des tablatures encodent corde+fret mais PAS le doigt. Seul Iino et al. 2025 fournit l'annotation complète (40 études).
- **PyGuitarPro** gère GP3/4/5, PAS GP6/7 (GPX) : conversion via MuseScore si nécessaire.
- **Performance cible** : < 100 ms pour ~720 notes (3 min à 120 BPM). Le goulot est la qualité du coût, pas le calcul. M5 est O(N × S²) (S = 10–30 états/note) ; polyphonie : décomposer en voix séparées.
