"""Build a bounded, source-faithful musical dossier using existing GP readers."""

from __future__ import annotations

import hashlib
import io
import logging
import tempfile
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from xml.etree import ElementTree as ET

import guitarpro

from fretwise.gears.naming import gears_key
from fretwise.models import NoteEvent
from fretwise.parser.gpif_adapter import (
    GpifAdapter,
    _build_performance_tempo_map,
    _safe_parse_xml,
    classify_kind_for_program,
)
from fretwise.parser.guitarpro_adapter import (
    _extract_measure_time_signatures,
    _extract_section_markers,
)
from fretwise.rig_research.context import (
    EXTRACTOR_VERSION,
    SCHEMA_VERSION,
    ContextError,
    SourceTrack,
    validate_song_context,
)

logger = logging.getLogger(__name__)
MAX_SOURCE_BYTES = 16 * 1024 * 1024
MAX_GPIF_BYTES = 32 * 1024 * 1024
MAX_ZIP_ENTRIES = 4096

_COMMON_LIMITATIONS = (
    ("SCORE_IS_TRANSCRIPTION", "La partition décrit une transcription, pas le matériel original."),
    ("RSE_UNSUPPORTED", "Sons RSE et automations sonores non extraits ; "
     "leur présence est inconnue."),
    ("REPEAT_UNFOLDING_UNSUPPORTED", "Positions écrites seulement ; reprises non dépliées."),
    ("REFERENCE_ALIGNMENT_UNKNOWN", "Aucun alignement ni timecode d'enregistrement vérifié."),
    ("MIDI_BANK_UNAVAILABLE", "Programme MIDI statique seulement ; banque non extraite, "
     "sans correspondance automatique avec un preset HeadRush."),
)


@dataclass
class _Extraction:
    """Reader observations before serialization into the public context."""

    tracks: list[SourceTrack]
    sections: dict[int, str] = field(default_factory=dict)
    meters: dict[int, tuple[int, int]] = field(default_factory=dict)
    tempo: tuple[tuple[float, float], ...] = ()
    tempo_source: str | None = None
    notes: list[NoteEvent] | None = None
    limitations: list[tuple[str, str]] = field(default_factory=list)


def _bounded_source(path: Path) -> bytes:
    if not path.is_file():
        raise ContextError("Fichier Guitar Pro introuvable")
    if path.stat().st_size > MAX_SOURCE_BYTES:
        raise ContextError("Fichier Guitar Pro trop volumineux")
    with path.open("rb") as stream:
        data = stream.read(MAX_SOURCE_BYTES + 1)
    if len(data) > MAX_SOURCE_BYTES:
        raise ContextError("Fichier Guitar Pro trop volumineux")
    return data


def _inspect_gpif(data: bytes) -> ET.Element:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        if len(entries) > MAX_ZIP_ENTRIES:
            raise ContextError("Archive Guitar Pro : trop d'entrées")
        if len(names) != len(set(names)):
            raise ContextError("Archive Guitar Pro : entrées ZIP dupliquées")
        try:
            info = archive.getinfo("Content/score.gpif")
        except KeyError:
            raise ContextError("Archive Guitar Pro sans Content/score.gpif") from None
        if info.file_size > MAX_GPIF_BYTES or info.flag_bits & 1:
            raise ContextError("score.gpif trop volumineux ou chiffré")
        with archive.open(info) as stream:
            xml = stream.read(MAX_GPIF_BYTES + 1)
        if len(xml) > MAX_GPIF_BYTES:
            raise ContextError("score.gpif dépasse la limite décompressée")
    # Strip NUL bytes only for this declaration check, covering UTF-16/32 too.
    # Existing hardened XML reader receives the original bytes unchanged.
    declarations = xml.replace(b"\x00", b"").lower()
    if b"<!doctype" in declarations or b"<!entity" in declarations:
        raise ContextError("Déclarations DTD et entités XML interdites dans score.gpif")
    return _safe_parse_xml(io.BytesIO(xml))


def _require_track(tracks: list[SourceTrack], track_id: int | None) -> None:
    ids = [track.source_id for track in tracks]
    if not ids or len(set(ids)) != len(ids):
        raise ContextError("Pistes source absentes ou identifiants dupliqués")
    if track_id is not None and track_id not in ids:
        raise ContextError(f"Piste source {track_id} introuvable")


