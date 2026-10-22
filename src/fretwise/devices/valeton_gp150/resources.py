"""Versioned declarations of GP-150 external resources, separate from binary proof."""

from __future__ import annotations

import json
import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .store import ValetonError, ValetonStore, strict_json

# Any is confined to persisted/public JSON records and their validation boundary.
_LIMIT = 256 * 1024
_EDITABLE = {"kind", "slot", "name", "description", "role"}
_READONLY = {"status", "observedAt", "provenance", "observedName", "observedSlot"}
_WARNINGS = [
    "Noms et slots déclarés : aucun contenu NAM/IR ni hash de ressource n'est vérifié.",
    "Une modification utilisateur ne constitue pas une nouvelle observation dans Valeton Suite.",
]


def _invalid(detail: str) -> ValetonError:
    return ValetonError("invalid_resources", detail, 422)


def _text(value: object, maximum: int, label: str, *, empty: bool = True) -> str:
    if not isinstance(value, str) or len(value) > maximum or (not empty and not value.strip()):
        raise _invalid(f"Champ {label} invalide.")
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise _invalid(f"Champ {label} : Unicode invalide.") from None
    if any(ord(char) < 32 and char not in "\n\t" for char in value):
        raise _invalid(f"Champ {label} : caractères de contrôle interdits.")
    return value


