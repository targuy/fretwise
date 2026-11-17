# Structure du projet et stack technique

> Extrait verbatim de l'ancien CLAUDE.md (archive : docs/archive/CLAUDE.full-2026-11-17.md).

## 📁 Structure du projet

```
fretwise/
├── CLAUDE.md                          ← ce fichier
│
├── pyproject.toml
├── README.md
├── .gitignore
├── .github/
│   └── workflows/
│       └── ci.yml
│
├── src/
│   └── fretwise/
│       ├── __init__.py
│       ├── cli.py                     ← point d'entrée CLI
│       ├── models.py                  ← NoteEvent, FingeringState, FingeringResult
│       ├── parser/
│       │   ├── __init__.py
│       │   ├── base.py                ← interface abstraite AdapterParser
│       │   ├── guitarpro_adapter.py   ← PyGuitarPro (.gp3/4/5)
│       │   ├── musicxml_adapter.py    ← music21 (.xml/.mxl)
│       │   └── midi_adapter.py        ← mido (.mid)
│       ├── generator/
│       ├── patterns/
│       │   └── data/                  ← fichiers YAML (accords, gammes)
│       ├── scoring/
│       ├── optimizer/
│       ├── profile/
│       ├── core/  export/  ml/        ← notation, rendus, inférence ONNX
│       ├── web/  auth/  storage/      ← FastAPI, OIDC, backends cloud
│       ├── partitions/                ← bibliothèque de partitions (consolidé)
│       ├── gears/  gears/production/  ← fiches son consommateur + producteur (consolidé)
│       └── dataset/                   ← usine d'entraînement des modèles (consolidé)
│
├── scripts/                           ← TOUS les CLI (wrappers, cf. scripts/README.md)
├── tools/                             ← outillage opérationnel (finger_batch, loupedeck…)
│
├── tests/                             ← suite unique (~1800 tests, test_<module>.py)
│   └── fixtures/                      ← fichiers GP de test
│
├── data/
│   ├── patterns/                      ← patterns YAML versionés
│   ├── profiles/                      ← profils joueur JSON
│   ├── gears/                         ← fiches gear.v2 (clé artiste__titre)
│   └── models/                        ← modèles ONNX + specs + calibrations
│
├── pixi.toml                          ← environnement de référence (default/dev/train)
└── docs/
    ├── architecture.md  usage.md      ← architecture globale + workflows
    ├── ROADMAP.md
    └── benchmarks/                    ← résultats de concordance
```

## ⚙️ Stack technique

| Composant | Technologie | Version cible |
|---|---|---|
| Langage | Python | 3.11+ |
| Parsing GP | PyGuitarPro | 0.10.x |
| Parsing MusicXML | music21 | latest |
| Parsing MIDI | mido / pretty_midi | latest |
| Datasets audio | mirdata | latest |
| Calcul matriciel | NumPy | latest |
| Tests | pytest | latest |
| Lint | ruff | latest |
| Type checking | mypy | strict |
| CI/CD | GitHub Actions | — |
| Environnement | pixi (envs `default`/`dev`/`train`) | 0.68+ |
| Profil joueur (MVP) | JSON versionné | — |
| Profil joueur (Phase 3+) | SQLite | — |
| Interface web | FastAPI (+ front statique) | — |
| ML doigtés — entraînement | XGBoost → ONNX (env `train`) | — |
| ML doigtés — inférence | onnxruntime (`fretwise.ml`) | ≥ 1.20 |

