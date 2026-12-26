"""Call the laboratory's isolated Pixi environment with data, never shell commands."""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, cast

from .store import ValetonError

# Any is restricted to JSON protocol objects.
LAB_ROOT = Path(__file__).resolve().parents[4] / "tools" / "valeton_gp150_lab"
DEFAULT_CATALOGUE = Path(
    "C:/Program Files/Valeton Suite/Valeton Suite/data/flutter_assets/assets/data/"
    "module150_data.json"
)

# No console window flashing up behind the desktop application (Windows only).
if sys.platform == "win32":
    _CREATION_FLAGS = subprocess.CREATE_NO_WINDOW
else:
    _CREATION_FLAGS = 0


def catalogue_path() -> Path:
    """Resolve the operator-configured local catalogue; HTTP clients cannot choose paths."""
    return Path(os.environ.get("FRETWISE_VALETON_CATALOG", str(DEFAULT_CATALOGUE)))


def invoke(action: str, sources: dict[str, bytes], **arguments: Any) -> dict[str, Any]:
    """Execute a bounded laboratory request in its own pinned Python environment."""
    catalogue = catalogue_path()
    if not catalogue.is_file():
        raise ValetonError("catalog_missing", "Catalogue GP-150 de Valeton Suite introuvable.", 503)
    executable = shutil.which("pixi")
    if executable is None or not (LAB_ROOT / "pixi.toml").is_file():
        raise ValetonError("lab_missing", "Le labo GP-150 et Pixi sont requis sur ce poste.", 503)
    request = {
        "action": action,
        "catalogue": str(catalogue),
        "sources": {key: base64.b64encode(value).decode("ascii") for key, value in sources.items()},
        **arguments,
    }
    encoded = json.dumps(request, allow_nan=False).encode("utf-8")
    if len(encoded) > 2 * 1024 * 1024:
        raise ValetonError("request_too_large", "Banque ou recette trop volumineuse.", 413)
    try:
        result = subprocess.run(
            [
                executable,
                "run",
                "--locked",
                "--manifest-path",
                str(LAB_ROOT / "pixi.toml"),
                "python",
                "-m",
                "valeton_gp150_lab.studio_bridge",
            ],
            input=encoded,
            capture_output=True,
            cwd=LAB_ROOT,
            timeout=60,
            check=False,
            creationflags=_CREATION_FLAGS,
        )
        if result.returncode or len(result.stdout) > 8 * 1024 * 1024:
            raise ValetonError(
                "lab_unavailable", "Le moteur GP-150 n'a pas terminé l'analyse.", 503
            )
        response = json.loads(result.stdout)
        if response.get("ok") is not True:
            raise ValetonError("invalid_preset", str(response.get("error", "Preset refusé")), 422)
        if not isinstance(response.get("result"), dict):
            raise ValueError("Invalid engine response")
        return cast(dict[str, Any], response["result"])
    except ValetonError:
        raise
    except subprocess.TimeoutExpired:
        raise ValetonError("lab_timeout", "Délai d'analyse GP-150 dépassé.", 504) from None
    except (OSError, ValueError, KeyError, TypeError):
        raise ValetonError(
            "lab_unavailable", "Moteur GP-150 indisponible sur ce poste.", 503
        ) from None
