"""Stationary fretting contacts survive separate attacks without changing sound."""

from __future__ import annotations

import json
import shutil

import pytest

from tests.test_web_hand_motion_v2 import JS, run_js

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="Node unavailable")


def test_repeated_pick_keeps_contact_across_computed_audio_damping() -> None:
    """A playback release does not require lifting an unchanged fretting finger."""
    result = run_js("""
const p=performance([note('a','index',2,1,0,720),note('b','index',2,1,960,1680)]);
p.noteExecution.forEach(e=>{e.dampingAtTick=e.sustainRequiredUntilTick;
  e.timingProvenance='computed';});
const source=JSON.stringify(p),plan=compilePerformance(p);
console.log(JSON.stringify({unchanged:source===JSON.stringify(p),
 contacts:plan.byFinger.index.length,
 samples:[.2,.375,.42,.499999,.5,.6].map(t=>sampleMotion(plan,t).fingers.index),
 events:plan.events.map(e=>({sec:e.sec,noteIds:e.noteIds})),
 soundEnds:p.notes.map(n=>n.soundEndTick)}));
""")
    assert result["unchanged"] is True
    assert result["contacts"] == 1
    assert result["soundEnds"] == [720, 1680]
    assert all(sample["state"] == "HOLD" and sample["pressure01"] == 1
               for sample in result["samples"])
    assert all(sample["targetM"] == result["samples"][0]["targetM"]
               for sample in result["samples"])
    assert result["events"] == [
        {"sec": 0, "noteIds": ["a"]},
        {"sec": 0.375, "noteIds": ["a"]},
        {"sec": 0.5, "noteIds": ["b"]},
        {"sec": 0.875, "noteIds": ["b"]},
    ]


def test_stationary_finger_remains_while_other_finger_plays() -> None:
    """An arpeggio can keep a useful pivot through notes on other strings."""
    result = run_js("""
const p=performance([note('a','index',2,1,0,720),note('middle','middle',4,2,960,1680),
 note('b','index',2,1,1920,2640)]),plan=compilePerformance(p);
console.log(JSON.stringify({before:sampleMotion(plan,.2).fingers.index,
 between:sampleMotion(plan,.7).fingers.index,
 other:sampleMotion(plan,.7).fingers.middle,
 after:sampleMotion(plan,1.1).fingers.index,
 release:sampleMotion(plan,1.4).fingers.index}));
""")
    assert result["before"]["targetM"] == result["between"]["targetM"]
    assert result["between"]["targetM"] == result["after"]["targetM"]
    assert result["between"]["state"] == result["other"]["state"] == "HOLD"
    assert result["release"]["state"] == "RELEASE"


def test_optional_hold_releases_before_intervening_hand_position_shift() -> None:
    """A pivot preference cannot leave a distant fret anchored during a shift."""
    result = run_js(f"""
const T=await import({json.dumps((JS / 'vendor/three.module.min.js').as_uri())});
const {{createReferenceRig}}=await import({json.dumps((JS / 'hand_reference_rig.js').as_uri())});
const p=performance([note('a','index',2,1,0,720),note('shift','ring',4,12,960,2400),
 note('b','index',2,1,3840,4560)]);
const plan=compilePerformance(p),sample=sampleMotion(plan,1);
const rig=createReferenceRig(new T.Group());
console.log(JSON.stringify({{count:plan.byFinger.index.length,index:sample.fingers.index,
 contacts:rig.pose(sample,plan.geometry).filter(contact=>contact.active)}}));
""")
    assert result["count"] == 2
    assert result["index"]["state"] == "REST"
    assert result["index"]["pressure01"] == 0
    assert [contact["finger"] for contact in result["contacts"]] == ["ring"]
    assert all(contact["valid"] and contact["errorMm"] < 0.5
               for contact in result["contacts"])


def test_explicit_let_ring_damping_is_not_extended_by_stationary_preference() -> None:
    """Keep the planner's let-ring release while allowing ordinary audio damping."""
    result = run_js("""
const p=performance([note('a','index',2,1,0,720),note('b','index',2,1,1920,2640)],
 [{id:'ring',kind:'let_ring',noteIds:['a'],startTick:0,endTick:720}]);
p.notes[0].notatedEndTick=480;
p.notes[0].expressionIds=['ring'];
p.noteExecution[0].dampingAtTick=720;
p.noteExecution[0].timingProvenance='computed';
const source=JSON.stringify(p),plan=compilePerformance(p);
console.log(JSON.stringify({unchanged:source===JSON.stringify(p),
 contacts:plan.byFinger.index.length,firstEnd:plan.byFinger.index[0].end,
 pressure:sampleMotion(plan,.65).fingers.index.pressure01}));
""")
    assert result["unchanged"] is True
    assert result["contacts"] == 2
    assert result["firstEnd"] == 0.375
    assert result["pressure"] == 0


