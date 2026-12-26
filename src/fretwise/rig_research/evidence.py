"""Versioned documentary evidence without implied factual or acoustic verification.

The validator checks declared provenance, references and scope consistency. It
does not fetch sources or verify that an excerpt supports a claim. Provider URL
metadata therefore produces acquisition records with no claims or verification.
"""

from __future__ import annotations

import re
from copy import deepcopy
from datetime import date, datetime
from typing import cast
from urllib.parse import urlsplit

from fretwise.gears.naming import gears_key

EVIDENCE_SCHEMA_VERSION = "research.evidence.v1"

_ROOT = frozenset({"schemaVersion", "reference", "sources", "claims", "calls", "limitations"})
_REFERENCE = frozenset({"songKey", "artist", "title", "version", "part", "referenceUrl"})
_SCOPE = frozenset({"songKey", "version", "part", "passage"})
_SOURCE = frozenset({
    "id", "url", "title", "author", "publishedAt", "consultedAt", "acquisition", "originId",
})
_CLAIM = frozenset({"id", "text", "scope", "status", "rationale", "evidence", "contradicts"})
_SUPPORT = frozenset({
    "sourceId", "scope", "locator", "excerpt", "rationale", "assessment", "scopeMatch",
    "verifiedBy", "verificationRef",
})
_CALL = frozenset({
    "id", "provider", "model", "operation", "createdAt", "webSearch", "sourceIds", "promptHash",
})
_STATUSES = frozenset({"documented", "inferred", "to_test", "unknown", "contradicted"})
_LIMITATIONS = [
    "La validation vérifie le contrat et la cohérence déclarée, pas la vérité des affirmations.",
    "Aucune qualification matérielle ou sonore ne découle de ce dossier documentaire.",
]


class EvidenceError(ValueError):
    """An evidence document cannot preserve the declared provenance consistently."""


def _object(
    value: object, fields: frozenset[str], path: str, errors: list[str],
) -> dict[str, object] | None:
    if not isinstance(value, dict):
        errors.append(f"{path} doit être un objet JSON")
        return None
    for key in value:
        if key not in fields:
            errors.append(f"{path}.{key!s} : champ non pris en charge")
    for key in sorted(fields):
        if key not in value:
            errors.append(f"{path}.{key} : champ requis, utiliser null si inconnu et autorisé")
    # The boundary accepts arbitrary JSON; only known string keys are read below.
    return cast(dict[str, object], value)


def _text(
    value: object, path: str, errors: list[str], *, nullable: bool = False, empty: bool = False,
) -> bool:
    if value is None and nullable:
        return True
    if not isinstance(value, str) or (not empty and not value.strip()):
        errors.append(f"{path} doit être un texte{' ou null' if nullable else ''}")
        return False
    return True


def _choice(value: object, choices: frozenset[str], path: str, errors: list[str]) -> bool:
    if not isinstance(value, str) or value not in choices:
        errors.append(f"{path} doit appartenir à {', '.join(sorted(choices))}")
        return False
    return True


def _list(value: object, path: str, errors: list[str]) -> list[object]:
    if not isinstance(value, list):
        errors.append(f"{path} doit être une liste")
        return []
    return cast(list[object], value)


def _text_list(value: object, path: str, errors: list[str]) -> list[str]:
    result: list[str] = []
    for index, item in enumerate(_list(value, path, errors)):
        if _text(item, f"{path}[{index}]", errors):
            result.append(cast(str, item))
    if len(result) != len(set(result)):
        errors.append(f"{path} contient des références répétées")
    return result


def _url(value: object, path: str, errors: list[str], *, nullable: bool = False) -> None:
    if value is None and nullable:
        return
    if not _text(value, path, errors):
        return
    assert isinstance(value, str)
    try:
        parts = urlsplit(value)
        valid = (
            parts.scheme in {"http", "https"} and bool(parts.hostname)
            and parts.username is None and parts.password is None
            and not any(char.isspace() for char in value)
        )
    except ValueError:
        valid = False
    if not valid:
        errors.append(f"{path} doit être une URL HTTP(S) absolue sans identifiants")


def _time(value: object, path: str, errors: list[str], *, date_only: bool = False) -> None:
    if value is None:
        return
    if not _text(value, path, errors):
        return
    assert isinstance(value, str)
    try:
        if date_only and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            date.fromisoformat(value)
            return
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if "T" not in value or parsed.tzinfo is None:
            raise ValueError
    except ValueError:
        errors.append(f"{path} doit être une date ISO connue ou null, avec fuseau si horodatée")


