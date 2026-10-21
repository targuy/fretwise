"""Admission of an archived HeadRush write campaign, plus its adverse cases."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, cast

import pytest

from fretwise.rig_research import campaign_admission
from fretwise.rig_research.campaign_admission import (
    ADMISSIONS_PATH,
    CAMPAIGN_SCHEMA,
    ArchiveTransport,
    CampaignError,
    admitted_records,
    build_campaign_record,
    campaign_rig_resources,
    campaign_snapshot,
    campaign_summary,
    load_campaign,
    validate_campaign_record,
    verify_campaign_archive,
)
from fretwise.rig_research.dossier import write_document

REAL_RECORD = Path("data/devices/headrush-core/campaigns/foot-bank-20261020.json")

_MODULE_TYPES = ["", "Amp", "IR", "Neural Amp Modeler"]


def _chain(*type_ids: int) -> dict[str, Any]:
    values = {f"ModuleType{slot}": 0 for slot in range(1, 15)}
    for index, type_id in enumerate(type_ids, start=1):
        values[f"ModuleType{index}"] = type_id
    return values


def _write(path: Path, document: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")


def _state(rig_id: str, name: str, program_change: int) -> dict[str, Any]:
    return {
        "rigs": {
            "loadedID": rig_id,
            "loadedName": name,
            "loadedProgMIDICC": program_change,
            "product": "HV01",
        },
        "patch": {
            "/Evil/Engine/Patch/Chain": {"meta": {}, "value": _chain(3, 2)},
            "/Evil/Engine/Patch/Neural_Amp_Modeler": {
                "meta": {"properties": {"LoadedClone": {"type": "string"}}},
                "value": {"LoadedClone": "Neural Amp Modeler/User/x.nam", "On": True,
                          "labels": ["ignored"]},
            },
            "/Evil/Engine/Patch/IR": {
                "meta": {},
                "value": {"IR": "Impulse Responses/User/y.wav", "On": True},
            },
            "/Evil/Engine/Patch/Rig": {"meta": {}, "value": {"Tempo": 120.0, "PresetName": name}},
        },
        "footswitch": {"ModeNew1": 2, "Scene1_1_Mode": 1, "UserFootSwitchText1": "A"},
        "cpu": {"CPUTimeSmoothed": 0.305},
    }


@pytest.fixture
def archive(tmp_path: Path) -> Path:
    """Build a minimal but structurally real campaign archive."""
    root = tmp_path / "campaign"
    _write(
        root / "preflight.json",
        {
            "captured_at": "2026-10-20T14:15:11+00:00",
            "host": "192.168.1.36",
            "snapshot": {
                "identity": {
                    "app_version": "5.2.0.2a405ee",
                    "device_name": "HeadRush Core_3570",
                    "product": "HV01",
                }
            },
            "device_mutations": 0,
        },
    )
    _write(root / "delivery.json", {"completedAt": "2026-10-20T14:45:58+00:00", "status": "x"})
    _write(
        root / "bank-plan.json",
        {
            "rigs": [
                {
                    "name": "#t A",
                    "chain": [
                        {
                            "module": "Neural Amp Modeler",
                            "parameters": {"LoadedClone": "Neural Amp Modeler/User/x.nam"},
                        },
                        {"module": "IR", "parameters": {"IR": "Impulse Responses/User/y.wav"}},
                    ],
                },
                {"name": "#t B", "chain": []},
            ]
        },
    )
    _write(root / "blocks-api.json", {"ModuleTypes": _MODULE_TYPES})
    for tag, rig_id, name, change, cpu in (
        ("T01", "guid-a", "#t A", 33, 61.0),
        ("T02", "guid-b", "#t B", 34, 20.0),
    ):
        _write(
            root / f"{tag}-result.json",
            {
                "id": rig_id,
                "name": name,
                "slot": "1A" if change == 33 else "1B",
                "programChange": change,
                "saved": True,
                "reloadedVerified": True,
                "cpuPercent": cpu,
            },
        )
        _write(root / f"{tag}-reloaded.json", _state(rig_id, name, change))
    _write(
        root / "chocolate" / "programmed-mapping.json",
        {"slots": [{"slot": "1A", "pc": 33}, {"slot": "1B", "pc": 34}]},
    )
    return root


@pytest.fixture
def admitted(archive: Path, tmp_path: Path) -> tuple[Path, Path]:
    """Return an admitted record plus the admissions file pinning its bytes."""
    record = build_campaign_record(archive, campaign_id="t-20261020")
    path = tmp_path / "record.json"
    write_document(path, record)
    admissions = tmp_path / "admissions.json"
    _write(
        admissions,
        {
            "schemaVersion": "headrush.device-campaign-admissions.v1",
            "entries": [
                {
                    "id": "t-20261020",
                    "mode": "hardware",
                    "reviewedOn": "2026-10-21",
                    "record": hashlib.sha256(path.read_bytes()).hexdigest(),
                }
            ],
        },
    )
    return path, admissions


def test_build_campaign_record_archive_yields_validated_record(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")

    assert validate_campaign_record(record) == []
    assert record["schemaVersion"] == CAMPAIGN_SCHEMA
    assert record["device"] == {
        "deviceId": "headrush-core",
        "appVersion": "5.2.0.2a405ee",
        "deviceName": "HeadRush Core_3570",
        "product": "HV01",
    }
    assert record["window"] == {
        "startedAt": "2026-10-20T14:15:11+00:00",
        "completedAt": "2026-10-20T14:45:58+00:00",
    }


def test_build_campaign_record_pairs_each_rig_with_its_selected_files(archive: Path) -> None:
    rows = cast(list[dict[str, object]], build_campaign_record(
        archive, campaign_id="t-20261020")["rigs"])

    assert [row["name"] for row in rows] == ["#t A", "#t B"]
    assert rows[0]["nam"] == "Neural Amp Modeler/User/x.nam"
    assert rows[0]["ir"] == "Impulse Responses/User/y.wav"
    assert rows[1]["nam"] is None and rows[1]["ir"] is None
    assert rows[0]["rigId"] == "guid-a" and rows[0]["programChange"] == 33


def test_build_campaign_record_lists_every_archived_file_with_its_bytes(archive: Path) -> None:
    files = cast(list[dict[str, object]], build_campaign_record(
        archive, campaign_id="t-20261020")["files"])

    names = {str(entry["name"]) for entry in files}
    assert "chocolate/programmed-mapping.json" in names
    assert names == {
        path.relative_to(archive).as_posix() for path in archive.rglob("*") if path.is_file()
    }
    for entry in files:
        raw = (archive / str(entry["name"])).read_bytes()
        assert entry["sha256"] == hashlib.sha256(raw).hexdigest()
        assert entry["bytes"] == len(raw)


def test_build_campaign_record_never_claims_a_qualification(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")

    assert record["flags"] == {
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    limits = cast(list[str], record["limits"])
    assert any("essai physique au pied" in line for line in limits)
    assert any("écoute" in line for line in limits)


def test_build_campaign_record_absent_archive_refuses(tmp_path: Path) -> None:
    with pytest.raises(CampaignError, match="Archive absente"):
        build_campaign_record(tmp_path / "nothing", campaign_id="t")


def test_build_campaign_record_without_results_refuses(archive: Path) -> None:
    for path in archive.glob("*-result.json"):
        path.unlink()

    with pytest.raises(CampaignError, match="Aucun rig"):
        build_campaign_record(archive, campaign_id="t")


def test_build_campaign_record_missing_identity_refuses(archive: Path) -> None:
    _write(archive / "preflight.json", {"captured_at": "2026-10-20T14:15:11+00:00"})

    with pytest.raises(CampaignError, match="identité d'appareil absente"):
        build_campaign_record(archive, campaign_id="t")


def test_build_campaign_record_duplicate_program_change_refuses(archive: Path) -> None:
    result = json.loads((archive / "T02-result.json").read_text(encoding="utf-8"))
    result["programChange"] = 33
    _write(archive / "T02-result.json", result)

    with pytest.raises(CampaignError, match="Program Change 33 attribué deux fois"):
        build_campaign_record(archive, campaign_id="t")


def test_build_campaign_record_duplicate_guid_refuses(archive: Path) -> None:
    result = json.loads((archive / "T02-result.json").read_text(encoding="utf-8"))
    result["id"] = "guid-a"
    _write(archive / "T02-result.json", result)

    with pytest.raises(CampaignError, match="nom ou GUID répété"):
        build_campaign_record(archive, campaign_id="t")


def test_load_campaign_admitted_record_returns_it(admitted: tuple[Path, Path]) -> None:
    path, admissions = admitted

    record = load_campaign(path, admissions_path=admissions)

    assert record["id"] == "t-20261020"


def test_load_campaign_unadmitted_campaign_refuses(admitted: tuple[Path, Path]) -> None:
    path, admissions = admitted
    document = json.loads(admissions.read_text(encoding="utf-8"))
    cast(list[dict[str, Any]], document["entries"])[0]["id"] = "other"
    _write(admissions, document)

    with pytest.raises(CampaignError, match="non admise"):
        load_campaign(path, admissions_path=admissions)


def test_load_campaign_changed_record_bytes_refuse(admitted: tuple[Path, Path]) -> None:
    path, admissions = admitted
    record = json.loads(path.read_text(encoding="utf-8"))
    cast(list[dict[str, Any]], record["rigs"])[0]["cpuPercent"] = 12.0
    write_document(path, record)

    with pytest.raises(CampaignError, match="différente de l'admission"):
        load_campaign(path, admissions_path=admissions)


def test_load_campaign_equivalent_reencoding_still_refuses(admitted: tuple[Path, Path]) -> None:
    """An admission pins bytes: a re-indented file is a different file."""
    path, admissions = admitted
    record = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")

    with pytest.raises(CampaignError, match="différente de l'admission"):
        load_campaign(path, admissions_path=admissions)


def test_admitted_records_unknown_schema_refuses(tmp_path: Path) -> None:
    path = tmp_path / "admissions.json"
    _write(path, {"schemaVersion": "other", "entries": []})

    with pytest.raises(CampaignError, match="Version d'admission inconnue"):
        admitted_records(path)


def test_verify_campaign_archive_untouched_archive_is_verified(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    report = verify_campaign_archive(record, archive)

    assert report["status"] == "verified"
    assert report["missing"] == [] and report["mismatched"] == [] and report["unlisted"] == []
    assert len(cast(list[str], report["matched"])) == report["expected"]


def test_verify_campaign_archive_absent_archive_is_never_verified(
    admitted: tuple[Path, Path], tmp_path: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    report = verify_campaign_archive(record, tmp_path / "gone")

    assert report["status"] == "absent"
    assert report["matched"] == []


def test_verify_campaign_archive_edited_file_is_mismatched(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    (archive / "delivery.json").write_text("{}", encoding="utf-8")

    report = verify_campaign_archive(record, archive)

    assert report["status"] == "mismatched"
    assert report["mismatched"] == ["delivery.json"]


def test_verify_campaign_archive_removed_file_is_incomplete(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    (archive / "delivery.json").unlink()

    report = verify_campaign_archive(record, archive)

    assert report["status"] == "incomplete"
    assert report["missing"] == ["delivery.json"]


def test_verify_campaign_archive_added_file_is_incomplete(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    (archive / "extra.json").write_text("{}", encoding="utf-8")

    report = verify_campaign_archive(record, archive)

    assert report["status"] == "incomplete"
    assert report["unlisted"] == ["extra.json"]


def test_archive_transport_replays_archived_objects() -> None:
    transport = ArchiveTransport(_state("guid-a", "#t A", 33), blocks={"ModuleTypes": ["", "Amp"]})

    assert transport.properties("/Evil/API/Rigs")["loadedID"] == "guid-a"
    assert transport.properties("/Evil/API/Blocks") == {"ModuleTypes": ["", "Amp"]}
    assert transport.properties("/Evil/Engine/Patch/IR")["On"] is True
    assert transport.meta("/Evil/Engine/Patch/Neural_Amp_Modeler")["properties"]
    assert set(transport.subtree("/Evil/Engine/Patch")) == {
        "/Evil/Engine/Patch/Chain",
        "/Evil/Engine/Patch/Neural_Amp_Modeler",
        "/Evil/Engine/Patch/IR",
        "/Evil/Engine/Patch/Rig",
    }


def test_archive_transport_unknown_path_reads_empty_rather_than_inventing() -> None:
    transport = ArchiveTransport(_state("guid-a", "#t A", 33))

    assert transport.properties("/Evil/Engine/Patch/Absent") == {}
    assert transport.meta("/Evil/Engine/Patch/Absent") == {}


def test_archive_transport_refuses_every_method_call() -> None:
    transport = ArchiveTransport(_state("guid-a", "#t A", 33))

    with pytest.raises(CampaignError, match="ne répond à aucune méthode"):
        transport.query("/Evil/API/Rigs", "getRigNames", [])


def test_campaign_snapshot_rebuilds_the_archived_chain(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    snapshot = campaign_snapshot(record, archive, "#t A")

    assert snapshot.rig_id == "guid-a" and snapshot.program_change == 33
    assert [(s.slot, s.module_name) for s in snapshot.chain if s.module_type != 0] == [
        (1, "Neural Amp Modeler"),
        (2, "IR"),
    ]
    assert snapshot.identity.app_version == "5.2.0.2a405ee"
    assert snapshot.unresolved_modules == ()
    assert snapshot.footswitch["Scene1_1_Mode"] == 1
    assert "labels" not in snapshot.blocks["Neural_Amp_Modeler"]


def test_campaign_snapshot_is_timestamped_by_the_campaign_not_today(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    snapshot = campaign_snapshot(record, archive, "#t A")

    assert snapshot.captured_at == "2026-10-20T14:45:58+00:00"


def test_campaign_snapshot_unknown_rig_refuses(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="Rig absent de la campagne"):
        campaign_snapshot(record, archive, "#t Z")


def test_campaign_snapshot_state_changed_since_admission_refuses(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    state = json.loads((archive / "T01-reloaded.json").read_text(encoding="utf-8"))
    state["rigs"]["loadedProgMIDICC"] = 99
    _write(archive / "T01-reloaded.json", state)

    with pytest.raises(CampaignError, match="État modifié depuis l'admission"):
        campaign_snapshot(record, archive, "#t A")


def test_campaign_snapshot_unlisted_state_refuses(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="non listé dans l'admission"):
        campaign_snapshot(record, archive, "#t A", suffix="-saved.json")


@pytest.mark.parametrize("name", ["blocks-api.json", "T01-result.json", "T02-result.json"])
def test_campaign_snapshot_changed_dependency_refuses_before_replay(
    admitted: tuple[Path, Path], archive: Path, name: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    target = archive / name
    # Same size: SHA256 must be checked independently of byte length.
    original = target.read_bytes()
    target.write_bytes(original.replace(b"Amp", b"Xmp") if b"Amp" in original else
                       original.replace(b"guid-", b"evil-"))
    assert target.stat().st_size == len(original)
    assert target.read_bytes() != original

    with pytest.raises(CampaignError, match="modifié depuis l'admission"):
        campaign_snapshot(record, archive, "#t A")


@pytest.mark.parametrize(
    "name", ["blocks-api.json", "T01-result.json", "T02-result.json", "T01-reloaded.json"]
)
def test_campaign_snapshot_missing_dependency_refuses(
    admitted: tuple[Path, Path], archive: Path, name: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    (archive / name).unlink()

    with pytest.raises(CampaignError, match="de campagne absent"):
        campaign_snapshot(record, archive, "#t A")


@pytest.mark.parametrize("name", ["blocks-api.json", "T01-result.json", "T01-reloaded.json"])
def test_campaign_snapshot_unlisted_dependency_refuses(
    admitted: tuple[Path, Path], archive: Path, name: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    record["files"] = [row for row in cast(list[dict[str, object]], record["files"])
                       if row["name"] != name]

    with pytest.raises(CampaignError, match="non listé dans l'admission"):
        campaign_snapshot(record, archive, "#t A")


def test_campaign_snapshot_added_result_cannot_redirect_mapping(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    _write(archive / "A00-result.json", {"id": "guid-a"})
    _write(archive / "A00-reloaded.json", _state("guid-a", "wrong", 99))

    with pytest.raises(CampaignError, match="Résultat non listé dans l'admission"):
        campaign_snapshot(record, archive, "#t A")


@pytest.mark.parametrize("dependency", ["blocks-api.json", "T01-reloaded.json"])
def test_campaign_snapshot_authenticates_size_as_well_as_hash(
    admitted: tuple[Path, Path], archive: Path, dependency: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    entry = next(row for row in cast(list[dict[str, object]], record["files"])
                 if row["name"] == dependency)
    entry["bytes"] = int(cast(int, entry["bytes"])) + 1

    with pytest.raises(CampaignError, match="modifié depuis l'admission"):
        campaign_snapshot(record, archive, "#t A")


@pytest.mark.parametrize("selector", ["../outside.json", "/outside.json", "C:/outside.json",
                                     "C:outside.json", "sub/../blocks-api.json",
                                     "./blocks-api.json", "sub//blocks-api.json",
                                     "sub\\blocks-api.json", "sub/.. /blocks-api.json",
                                     "sub./blocks-api.json", "blocks-api.json ", "x\x00.json"])
def test_campaign_snapshot_catalog_path_escape_refuses(
    admitted: tuple[Path, Path], archive: Path, selector: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="Chemin d'archive"):
        campaign_snapshot(record, archive, "#t A", blocks=selector)


@pytest.mark.parametrize("suffix", ["/../../outside.json", "\\outside.json", ":outside.json", ""])
def test_campaign_snapshot_state_suffix_cannot_choose_another_directory(
    admitted: tuple[Path, Path], archive: Path, suffix: str
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="Suffixe d'état"):
        campaign_snapshot(record, archive, "#t A", suffix=suffix)


def test_campaign_snapshot_decodes_the_authenticated_bytes_without_reopening(
    admitted: tuple[Path, Path], archive: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    original_read = campaign_admission.read_bounded
    catalog_reads = 0

    def read_then_replace(target: Path, limit: int) -> bytes:
        nonlocal catalog_reads
        raw = original_read(target, limit)
        if target == archive / "blocks-api.json":
            catalog_reads += 1
            _write(target, {"ModuleTypes": ["", "Amp", "Wrong IR", "Wrong NAM"]})
        return raw

    monkeypatch.setattr(campaign_admission, "read_bounded", read_then_replace)

    snapshot = campaign_snapshot(record, archive, "#t A")

    assert catalog_reads == 1
    assert [row.module_name for row in snapshot.occupied_slots] == ["Neural Amp Modeler", "IR"]


def test_campaign_snapshot_catalog_symlink_refuses(
    admitted: tuple[Path, Path], archive: Path, tmp_path: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    target = archive / "blocks-api.json"
    outside = tmp_path / "outside.json"
    outside.write_bytes(target.read_bytes())
    target.unlink()
    try:
        target.symlink_to(outside)
    except OSError:
        pytest.skip("création de lien symbolique non autorisée sur cet hôte")

    with pytest.raises(CampaignError, match="Chemin hors de l'archive"):
        campaign_snapshot(record, archive, "#t A")


def test_campaign_snapshot_duplicate_json_key_refuses(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    load_campaign(path, admissions_path=admissions)
    target = archive / "T01-reloaded.json"
    target.write_text('{"rigs": {}, "rigs": {}}', encoding="utf-8")
    # Re-admit the edited bytes so the decoder, not the hash check, is exercised.
    rebuilt = build_campaign_record(archive, campaign_id="t-20261020")
    write_document(path, rebuilt)
    _write(
        admissions,
        {
            "schemaVersion": "headrush.device-campaign-admissions.v1",
            "entries": [
                {
                    "id": "t-20261020",
                    "mode": "hardware",
                    "reviewedOn": "2026-10-21",
                    "record": hashlib.sha256(path.read_bytes()).hexdigest(),
                }
            ],
        },
    )
    reloaded = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="Clé JSON répétée"):
        campaign_snapshot(reloaded, archive, "#t A")


def test_campaign_rig_resources_complete_archive_yields_device_read_resources(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)

    resources = campaign_rig_resources(record, archive)

    assert [row["id"] for row in resources] == ["rig:guid-a", "rig:guid-b"]
    for row in resources:
        content = cast(dict[str, object], row["content"])
        assert content["captureStatus"] == "complete"
        provenance = cast(dict[str, object], row["provenance"])
        assert provenance["kind"] == "device_read"
        assert str(provenance["reference"]).startswith("campaign:t-20261020:")


def test_campaign_rig_resources_missing_block_object_stays_partial(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    path, admissions = admitted
    load_campaign(path, admissions_path=admissions)
    state = json.loads((archive / "T01-reloaded.json").read_text(encoding="utf-8"))
    del state["patch"]["/Evil/Engine/Patch/IR"]
    _write(archive / "T01-reloaded.json", state)
    rebuilt = build_campaign_record(archive, campaign_id="t-20261020")
    write_document(path, rebuilt)
    _write(
        admissions,
        {
            "schemaVersion": "headrush.device-campaign-admissions.v1",
            "entries": [
                {
                    "id": "t-20261020",
                    "mode": "hardware",
                    "reviewedOn": "2026-10-21",
                    "record": hashlib.sha256(path.read_bytes()).hexdigest(),
                }
            ],
        },
    )
    reloaded = load_campaign(path, admissions_path=admissions)

    snapshot = campaign_snapshot(reloaded, archive, "#t A")
    resources = campaign_rig_resources(reloaded, archive)

    assert snapshot.unresolved_modules == ("IR",)
    assert cast(dict[str, object], resources[0]["content"])["captureStatus"] == "partial"


def test_campaign_summary_counts_without_claiming_more(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")

    summary = campaign_summary(record)

    assert summary["rigs"] == 2 and summary["saved"] == 2 and summary["reloadVerified"] == 2
    assert summary["withNam"] == 1 and summary["withIr"] == 1
    assert summary["cpuPercentRange"] == [20.0, 61.0]
    assert summary["controllerSlots"] == 2
    assert summary["flags"] == dict.fromkeys(
        ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified"), False
    )


def test_validate_campaign_record_rejects_a_raised_flag(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")
    cast(dict[str, object], record["flags"])["hardwareQualified"] = True

    assert validate_campaign_record(record) == [
        "flags : une admission d'archive ne qualifie rien"
    ]


def test_validate_campaign_record_rejects_dropped_limits(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")
    record["limits"] = []

    assert validate_campaign_record(record) == [
        "limits : les limites exactes de la campagne sont obligatoires"
    ]


def test_validate_campaign_record_rejects_a_reversed_window(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")
    cast(dict[str, object], record["window"])["completedAt"] = "2026-10-19T00:00:00+00:00"

    assert validate_campaign_record(record) == ["window : fin antérieure au début"]


@pytest.mark.parametrize("name", ["/etc/passwd", "C:/outside.json", "C:outside.json", "../x.json",
                                "./x.json", "sub//x.json", "sub/../x.json", "x\\y.json",
                                "sub/.. /x.json", "sub./x.json", " x.json ", "x\x00.json"])
def test_validate_campaign_record_rejects_an_unsafe_file_path(archive: Path, name: str) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")
    cast(list[dict[str, object]], record["files"])[0]["name"] = name

    assert validate_campaign_record(record) == [
        "files[0].name : chemin répété ou non relatif"
    ]


def test_validate_campaign_record_rejects_an_unknown_field(archive: Path) -> None:
    record = build_campaign_record(archive, campaign_id="t-20261020")
    record["audioVerified"] = True

    assert validate_campaign_record(record) != []


def test_real_foot_bank_record_is_valid_and_admitted() -> None:
    """The committed record must stay admitted by the reviewed pins."""
    if not REAL_RECORD.is_file():
        pytest.skip("descripteur de campagne absent de ce checkout")

    record = load_campaign(REAL_RECORD)
    summary = campaign_summary(record)

    assert record["id"] in admitted_records(ADMISSIONS_PATH)
    assert summary["rigs"] == 16
    assert summary["saved"] == 16 and summary["reloadVerified"] == 16
    assert summary["withNam"] == 15 and summary["withIr"] == 15
    assert summary["flags"] == dict.fromkeys(
        ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified"), False
    )
    assert cast(dict[str, object], record["device"])["appVersion"] == "5.2.0.2a405ee"
