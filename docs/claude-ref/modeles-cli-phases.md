# Modèles de données, CLI cible, phases

> Extrait verbatim de l'ancien CLAUDE.md (archive : docs/archive/CLAUDE.full-2026-11-17.md).

### Modèles de données centraux

```python
# Unité atomique du parser
@dataclass
class NoteEvent:
    pitch: int          # MIDI 0-127
    onset: float        # beats depuis le début
    duration: float     # durée en beats
    tempo: float        # BPM local
    articulation: str   # normal|legato|staccato|slide|hammer_on|pull_off|bend|vibrato
    dynamic: str        # pp|p|mp|mf|f|ff

# Choix complet pour jouer une note
@dataclass
class FingeringState:
    string_num: int     # 1-6
    fret: int           # 0-24
    finger: str         # open|index|middle|ring|pinky
    hand_position: int  # fret couverte par l'index
```

## 🖥️ CLI

Usage cible (Phase 1) :

```powershell
# Parser et afficher les notes d'un fichier
fretwise parse song.gp5

# Calculer les doigtés optimisés
fretwise solve song.gp5

# Avec options
fretwise solve song.gp5 --mode performance --output song_fingered.gp5
fretwise solve song.gp5 --mode learning --output song_fingered.json --verbose

# Calibrer le profil joueur
fretwise calibrate --output data/profiles/mon_profil.json

# Convertir entre formats (court terme — voir roadmap)
fretwise convert song.gp out.musicxml
fretwise convert song.musicxml out.gp --to gp
```

> ⚠️ `fretwise calibrate` ci-dessus est un usage **cible** (Phase 5 — Profil
> joueur), **pas encore implémenté** : il n'existe aucune commande `calibrate`
> dans `cli.py` à ce jour. Ne pas s'y fier comme documentation d'une commande existante.

---

## 🚀 Phases de développement

### Phase 1 — MVP ✅ **terminée**

Pipeline complet parse → generate → score → optimize livré, et largement dépassé depuis :
- ✅ Modèles de données (`NoteEvent`, `FingeringState`, `FingeringResult`)
- ✅ Parsers : GuitarPro gp3/4/5 (PyGuitarPro), GP7/8 (GPIF), MusicXML (music21), MIDI (mido)
- ✅ Générateur d'états, scoring mécanique/musical, Viterbi, profil joueur
- ✅ CLI (`parse, solve, finger, info, formats, web, gui`), export GP annoté, PDF/SVG/ASCII tab
- ✅ Suite de tests verte (≥ 1090 tests), couverture large

> Le projet a depuis étendu son périmètre bien au-delà du MVP : moteur de notation/gravure (`core/`), web FastAPI + auth multi-utilisateurs OIDC, stockage cloud pluggable (S3/WebDAV/GDrive), composants ML (ONNX), biomécanique.

---

### 🎯 Plan à court terme — Interopérabilité des formats (priorité actuelle)

**Objectif :** faire de FretWise un convertisseur fiable entre **MusicXML** et **Guitar Pro**, en passant par le modèle canonique interne, avec les doigtés optimisés préservés.

**État de départ :**
- Import : MusicXML ✅, Guitar Pro ✅ (gp3/4/5 + gp7/8), MIDI ✅
- Export : Guitar Pro ⚠️ **partiel** (annotation LeftFingering dans un .gp existant, pas de génération from scratch), MusicXML ❌ **absent**, conversion croisée ❌ **absente**

**Tâches :**
- [x] **Export MusicXML** — `fretwise solve … -o out.musicxml` ([export/musicxml_writer.py](src/fretwise/export/musicxml_writer.py)) : notes, durées, mesures (quantifiées), tablature `<string>`/`<fret>` + doigté `<fingering>` par note (accords compris). S'ouvre dans MuseScore/Finale/Guitar Pro. Round-trip vérifié.
- [ ] **Export Guitar Pro complet** — génération d'un `.gp` from scratch (au-delà de la simple injection de doigtés dans un fichier source). *Bloque la conversion MusicXML → GP.*
- [x] **Conversion GP → MusicXML** via le modèle canonique (signature rythmique réelle préservée, compound meters type 6/8 compris). *MusicXML → GP reste à faire (dépend de l'export GP from scratch).*
- [x] **CLI `convert`** — `fretwise convert in.gp out.musicxml` (+ `--to {gp,musicxml}`, `--no-fingering`, `--mode`). GP/MusicXML/MIDI → MusicXML ; `.gp` → `.gp` (réannotation). Tempo + signature rythmique lus de la source.
- [x] **Tests de round-trip** — invariants préservés (hauteurs, rythme, mesures, signature, doigtés) — [tests/test_cli_convert.py](tests/test_cli_convert.py).

**Critères de succès :**
- Conversion sans perte des informations communes aux deux formats sur les morceaux de test
- Doigtés (LeftFingering) préservés dans les deux sens
- Round-trip GP → MusicXML → GP stable (pas de dérive de hauteurs/rythme)
- Couverture de tests maintenue ≥ 80%