def _reference(value: object, errors: list[str]) -> dict[str, object] | None:
    reference = _object(value, _REFERENCE, "reference", errors)
    if reference is None:
        return None
    _text(reference.get("songKey"), "reference.songKey", errors)
    for name in ("artist", "title"):
        _text(reference.get(name), f"reference.{name}", errors, empty=True)
    artist, title = reference.get("artist"), reference.get("title")
    if isinstance(artist, str) and isinstance(title, str) and (
        not (artist.strip() or title.strip())
        or reference.get("songKey") != gears_key(artist, title)
    ):
        errors.append("reference.songKey ne correspond pas à artiste/titre")
    for name in ("version", "part"):
        _text(reference.get(name), f"reference.{name}", errors, nullable=True)
    _url(reference.get("referenceUrl"), "reference.referenceUrl", errors, nullable=True)
    return reference


def _scope(value: object, path: str, errors: list[str]) -> dict[str, object] | None:
    scope = _object(value, _SCOPE, path, errors)
    if scope is None:
        return None
    _text(scope.get("songKey"), f"{path}.songKey", errors)
    for name in ("version", "part", "passage"):
        _text(scope.get(name), f"{path}.{name}", errors, nullable=True)
    return scope


def _identified(
    items: list[object], fields: frozenset[str], path: str, errors: list[str],
) -> list[dict[str, object]]:
    result: list[dict[str, object]] = []
    seen: set[str] = set()
    for index, item in enumerate(items):
        location = f"{path}[{index}]"
        value = _object(item, fields, location, errors)
        if value is None:
            result.append({})  # Preserve source indexes in subsequent localized errors.
            continue
        identifier = value.get("id")
        if _text(identifier, f"{location}.id", errors):
            assert isinstance(identifier, str)
            if identifier in seen:
                errors.append(f"{location}.id : identifiant répété {identifier!r}")
            seen.add(identifier)
        result.append(value)
    return result


def _validate_sources(document: dict[str, object], errors: list[str]) -> list[dict[str, object]]:
    sources = _identified(_list(document.get("sources"), "sources", errors), _SOURCE,
                          "sources", errors)
    seen_urls: set[str] = set()
    for index, source in enumerate(sources):
        path = f"sources[{index}]"
        url = source.get("url")
        _url(url, f"{path}.url", errors)
        if isinstance(url, str):
            if url in seen_urls:
                errors.append(f"{path}.url : source répétée, réutiliser son identifiant")
            seen_urls.add(url)
        _text(source.get("title"), f"{path}.title", errors, empty=True)
        for name in ("author", "originId"):
            _text(source.get(name), f"{path}.{name}", errors, nullable=True)
        _time(source.get("publishedAt"), f"{path}.publishedAt", errors, date_only=True)
        _time(source.get("consultedAt"), f"{path}.consultedAt", errors)
        _choice(source.get("acquisition"), frozenset({"returned", "cited", "accessed"}),
                f"{path}.acquisition", errors)
        if source.get("acquisition") == "accessed" and source.get("consultedAt") is None:
            errors.append(f"{path}.consultedAt requis pour un contenu déclaré accessible")
        if source.get("acquisition") != "accessed" and source.get("consultedAt") is not None:
            errors.append(
                f"{path}.consultedAt ne peut pas être déduit d'une URL retournée ou citée"
            )
    return sources


def _validate_support(
    support: dict[str, object], scope: dict[str, object] | None,
    sources: dict[str, dict[str, object]], path: str, errors: list[str],
) -> tuple[bool, bool]:
    source_id = support.get("sourceId")
    _text(source_id, f"{path}.sourceId", errors)
    source = sources.get(source_id) if isinstance(source_id, str) else None
    if source is None:
        errors.append(f"{path}.sourceId : source absente du dossier")
    evidence_scope = _scope(support.get("scope"), f"{path}.scope", errors)
    for name in ("locator", "excerpt", "rationale", "verificationRef"):
        _text(support.get(name), f"{path}.{name}", errors, nullable=True)
    _choice(support.get("assessment"), frozenset({"supports", "contradicts", "unassessed"}),
            f"{path}.assessment", errors)
    _choice(support.get("scopeMatch"), frozenset({"exact", "partial", "mismatch", "unknown"}),
            f"{path}.scopeMatch", errors)
    _choice(support.get("verifiedBy"), frozenset({"human", "tool", "none"}),
            f"{path}.verifiedBy", errors)
    if support.get("scopeMatch") == "exact" and (
        scope is None or evidence_scope is None or scope != evidence_scope
        or any(scope.get(name) is None for name in ("version", "part"))
    ):
        errors.append(
            f"{path}.scopeMatch : portée exacte incompatible avec les identités déclarées"
        )
    assessment = support.get("assessment")
    verifier = support.get("verifiedBy")
    assessed = isinstance(assessment, str) and assessment in {"supports", "contradicts"}
    verified = isinstance(verifier, str) and verifier in {"human", "tool"}
    if verified and not support.get("verificationRef"):
        errors.append(f"{path}.verificationRef requis pour identifier la vérification déclarée")
    if support.get("verifiedBy") == "none" and support.get("verificationRef") is not None:
        errors.append(f"{path}.verificationRef exige un vérificateur identifié")
    if assessed and (
        source is None or source.get("acquisition") != "accessed"
        or not support.get("locator") or not support.get("rationale") or not verified
        or not support.get("verificationRef")
    ):
        errors.append(
            f"{path}.assessment : lien étayé exige contenu accessible, localisateur, "
            "justification et référence de vérification ; sinon utiliser unassessed"
        )
    exact = (
        assessed and support.get("scopeMatch") == "exact" and scope == evidence_scope
        and verified and bool(support.get("verificationRef"))
        and source is not None and source.get("acquisition") == "accessed"
        and bool(support.get("locator")) and bool(support.get("rationale"))
    )
    return exact and assessment == "supports", exact and assessment == "contradicts"