@pytest.mark.parametrize("finger,fret", [("open", 0), ("middle", 1), ("ring", 3)])
def test_intervening_same_string_note_requires_releasing_contact(finger: str, fret: int) -> None:
    """An optional pivot must not block open notes or another fretting assignment."""
    result = run_js(f"""
const p=performance([note('a','index',2,5,0,720),
 note('other','{finger}',2,{fret},960,1680),note('b','index',2,5,1920,2640)]);
const plan=compilePerformance(p);
console.log(JSON.stringify({{count:plan.byFinger.index.length,
 between:sampleMotion(plan,.65).fingers.index}}));
""")
    assert result["count"] == 2
    assert result["between"]["pressure01"] == 0
    assert result["between"]["state"] == "REST"


@pytest.mark.parametrize("kind", ["staccato", "dead_note"])
def test_explicit_release_or_muted_attack_is_not_replaced_with_hold(kind: str) -> None:
    """Staccato and an intervening muted attack retain their existing semantics."""
    result = run_js(f"""
const notes=[note('a','index',2,5,0,720),note('b','index',2,5,1920,2640)];
let noteIds=['a'],startTick=0,endTick=720;
if('{kind}'==='dead_note'){{
 notes.push(note('muted','index',2,5,960,1680));
 noteIds=['muted'];startTick=960;endTick=1680;
}}
const plan=compilePerformance(performance(notes,[{{id:'e',kind:'{kind}',
 noteIds,startTick,endTick}}]));
console.log(JSON.stringify({{count:plan.byFinger.index.length,
 sample:sampleMotion(plan,.65).fingers.index}}));
""")
    assert result["count"] == 2
    assert result["sample"]["pressure01"] == 0


def test_repeated_chord_keeps_same_fret_spacing_and_every_finger_stationary() -> None:
    """Bridging repeated chords preserves each staggered same-fret target."""
    result = run_js("""
const notes=['middle','ring','pinky'].flatMap((finger,i)=>[
 note(`${finger}-a`,finger,i+2,3,0,720),note(`${finger}-b`,finger,i+2,3,960,1680)]);
const plan=compilePerformance(performance(notes));
console.log(JSON.stringify({codes:plan.diagnostics.map(d=>d.code),
 fingers:['middle','ring','pinky'].map(finger=>({count:plan.byFinger[finger].length,
 samples:[.2,.42,.6].map(t=>sampleMotion(plan,t).fingers[finger])}))}));
""")
    assert result["codes"] == []
    for finger in result["fingers"]:
        assert finger["count"] == 1
        assert all(sample["state"] == "HOLD" for sample in finger["samples"])
        assert all(sample["targetM"] == finger["samples"][0]["targetM"]
                   for sample in finger["samples"])


def test_optional_hold_does_not_create_impossible_same_fret_row() -> None:
    """A stationary preference cannot invalidate an otherwise sequential high fret."""
    result = run_js("""
const p=performance([note('a','index',2,24,0,720),
 note('other','middle',3,24,960,1680),note('b','index',2,24,1920,2640)]);
const plan=compilePerformance(p);
console.log(JSON.stringify({count:plan.byFinger.index.length,
 codes:plan.diagnostics.map(d=>d.code),active:sampleMotion(plan,.65).activeContactIds}));
""")
    assert result["count"] == 2
    assert "SAME_FRET_CONTACTS_UNREACHABLE" not in result["codes"]
    assert result["active"] == ["contact:other"]


def test_merged_contact_does_not_mutate_source_expression_ids() -> None:
    """Repeated planning preserves source identity and each attack's note IDs."""
    result = run_js("""
const p=performance([note('a','index',2,1,0,720),note('b','index',2,1,960,1680)]);
p.notes[0].expressionIds=['pick-a'];p.notes[1].expressionIds=['pick-b'];
p.expressions=p.notes.map(n=>({id:n.expressionIds[0],kind:'pick_attack',
 noteIds:[n.occurrenceId],startTick:n.onTick,endTick:n.onTick}));
const before=JSON.stringify(p),first=compilePerformance(p),second=compilePerformance(p);
console.log(JSON.stringify({unchanged:before===JSON.stringify(p),sameKey:first.key===second.key,
 ids:first.byFinger.index[0].expressionIds,events:first.events.map(e=>e.noteIds)}));
""")
    assert result["unchanged"] is True
    assert result["sameKey"] is True
    assert result["ids"] == ["pick-a", "pick-b"]
    assert result["events"] == [["a"], ["a"], ["b"], ["b"]]


def test_stationary_gap_is_deterministic_across_tempo_rate_and_backward_seek() -> None:
    """The same nominal instant yields the same contact independent of frame history."""
    result = run_js("""
const p=performance([note('a','index',2,1,0,720),note('b','index',2,1,1920,2640)]);
p.tempoMap=[{tick:0,usPerQuarter:500000},{tick:960,usPerQuarter:1000000}];
const results=[.5,1,2].map(playbackRate=>{
 const plan=compilePerformance(p,{playbackRate}),direct=sampleMotion(plan,.9);
 sampleMotion(plan,2);
 return {same:JSON.stringify(direct)===JSON.stringify(sampleMotion(plan,.9)),
  finger:direct.fingers.index};
});
console.log(JSON.stringify({results}));
""")
    assert all(item["same"] for item in result["results"])
    assert all(item["finger"]["state"] == "HOLD" for item in result["results"])
    assert all(item["finger"]["targetM"] == result["results"][0]["finger"]["targetM"]
               for item in result["results"])
