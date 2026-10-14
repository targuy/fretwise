"""Immutable workbench variants and condition-scoped listening reports."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from typing import cast

from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    DossierError,
    decode_document,
    read_bounded,
    write_document,
)

Validator = Callable[[object], list[str]]
MAX_LINEAGE_DEPTH = 256


def content_hash(document: object) -> str:
    """Hash canonical JSON; non-finite values cannot identify a variant."""
    try:
        raw = json.dumps(
            document, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode("utf-8")
    except (ValueError, TypeError, RecursionError) as exc:
        raise DossierError("Contenu non représentable en JSON strict") from exc
    return hashlib.sha256(raw).hexdigest()


def object_fields(value: object, fields: str, path: str) -> dict[str, object]:
    """Accept one exact object shape with localized errors."""
    if not isinstance(value, dict) or set(value) != set(fields.split()):
        raise DossierError(f"{path} : objet attendu, champs exacts : {fields}")
    return cast(dict[str, object], value)


def text_value(value: object, path: str, maximum: int = 2000) -> str:
    """Require bounded, non-empty user text without interpreting instructions."""
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise DossierError(f"{path} : texte non vide attendu, maximum {maximum} caractères")
    return value.strip()


class ArtifactStore:
    """Persist content-addressed documents; reject corrupt or unknown contracts."""

    def __init__(self, root: Path, validators: dict[str, Validator]) -> None:
        self.root = root
        self.validators = validators

    def _path(self, identifier: str) -> Path:
        if not isinstance(identifier, str) or re.fullmatch(r"[a-f0-9]{64}", identifier) is None:
            raise DossierError("Identifiant d'artefact invalide")
        path = self.root / f"{identifier}.json"
        if self.root.is_symlink() or path.is_symlink():
            raise DossierError("Lien symbolique refusé")
        return path

    def _validate(self, value: object) -> dict[str, object]:
        record = object_fields(value, "id kind parentId dependencies document", "artifact")
        kind = record["kind"]
        if not isinstance(kind, str) or kind not in self.validators:
            raise DossierError("Type d'artefact inconnu")
        parent = record["parentId"]
        if parent is not None and (
            not isinstance(parent, str) or re.fullmatch(r"[a-f0-9]{64}", parent) is None
        ):
            raise DossierError("parentId invalide")
        dependencies = record["dependencies"]
        if not isinstance(dependencies, dict) or any(
            not isinstance(key, str)
            or re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,63}", key) is None
            or not isinstance(digest, str)
            or re.fullmatch(r"[a-f0-9]{64}", digest) is None
            for key, digest in dependencies.items()
        ):
            raise DossierError("dependencies : empreintes SHA256 requises")
        errors = self.validators[kind](record["document"])
        if errors:
            raise DossierError("\n".join(errors))
        if record["id"] != content_hash({k: v for k, v in record.items() if k != "id"}):
            raise DossierError("Empreinte de l'artefact incohérente")
        return record

    def save(
        self,
        kind: str,
        document: dict[str, object],
        *,
        parent_id: str | None = None,
        dependencies: dict[str, str] | None = None,
    ) -> dict[str, object]:
        """Create a validated immutable variant; never replace another variant."""
        if parent_id is not None:
            parent = self.load(parent_id)
            if parent["kind"] != kind:
                raise DossierError("La variante doit garder le type de son parent")
        payload = {
            "kind": kind,
            "parentId": parent_id,
            "dependencies": deepcopy(dependencies) if dependencies is not None else {},
            "document": deepcopy(document),
        }
        record = self._validate({"id": content_hash(payload), **payload})
        path = self._path(str(record["id"]))
        if path.exists():
            if self.load(str(record["id"])) != record:
                raise DossierError("Conflit d'identité d'artefact")
        else:
            write_document(path, record)
        return deepcopy(record)

    def load(self, identifier: str, *, kind: str | None = None) -> dict[str, object]:
        """Revalidate one stored artifact before use, including its full fingerprint."""
        record = self._load_record(identifier, kind=kind)
        parent = record["parentId"]
        visited = {identifier}
        while parent is not None:
            if (not isinstance(parent, str) or parent in visited
                    or len(visited) >= MAX_LINEAGE_DEPTH):
                raise DossierError("Filiation cyclique ou trop profonde")
            visited.add(parent)
            try:
                ancestor = self._load_record(parent, kind=str(record["kind"]))
            except FileNotFoundError as exc:
                raise DossierError("Parent de variante introuvable") from exc
            parent = ancestor["parentId"]
        return record

    def _load_record(self, identifier: str, *, kind: str | None = None) -> dict[str, object]:
        record = self._validate(
            decode_document(read_bounded(self._path(identifier), MAX_DOCUMENT_BYTES))
        )
        if record["id"] != identifier or (kind is not None and record["kind"] != kind):
            raise DossierError("Identité ou type d'artefact incompatible")
        return record

    def list_records(self, *, kind: str, limit: int = 50) -> list[dict[str, object]]:
        """Return a bounded recent history without interpreting invalid files."""
        if (not isinstance(kind, str) or kind not in self.validators
                or type(limit) is not int or not 1 <= limit <= 100):
            raise DossierError("Type ou limite d'historique invalide")
        if self.root.is_symlink():
            raise DossierError("Lien symbolique refusé")
        paths = sorted(
            self.root.glob("*.json"), key=lambda path: path.stat().st_mtime, reverse=True
        )
        result = []
        # Bounded scan; history is not a declaration that all disk files are valid.
        for path in paths[:500]:
            record = self.load(path.stem)
            if record["kind"] == kind:
                result.append({k: record[k] for k in ("id", "kind", "parentId", "dependencies")})
            if len(result) == limit:
                break
        return result


def compare_dependencies(
    previous: dict[str, str],
    current: dict[str, str],
) -> dict[str, object]:
    """Mark only affected conclusions stale; retain every preferred old variant."""
    changed = sorted(
        key for key in previous.keys() | current.keys() if previous.get(key) != current.get(key)
    )
    # Unknown dependency kinds must not silently keep dependent conclusions fresh.
    sonic = any(key != "evidence" for key in changed)
    return {
        "changed": changed,
        "documentaryReviewRequired": "evidence" in changed,
        "designReviewRequired": sonic,
        "listeningReviewRequired": sonic,
        "hardwarePreviewInvalidated": any(key != "evidence" for key in changed),
        "audioImprovementProven": False,
        "previousVariantPreserved": True,
    }


def validate_evaluation(document: object) -> list[str]:
    """Validate declared listening reports without turning preference into fact."""
    try:
        doc = object_fields(
            document,
            "schemaVersion designId candidateId conditions observations preferred notes createdAt",
            "evaluation",
        )
        if doc["schemaVersion"] != "rig.evaluation.v1":
            raise DossierError("Version d'évaluation inconnue")
        if re.fullmatch(r"[a-f0-9]{64}", text_value(doc["designId"], "designId")) is None:
            raise DossierError("designId invalide")
        text_value(doc["candidateId"], "candidateId", 100)
        conditions = object_fields(
            doc["conditions"],
            "guitar pickups monitoring referenceKey referenceVersion referencePart "
            "levelMatched deviceRigId",
            "conditions",
        )
        for field in (
            "guitar",
            "pickups",
            "monitoring",
            "referenceKey",
            "referenceVersion",
            "referencePart",
            "deviceRigId",
        ):
            text_value(conditions[field], f"conditions.{field}", 500)
        if not isinstance(conditions["levelMatched"], bool) or not isinstance(
            doc["preferred"], bool
        ):
            raise DossierError("levelMatched et preferred doivent être des booléens")
        observations = doc["observations"]
        if not isinstance(observations, list) or not 1 <= len(observations) <= 100:
            raise DossierError("observations : 1 à 100 observations requises")
        seen: set[tuple[str, str]] = set()
        for index, value in enumerate(observations):
            row = object_fields(
                value, "passageId criterion result notes recordingRef", f"observations[{index}]"
            )
            passage = text_value(row["passageId"], "passageId", 100)
            criterion = text_value(row["criterion"], "criterion", 300)
            if (passage, criterion) in seen:
                raise DossierError("Observation passage/critère dupliquée")
            seen.add((passage, criterion))
            if row["result"] not in ("better", "same", "worse", "unknown"):
                raise DossierError("Résultat d'écoute inconnu")
            text_value(row["notes"], "observations.notes")
            if row["recordingRef"] is not None:
                text_value(row["recordingRef"], "recordingRef", 1000)
        text_value(doc["notes"], "notes")
        parsed = datetime.fromisoformat(
            text_value(doc["createdAt"], "createdAt", 100).replace("Z", "+00:00")
        )
        if parsed.tzinfo is None:
            raise DossierError("createdAt exige un fuseau")
    except (DossierError, ValueError, TypeError) as exc:
        return [str(exc)]
    return []


def summarize_evaluations(evaluations: list[dict[str, object]]) -> dict[str, object]:
    """Expose per-passage regressions and conditions, never a sonic fidelity score."""
    groups: dict[str, list[dict[str, object]]] = {}
    for evaluation in evaluations:
        errors = validate_evaluation(evaluation)
        if errors:
            raise DossierError("\n".join(errors))
        condition = cast(dict[str, object], evaluation["conditions"])
        key = content_hash({k: v for k, v in condition.items() if k != "deviceRigId"})
        groups.setdefault(key, []).append(evaluation)
    return {
        "comparisonGroups": [
            {
                "conditionsHash": key,
                "conditions": {k: v for k, v in
                               cast(dict[str, object], rows[0]["conditions"]).items()
                               if k != "deviceRigId"},
                "deviceRigIds": sorted({str(cast(dict[str, object], row["conditions"])
                                             ["deviceRigId"]) for row in rows}),
                "designIds": sorted({str(row["designId"]) for row in rows}),
                "reports": len(rows),
                "regressions": [
                    {"designId": row["designId"], "candidateId": row["candidateId"],
                     "deviceRigId": cast(dict[str, object], row["conditions"])["deviceRigId"],
                     **observation}
                    for row in rows
                    for observation in cast(list[dict[str, object]], row["observations"])
                    if observation["result"] == "worse"
                ],
                "levelMatchingReported": bool(
                    cast(dict[str, object], rows[0]["conditions"])["levelMatched"]
                ),
            }
            for key, rows in groups.items()
        ],
        "evidenceLevel": "user_reported",
        "hardwareVerified": False,
        "audioFidelityScore": None,
    }