def _gpif(path: Path, root: ET.Element, track_id: int | None) -> _Extraction:
    adapter = GpifAdapter()
    track_nodes = root.findall("Tracks/Track")
    if any(not node.get("id", "").isdigit() for node in track_nodes):
        raise ContextError("Identifiant de piste GPIF absent ou invalide")
    inventory = adapter.list_all_tracks(path)
    source_tracks = {int(node.get("id", "-1")): node for node in track_nodes}
    tracks: list[SourceTrack] = []
    for source_id, name, pitches, kind in inventory:
        track_node = source_tracks[source_id]
        program = track_node.findtext(".//MIDI/Program") or ""
        has_capo = (
            track_node.find("Staves/Staff/Properties/Property[@name='CapoFret']") is not None
            or track_node.find("Properties/Property[@name='CapoFret']") is not None
        )
        tracks.append(SourceTrack(
            source_id, name, kind, tuple(reversed(pitches)),
            adapter.capo_frets.get(source_id) if has_capo else None,
            int(program) if program.isdigit() else None,
        ))
    _require_track(tracks, track_id)
    result = _Extraction(tracks)
    if track_id is None:
        return result
    result.notes = adapter.parse_track(path, track_id)
    result.sections = dict(adapter.section_markers)
    result.meters = dict(adapter.measure_time_signatures)
    automations = [a for a in root.findall("MasterTrack/Automations/Automation")
                   if a.findtext("Type") == "Tempo"]
    if automations:
        result.tempo = _build_performance_tempo_map(root)
        initial_explicit = any(
            int(a.findtext("Bar") or "0") == 0 and float(a.findtext("Position") or "0") == 0
            for a in automations
        )
        if not initial_explicit:
            result.tempo = tuple(point for point in result.tempo if point[0] != 0)
            result.limitations.append(("INITIAL_TEMPO_UNKNOWN", "Tempo initial absent ; "
                                       "le défaut 120 BPM du lecteur n'est pas une observation."))
        result.tempo_source = "gpif_automations" if result.tempo else None
    else:
        result.limitations.append(("TEMPO_NOT_PROVIDED", "Aucune automation Tempo lue ; "
                                   "le défaut 120 BPM du lecteur n'est pas une observation."))
    diagnostics = {d for note in result.notes for d in note.timing_diagnostics}
    if any((a.findtext("Linear") or "").lower() == "true" for a in automations):
        diagnostics.add("TEMPO_RAMP_UNSUPPORTED")
    if any(b.find("Repeat") is not None or b.find("AlternateEndings") is not None
           for b in root.findall("MasterBars/MasterBar")):
        diagnostics.add("REPEAT_UNFOLDING_REQUIRED")
    for diagnostic in sorted(diagnostics):
        result.limitations.append((diagnostic, "Diagnostic du lecteur GPIF : " + diagnostic))
    if len(result.meters) != len(root.findall("MasterBars/MasterBar")):
        result.limitations.append(("TIME_SIGNATURE_INCOMPLETE", "Certaines signatures ne sont "
                                   "pas lues ; positions de tempo du lecteur non qualifiées."))
        result.tempo = ()
        result.tempo_source = None
    result.limitations.append(("TECHNIQUES_PARTIAL", "Techniques reconnues par GpifAdapter ; "
                               "absence d'une technique non supportée non démontrée."))
    return result


def _legacy(path: Path, track_id: int | None) -> _Extraction:
    song = guitarpro.parse(str(path))
    tracks = [SourceTrack(
        int(track.number), str(track.name),
        "drums" if track.isPercussionTrack else
        classify_kind_for_program(int(track.channel.instrument), str(track.name)),
        tuple(int(string.value) for string in sorted(track.strings, key=lambda s: s.number)),
        int(track.offset), int(track.channel.instrument),
    ) for track in song.tracks]
    _require_track(tracks, track_id)
    result = _Extraction(tracks)
    result.limitations.extend([
        ("LEGACY_NOTES_UNAVAILABLE", "Notes et techniques non extraites : lecteur GP3/4/5 "
         "utilise des attributs absents de PyGuitarPro (pullOff, isDoubleDotted)."),
        ("LEGACY_TEMPO_CHANGES_UNSUPPORTED", "Changements mixTableChange non exploités ; "
         "seul le tempo initial du fichier est extrait."),
        ("LEGACY_DYNAMICS_UNSUPPORTED", "Dynamiques non extraites ; MF du lecteur est un défaut."),
    ])
    if track_id is None:
        return result
    track = next(track for track in song.tracks if track.number == track_id)
    result.sections = _extract_section_markers(track)
    result.meters = _extract_measure_time_signatures(track)
    result.tempo = ((0.0, float(song.tempo)),)
    result.tempo_source = "song_header"
    return result


def _sections(extracted: _Extraction) -> list[dict[str, object]]:
    result: list[dict[str, object]] = []
    for measure, label in sorted(extracted.sections.items()):
        beat: float | None = 0.0
        for prior in range(1, measure):
            if prior not in extracted.meters:
                beat = None
                break
            numerator, denominator = extracted.meters[prior]
            assert beat is not None
            beat += numerator * 4.0 / denominator
        result.append({"label": label, "writtenMeasure": measure, "writtenBeat": beat})
    return result


def _techniques(notes: list[NoteEvent] | None, selected: bool) -> dict[str, object]:
    if notes is None:
        return {"status": "unavailable" if selected else "not_extracted",
                "noteCount": None, "items": []}
    counts: Counter[str] = Counter()
    for note in notes:
        present: set[str] = set()
        if note.articulation.value != "normal":
            present.add(note.articulation.value)
        for name in ("let_ring", "palm_muted", "tapping", "accent", "accent_strong",
                     "tremolo_picking", "vibrato_wide", "ghost", "staccato", "slap", "pop",
                     "rasgueado", "golpe", "muted"):
            if getattr(note, name):
                present.add(name)
        counts.update(present)
    return {"status": "extracted", "noteCount": len(notes),
            "items": [{"name": name, "count": count} for name, count in sorted(counts.items())]}


