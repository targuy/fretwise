"""Musical coverage, exact resource use and honest offline candidate comparisons."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import Catalog, load_catalog
from fretwise.rig_research.design import (
    brief_template,
    catalog_initial_params,
    generate_candidates,
    validate_brief,
    validate_candidates,
)
from fretwise.rig_research.dossier import DossierError, ResearchStore, assemble_dossier
from fretwise.rig_research.performance import simulate_performance
from fretwise.rig_research.resources import asset_resource, preset_resource, resources_from_catalog
from tests.test_rig_research_context import _write_gp


@pytest.fixture
def catalog() -> Catalog:
    return load_catalog(
        Path(__file__).parents[1] / "data/devices/headrush-core/catalog/5.1.0.2a63755.json"
    )


@pytest.fixture
def dossier(tmp_path: Path) -> dict[str, object]:
    score = _write_gp(tmp_path / "test.gp")
    result, _ = ResearchStore(tmp_path / "dossiers").extract(
        score.read_bytes(),
        score.name,
        artist="QA",
        title="Title",
        version="Studio",
        part="Lead",
        track_id=42,
    )
    return result


def _block(identifier: str, module: str, role: str) -> dict[str, object]:
    return {
        "id": identifier,
        "module": module,
        "role": role,
        "params": {},
        "assetIds": [],
        "presetId": None,
        "optional": False,
    }


def _passage(identifier: str, enables: list[str]) -> dict[str, object]:
    return {
        "id": identifier,
        "label": identifier,
        "writtenMeasure": None,
        "occurrence": None,
        "referenceTimecode": None,
        "enables": enables,
        "claimIds": [],
        "intent": "Contraste souhaité",
        "gainCharacter": "unchanged",
        "levelRole": "base",
        "listeningCriterion": "Conserver attaque et lisibilité",
    }


def _brief(mode: str = "passages") -> dict[str, object]:
    return {
        "schemaVersion": "tone.brief.v1",
        "mode": mode,
        "player": {
            "guitar": "Guitare essai",
            "pickups": "Humbuckers",
            "monitoring": "FRFR",
            "maxGestures": 3,
            "allowBankChange": False,
        },
        "blocks": [
            _block("amp", "Amp", "core"),
            _block("drive", "Green JRC-OD", "drive"),
            _block("chorus", "Chorus", "modulation"),
        ],
        "passages": [
            _passage("verse", ["amp"]),
            _passage("chorus", ["amp", "drive"]),
            _passage("solo", ["amp", "drive", "chorus"]),
        ],
    }


def _rows(document: dict[str, object], key: str) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], document[key])


def _generate(
    dossier: dict[str, object],
    catalog: Catalog,
    brief: dict[str, object] | None = None,
    resources: dict[str, object] | None = None,
) -> dict[str, object]:
    return generate_candidates(
        dossier, resources or resources_from_catalog(catalog), catalog, brief or _brief()
    )


@pytest.mark.parametrize("mode", ["passages", "pedals", "mixed"])
def test_modes_cover_every_passage_without_sound_certification(
    dossier: dict[str, object],
    catalog: Catalog,
    mode: str,
) -> None:
    document = _generate(dossier, catalog, _brief(mode))
    assert validate_candidates(document) == []
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    assert candidate["hardwareReady"] is False
    assert cast(dict[str, object], candidate["comparison"])["audioSimilarity"] is None
    assert {
        passage
        for config in _rows(candidate, "configurations")
        for passage in cast(list[str], config["passageIds"])
    } == {"verse", "chorus", "solo"}


def test_solo_to_verse_resets_scene_controls_deterministically(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    candidate = _rows(_generate(dossier, catalog), "candidates")[0]
    intent = cast(dict[str, object], _rows(candidate, "configurations")[0]["performance"])
    simulation = simulate_performance(
        intent, [{"kind": "passage", "id": "solo"}, {"kind": "passage", "id": "verse"}]
    )
    assert cast(dict[str, object], simulation["final"])["values"] == {
        "amp.enabled": True,
        "drive.enabled": False,
        "chorus.enabled": False,
    }


def test_mixed_chorus_remains_manual_and_budget_counts_its_change(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    candidate = _rows(_generate(dossier, catalog, _brief("mixed")), "candidates")[0]
    intent = cast(dict[str, object], _rows(candidate, "configurations")[0]["performance"])
    simulation = simulate_performance(
        intent,
        [{"kind": "group", "id": "chorus", "state": "on"}, {"kind": "passage", "id": "verse"}],
    )
    values = cast(dict[str, object], cast(dict[str, object], simulation["final"])["values"])
    assert values["chorus.enabled"] is True
    transition = next(
        row
        for row in _rows(candidate, "gestures")
        if row["from"] == "verse" and row["to"] == "solo"
    )
    assert transition["gestures"] == 2


def test_pedalboard_cannot_silently_change_fixed_core(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = _brief("pedals")
    _rows(brief, "passages")[1]["enables"] = ["drive"]
    candidate = _rows(_generate(dossier, catalog, brief), "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert "bloc fixe" in str(candidate["errors"])


@pytest.mark.parametrize("dependency", ["preset", "asset"])
def test_missing_dependency_forces_revision(
    dossier: dict[str, object],
    catalog: Catalog,
    dependency: str,
) -> None:
    brief = _brief()
    if dependency == "preset":
        _rows(brief, "blocks")[0]["presetId"] = "preset:absent"
    else:
        _rows(brief, "blocks")[0]["assetIds"] = ["nam:absent"]
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert cast(dict[str, object], candidate["requirements"])["ready"] is False
    assert validate_candidates(document) == []


def test_known_native_preset_values_materialize_and_user_overrides_remain_explicit(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = _brief()
    _rows(brief, "blocks")[1]["presetId"] = "preset:known"
    preset = preset_resource(
        "Green JRC-OD",
        "Known",
        identity="preset:known",
        values={"Drive": 0.25},
        affected_controls=["Drive"],
    )
    resources = resources_from_catalog(catalog, presets=[preset])
    document = _generate(dossier, catalog, brief, resources)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    binding = cast(dict[str, object], candidate["binding"])
    params = cast(dict[str, object], _rows(binding, "blocks")[1]["params"])
    assert params["Drive"] == pytest.approx(25.0)
    _rows(brief, "blocks")[1]["params"] = {"Drive": 7.0}
    candidate = _rows(_generate(dossier, catalog, brief, resources), "candidates")[0]
    binding = cast(dict[str, object], candidate["binding"])
    assert cast(dict[str, object], _rows(binding, "blocks")[1]["params"])["Drive"] == 7.0


@pytest.mark.parametrize(
    "values,controls", [({"Invented": 0.2}, ["Invented"]), ({"Drive": 0.2}, ["Drive", "Tone"])]
)
def test_preset_fields_and_indirect_effects_cannot_be_dropped(
    dossier: dict[str, object],
    catalog: Catalog,
    values: dict[str, object],
    controls: list[str],
) -> None:
    brief = _brief()
    _rows(brief, "blocks")[1]["presetId"] = "preset:known"
    preset = preset_resource(
        "Green JRC-OD", "Known", identity="preset:known", values=values, affected_controls=controls
    )
    candidate = _rows(
        _generate(dossier, catalog, brief, resources_from_catalog(catalog, presets=[preset])),
        "candidates",
    )[0]
    assert candidate["readiness"] == "needs_revision"
    assert candidate["errors"]


def test_exact_asset_selection_is_preserved_without_blanket_rejection(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = _brief()
    _rows(brief, "blocks").append(_block("cab", "IR", "core"))
    _rows(brief, "blocks")[-1]["assetIds"] = ["ir:exact"]
    asset = asset_resource(
        "ir",
        "Cab file",
        identity="ir:exact",
        content_hash="a" * 64,
        availability="known",
        role="cabinet",
        quality="not_applicable",
    )
    candidate = _rows(
        _generate(dossier, catalog, brief, resources_from_catalog(catalog, assets=[asset])),
        "candidates",
    )[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    intent = cast(dict[str, object], _rows(candidate, "configurations")[0]["performance"])
    assert _rows(intent, "instances")[-1]["assetIds"] == ["ir:exact"]
    assert (
        cast(dict[str, object], _rows(candidate, "configurations")[0]["plan"])["nativeReady"]
        is False
    )


def test_claim_from_other_version_cannot_support_passage(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    evidence = deepcopy(cast(dict[str, object], dossier["evidence"]))
    reference = cast(dict[str, object], evidence["reference"])
    evidence["claims"] = [
        {
            "id": "claim-1",
            "text": "Other version",
            "status": "unknown",
            "scope": {
                "songKey": reference["songKey"],
                "version": "Other live",
                "part": reference["part"],
                "passage": None,
            },
            "rationale": None,
            "evidence": [],
            "contradicts": [],
        }
    ]
    other = assemble_dossier(cast(dict[str, object], dossier["context"]), evidence)
    brief = _brief()
    _rows(brief, "passages")[0]["claimIds"] = ["claim-1"]
    with pytest.raises(DossierError, match="portée incompatible"):
        _generate(other, catalog, brief)


def _many_states(allow_banks: bool) -> dict[str, object]:
    brief = _brief()
    cast(dict[str, object], brief["player"])["allowBankChange"] = allow_banks
    _rows(brief, "blocks").append(_block("delay", "BBD Delay", "delay"))
    brief["passages"] = [
        _passage(
            f"part-{index}",
            [
                "amp",
                *[
                    name
                    for bit, name in enumerate(("drive", "chorus", "delay"))
                    if index & (1 << bit)
                ],
            ],
        )
        for index in range(5)
    ]
    return brief


@pytest.mark.parametrize("allow_banks", [False, True])
def test_many_states_keep_coverage_and_expose_unknown_transition_budget(
    dossier: dict[str, object],
    catalog: Catalog,
    allow_banks: bool,
) -> None:
    document = _generate(dossier, catalog, _many_states(allow_banks))
    assert validate_candidates(document) == []
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert len(_rows(candidate, "configurations")) == (1 if allow_banks else 2)
    assert any(row["gestures"] is None for row in _rows(candidate, "gestures"))
    assert cast(dict[str, object], candidate["comparison"])["maxGestures"] is None


def test_simplified_candidate_only_omits_declared_optional_blocks(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = _brief()
    _rows(brief, "blocks")[2]["optional"] = True
    candidates = _rows(_generate(dossier, catalog, brief), "candidates")
    assert [row["id"] for row in candidates] == ["contrasts", "simple"]
    assert candidates[1]["omittedOptionalBlocks"] == ["chorus"]


@pytest.mark.parametrize("mutation", ["requirements", "audio", "simulation", "plan", "extra"])
def test_stored_candidates_reject_derived_or_unrecognized_changes(
    dossier: dict[str, object],
    catalog: Catalog,
    mutation: str,
) -> None:
    document = _generate(dossier, catalog)
    candidate = _rows(document, "candidates")[0]
    config = _rows(candidate, "configurations")[0]
    if mutation == "requirements":
        cast(dict[str, object], candidate["requirements"])["ready"] = False
    elif mutation == "audio":
        cast(dict[str, object], candidate["comparison"])["audioSimilarity"] = 0.99
    elif mutation == "simulation":
        cast(dict[str, object], config["simulation"])["audioVerified"] = True
    elif mutation == "plan":
        cast(dict[str, object], config["plan"])["nativeReady"] = True
    else:
        candidate["silentlyIgnored"] = True
    assert validate_candidates(document)


@pytest.mark.parametrize("payload", [None, [], {}, {"schemaVersion": "tone.candidates.v1"}])
def test_malformed_candidates_return_contract_errors(payload: object) -> None:
    assert validate_candidates(payload)


def test_template_proposes_only_catalogued_blocks_without_inferring_section_sound(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = brief_template(dossier, catalog)
    assert validate_brief(brief) == []
    assert all(catalog.block(str(block["module"])) for block in _rows(brief, "blocks"))
    assert all(row["gainCharacter"] == "unchanged" for row in _rows(brief, "passages"))
    assert catalog_initial_params(catalog, "Amp")


@pytest.mark.parametrize("field,value", [("gainCharacter", "crunch"), ("levelRole", "foreground")])
def test_musical_gain_or_level_requests_cannot_be_silently_reduced_to_bypass(
    dossier: dict[str, object],
    catalog: Catalog,
    field: str,
    value: str,
) -> None:
    brief = _brief()
    _rows(brief, "passages")[1][field] = value
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert "Passage chorus" in str(candidate["errors"])
    assert "non résolu" in str(candidate["errors"])
    assert validate_candidates(document) == []


@pytest.mark.parametrize("timecode", ["03:21", "01:03:21.125", "00:00.1"])
def test_user_occurrence_and_timecode_are_preserved_as_declarations(
    dossier: dict[str, object],
    catalog: Catalog,
    timecode: str,
) -> None:
    brief = _brief()
    passage = _rows(brief, "passages")[1]
    passage["occurrence"] = 2
    passage["referenceTimecode"] = timecode
    document = _generate(dossier, catalog, brief)
    assert validate_candidates(document) == []
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate"
    assert "repères déclarés" in str(candidate["limitations"])
    saved = _rows(cast(dict[str, object], document["brief"]), "passages")[1]
    assert saved["occurrence"] == 2 and saved["referenceTimecode"] == timecode


@pytest.mark.parametrize(
    "field,value",
    [
        ("occurrence", True),
        ("occurrence", 0),
        ("occurrence", 1.5),
        ("referenceTimecode", "1:23"),
        ("referenceTimecode", "10:60"),
        ("referenceTimecode", "01:03:21.1234"),
        ("referenceTimecode", "-01:23"),
    ],
)
def test_invalid_declared_coordinates_are_rejected(field: str, value: object) -> None:
    brief = _brief()
    _rows(brief, "passages")[0][field] = value
    assert validate_brief(brief)


def test_template_enable_checkbox_does_not_conflict_with_suggested_on_parameter(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = brief_template(dossier, catalog)
    brief["player"] = _brief()["player"]
    assert all(
        "On" not in cast(dict[str, object], block["params"]) for block in _rows(brief, "blocks")
    )
    delay = next(block for block in _rows(brief, "blocks") if block["role"] == "delay")
    _rows(brief, "passages")[0]["enables"] = [
        item
        for item in cast(list[str], _rows(brief, "passages")[0]["enables"])
        if item != delay["id"]
    ]
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    bound = next(
        block
        for block in _rows(cast(dict[str, object], candidate["binding"]), "blocks")
        if block["module"] == delay["module"]
    )
    assert cast(dict[str, object], bound["params"])["On"] is False


def test_explicit_imported_on_conflict_remains_visible(
    dossier: dict[str, object],
    catalog: Catalog,
) -> None:
    brief = _brief()
    _rows(brief, "blocks")[1]["params"] = {"On": True}
    candidate = _rows(_generate(dossier, catalog, brief), "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert "On contredit" in str(candidate["errors"])
