# Git, pyproject, .gitignore

> Extrait verbatim de l'ancien CLAUDE.md (archive : docs/archive/CLAUDE.full-2026-11-17.md).

### `pyproject.toml` minimal attendu

```toml
[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"

[project]
name = "fretwise"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = [
    "PyGuitarPro>=0.10",
    "music21",
    "mido",
    "pretty_midi",
    "numpy",
    "mirdata",
    "click",          # CLI
]

[project.optional-dependencies]
dev = [
    "pytest",
    "pytest-cov",
    "ruff",
    "mypy",
]

[project.scripts]
fretwise = "fretwise.cli:main"

[tool.ruff]
line-length = 100
target-version = "py311"

[tool.mypy]
strict = true
python_version = "3.11"
```

## 🌿 Git

### Branches

```
main          ← production stable, tags de version
develop       ← intégration continue
feature/*     ← nouvelles fonctionnalités (ex: feature/m3-chord-patterns)
fix/*         ← corrections de bugs
phase/*       ← branches de phase complète (ex: phase/1-mvp)
```

### Convention de commits (Conventional Commits)

```
<type>(<scope>): <description courte>

[corps optionnel]

[footer optionnel]
```

Types :
- `feat` — nouvelle fonctionnalité
- `fix` — correction de bug
- `test` — ajout/modification de tests
- `refactor` — refactoring sans changement fonctionnel
- `docs` — documentation uniquement
- `chore` — maintenance (deps, CI, config)
- `perf` — amélioration de performance

Scopes : `parser`, `generator`, `patterns`, `scoring`, `optimizer`, `profile`, `cli`, `models`, `ci`

Exemples :
```
feat(parser): add GuitarPro adapter for .gp5 files
test(optimizer): add Viterbi integration test with 5 fixtures
fix(scoring): correct mechanical cost for open strings
chore(deps): upgrade PyGuitarPro to 0.10.2
```

### Workflow

```powershell
# Créer une feature branch
git checkout develop
git pull origin develop
git checkout -b feature/m1-guitarpro-parser

# Committer régulièrement
git add -p                    # ajouter par hunks, pas en bloc
git commit -m "feat(parser): implement NoteEvent extraction from GP beat"

# Avant de merger : rebase propre
git rebase develop
git push origin feature/m1-guitarpro-parser
```

### `.gitignore` essentiel

```gitignore
# Python
__pycache__/
*.py[cod]
*.pyo
.venv/
*.egg-info/
dist/
build/
.mypy_cache/
.ruff_cache/
.pytest_cache/
htmlcov/
.coverage

# Données (ne pas versionner les datasets volumineux)
data/dadagp/
data/guitarset/
data/gaps/

# Profils joueur (données personnelles)
data/profiles/*.json

# Fichiers GP personnels
tests/fixtures/private/

# Windows
Thumbs.db
desktop.ini
```

