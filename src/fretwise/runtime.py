"""Runtime capability profiles for desktop, server and standalone deployments."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Literal

RuntimeProfile = Literal["desktop", "server", "standalone"]
RuntimeCapability = Literal["midi_output", "rig_tools"]


@dataclass(frozen=True)
class RuntimeCapabilities:
    """Capabilities enabled for one FretWise runtime profile.

    Attributes:
        profile: Deployment profile these capabilities belong to.
        midi_output: Whether the server may open host MIDI outputs.
        rig_tools: Whether FretWise itself hosts rig sheets, AI rig design and
            device control. When false, RigStudio is their only owner and FretWise
            only hands it the artist and title of a song.
    """

    profile: RuntimeProfile
    midi_output: bool
    rig_tools: bool = True

    def to_json(self) -> dict[str, object]:
        """Return a JSON-serializable capability document."""
        return {
            "profile": self.profile,
            "midi_output": self.midi_output,
            "rig_tools": self.rig_tools,
        }


def resolve_runtime_capabilities(profile: str | None = None) -> RuntimeCapabilities:
    """Resolve runtime capabilities from an explicit profile or environment.

    ``desktop`` preserves hardware MIDI behaviour. ``server`` cannot open host
    MIDI outputs. Automated LLM rig generation is a separate offline batch tool,
    never a web runtime capability. ``standalone`` is the installed Windows/macOS
    application: rigs, AI setup and devices belong to RigStudio. Unknown profiles
    fail closed.
    """
    raw_profile = profile if profile is not None else os.environ.get(
        "FRETWISE_RUNTIME_PROFILE", "desktop"
    )
    normalized = raw_profile.strip().lower()
    if normalized == "desktop":
        return RuntimeCapabilities(profile="desktop", midi_output=True)
    if normalized == "server":
        return RuntimeCapabilities(profile="server", midi_output=False)
    if normalized == "standalone":
        return RuntimeCapabilities(profile="standalone", midi_output=False, rig_tools=False)
    raise ValueError(
        "FRETWISE_RUNTIME_PROFILE must be 'desktop', 'server' or 'standalone', "
        f"got {raw_profile!r}"
    )
