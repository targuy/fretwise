"""Exercise open-string motion against the shipped ES modules."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

JS = Path(__file__).parents[1] / "src/fretwise/web/static/js"
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node unavailable")


def run_js(script: str) -> dict:
    """Run the actual planner, geometry and vibration modules in Node."""
    source = f"""
import {{compileOpenStringVibrations, vibrateOpenStringPath}} from
  {json.dumps((JS / 'hand_strings.js').as_uri())};
import {{makeTempoClock, makeInstrumentGeometry}} from
  {json.dumps((JS / 'hand_motion.js').as_uri())};
import {{makeStringPath}} from {json.dumps((JS / 'hand_v2.js').as_uri())};
const instrument={{profileId:'six-string-648',profileRevision:'1',scaleLengthM:.648,
  fretCount:24,capoFret:0,strings:[64,59,55,50,45,40].map((p,i)=>({{number:i+1,
  openPitchMidi:p}}))}};
const clock=makeTempoClock(960,[{{tick:0,usPerQuarter:500000}}]);
function note(id,on,end,stringNo=1,finger='open',fretAbs=0) {{
  return {{occurrenceId:id,onTick:on,soundEndTick:end,velocity:100,
    fingering:{{finger,stringNo,fretAbs}}}};
}}
function performance(notes,noteExecution=[],expressions=[]) {{
  return {{instrument,notes,noteExecution,expressions}};
}}
{script}
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", source],
        capture_output=True, text=True, timeout=60, check=False,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_open_string_moves_only_during_sound_with_fixed_endpoints() -> None:
    result = run_js("""
const p=performance([note('a',960,2880)]);
const intervals=compileOpenStringVibrations(p,clock)[0];
const geometry=makeInstrumentGeometry(instrument),path=makeStringPath(geometry,1,[]);
const a=vibrateOpenStringPath(path,intervals,.527);
const b=vibrateOpenStringPath(path,intervals,.56);
console.log(JSON.stringify({path,a,b,before:vibrateOpenStringPath(path,intervals,.4),
  after:vibrateOpenStringPath(path,intervals,1.5),
  paused:vibrateOpenStringPath(path,intervals,.527)}));
""")
    assert result["a"] != result["b"]
    assert result["a"] == result["paused"]
    assert result["before"] == result["after"] == result["path"]
    assert result["a"][0] == result["path"][0]
    assert result["a"][-1] == result["path"][-1]
    assert max(abs(p[1]) for p in result["a"]) < 0.04


def test_sound_damping_repeated_attack_and_other_string_independence() -> None:
    result = run_js("""
const notes=[note('a',0,3840),note('other',480,2880,2),
  note('again',960,3840),note('fretted',1920,2880,1,'index',3)];
const p=performance(notes,[{occurrenceId:'a',sustainRequiredUntilTick:100},
  {occurrenceId:'other',dampingAtTick:1440}]);
const before=JSON.stringify(p),tracks=compileOpenStringVibrations(p,clock);
console.log(JSON.stringify({tracks,unchanged:before===JSON.stringify(p)}));
""")
    assert result["tracks"][0] == [
        {"on": 0, "end": 0.5, "velocity": 100},
        {"on": 0.5, "end": 1, "velocity": 100},
    ]
    assert result["tracks"][1] == [{"on": 0.25, "end": 0.75, "velocity": 100}]
    assert result["tracks"][2:] == [[], [], [], []]
    assert result["unchanged"]


def test_tied_open_notes_keep_phase_dead_notes_and_orphan_continuations_do_not_pluck() -> None:
    result = run_js("""
const notes=[note('a',0,960),note('tie',960,1920),note('dead',1920,2880),
  note('orphan',2880,3840),note('none',0,960,2)];
const p=performance(notes,[{occurrenceId:'tie',attackKind:'continuation'},
  {occurrenceId:'orphan',attackKind:'continuation'}, {occurrenceId:'none',attackKind:'none'}],
  [{kind:'dead_note',noteIds:['dead']}]);
console.log(JSON.stringify({tracks:compileOpenStringVibrations(p,clock)}));
""")
    assert result["tracks"][0] == [{"on": 0, "end": 1, "velocity": 100}]
    assert result["tracks"][1] == []


def test_capo_tempo_map_and_seeking_preserve_vibration_geometry() -> None:
    result = run_js("""
instrument.capoFret=3;
const tempo=makeTempoClock(960,[{tick:0,usPerQuarter:500000},
  {tick:960,usPerQuarter:1000000}]);
const p=performance([note('capo',960,2880,1,'open',3)]);
const tracks=compileOpenStringVibrations(p,tempo);
const geometry=makeInstrumentGeometry(instrument),path=makeStringPath(geometry,1,[]);
const direct=vibrateOpenStringPath(path,tracks[0],1.027);
for(let t=0;t<3;t+=.017)vibrateOpenStringPath(path,tracks[0],t);
console.log(JSON.stringify({tracks,direct,seek:vibrateOpenStringPath(path,tracks[0],1.027),
  origin:geometry.fretX(3)}));
""")
    assert result["tracks"][0][0]["on"] == 0.5
    assert result["tracks"][0][0]["end"] == 2.5
    assert result["direct"] == result["seek"]
    assert result["direct"][0][0] == result["origin"]


def test_default_capo_and_zero_velocity_keep_legacy_behavior() -> None:
    result = run_js("""
delete instrument.capoFret;
const notes=[note('a',0,960),note('silent',0,960,2)];notes[1].velocity=0;
const tracks=compileOpenStringVibrations(performance(notes),clock);
const path=makeStringPath(makeInstrumentGeometry(instrument),2,[]);
console.log(JSON.stringify({tracks,path,silent:vibrateOpenStringPath(path,tracks[1],.027)}));
""")
    assert result["tracks"][0] == [{"on": 0, "end": 0.5, "velocity": 100}]
    assert result["silent"] == result["path"]
