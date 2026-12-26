"""Regression guards for the sole HandPerformance 3D host."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

_STATIC_DIR = Path(__file__).parents[1] / "src" / "fretwise" / "web" / "static"
_HAND_VIZ = _STATIC_DIR / "hand_viz.html"
_HAND_V2_JS = _STATIC_DIR / "js" / "hand_v2.js"
_THREE_JS = _STATIC_DIR / "js" / "vendor" / "three.module.min.js"


def test_hand_host_contains_only_the_reference_3d_renderer() -> None:
    """The removed SVG hand renderer has no host, fallback, or source path."""
    html = _HAND_VIZ.read_text(encoding="utf-8")

    assert "import { create } from './js/hand_v2.js'" in html
    assert 'id="scene3d"' in html
    assert "create(mount)" in html
    assert "renderer.clearPerformance" in html
    for removed in (
        "<svg", "HandSimulator", "solveFinger", "layer-hand", "layer-fretboard",
        "layer-shadow", "scene-wrap", "enableHand3d", "disableHand3d",
        "schematic fallback", "fretwise-hand-data", "fretwise-hand-seek",
    ):
        assert removed not in html


def test_legacy_payloads_adapt_to_v2_data_without_restoring_a_renderer() -> None:
    """Saved frame payloads remain readable by the current 3D-only contract."""
    html = _HAND_VIZ.read_text(encoding="utf-8")

    assert "function adaptLegacyFrames(data)" in html
    assert "schemaVersion: '1.0'" in html
    assert "LEGACY_FRAMES_ADAPTED" in html
    assert "function handPerformanceFor(data)" in html
    assert "await renderer.setPerformance(performanceData);" in html


def test_host_uses_only_versioned_transport_and_absolute_clock() -> None:
    """The iframe consumes parent transport; it owns no alternate animation path."""
    html = _HAND_VIZ.read_text(encoding="utf-8")

    assert html.count("addEventListener('message'") == 1
    assert "fretwise:load" in html
    assert "fretwise:transport" in html
    assert "HAND_TRANSPORT.timeAt(now)" in html
    assert "HAND_TRANSPORT.isDesynced(now)" in html


def test_top_projection_control_is_retained_for_3d_renderer() -> None:
    """Top view remains a camera preset of the same Three.js renderer."""
    html = _HAND_VIZ.read_text(encoding="utf-8")

    assert 'id="btn-top-view"' in html
    assert 'aria-pressed="false"' in html
    assert "camera = 'top'" in html
    assert "renderer?.setCameraView(camera)" in html


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_host_installs_open_string_performances_and_clears_empty_payloads() -> None:
    """Both input contracts render open strings; loading cannot retain an old track."""
    html = _HAND_VIZ.read_text(encoding="utf-8")
    functions = html[
        html.index("    function legacyMidi("):
        html.index("    async function updatePlaybackRate(")
    ]
    script = """
const LEGACY_TUNING = ['E2','A2','D3','G3','B3','E4'];
const LEGACY_NOTE_BASE = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
let loadRevision=0,currentPerformance=null,playbackRate=1,camera='fingers';
let installed=null,cleared=0;
const renderer={
 async setPerformance(p){installed=p;},
 async setPlaybackRate(){},
 setCameraView(){},
 getDiagnostics(){return [];},
 clearPerformance(){installed=null;cleared++;}
};
function handStatus(){}
""" + functions + """
const legacy={frames:[{note_id:'open',string:2,fret:0,finger:'open',
 onset_sec:0,duration_sec:1}],fretboard:{capo:0}};
await installData(legacy);
const legacyInstalled=installed?.notes[0]?.fingering;
const canonical={handPerformance:adaptLegacyFrames(legacy)};
await installData(canonical);
const canonicalInstalled=installed===canonical.handPerformance;
const capo={frames:[{note_id:'capo',string:2,fret:3,finger:'open',
 onset_sec:0,duration_sec:1}],fretboard:{capo:3}};