def _validate_claims(
    document: dict[str, object], reference: dict[str, object] | None,
    sources: list[dict[str, object]], errors: list[str],
) -> list[dict[str, object]]:
    claims = _identified(_list(document.get("claims"), "claims", errors), _CLAIM,
                         "claims", errors)
    by_source = {str(source["id"]): source for source in sources if "id" in source}
    claim_ids = {claim.get("id") for claim in claims if isinstance(claim.get("id"), str)}
    by_claim = {str(claim["id"]): claim for claim in claims if "id" in claim}
    for index, claim in enumerate(claims):
        path = f"claims[{index}]"
        _text(claim.get("text"), f"{path}.text", errors)
        _text(claim.get("rationale"), f"{path}.rationale", errors, nullable=True)
        status = claim.get("status")
        if status == "observed":
            errors.append(f"{path}.status : observed requiert un contrat d'observation non livré")
        else:
            _choice(status, _STATUSES, f"{path}.status", errors)
        scope = _scope(claim.get("scope"), f"{path}.scope", errors)
        contradictions = _text_list(claim.get("contradicts"), f"{path}.contradicts", errors)
        for other in contradictions:
            if other not in claim_ids or other == claim.get("id"):
                errors.append(
                    f"{path}.contradicts : référence absente ou identique à soi {other!r}"
                )
        has_exact_support = False
        has_contradicting_support = False
        for evidence_index, value in enumerate(_list(claim.get("evidence"), f"{path}.evidence",
                                                       errors)):
            evidence_path = f"{path}.evidence[{evidence_index}]"
            support = _object(value, _SUPPORT, evidence_path, errors)
            if support is not None:
                supports, contradicts = _validate_support(support, scope, by_source,
                                                         evidence_path, errors)
                has_exact_support |= supports
                has_contradicting_support |= contradicts
        matches_reference = (
            reference is not None and scope is not None
            and all(scope.get(name) == reference.get(name)
                    for name in ("songKey", "version", "part"))
            and all(scope.get(name) is not None for name in ("version", "part"))
        )
        if status == "documented":
            if not has_exact_support or not matches_reference:
                errors.append(
                    f"{path}.status : documented exige un support exact et vérifié déclaré, "
                    "pour la version et la partie connues de la référence"
                )
        if status == "inferred" and not claim.get("rationale"):
            errors.append(f"{path}.rationale requis pour distinguer déduction et fait documentaire")
        same_scope_conflict = any(by_claim.get(other, {}).get("scope") == scope
                                  for other in contradictions if other != claim.get("id"))
        if status == "contradicted" and (
            not matches_reference or not (same_scope_conflict or has_contradicting_support)
        ):
            errors.append(
                f"{path}.contradicts : identifier une affirmation ou preuve contradictoire "
                "de même portée, pour la version et la partie connues de la référence"
            )
    return claims


def _validate_calls(
    document: dict[str, object], sources: list[dict[str, object]], errors: list[str],
) -> None:
    calls = _identified(_list(document.get("calls"), "calls", errors), _CALL, "calls", errors)
    source_ids = {source.get("id") for source in sources if isinstance(source.get("id"), str)}
    for index, call in enumerate(calls):
        path = f"calls[{index}]"
        for name in ("provider", "model"):
            _text(call.get(name), f"{path}.{name}", errors)
        _choice(call.get("operation"), frozenset({"generation", "repair", "import"}),
                f"{path}.operation", errors)
        _time(call.get("createdAt"), f"{path}.createdAt", errors)
        if not isinstance(call.get("webSearch"), bool):
            errors.append(f"{path}.webSearch doit être un booléen")
        for source_id in _text_list(call.get("sourceIds"), f"{path}.sourceIds", errors):
            if source_id not in source_ids:
                errors.append(f"{path}.sourceIds : source absente {source_id!r}")
        prompt_hash = call.get("promptHash")
        if prompt_hash is not None and (
            not isinstance(prompt_hash, str) or not re.fullmatch(r"[0-9a-f]{64}", prompt_hash)
        ):
            errors.append(f"{path}.promptHash doit être une empreinte SHA256 ou null")


