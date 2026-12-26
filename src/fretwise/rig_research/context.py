"""Versioned musical context contract; no hardware or historical claims."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import cast
from urllib.parse import urlsplit

from fretwise.gears.naming import gears_key
from fretwise.models import Articulation

SCHEMA_VERSION = "song.context.v1"
EXTRACTOR_VERSION = "guitar-pro-context.1"
SUPPORTED_TECHNIQUES = frozenset(art.value for art in Articulation if art.value != "normal") | {
    "let_ring", "palm_muted", "tapping", "accent", "accent_strong", "tremolo_picking",
    "vibrato_wide", "ghost", "staccato", "slap", "pop", "rasgueado", "golpe", "muted",
}


class ContextError(ValueError):
    """A score or context cannot be accepted without inventing source data."""


@dataclass(frozen=True)
class SourceTrack:
    """One source track; tuning is MIDI pitches ordered by string number."""

    source_id: int
    name: str
    kind: str
    tuning: tuple[int, ...]
    capo: int | None
    midi_program: int | None

    def document(self) -> dict[str, object]:
        """Serialize source metadata without treating MIDI as device presets."""
        return {
            "sourceTrackId": self.source_id, "name": self.name, "kind": self.kind,
            "tuning": list(self.tuning), "capo": self.capo,
            "midiProgram": self.midi_program, "midiBank": None,
        }


def _shape(value: object, names: str, path: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ContextError(f"{path} doit être un objet")
    expected = set(names.split())
    if set(value) != expected:
        unknown = sorted(str(key) for key in set(value) - expected)
        missing = sorted(expected - set(value))
        raise ContextError(f"{path} : champs inconnus {unknown}, champs manquants {missing}")
    return cast(dict[str, object], value)


def _list(value: object, path: str) -> list[object]:
    if not isinstance(value, list):
        raise ContextError(f"{path} doit être une liste")
    return cast(list[object], value)


def _text(value: object, path: str, *, nullable: bool = False, empty: bool = False) -> str | None:
    if value is None and nullable:
        return None
    if not isinstance(value, str) or (not empty and not value.strip()):
        raise ContextError(f"{path} doit être un texte{' ou null' if nullable else ''}")
    return value


def _integer(value: object, path: str, minimum: int = 0, maximum: int | None = None) -> int:
    if (isinstance(value, bool) or not isinstance(value, int)
            or value < minimum or (maximum is not None and value > maximum)):
        raise ContextError(f"{path} : entier hors domaine")
    return value


def _number(value: object, path: str, *, positive: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ContextError(f"{path} doit être un nombre")
    try:
        result = float(value)
    except OverflowError:
        raise ContextError(f"{path} doit être un nombre fini") from None
    if not math.isfinite(result) or result < 0 or (positive and result == 0):
        raise ContextError(f"{path} : nombre hors domaine")
    return result


def _choice(value: object, choices: str, path: str) -> str:
    if not isinstance(value, str) or value not in choices.split():
        raise ContextError(f"{path} : valeur non prise en charge")
    return value


def _validate(document: object) -> None:
    doc = _shape(document, "schemaVersion reference score tracks selection sections "
                 "timeSignatures tempo techniques limitations readiness", "context")
    if doc["schemaVersion"] != SCHEMA_VERSION:
        raise ContextError(f"schemaVersion doit être {SCHEMA_VERSION}")
    ref = _shape(doc["reference"], "songKey artist title version part referenceUrl", "reference")
    artist = _text(ref["artist"], "reference.artist", empty=True)
    title = _text(ref["title"], "reference.title", empty=True)
    if (not ((artist or "").strip() or (title or "").strip())
            or ref["songKey"] != gears_key(artist or "", title or "")):
        raise ContextError("reference.songKey ne correspond pas à artiste/titre")
    for name in ("version", "part", "referenceUrl"):
        _text(ref[name], f"reference.{name}", nullable=True)
    if isinstance(ref["referenceUrl"], str):
        try:
            url = urlsplit(ref["referenceUrl"])
            valid = (url.scheme in {"https", "http"} and bool(url.hostname)
                     and url.username is None and url.password is None
                     and not any(character.isspace() for character in ref["referenceUrl"]))
            _ = url.port
        except ValueError:
            valid = False
        if not valid:
            raise ContextError("reference.referenceUrl doit être une URL HTTP(S) absolue")
    score = _shape(doc["score"], "sha256 filename format extractorVersion", "score")
    digest = _text(score["sha256"], "score.sha256")
    if digest is None or re.fullmatch(r"[a-f0-9]{64}", digest) is None:
        raise ContextError("score.sha256 doit être une empreinte SHA256")
    filename = _text(score["filename"], "score.filename")
    if filename and ("/" in filename or "\\" in filename or filename in {".", ".."}):
        raise ContextError("score.filename doit être un nom sans chemin")
    _choice(score["format"], "gpif gp3 gp4 gp5", "score.format")
    if score["extractorVersion"] != EXTRACTOR_VERSION:
        raise ContextError("score.extractorVersion non pris en charge")
    track_ids: set[int] = set()
    for index, value in enumerate(_list(doc["tracks"], "tracks")):
        path = f"tracks[{index}]"
        track = _shape(value, "sourceTrackId name kind tuning capo midiProgram midiBank", path)
        track_id = _integer(track["sourceTrackId"], f"{path}.sourceTrackId")
        if track_id in track_ids:
            raise ContextError(f"{path}.sourceTrackId dupliqué")
        track_ids.add(track_id)
        _text(track["name"], f"{path}.name", empty=True)
        _choice(track["kind"], "guitar bass drums vocal other", f"{path}.kind")
        for pitch in _list(track["tuning"], f"{path}.tuning"):
            _integer(pitch, f"{path}.tuning", maximum=127)
        for field in ("capo", "midiProgram"):
            if track[field] is not None:
                _integer(track[field], f"{path}.{field}", maximum=127)
        if track["midiBank"] is not None:
            raise ContextError(f"{path}.midiBank : banque non extraite dans ce contrat")
    if not track_ids:
        raise ContextError("tracks doit contenir au moins une piste source")
    selection = _shape(
        doc["selection"], "sourceTrackId arrangement omittedTrackIds role", "selection",
    )
    selected = selection["sourceTrackId"]
    _text(selection["role"], "selection.role", nullable=True)
    if selection["role"] != ref["part"]:
        raise ContextError("selection.role doit conserver la partie explicitement demandée")
    omitted = [_integer(v, "selection.omittedTrackIds")
               for v in _list(selection["omittedTrackIds"], "selection.omittedTrackIds")]
    if len(set(omitted)) != len(omitted):
        raise ContextError("selection.omittedTrackIds contient des doublons")
    if selected is None:
        if selection["arrangement"] != "unselected" or omitted:
            raise ContextError("selection : aucune adaptation automatique sans piste choisie")
    else:
        selected = _integer(selected, "selection.sourceTrackId")
        if selected not in track_ids or selection["arrangement"] != "single_track":
            raise ContextError("selection.sourceTrackId introuvable ou arrangement invalide")
        if set(omitted) != track_ids - {selected}:
            raise ContextError("selection.omittedTrackIds doit déclarer les autres pistes")
    for index, value in enumerate(_list(doc["sections"], "sections")):
        section = _shape(value, "label writtenMeasure writtenBeat", f"sections[{index}]")
        _text(section["label"], "sections.label")
        _integer(section["writtenMeasure"], "sections.writtenMeasure", minimum=1)
        if section["writtenBeat"] is not None:
            _number(section["writtenBeat"], "sections.writtenBeat")
    for value in _list(doc["timeSignatures"], "timeSignatures"):
        meter = _shape(value, "writtenMeasure numerator denominator", "timeSignatures[]")
        for key in meter:
            _integer(meter[key], f"timeSignatures.{key}", minimum=1)
    tempo = _shape(doc["tempo"], "status points scope source", "tempo")
    _choice(tempo["status"], "extracted not_extracted unavailable", "tempo.status")
    if tempo["scope"] != "written_score":
        raise ContextError("tempo.scope doit être written_score, pas un timecode de référence")
    points = _list(tempo["points"], "tempo.points")
    previous = -1.0
    for value in points:
        point = _shape(value, "writtenBeat bpm", "tempo.points[]")
        beat = _number(point["writtenBeat"], "tempo.writtenBeat")
        _number(point["bpm"], "tempo.bpm", positive=True)
        if beat <= previous:
            raise ContextError("tempo.points doit être trié sans position dupliquée")
        previous = beat
    if tempo["status"] == "extracted":
        _choice(tempo["source"], "gpif_automations song_header", "tempo.source")
        if not points:
            raise ContextError("tempo extrait exige au moins un point")
    elif points or tempo["source"] is not None:
        raise ContextError("tempo non extrait ne peut contenir des valeurs")
    techniques = _shape(doc["techniques"], "status noteCount items", "techniques")
    _choice(techniques["status"], "extracted not_extracted unavailable", "techniques.status")
    items = _list(techniques["items"], "techniques.items")
    if techniques["status"] == "extracted":
        count = _integer(techniques["noteCount"], "techniques.noteCount")
        seen: set[str] = set()
        for value in items:
            technique = _shape(value, "name count", "techniques.items[]")
            technique_name = _text(technique["name"], "techniques.name")
            if technique_name is None or technique_name in seen:
                raise ContextError("techniques.name dupliqué")
            if technique_name not in SUPPORTED_TECHNIQUES:
                raise ContextError("techniques.name non pris en charge par cet extracteur")
            seen.add(technique_name)
            _integer(technique["count"], "techniques.count", minimum=1, maximum=count)
    elif items or techniques["noteCount"] is not None:
        raise ContextError("techniques non extraites ne peuvent contenir des observations")
    for value in _list(doc["limitations"], "limitations"):
        limitation = _shape(value, "code detail", "limitations[]")
        _text(limitation["code"], "limitations.code")
        _text(limitation["detail"], "limitations.detail")
    ready = _shape(doc["readiness"], "status performanceReady", "readiness")
    expected = ("needs_selection" if selected is None else
                "needs_reference" if ref["version"] is None or ref["part"] is None else
                "context_available")
    if ready["status"] != expected or ready["performanceReady"] is not False:
        raise ContextError("readiness ne doit pas transformer extraction en preuve de performance")
    if selected is None and (
        doc["sections"] or doc["timeSignatures"] or tempo["status"] != "not_extracted"
        or techniques["status"] != "not_extracted"
    ):
        raise ContextError("extraction ciblée interdite sans sélection explicite")


def validate_song_context(document: object) -> list[str]:
    """Return strict shape and reference errors without changing supplied data."""
    try:
        _validate(document)
    except ContextError as exc:
        return [str(exc)]
    return []
