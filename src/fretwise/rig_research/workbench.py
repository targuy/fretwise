"""Orchestrate explicit research, offline candidate design and listening variants."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.rig_research.design import brief_template, generate_candidates, validate_candidates
from fretwise.rig_research.dossier import DossierError, ResearchStore
from fretwise.rig_research.history import (
    ArtifactStore,
    compare_dependencies,
    content_hash,
    object_fields,
    summarize_evaluations,
    text_value,
    validate_evaluation,
)
from fretwise.rig_research.performance import (
    compile_performance,
    simulate_performance,
    validate_performance_intent,
)
from fretwise.rig_research.research_workflow import (
    build_research_request,
    import_research_result,
    validate_research_request,
)
from fretwise.rig_research.resources import resources_from_catalog, validate_resources_document
from fretwise.rig_research.tone3000_assets import (
    build_tone3000_import,
    validate_tone3000_import,
)


def _doc(record: dict[str, object]) -> dict[str, object]:
    return cast(dict[str, object], record["document"])


class Workbench:
    """Preserve immutable inputs and explicit provider calls; expose no device writes."""

    def __init__(self, root: Path, catalog: Catalog) -> None:
        self.dossiers = ResearchStore(root)
        self.catalog = catalog
        self.artifacts = ArtifactStore(
            root / "workbench",
            {
                "resources": validate_resources_document,
                "design": validate_candidates,
                "performance": validate_performance_intent,
                "evaluation": validate_evaluation,
                "research-request": validate_research_request,
                "research-run": self._validate_research_run,
                "asset-import": validate_tone3000_import,
            },
        )

    def _validate_research_run(self, document: object) -> list[str]:
        try:
            run = object_fields(document, "request result dossierId resultDossierId", "researchRun")
            old = self.dossiers.load(text_value(run["dossierId"], "dossierId", 64))
            if not isinstance(run["request"], dict) or not isinstance(run["result"], dict):
                raise DossierError("request et result : objets requis")
            rebuilt = import_research_result(
                old, cast(dict[str, object], run["request"]), cast(dict[str, object], run["result"])
            )
            if rebuilt["id"] != run["resultDossierId"]:
                raise DossierError("Résultat de recherche incohérent avec sa trace")
        except (ValueError, OSError) as exc:
            return [str(exc)]
        return []

    def resources(
        self,
        document: dict[str, object] | None = None,
        *,
        parent_id: str | None = None,
    ) -> dict[str, object]:
        """Index the supplied catalogue or an explicit inventory without probing a device."""
        document = resources_from_catalog(self.catalog) if document is None else document
        errors = validate_resources_document(document)
        if errors:
            raise DossierError("\n".join(errors))
        if document["catalogHash"] != self.catalog.contract_hash:
            raise DossierError(
                "Inventaire issu d'une autre table de modèles ; choisir son catalogue"
            )
        return self.artifacts.save("resources", document, parent_id=parent_id)

    def template(self, dossier_id: str) -> dict[str, object]:
        """Provide explicit editable proposals; section names do not select tones."""
        return brief_template(self.dossiers.load(dossier_id), self.catalog)

    def import_tone3000_assets(
        self,
        resource_id: str,
        *,
        library_root: Path,
        sidecars: Sequence[Path],
    ) -> dict[str, object]:
        """Verify selected local files and retain a child inventory; never contact Core."""
        library = library_root.resolve()
        store = self.dossiers.root.resolve()
        if store.is_relative_to(library) or library.is_relative_to(store):
            raise DossierError("Bibliothèque et stockage de l'atelier doivent être séparés")
        parent = _doc(self.artifacts.load(resource_id, kind="resources"))
        if parent["catalogHash"] != self.catalog.contract_hash:
            raise DossierError("Inventaire issu d'une autre table de modèles")
        report = build_tone3000_import(parent, library_root=library_root, sidecars=sidecars)
        imported = self.artifacts.save(
            "asset-import", report, dependencies={"resourceArtifact": resource_id},
        )
        resources = self.artifacts.save(
            "resources", cast(dict[str, object], report["resources"]), parent_id=resource_id,
            dependencies={
                "importArtifact": str(imported["id"]), "importHash": str(report["importHash"]),
            },
        )
        return {"import": imported, "resources": resources}

    def snapshot_template(
        self,
        dossier_id: str,
        snapshot: dict[str, object],
    ) -> dict[str, object]:
        """Import a local base with provenance; this method is not exposed by HTTP."""
        from fretwise.rig_research.snapshot_brief import build_snapshot_brief

        return build_snapshot_brief(self.dossiers.load(dossier_id), self.catalog, snapshot)

    def design(
        self,
        dossier_id: str,
        resource_id: str,
        brief: dict[str, object],
        *,
        parent_id: str | None = None,
    ) -> dict[str, object]:
        """Design reproducible alternatives tied to the exact reference and resource snapshot."""
        dossier = self.dossiers.load(dossier_id)
        resources = _doc(self.artifacts.load(resource_id, kind="resources"))
        document = generate_candidates(dossier, resources, self.catalog, brief)
        if parent_id is not None:
            old = _doc(self.artifacts.load(parent_id, kind="design"))
            old_reference = cast(dict[str, object], old["reference"])
            new_reference = cast(dict[str, object], document["reference"])
            if old_reference["songKey"] != new_reference["songKey"]:
                raise DossierError("Une variante doit concerner le même morceau")
        return self.artifacts.save(
            "design",
            document,
            parent_id=parent_id,
            dependencies={
                **cast(dict[str, str], document["dependencies"]),
                "resourceArtifact": resource_id,
            },
        )

    def performance(
        self,
        resource_id: str,
        intent: dict[str, object],
        *,
        parent_id: str | None = None,
    ) -> dict[str, object]:
        """Validate an advanced intent, simulate it and preview every semantic command."""
        resources = _doc(self.artifacts.load(resource_id, kind="resources"))
        if intent.get("resourceSnapshotHash") != content_hash(resources):
            raise DossierError("Intention liée à un autre inventaire")
        errors = validate_performance_intent(intent)
        if errors:
            raise DossierError("\n".join(errors))
        plan = compile_performance(intent, resources=resources)
        record = self.artifacts.save(
            "performance",
            intent,
            parent_id=parent_id,
            dependencies={"resources": content_hash(resources)},
        )
        return {"artifact": record, "plan": plan, "simulation": simulate_performance(intent, [])}

    def native_candidate(
        self,
        design_id: str,
        candidate_id: str,
        configuration_id: str,
        resource_id: str,
        *,
        observations: tuple[Path, Path],
        scene_journal: Path,
    ) -> dict[str, object]:
        """Prepare a local candidate preview; this method is not exposed by HTTP dispatch."""
        from fretwise.rig_research.native_preparation import prepare_native_candidate

        return prepare_native_candidate(
            _doc(self.artifacts.load(design_id, kind="design")),
            candidate_id,
            configuration_id,
            resources=_doc(self.artifacts.load(resource_id, kind="resources")),
            catalog=self.catalog,
            observations=observations,
            scene_journal=scene_journal,
        )

    def native_intent(
        self,
        performance_id: str,
        resource_id: str,
        *,
        observations: tuple[Path, Path],
        scene_journal: Path | None = None,
        addressing_archive: Path | None = None,
    ) -> dict[str, object]:
        """Prepare an explicit loaded-rig intent; no song candidate is silently adapted."""
        from fretwise.rig_research.native_preparation import prepare_native_intent

        return prepare_native_intent(
            _doc(self.artifacts.load(performance_id, kind="performance")),
            resources=_doc(self.artifacts.load(resource_id, kind="resources")),
            catalog=self.catalog,
            observations=observations,
            scene_journal=scene_journal,
            addressing_archive=addressing_archive,
        )

    def native_application(
        self,
        performance_id: str,
        resource_id: str,
        *,
        observations: tuple[Path, Path],
        addressing_archive: Path,
    ) -> dict[str, object]:
        """Prepare a bounded RAM application from stored intent; never contact Core."""
        from fretwise.rig_research.native_application import prepare_native_application

        return prepare_native_application(
            _doc(self.artifacts.load(performance_id, kind="performance")),
            resources=_doc(self.artifacts.load(resource_id, kind="resources")),
            catalog=self.catalog,
            observations=observations,
            addressing_archive=addressing_archive,
        )

    def evaluation(
        self,
        document: dict[str, object],
        *,
        parent_id: str | None = None,
    ) -> dict[str, object]:
        """Bind declared listening observations to existing passages and exact reference."""
        errors = validate_evaluation(document)
        if errors:
            raise DossierError("\n".join(errors))
        design = _doc(self.artifacts.load(str(document["designId"]), kind="design"))
        candidates = cast(list[dict[str, object]], design["candidates"])
        if document["candidateId"] not in {row["id"] for row in candidates}:
            raise DossierError("Candidat absent de cette variante")
        reference = cast(dict[str, object], design["reference"])
        conditions = cast(dict[str, object], document["conditions"])
        if (
            conditions["referenceKey"] != reference["songKey"]
            or conditions["referenceVersion"] != reference["version"]
            or conditions["referencePart"] != reference["part"]
        ):
            raise DossierError("Écoute liée à une autre référence ou version")
        brief = cast(dict[str, object], design["brief"])
        passages = {row["id"] for row in cast(list[dict[str, object]], brief["passages"])}
        for row in cast(list[dict[str, object]], document["observations"]):
            if row["passageId"] not in passages:
                raise DossierError("Observation liée à un passage inconnu")
        if parent_id is not None:
            parent = _doc(self.artifacts.load(parent_id, kind="evaluation"))
            if (parent["designId"], parent["candidateId"]) != (
                document["designId"],
                document["candidateId"],
            ):
                raise DossierError("Une révision d'écoute conserve sa variante et son candidat")
        return self.artifacts.save(
            "evaluation",
            document,
            parent_id=parent_id,
            dependencies={"design": str(document["designId"])},
        )

    def compare(self, old_id: str, new_id: str) -> dict[str, object]:
        """Explain staleness without replacing or discrediting the preferred old variant."""
        old = self.artifacts.load(old_id, kind="design")
        new = self.artifacts.load(new_id, kind="design")
        old_ref = cast(dict[str, object], _doc(old)["reference"])
        new_ref = cast(dict[str, object], _doc(new)["reference"])
        if old_ref["songKey"] != new_ref["songKey"]:
            raise DossierError("Comparer des variantes du même morceau")
        return {
            "oldId": old_id,
            "newId": new_id,
            **compare_dependencies(
                cast(dict[str, str], _doc(old)["dependencies"]),
                cast(dict[str, str], _doc(new)["dependencies"]),
            ),
        }

    def listening_summary(self, identifiers: list[str]) -> dict[str, object]:
        """Compare only reports with matching declared listening conditions."""
        if not 1 <= len(identifiers) <= 100 or len(identifiers) != len(set(identifiers)):
            raise DossierError("Sélectionner 1 à 100 évaluations distinctes")
        return summarize_evaluations(
            [_doc(self.artifacts.load(identifier, kind="evaluation")) for identifier in identifiers]
        )

    def evaluations(self, design_id: str) -> dict[str, object]:
        """Reopen saved listening reports for one exact design, including preferences."""
        self.artifacts.load(design_id, kind="design")
        records = [
            self.artifacts.load(str(row["id"]), kind="evaluation")
            for row in self.artifacts.list_records(kind="evaluation", limit=100)
        ]
        records = [row for row in records if _doc(row)["designId"] == design_id]
        return {
            "records": records,
            "summary": summarize_evaluations([_doc(row) for row in records]),
            "historyLimit": 100,
        }

    def qualification(
        self,
        design_id: str,
        candidate_id: str,
        configuration_id: str,
    ) -> dict[str, object]:
        """Export review material while identifying unavailable native proof precisely."""
        design = _doc(self.artifacts.load(design_id, kind="design"))
        candidates = cast(list[dict[str, object]], design["candidates"])
        candidate = next((row for row in candidates if row["id"] == candidate_id), None)
        if candidate is None:
            raise DossierError("Candidat inconnu")
        configurations = cast(list[dict[str, object]], candidate["configurations"])
        config = next((row for row in configurations if row["id"] == configuration_id), None)
        if config is None:
            raise DossierError("Configuration inconnue")
        plan = cast(dict[str, object], config["plan"])
        payload: dict[str, object] = {
            "schemaVersion": "hardware.qualification.request.v1",
            "designId": design_id,
            "candidateId": candidate_id,
            "configurationId": configuration_id,
            "reference": design["reference"],
            "testRigName": "#FW - QA - Performance",
            "targetRigId": None,
            "basePlan": candidate["basePlan"],
            "intent": config["performance"],
            "plan": plan,
            "requirements": candidate["requirements"],
            "backup": None,
            "hardwareVerified": False,
            "audioVerified": False,
            "authorizationReady": False,
            "missing": [
                "Rig de test physique identifié et sauvegarde durable de son état complet",
                "Correspondance native qualifiée scènes/assignations et limites de ressources",
                "Plan natif exact recalculé contre cet état, puis autorisation explicite",
                "Relecture, sauvegarde/rechargement, jeu sans réseau et écoute comparée",
            ],
            "protocol": [
                "H01–H11/H17–H18 : contrôler contrats, conflits, dérive et pannes hors appareil",
                "Identifier le Core et le rig de test ; capturer paramètres, presets et FootSwitch",
                "Qualifier d'abord deux scènes bypass et le retour couplet après solo",
                "Qualifier boutons/bank, groupes et rappels de presets séparément",
                "Vérifier sauvegarde/rechargement et fonctionnement sans réseau",
                "Consigner par passage les écoutes à niveau égal et conditions identiques",
            ],
        }
        return {"id": content_hash(payload), **payload}

    def dispatch(self, action: str, payload: object) -> dict[str, object]:
        """Dispatch strict operations, including explicit research; reject unknown fields."""
        fields = {
            "resources": "document parentId",
            "template": "dossierId",
            "design": "dossierId resourceId brief parentId",
            "performance": "resourceId intent parentId",
            "simulate": "intent actions",
            "evaluation": "document parentId",
            "compare": "oldId newId",
            "listening": "evaluationIds",
            "evaluations": "designId",
            "qualification": "designId candidateId configurationId",
            "research-request": "dossierId",
            "research-import": "dossierId request result",
            "research-run": "dossierId provider",
        }
        if action not in fields:
            raise DossierError("Opération inconnue")
        args = object_fields(payload, fields[action], action)
        for name in ("document", "brief", "intent", "request", "result"):
            if name in args and not isinstance(args[name], dict):
                if action == "resources" and name == "document" and args[name] is None:
                    continue
                raise DossierError(f"{name} : objet attendu")
        for name in fields[action].split():
            if name.endswith("Id") and args[name] is not None:
                text_value(args[name], name, 100)
        parent = cast(str | None, args.get("parentId"))
        if action == "resources":
            return self.resources(
                cast(dict[str, object] | None, args["document"]), parent_id=parent
            )
        if action == "template":
            return self.template(str(args["dossierId"]))
        if action == "design":
            return self.design(
                str(args["dossierId"]),
                str(args["resourceId"]),
                cast(dict[str, object], args["brief"]),
                parent_id=parent,
            )
        if action == "performance":
            return self.performance(
                str(args["resourceId"]), cast(dict[str, object], args["intent"]), parent_id=parent
            )
        if action == "simulate":
            if not isinstance(args["actions"], list):
                raise DossierError("actions : liste requise")
            return simulate_performance(
                cast(dict[str, object], args["intent"]),
                cast(list[dict[str, object]], args["actions"]),
            )
        if action == "evaluation":
            return self.evaluation(cast(dict[str, object], args["document"]), parent_id=parent)
        if action == "compare":
            return self.compare(str(args["oldId"]), str(args["newId"]))
        if action == "listening":
            ids = args["evaluationIds"]
            if not isinstance(ids, list) or any(not isinstance(item, str) for item in ids):
                raise DossierError("evaluationIds : liste d'identifiants requise")
            return self.listening_summary(cast(list[str], ids))
        if action == "qualification":
            return self.qualification(
                str(args["designId"]), str(args["candidateId"]), str(args["configurationId"])
            )
        if action == "evaluations":
            return self.evaluations(str(args["designId"]))
        dossier = self.dossiers.load(str(args["dossierId"]))
        if action == "research-run":
            if args["provider"] != "openai":
                raise DossierError("Choisir explicitement OpenAI pour cet appel de recherche")
            from fretwise.rig_research.research_provider import run_research

            return run_research(dossier, store_root=self.dossiers.root, provider="openai")
        if action == "research-request":
            packet = build_research_request(dossier)
            self.artifacts.save(
                "research-request",
                packet,
                dependencies=cast(dict[str, str], packet["dependencies"]),
            )
            return packet
        result = import_research_result(
            dossier,
            cast(dict[str, object], args["request"]),
            cast(dict[str, object], args["result"]),
        )
        # Preserve complete declared usage before exposing the new dossier. A retry
        # reuses immutable identities; an interrupted write never fabricates an AI call.
        self.artifacts.save(
            "research-run",
            {
                "request": args["request"],
                "result": args["result"],
                "dossierId": dossier["id"],
                "resultDossierId": result["id"],
            },
            dependencies={"dossier": str(dossier["id"])},
        )
        self.dossiers.save(result)
        return result
