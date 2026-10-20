/* Illustrative open-string vibration, sampled from the parent's score clock. */

/** Compile audible open-string intervals independently of left-hand contacts. */
export function compileOpenStringVibrations(performance, clock) {
  const execution = new Map((performance.noteExecution || []).map(e => [e.occurrenceId, e]));
  const dead = new Set((performance.expressions || [])
    .filter(e => e.kind === "dead_note").flatMap(e => e.noteIds || []));
  const byString = Array.from({length: performance.instrument.strings.length}, () => []);
  for (let s = 1; s <= byString.length; s++) {
    const notes = performance.notes.filter(n => n.fingering?.stringNo === s)
      .slice().sort((a, b) => a.onTick - b.onTick);
    let previous = null;
    for (const note of notes) {
      const on = clock.tickToSeconds(note.onTick);
      const ex = execution.get(note.occurrenceId);
      const end = clock.tickToSeconds(Math.min(note.soundEndTick,
        ex?.dampingAtTick ?? note.soundEndTick));
      const open = note.fingering.finger === "open"
        && note.fingering.fretAbs === (performance.instrument.capoFret ?? 0)
        && !dead.has(note.occurrenceId);
      // Tied continuations keep their original phase and decay. The exporter
      // can assign different excitation groups to successive tie destinations.
      if (open && ["continuation", "none"].includes(ex?.attackKind)
          && previous && previous.end >= on - 1e-7) {
        previous.end = Math.max(previous.end, end);
        continue;
      }
      // Every new action on this string stops its preceding open sound.
      if (previous) previous.end = Math.min(previous.end, on);
      previous = null;
      if (!open || end <= on || ["continuation", "none"].includes(ex?.attackKind)) continue;
      previous = {on, end, velocity: Math.max(0, Math.min(127, note.velocity ?? 90))};
      byString[s - 1].push(previous);
    }
  }
  return byString;
}

/** Displace a resting path, keeping the nut/capo and bridge exactly fixed. */
export function vibrateOpenStringPath(path, intervals, sec) {
  const active = intervals.find(v => sec >= v.on && sec < v.end);
  if (!active || !active.velocity || path.length < 2) return path;
  const age = sec - active.on;
  const amplitude = .0012 * active.velocity / 127 * Math.exp(-age / 1.5)
    * Math.min(1, (active.end - sec) / .04);
  // Visible slow oscillation is illustrative, not an audio-frequency simulation.
  const phase = 2 * Math.PI * 9 * age;
  const first = path[0], last = path.at(-1);
  let segment = 1;
  return Array.from({length: 65}, (_, i) => {
    if (i === 0) return first.slice();
    if (i === 64) return last.slice();
    const u = i / 64, x = first[0] + (last[0] - first[0]) * u;
    while (segment < path.length - 1 && path[segment][0] < x) segment++;
    const a = path[segment - 1], b = path[segment];
    const t = (x - a[0]) / Math.max(1e-12, b[0] - a[0]);
    const wave = Math.sin(Math.PI * u);
    return [x, a[1] + (b[1] - a[1]) * t + amplitude * wave * Math.sin(phase),
      a[2] + (b[2] - a[2]) * t + amplitude * .2 * wave * Math.sin(phase * 2)];
  });
}
