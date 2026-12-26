"""Single-call OpenAI research with a durable no-replay receipt and immutable result.

Only the explicit caller selects OpenAI. Saved manual mode is never changed.
Provider tools supply URL metadata; neither provider nor model certifies a claim.
"""

from __future__ import annotations

import json
import os
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_ai.providers import (
    ResearchGenerationResult,
    _settings_signature,
    generate_research,
)
from fretwise.rig_ai.settings import generation_settings
from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    DossierError,
    ResearchStore,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.research_workflow import (
    MAX_SEARCHES,
    MAX_SOURCES_PER_CALL,
    MAX_TOKENS,
    build_research_request,
    import_research_result,
    research_source_id,
    validate_research_request,
    validate_research_result,
)
from fretwise.rig_research.resources import content_hash

RUN_SCHEMA = "research.provider.run.v1"
PRODUCER_VERSION = "openai-research.1"
_FIELDS = (
    "schemaVersion cacheKey provider model requestHash dependencyHash promptHash "
    "request status startedAt finishedAt callCount usage responseId responseModel "
    "responseText sources result outputDossierId errorCode recordHash"
)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _prompt(request: dict[str, object]) -> str:
    context = cast(dict[str, object], cast(list[dict[str, object]], request["modules"])[0]["input"])
    reference = cast(dict[str, object], context["reference"])
    contract = {
        "claims": [
            {
                "id": "hypothesis-1",
                "text": "Hypothèse précise ou inconnue explicitée",
                "scope": {
                    "songKey": reference["songKey"],
                    "version": reference["version"],
                    "part": reference["part"],
                    "passage": None,
                },
                "status": "inferred",
                "rationale": "Déduction ou piste d'écoute, jamais un fait vérifié",
                "evidence": [
                    {
                        "url": "URL exacte retournée par la recherche",
                        "scope": {
                            "songKey": reference["songKey"],
                            "version": reference["version"],
                            "part": reference["part"],
                            "passage": None,
                        },
                        "locator": None,
                        "excerpt": None,
                        "rationale": None,
                        "scopeMatch": "unknown",
                    }
                ],
                "contradicts": [],
            }
        ],
        "limitations": ["Distinguer faits recherchés, hypothèses et inconnus."],
    }
    # The single actual call executes the modular workflow; metadata is never model-owned.
    return (
        "Exécuter les modules ci-dessous en une seule réponse, au plus 3 recherches. "
        "Contrat final exclusivement claims et limitations selon l'exemple. Les URLs remplacent "
        "sourceId ici : le serveur calcule ensuite les identifiants. N'inventer aucun hash, appel, "
        "fournisseur, modèle, compteur ni statut documenté. Supports facultatifs, seulement pour "
        "URLs réellement renvoyées par les outils ; sinon evidence=[]. Extraits courts exacts, "
        "jamais reconstitués. Statuts autorisés inferred/to_test/unknown. Expliquer contradictions "
        "et version/partie inconnues. Ne pas affirmer avoir vérifié une page. Les trois modules "
        "sont distincts, mais leur sortie est un seul objet, sans texte hors JSON.\n"
        + json.dumps(
            {"modules": request["modules"], "finalContract": contract},
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    )


def _result(
    dossier: dict[str, object],
    request: dict[str, object],
    generation: ResearchGenerationResult,
    created_at: str,
) -> dict[str, object]:
    body = decode_document(generation.text.encode("utf-8"))
    object_fields(body, "claims limitations", "provider.result")
    claims = body["claims"]
    if not isinstance(claims, list) or len(claims) > 64:
        raise DossierError("provider.claims : liste bornée attendue")
    for raw in claims:
        claim = object_fields(raw, "id text scope status rationale evidence contradicts", "claim")
        supports = claim["evidence"]
        if not isinstance(supports, list) or len(supports) > 32:
            raise DossierError("provider.supports : liste bornée attendue")
        converted = []
        for raw_support in supports:
            support = object_fields(
                raw_support, "url scope locator excerpt rationale scopeMatch", "support"
            )
            url = support["url"]
            if not isinstance(url, str):
                raise DossierError("support.url doit être une URL native de recherche")
            converted.append(
                {
                    "sourceId": research_source_id(url),
                    **{key: value for key, value in support.items() if key != "url"},
                    "assessment": "unassessed",
                    "verifiedBy": "none",
                    "verificationRef": None,
                }
            )
        claim["evidence"] = converted
    return {
        "schemaVersion": "rig.research.result.v1",
        "requestHash": request["requestHash"],
        "dependencyHash": request["dependencyHash"],
        "reference": deepcopy(cast(dict[str, object], dossier["context"])["reference"]),
        "calls": [
            {
                "id": "native-response-1",
                "moduleId": "documentary_research",
                "provider": generation.provider,
                "model": generation.model,
                "operation": "generation",
                "createdAt": created_at,
                "webSearch": generation.web_search,
                "searchCount": generation.search_calls,
                "inputTokens": generation.input_tokens,
                "outputTokens": generation.output_tokens,
                "sources": deepcopy(generation.sources),
            }
        ],
        "claims": claims,
        "limitations": body["limitations"],
    }


def _seal(record: dict[str, object]) -> dict[str, object]:
    return {
        **record,
        "recordHash": content_hash({k: v for k, v in record.items() if k != "recordHash"}),
    }


def _safe(path: Path) -> None:
    for component in (path, *path.parents):
        if component.is_symlink():
            raise DossierError("Stockage de recherche : lien symbolique refusé")
        try:
            attributes = getattr(component.stat(), "st_file_attributes", 0)
        except FileNotFoundError:
            continue
        if attributes & 0x400:
            raise DossierError("Stockage de recherche : point de réanalyse refusé")


def _checked_record(value: object, cache_key: str) -> dict[str, object]:
    record = object_fields(value, _FIELDS, "provider.run")
    if (
        record["schemaVersion"] != RUN_SCHEMA
        or record["cacheKey"] != cache_key
        or record["recordHash"] != _seal(record)["recordHash"]
    ):
        raise DossierError("Trace de recherche altérée ; aucun nouvel appel autorisé")
    if record["provider"] != "openai" or record["status"] not in (
        "started",
        "unknown",
        "refused",
        "completed",
    ):
        raise DossierError("État de recherche inconnu ; aucun nouvel appel autorisé")
    if record["callCount"] is not None and (
        type(record["callCount"]) is not int or record["callCount"] not in (0, 1)
    ):
        raise DossierError("Trace d'appel incohérente")
    if validate_research_request(record["request"]):
        raise DossierError("Trace liée à une requête invalide")
    request = cast(dict[str, object], record["request"])
    if (
        record["requestHash"] != request["requestHash"]
        or record["dependencyHash"] != request["dependencyHash"]
    ):
        raise DossierError("Trace liée à des dépendances incohérentes")
    prompt_hash = content_hash(_prompt(request))
    expected_key = content_hash(
        {
            "requestHash": request["requestHash"],
            "provider": record["provider"],
            "model": record["model"],
            "promptHash": prompt_hash,
            "producer": PRODUCER_VERSION,
        }
    )
    if record["promptHash"] != prompt_hash or record["cacheKey"] != expected_key:
        raise DossierError("Cache modèle/prompt incohérent ; aucun nouvel appel autorisé")
    usage = object_fields(
        record["usage"],
        "inputTokens outputTokens searchCalls source "
        "totalTokenBudget nativeOutputTokenLimit nativeSearchLimit "
        "deadlineSeconds repairCalls totalBudgetEnforcement",
        "usage",
    )
    for field in ("inputTokens", "outputTokens", "searchCalls"):
        count = usage[field]
        if count is not None and (type(count) is not int or count < 0):
            raise DossierError("Télémétrie de cache invalide")
    if usage["source"] not in ("unknown", "provider_reported") or (
        usage["totalTokenBudget"],
        usage["nativeOutputTokenLimit"],
        usage["nativeSearchLimit"],
        usage["deadlineSeconds"],
        usage["repairCalls"],
        usage["totalBudgetEnforcement"],
    ) != (12000, 6000, 3, 180, 0, "provider_reported_after_call"):
        raise DossierError("Budget du cache incohérent")
    if record["status"] == "completed" and (
        not isinstance(record["result"], dict) or not isinstance(record["outputDossierId"], str)
    ):
        raise DossierError("Recherche déclarée complète sans dossier")
    return record


def _response(
    record: dict[str, object], store: ResearchStore, *, cached: bool
) -> dict[str, object]:
    status = record["status"]
    dossier: dict[str, object] | None = None
    if status == "completed":
        dossier = store.load(str(record["outputDossierId"]))
        original = store.load(str(cast(dict[str, object], record["request"])["dossierId"]))
        expected = import_research_result(
            original,
            cast(dict[str, object], record["request"]),
            cast(dict[str, object], record["result"]),
        )
        if dossier != expected:
            raise DossierError("Cache recherche incohérent ; aucune répétition automatique")
        status = "cached" if cached else "completed"
    elif status == "started":
        status = "unknown"
    return {
        "status": status,
        "dossier": dossier,
        "record": record,
        "cacheKey": record["cacheKey"],
        "cacheHit": cached,
        "automaticRetryAllowed": False,
        "diagnostics": _diagnostics(record),
    }


def _diagnostics(record: dict[str, object]) -> dict[str, object]:
    """Derive safe explanations without changing the sealed receipt or its result."""
    usage = cast(dict[str, object], record["usage"])
    input_tokens = cast(int | None, usage["inputTokens"])
    output_tokens = cast(int | None, usage["outputTokens"])
    counts = (input_tokens, output_tokens)
    known_total = sum(count for count in counts if count is not None)
    total = sum(cast(tuple[int, int], counts)) if None not in counts else None
    token_status = (
        "exceeded"
        if known_total > MAX_TOKENS
        else "unknown"
        if total is None
        else "within_reported"
    )
    searches = cast(int | None, usage["searchCalls"])
    search_status = (
        "unknown"
        if searches is None
        else "exceeded"
        if searches > MAX_SEARCHES
        else "within_reported"
    )
    sources = record["sources"]
    source_count = len(sources) if isinstance(sources, list) else None
    source_status = (
        "unknown"
        if record["responseText"] is None or source_count is None
        else "exceeded"
        if source_count > MAX_SOURCES_PER_CALL
        else "within_limit"
    )
    codes = []
    messages = []
    if token_status == "exceeded":
        codes.append("total_token_budget_exceeded")
        qualifier = "au moins " if total is None else ""
        messages.append(f"Jetons déclarés : {qualifier}{known_total}/{MAX_TOKENS}.")
    if search_status == "exceeded":
        codes.append("search_budget_exceeded")
        messages.append(f"Recherches déclarées : {searches}/{MAX_SEARCHES}.")
    if source_status == "exceeded":
        codes.append("source_limit_exceeded")
        messages.append(f"Sources retournées : {source_count}/{MAX_SOURCES_PER_CALL} par appel.")
    result = record["result"]
    claims = result.get("claims") if isinstance(result, dict) else None
    claim_count = len(claims) if isinstance(claims, list) else None
    if codes:
        validation = "not_fully_evaluated"
        messages.append("Les autres contrôles du résultat restent incomplets après ces refus.")
    elif isinstance(result, dict):
        request = cast(dict[str, object], record["request"])
        modules = cast(list[dict[str, object]], request["modules"])
        existing = cast(dict[str, object], modules[1]["input"])["evidence"]
        errors = validate_research_result(
            result, existing_evidence=cast(dict[str, object], existing)
        )
        validation = "refused" if errors else "passed"
        if errors:
            codes.append("result_contract_refused")
            messages.append("Résultat refusé par le contrat de provenance ou d'affirmations.")
    elif record["errorCode"] == "result_contract_or_budget":
        validation = "refused"
        codes.append("result_contract_refused")
        messages.append("Réponse refusée avant construction d'un résultat conforme.")
    else:
        validation = "not_available"
    if token_status == "unknown":
        messages.append("Total jetons inconnu ; le minimum connu ne vaut pas zéro consommé.")
    return {
        "schemaVersion": "research.provider.diagnostics.v1",
        "receiptHash": record["recordHash"],
        "codes": codes,
        "messages": messages,
        "budget": {
            "inputTokens": input_tokens,
            "outputTokens": output_tokens,
            "reportedTotalTokens": total,
            "knownTokenMinimum": known_total,
            "tokenLimit": MAX_TOKENS,
            "tokenOverrunMinimum": max(0, known_total - MAX_TOKENS),
            "tokenStatus": token_status,
            "searchCalls": searches,
            "searchLimit": MAX_SEARCHES,
            "searchStatus": search_status,
            "enforcement": "provider_reported_after_call",
            "hardTotalCostCap": False,
        },
        "contract": {
            "sourceCount": source_count,
            "sourceLimit": MAX_SOURCES_PER_CALL,
            "sourceStatus": source_status,
            "claimCount": claim_count,
            "validation": validation,
        },
        "limitations": [
            "Le plafond de 12000 jetons est vérifié après la réponse, "
            "pas garanti avant facturation.",
            "Les outils Web peuvent ajouter des jetons d'entrée ; un appel n'est pas un coût fixe.",
            "Limites envoyées : 6000 jetons de sortie, 3 outils, délai 180 s ; aucune réparation.",
            "Une source retournée ne valide aucune affirmation ; "
            "aucun refus n'est promu en dossier.",
        ],
        "automaticRetryAllowed": False,
    }


def diagnose_research_run(document: object) -> dict[str, object]:
    """Explain a sealed existing receipt offline; never call, import, save or replay it.

    The original receipt and cache identity remain unchanged. Diagnostics are
    derived using the current validators; a budget refusal can mask later checks.
    """
    candidate = object_fields(document, _FIELDS, "provider.run")
    record = _checked_record(candidate, str(candidate["cacheKey"]))
    return _diagnostics(record)


def run_research(
    dossier: dict[str, object],
    *,
    store_root: Path,
    provider: str = "openai",
) -> dict[str, object]:
    """Run at most one response for these inputs; a started or unknown receipt blocks replay.

    The caller owns explicit user consent and access control. This function does
    not change provider preferences, retry, repair, or write to any instrument.
    """
    if provider != "openai":
        raise DossierError("Sélectionner explicitement OpenAI pour cette recherche")
    request = build_research_request(dossier)
    prompt = _prompt(request)
    # Validate configured credentials without printing, returning or retaining them.
    selected, model, key_value, search = generation_settings(provider_override=provider)
    if selected != provider:
        raise DossierError("Fournisseur différent de la sélection explicite")
    private_signature = _settings_signature(selected, model, key_value, search)
    del key_value
    prompt_hash = content_hash(prompt)
    key = content_hash(
        {
            "requestHash": request["requestHash"],
            "provider": provider,
            "model": model,
            "promptHash": prompt_hash,
            "producer": PRODUCER_VERSION,
        }
    )
    directory = store_root / "provider-runs"
    path = directory / f"{key}.json"
    _safe(path)
    store = ResearchStore(store_root)
    if path.exists():
        cached = _checked_record(decode_document(read_bounded(path, MAX_DOCUMENT_BYTES)), key)
        return _response(cached, store, cached=True)
    directory.mkdir(parents=True, exist_ok=True)
    _safe(path)
    store.save(dossier)
    record: dict[str, object] = {
        "schemaVersion": RUN_SCHEMA,
        "cacheKey": key,
        "provider": provider,
        "model": model,
        "requestHash": request["requestHash"],
        "dependencyHash": request["dependencyHash"],
        "promptHash": prompt_hash,
        "request": request,
        "status": "started",
        "startedAt": _now(),
        "finishedAt": None,
        "callCount": None,
        "usage": {
            "inputTokens": None,
            "outputTokens": None,
            "searchCalls": None,
            "source": "unknown",
            "totalTokenBudget": 12000,
            "nativeOutputTokenLimit": 6000,
            "nativeSearchLimit": 3,
            "deadlineSeconds": 180,
            "repairCalls": 0,
            "totalBudgetEnforcement": "provider_reported_after_call",
        },
        "responseId": None,
        "responseModel": None,
        "responseText": None,
        "sources": [],
        "result": None,
        "outputDossierId": None,
        "errorCode": None,
    }
    record = _seal(record)
    try:
        # Exclusive creation provides a cross-process claim before any paid call.
        with path.open("xb") as stream:
            stream.write(json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8"))
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        cached = _checked_record(decode_document(read_bounded(path, MAX_DOCUMENT_BYTES)), key)
        return _response(cached, store, cached=True)
    try:
        generation = generate_research(
            prompt,
            provider=provider,
            expected_model=model,
            expected_settings_signature=private_signature,
        )
        record["callCount"] = 1
        if generation.provider != provider or generation.model != model:
            raise DossierError("Provenance fournisseur incohérente")
        record.update(
            {
                "responseText": generation.text,
                "responseId": generation.response_id,
                "responseModel": generation.response_model,
                "sources": generation.sources,
            }
        )
        cast(dict[str, object], record["usage"]).update(
            {
                "inputTokens": generation.input_tokens,
                "outputTokens": generation.output_tokens,
                "searchCalls": generation.search_calls,
                "source": "provider_reported",
            }
        )
        result = _result(dossier, request, generation, str(record["startedAt"]))
        record["result"] = result
        updated = import_research_result(dossier, request, result)
        store.save(updated)
        record.update({"status": "completed", "outputDossierId": updated["id"]})
    except (DossierError, ValueError, UnicodeError):
        record.update({"status": "refused", "errorCode": "result_contract_or_budget"})
    except RigAIError as exc:
        unknown = exc.code in {"provider_timeout", "provider_unavailable", "generation_busy"}
        record["callCount"] = (
            0
            if exc.code
            in {
                "generation_busy",
                "settings_changed",
                "key_missing",
                "key_invalid",
                "manual_mode",
            }
            else 1
        )
        record.update({"status": "unknown" if unknown else "refused", "errorCode": exc.code})
    except Exception:
        # Do not leak exception text; a receipt survives even an unclassified interruption.
        record.update({"status": "unknown", "errorCode": "unclassified_interruption"})
    record["finishedAt"] = _now()
    record = _seal(record)
    _safe(path)
    write_document(path, record)
    return _response(record, store, cached=False)
