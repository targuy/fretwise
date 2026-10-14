"""Read-only Core observation for human scene trials; no mutation method is exposed."""

from __future__ import annotations

from typing import cast

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research.qualification import CoreLoadOnlyTransport


class CoreSceneReader:
    """Observe Core through a client that cannot write or invoke a mutating method."""

    mode = "hardware"

    def __init__(self, host: str | None = None, timeout: float = 5.0) -> None:
        """Construct the read-only client without I/O."""
        self.client = CoreClient(host=host, timeout=timeout)

    def read_state(self) -> dict[str, object]:
        """Reuse the established complete getter while supplying no write capability."""
        # The existing method only uses read methods on self.client. Its historic
        # self annotation includes load_rig, which this view deliberately lacks.
        # CoreClient itself has no set_properties or invoke, so this cast creates
        # no native mutation capability and does not construct a loading adapter.
        return CoreLoadOnlyTransport.read_state(cast(CoreLoadOnlyTransport, self))