def build_song_context(
    path: Path, *, artist: str, title: str, version: str | None = None,
    part: str | None = None, track_id: int | None = None, reference_url: str | None = None,
) -> dict[str, object]:
    """Extract one immutable score snapshot, selecting no musical role implicitly.

    Args:
        path: Local GP3/4/5 or GPIF .gp file, never transmitted to an AI service.
        artist: User-declared artist, not verified against the recording.
        title: User-declared song title.
        version: Explicit target recording/version; None preserves the unknown.
        part: Explicit musical part/role; None preserves the unknown.
        track_id: Source numeric track identifier; None returns only inventory.
        reference_url: Optional reference recording URL, not a source verification.

    Raises:
        ContextError: Unsupported, unsafe, malformed or ambiguous source/selection.
    """
    if track_id is not None and (
        isinstance(track_id, bool) or not isinstance(track_id, int) or track_id < 0
    ):
        raise ContextError("track_id doit être un identifiant entier positif ou nul")
    for key, value in (("artist", artist), ("title", title)):
        if not isinstance(value, str):
            raise ContextError(f"{key} doit être un texte")
    for key, optional in (("version", version), ("part", part), ("reference_url", reference_url)):
        if optional is not None and (not isinstance(optional, str) or not optional.strip()):
            raise ContextError(f"{key} doit être un texte non vide ou null")
    artist, title = artist.strip(), title.strip()
    version = version.strip() if version is not None else None
    part = part.strip() if part is not None else None
    reference_url = reference_url.strip() if reference_url is not None else None
    suffix = path.suffix.lower()
    if suffix not in {".gp", ".gp3", ".gp4", ".gp5"}:
        raise ContextError("Format non pris en charge : utiliser .gp, .gp3, .gp4 ou .gp5")
    try:
        data = _bounded_source(path)
        root = _inspect_gpif(data) if suffix == ".gp" else None
        with tempfile.TemporaryDirectory(prefix="fretwise-context-") as folder:
            snapshot = Path(folder) / ("score" + suffix)
            snapshot.write_bytes(data)
            extracted = (_gpif(snapshot, root, track_id) if root is not None
                         else _legacy(snapshot, track_id))
    except ContextError:
        raise
    except Exception as exc:
        logger.warning("Guitar Pro context extraction failed: %s", type(exc).__name__)
        raise ContextError("Lecture Guitar Pro impossible : fichier invalide ou fonction "
                           "du lecteur indisponible") from exc
    limitations = [*list(_COMMON_LIMITATIONS), *extracted.limitations]
    if track_id is None:
        limitations.append(("TRACK_SELECTION_REQUIRED", "Choisir une piste source et un rôle ; "
                            "aucune fusion automatique des parties simultanées."))
    elif len(extracted.tracks) > 1:
        limitations.append(("OTHER_TRACKS_OMITTED", "Arrangement limité à la piste choisie ; "
                            "autres parties explicitement omises, sans fusion ni backing créé."))
    if version is None or part is None:
        limitations.append(("REFERENCE_INCOMPLETE", "Version et partie doivent être précisées "
                            "avant une recherche ciblée."))
    document: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "reference": {"songKey": gears_key(artist, title), "artist": artist, "title": title,
                      "version": version, "part": part, "referenceUrl": reference_url},
        "score": {"sha256": hashlib.sha256(data).hexdigest(), "filename": path.name,
                  "format": "gpif" if suffix == ".gp" else suffix[1:],
                  "extractorVersion": EXTRACTOR_VERSION},
        "tracks": [track.document() for track in extracted.tracks],
        "selection": {"sourceTrackId": track_id,
                      "arrangement": "unselected" if track_id is None else "single_track",
                      "omittedTrackIds": [t.source_id for t in extracted.tracks
                                          if track_id is not None and t.source_id != track_id],
                      "role": part},
        "sections": _sections(extracted),
        "timeSignatures": [{"writtenMeasure": measure, "numerator": numerator,
                            "denominator": denominator}
                           for measure, (numerator, denominator)
                           in sorted(extracted.meters.items())],
        "tempo": {"status": "not_extracted" if track_id is None else
                  "extracted" if extracted.tempo else "unavailable",
                  "points": [{"writtenBeat": beat, "bpm": bpm} for beat, bpm in extracted.tempo],
                  "scope": "written_score", "source": extracted.tempo_source},
        "techniques": _techniques(extracted.notes, track_id is not None),
        "limitations": [{"code": code, "detail": detail} for code, detail in limitations],
        "readiness": {"status": "needs_selection" if track_id is None else
                      "needs_reference" if version is None or part is None else "context_available",
                      "performanceReady": False},
    }
    errors = validate_song_context(document)
    if errors:
        raise ContextError(" ; ".join(errors))
    return document