def _slot(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 20:
        raise _invalid("Chaque slot NAM/IR doit être un entier entre 1 et 20.")
    return value


def _revision(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < 2**31:
        raise _invalid("Révision invalide.")
    return value


def _timestamp(value: object, *, empty: bool = False) -> str:
    text = _text(value, 100, "observedAt", empty=empty)
    if not text and empty:
        return text
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise _invalid("Date d'observation ISO UTC attendue.") from None
    if parsed.tzinfo is None or parsed.utcoffset() != timedelta(0):
        raise _invalid("Date d'observation ISO UTC attendue.")
    return text


def _entry(value: object) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) - (_EDITABLE | _READONLY):
        raise _invalid("Champs de ressource inconnus.")
    if value.get("kind") not in ("nam", "ir"):
        raise _invalid("Type de ressource attendu : nam ou ir.")
    if value.get("role", "unknown") not in ("amp", "amp_cab", "cab", "unknown"):
        raise _invalid("Rôle de ressource invalide.")
    return {
        "kind": value["kind"],
        "slot": _slot(value.get("slot")),
        "name": _text(value.get("name"), 200, "name", empty=False),
        "description": _text(value.get("description", ""), 2000, "description"),
        "role": value.get("role", "unknown"),
    }


def _entries(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list) or len(value) > 40:
        raise _invalid("Le registre accepte au maximum 40 ressources.")
    entries = []
    seen: set[tuple[str, int]] = set()
    for item in value:
        parsed = _entry(item)
        key = parsed["kind"], parsed["slot"]
        if key in seen:
            raise _invalid("Deux ressources occupent le même type et slot.")
        seen.add(key)
        entries.append(parsed)
    return entries


def _stamp() -> str:
    return datetime.now(UTC).isoformat()


class ResourceRegistry:
    """Keep immutable revisions and atomically publish one current resource registry.

    Public updates may change declared names, slots, roles and descriptions or
    remove entries. Original observations remain read-only and in history.
    An exclusive lock file protects compare-and-swap across Studio processes.
    A lock left after a crash fails closed; no age-based lock stealing occurs.
    """

    def __init__(self, store: ValetonStore) -> None:
        self.store = store
        self.root = store.root / "resources"

    def _path(self, name: str) -> Path:
        return self.store._safe(self.root / name)

    def read(self) -> dict[str, Any]:
        """Read one bounded atomic snapshot; missing pristine storage stays untouched."""
        path = self._path("current.json")
        try:
            with path.open("rb") as stream:
                document = strict_json(stream.read(_LIMIT + 1), limit=_LIMIT)
        except FileNotFoundError:
            history = self._path("history")
            if history.exists() and any(history.iterdir()):
                raise ValetonError(
                    "resources_corrupt", "Registre courant absent ; historique conservé.", 503
                ) from None
            return {
                "schemaVersion": 1,
                "device": "gp150",
                "revision": 0,
                "updatedAt": "",
                "entries": [],
                "warnings": list(_WARNINGS),
            }
        except (OSError, ValetonError):
            raise ValetonError(
                "resources_corrupt", "Registre de ressources illisible.", 503
            ) from None
        try:
            if (
                set(document)
                != {"schemaVersion", "device", "revision", "updatedAt", "entries", "warnings"}
                or type(document["schemaVersion"]) is not int
                or document["schemaVersion"] != 1
                or document["device"] != "gp150"
                or _revision(document["revision"]) == 0
            ):
                raise _invalid("Format de registre inconnu.")
            _timestamp(document["updatedAt"])
            _entries(document["entries"])
            for entry in document["entries"]:
                if set(entry) != _EDITABLE | _READONLY or entry["status"] not in (
                    "observed",
                    "user",
                ):
                    raise _invalid("Métadonnées de ressource invalides.")
                for field, maximum in (("observedAt", 100), ("provenance", 1000)):
                    _text(entry[field], maximum, field)
                if entry["observedSlot"] is not None:
                    _slot(entry["observedSlot"])
                    _text(entry["observedName"], 200, "observedName", empty=False)
                    _timestamp(entry["observedAt"])
                    _text(entry["provenance"], 1000, "provenance", empty=False)
                elif entry["observedName"] is not None or entry["status"] == "observed":
                    raise _invalid("Observation incomplète.")
                elif entry["observedAt"]:
                    raise _invalid("Date sans observation.")
            if not isinstance(document["warnings"], list) or any(
                not isinstance(item, str) for item in document["warnings"]
            ):
                raise _invalid("Avertissements invalides.")
        except (ValetonError, KeyError, TypeError):
            raise ValetonError(
                "resources_corrupt", "Registre de ressources invalide.", 503
            ) from None
        return document

    @contextmanager
    def _locked(self) -> Iterator[None]:
        try:
            self.store._safe(self.root).mkdir(parents=True, exist_ok=True)
            lock = self._path(".write.lock")
            with lock.open("xb") as stream:
                stream.write(str(os.getpid()).encode("ascii"))
        except FileExistsError:
            raise ValetonError(
                "resources_conflict", "Registre en cours de modification ; rechargez.", 409
            ) from None
        except OSError:
            raise ValetonError(
                "resources_unavailable", "Stockage du registre indisponible.", 503
            ) from None
        try:
            yield
        except OSError:
            raise ValetonError(
                "resources_unavailable", "Écriture du registre interrompue ; rechargez.", 503
            ) from None
        finally:
            try:
                self.store._safe(lock).unlink()
            except OSError:
                raise ValetonError(
                    "resources_unavailable", "Verrou du registre non libéré.", 503
                ) from None

    def _publish(self, entries: list[dict[str, Any]], revision: int) -> dict[str, Any]:
        document = {
            "schemaVersion": 1,
            "device": "gp150",
            "revision": revision,
            "updatedAt": _stamp(),
            "entries": sorted(entries, key=lambda x: (x["kind"], x["slot"])),
            "warnings": list(_WARNINGS),
        }
        encoded = json.dumps(document, ensure_ascii=False, allow_nan=False, indent=2).encode(
            "utf-8"
        )
        if len(encoded) > _LIMIT:
            raise _invalid("Registre trop volumineux.")
        history = self._path("history")
        history.mkdir(exist_ok=True)
        identifier = uuid.uuid4().hex
        version = self.store._safe(history / f"{identifier}.json")
        with version.open("xb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        temporary = self._path(f".current-{identifier}.tmp")
        created = False
        try:
            with temporary.open("xb") as stream:
                created = True
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(self.store._safe(temporary), self._path("current.json"))
        finally:
            if created and temporary.exists():
                self.store._safe(temporary).unlink()
        return document

    def seed(self, entries: list[dict[str, Any]], provenance: str) -> dict[str, Any]:
        """Initialize trusted observations once; an existing revision is never overwritten.

        Entries accept editable fields and optional observedAt timestamps from
        the recorded UI evidence. This method has no HTTP endpoint.
        """
        with self._locked():
            current = self.read()
            if current["revision"]:
                return current
            source = _text(provenance, 1000, "provenance", empty=False)
            parsed = _entries(entries)
            if not parsed:
                raise _invalid("Une observation au moins est requise pour initialiser le registre.")
            for item, original in zip(parsed, entries, strict=True):
                if set(original) - (_EDITABLE | {"observedAt"}):
                    raise _invalid("Champs d'observation inconnus.")
                item.update(
                    {
                        "status": "observed",
                        "observedAt": _timestamp(original.get("observedAt", _stamp())),
                        "provenance": source,
                        "observedName": item["name"],
                        "observedSlot": item["slot"],
                    }
                )
            return self._publish(parsed, 1)

    def update(self, request: dict[str, Any]) -> dict[str, Any]:
        """Compare the supplied revision and apply declarations without forging observations."""
        if not isinstance(request, dict) or set(request) != {"revision", "entries"}:
            raise _invalid("Révision et liste entries attendues.")
        revision = _revision(request["revision"])
        parsed = _entries(request["entries"])
        with self._locked():
            current = self.read()
            if revision != current["revision"]:
                raise ValetonError(
                    "resources_conflict", "Registre modifié ; rechargez avant d'enregistrer.", 409
                )
            by_slot = {(item["kind"], item["slot"]): item for item in current["entries"]}
            by_observation = {
                (item["kind"], item["observedSlot"]): item
                for item in current["entries"]
                if item["observedSlot"] is not None
            }
            seen_observations: set[tuple[str, int]] = set()
            for entry, supplied in zip(parsed, request["entries"], strict=True):
                observed_slot = supplied.get("observedSlot")
                if observed_slot is not None:
                    key = entry["kind"], _slot(observed_slot)
                    old = by_observation.get(key)
                    if old is None:
                        raise _invalid("Observation inconnue ou dupliquée.")
                else:
                    old = by_slot.get((entry["kind"], entry["slot"]))
                if old is not None and old["observedSlot"] is not None:
                    observation = old["kind"], old["observedSlot"]
                    if observation in seen_observations:
                        raise _invalid("Observation dupliquée.")
                    seen_observations.add(observation)
                if old is None:
                    permitted = {
                        "status": (None, "user"),
                        "observedAt": (None, ""),
                        "provenance": (None, "", "Saisie utilisateur."),
                        "observedName": (None,),
                        "observedSlot": (None,),
                    }
                    if any(supplied.get(key) not in allowed for key, allowed in permitted.items()):
                        raise _invalid("Une saisie utilisateur ne peut créer une observation.")
                    entry.update(
                        {
                            "status": "user",
                            "observedAt": "",
                            "provenance": "Saisie utilisateur.",
                            "observedName": None,
                            "observedSlot": None,
                        }
                    )
                    continue
                for field in _READONLY:
                    if field in supplied and supplied[field] != old[field]:
                        raise _invalid(f"Champ {field} en lecture seule.")
                changed = any(entry[key] != old[key] for key in _EDITABLE)
                entry.update({key: old[key] for key in _READONLY})
                if changed:
                    entry["status"] = "user"
            if parsed == current["entries"]:
                return current
            return self._publish(parsed, _revision(revision + 1))
