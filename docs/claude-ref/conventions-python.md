# Conventions Python et tests

> Extrait verbatim de l'ancien CLAUDE.md (archive : docs/archive/CLAUDE.full-2026-11-17.md).

## 🐍 Conventions Python

### Style et qualité

- **Type hints obligatoires** sur toutes les fonctions publiques (`mypy --strict`)
- **Docstrings** sur toutes les classes et méthodes publiques (format Google)
- **Dataclasses** pour les modèles de données (NoteEvent, FingeringState, etc.)
- **Pas de `Any`** sauf justification explicite en commentaire
- Longueur de ligne max : **100 caractères** (configuré dans `pyproject.toml`)

### Nommage

```python
# Modules et packages : snake_case
fretwise/scoring/cost_functions.py

# Classes : PascalCase
class GuitarProAdapter:
class ViterbiOptimizer:

# Fonctions et variables : snake_case
def compute_mechanical_cost(state_a: FingeringState, state_b: FingeringState) -> float:

# Constantes : UPPER_SNAKE_CASE
MAX_FRET = 24
STANDARD_TUNING = ["E2", "A2", "D3", "G3", "B3", "E4"]

# Types privés internes : préfixe _
_CostMatrix = np.ndarray
```

### Imports

```python
# Ordre : stdlib → third-party → local (séparés par lignes vides)
import json
from pathlib import Path
from typing import Optional

import numpy as np
import guitarpro

from fretwise.models import NoteEvent, FingeringState
from fretwise.scoring.base import CostFunction
```

### Gestion des erreurs

```python
# Créer des exceptions spécifiques au domaine
class FretwiseError(Exception): ...
class ParseError(FretwiseError): ...
class UnsupportedFormatError(ParseError): ...

# Ne jamais swallower les exceptions silencieusement
# Toujours logger avant de re-raise
```


### Conventions de test

```python
# Nommage : test_<ce_qui_est_testé>_<condition>_<résultat_attendu>
def test_guitarpro_adapter_valid_gp5_returns_note_events():
def test_viterbi_optimizer_empty_sequence_returns_empty():
def test_mechanical_cost_same_position_returns_zero():
```