await installData(capo);
const capoInstalled=installed?.notes[0]?.fingering;
const emptyStates=[];
for(const empty_reason of ['loading','load-failed','staff-only']){
 await installData({meta:{fingered:false,empty_reason},frames:[]});
 emptyStates.push(installed===null);
}
await installData({handPerformance:{notes:[]}});
console.log(JSON.stringify({legacyInstalled,canonicalInstalled,capoInstalled,
 emptyStates,cleared,emptyCanonical:installed===null}));
"""
    result = subprocess.run(
        [shutil.which("node") or "node", "--input-type=module", "-e", script],
        capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout)
    assert data["legacyInstalled"]["finger"] == "open"
    assert data["legacyInstalled"]["fretAbs"] == 0
    assert data["canonicalInstalled"] is True
    assert data["capoInstalled"]["finger"] == "open"
    assert data["capoInstalled"]["fretAbs"] == 3
    assert data["emptyStates"] == [True, True, True]
    assert data["cleared"] == 4
    assert data["emptyCanonical"] is True


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
def test_parent_sends_open_string_guitar_and_preserves_non_guitar_empty_state() -> None:
    """Open-only and capo guitar payloads reach the iframe with their source timings."""
    source = (_STATIC_DIR / "js" / "main.js").read_text(encoding="utf-8")
    functions = source[
        source.index("function _emptyHandVizPayload("):
        source.index("\nconst _handSessionId")
    ]
    script = """
let guitar=true;
let _handVizLoadState='';
const _isCurrentTrackGuitar=()=>guitar;
const playback=null,currentTracks=[],currentTrackId=1;
const hp={notes:[{occurrenceId:'open'}]};
let renderer={data:{fingered:true,tempo:120,hand_performance:hp,
 results:[{note_id:1,onset:0,duration:2,finger:'Finger.OPEN',
 string:2,fret:0,hand_position:0,pitch:59}]}};
""" + functions + """
const open=_buildHandVizPayload();
renderer.data.capo=3;renderer.data.results[0].fret=3;
const capo=_buildHandVizPayload();
guitar=false;const nonGuitar=_buildHandVizPayload();
guitar=true;renderer.data.fingered=false;
const unFingered=_buildHandVizPayload();
renderer.data.fingered=true;renderer.data.results=[];
const empty=_buildHandVizPayload();
_handVizLoadState='loading';const loading=_buildHandVizPayload();
_handVizLoadState='load-failed';const failed=_buildHandVizPayload();
console.log(JSON.stringify({open,capo,nonGuitar,unFingered,empty,loading,failed}));
"""
    result = subprocess.run(
        [shutil.which("node") or "node", "--input-type=module", "-e", script],
        capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout)
    for label, fret in (("open", 0), ("capo", 3)):
        assert data[label]["handPerformance"]["notes"] == [{"occurrenceId": "open"}]
        assert data[label]["frames"][0]["finger"] == "open"
        assert data[label]["frames"][0]["fret"] == fret
        assert data[label]["frames"][0]["duration_sec"] == 1
        assert data[label]["fretboard"]["capo"] == fret
    for label, reason in (
        ("nonGuitar", "staff-only"), ("unFingered", "staff-only"), ("empty", "empty-track"),
        ("loading", "loading"), ("failed", "load-failed"),
    ):
        assert data[label]["frames"] == []
        assert data[label]["meta"]["fingered"] is False
        assert data[label]["meta"]["empty_reason"] == reason


@pytest.mark.skipif(shutil.which("node") is None, reason="node not available")
@pytest.mark.parametrize("path", [_HAND_V2_JS, _THREE_JS])
def test_current_renderer_modules_are_syntax_clean(path: Path) -> None:
    """Current ES modules parse in Node."""
    proc = subprocess.run(
        [shutil.which("node") or "node", "--input-type=module", "--check"],
        input=path.read_text(encoding="utf-8", errors="ignore"),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    assert proc.returncode == 0, f"{path.name} syntax error:\n{proc.stderr}"
