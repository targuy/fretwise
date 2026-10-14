"""Narrow Core adapter for an explicitly reviewed experimental scene trial.

Construction performs no I/O. The scene trial engine owns consent, durable
reservations, fresh guards and human checkpoints. This adapter additionally
restricts transport to the two named rigs and the exact reviewed RAM payloads.
It exposes no scene trigger, save, discard, preset, model or global-setting call.
"""

from __future__ import annotations

from copy import deepcopy
from typing import cast

from fretwise.devices.headrush_core.client import DeviceWriteTransport
from fretwise.rig_research.qualification import CoreLoadOnlyTransport
from fretwise.rig_research.resources import content_hash
from fretwise.rig_research.scene_qualification import SceneTrialRefused, _compile


class CoreSceneTrialTransport:
    """Constrain an injected writer to one locally validated hardware trial plan."""

    mode = "hardware"

    def __init__(self, client: DeviceWriteTransport, plan: dict[str, object]) -> None:
        """Validate local evidence and freeze permitted calls without contacting Core."""
        compiled = _compile(plan, require_ready=True)
        if compiled.plan["mode"] != self.mode:
            raise SceneTrialRefused("Un plan matériel explicite est requis par cet adaptateur")
        self._client = client
        self._reader = CoreLoadOnlyTransport(client)
        self._rig_ids = frozenset(
            str(cast(dict[str, object], cast(dict[str, object], state["snapshot"])["rig"])["id"])
            for state in (compiled.source, compiled.scratch)
        )
        self._foot_payloads = frozenset(
            content_hash(payload) for payload in (compiled.payload, compiled.inverse)
        )

    def read_state(self) -> dict[str, object]:
        """Read the complete existing observation contract; no native mutation."""
        return self._reader.read_state()

    def load_rig(self, rig_id: str) -> bool:
        """Invoke only an exact reviewed GUID once; return its native acknowledgement."""
        if not isinstance(rig_id, str) or rig_id not in self._rig_ids:
            raise SceneTrialRefused("GUID hors du plan de qualification")
        result = self._client.invoke("/Evil/API/Rigs", "loadRigConfirm", [rig_id, ""])
        if type(result) is not bool:
            raise SceneTrialRefused("Acquittement de chargement non booléen : résultat inconnu")
        return result

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Send only Amp.On or the complete exact forward/inverse FootSwitch payload."""
        if not isinstance(values, dict):
            raise SceneTrialRefused("Valeurs d'écriture non structurées")
        allowed = (
            path == "/Evil/Engine/Patch/Amp"
            and set(values) == {"On"}
            and type(values["On"]) is bool
        ) or (
            path == "/Evil/Engine/FootSwitch"
            and content_hash(values) in self._foot_payloads
        )
        if not allowed:
            raise SceneTrialRefused("Écriture hors des valeurs exactes du plan de qualification")
        self._client.set_properties(path, deepcopy(values))