def validate_evidence_document(document: object) -> list[str]:
    """Return structural and declared-scope errors; never certify source truth.

    Args:
        document: An untrusted, already decoded evidence document.

    Returns:
        Localized errors, or an empty list for a structurally consistent document.
    """
    errors: list[str] = []
    value = _object(document, _ROOT, "evidence", errors)
    if value is None:
        return errors
    if value.get("schemaVersion") != EVIDENCE_SCHEMA_VERSION:
        errors.append(f"schemaVersion doit être {EVIDENCE_SCHEMA_VERSION!r}")
    reference = _reference(value.get("reference"), errors)
    sources = _validate_sources(value, errors)
    _validate_claims(value, reference, sources, errors)
    _validate_calls(value, sources, errors)
    _text_list(value.get("limitations"), "limitations", errors)
    return errors


def _checked(document: dict[str, object]) -> dict[str, object]:
    errors = validate_evidence_document(document)
    if errors:
        raise EvidenceError("\n".join(errors))
    return document


def empty_evidence(reference: dict[str, object]) -> dict[str, object]:
    """Create a dossier with explicit unknowns and no invented evidence.

    Raises:
        EvidenceError: The supplied reference does not satisfy the strict contract.
    """
    return _checked({
        "schemaVersion": EVIDENCE_SCHEMA_VERSION,
        "reference": deepcopy(reference),
        "sources": [], "claims": [], "calls": [], "limitations": list(_LIMITATIONS),
    })


def provider_evidence(
    reference: dict[str, object], *, provider: str, model: str,
    sources: list[dict[str, str]], web_search: bool, prompt_hash: str | None = None,
    created_at: str | None = None, operation: str = "generation",
) -> dict[str, object]:
    """Record actual provider URL metadata without inventing consultation or claims.

    Provider metadata currently merges returned and cited URLs; ``returned`` is
    the conservative common acquisition level. Unknown authors, origins and dates
    remain null. This function performs no network or provider operation.

    Raises:
        EvidenceError: A supplied reference or provenance field is invalid.
    """
    document = empty_evidence(reference)
    if not isinstance(sources, list):
        raise EvidenceError("sources doit être une liste de métadonnées fournisseur")
    records: list[dict[str, object]] = []
    seen_urls: set[str] = set()
    for index, source in enumerate(sources):
        if not isinstance(source, dict) or set(source) - {"url", "title"}:
            raise EvidenceError(f"sources[{index}] doit contenir uniquement url et title")
        url = source.get("url")
        if not isinstance(url, str):
            raise EvidenceError(f"sources[{index}].url doit être une URL HTTP(S)")
        title = source.get("title", "")
        if not isinstance(title, str):
            raise EvidenceError(f"sources[{index}].title doit être un texte")
        if url in seen_urls:
            continue
        seen_urls.add(url)
        records.append({
            "id": f"source-{len(records) + 1}", "url": url, "title": title,
            "author": None, "publishedAt": None, "consultedAt": None,
            "acquisition": "returned", "originId": None,
        })
    document["sources"] = records
    document["calls"] = [{
        "id": "call-1", "provider": provider, "model": model, "operation": operation,
        "createdAt": created_at, "webSearch": web_search,
        "sourceIds": [source["id"] for source in records], "promptHash": prompt_hash,
    }]
    document["limitations"] = [
        *_LIMITATIONS,
        "Les URLs natives sont retournées ou citées ; aucun contenu ni lien affirmation-source "
        "n'est vérifié par cette acquisition.",
    ]
    return _checked(document)


def summarize_evidence(document: object) -> dict[str, object]:
    """Count stored records and declared origins without scoring corroboration.

    Raises:
        EvidenceError: The supplied document violates the evidence contract.
    """
    errors = validate_evidence_document(document)
    if errors:
        raise EvidenceError("\n".join(errors))
    value = cast(dict[str, object], document)
    sources = cast(list[dict[str, object]], value["sources"])
    claims = cast(list[dict[str, object]], value["claims"])
    return {
        "sourceCount": len(sources), "claimCount": len(claims),
        "knownOriginIds": sorted({str(source["originId"]) for source in sources
                                  if source["originId"] is not None}),
        "unknownOriginSourceCount": sum(source["originId"] is None for source in sources),
    }
