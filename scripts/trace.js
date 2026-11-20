/**
 * Melting Pot — AI trace.
 *
 * A ring buffer of automated-turn decision rows for observability. Exposed through
 * the module API: api.trace.summary() / api.trace.last() / api.trace.download().
 *
 * Row shape notes for analysis: `feet` is planar distance booked against the stride
 * budget — elevation change rides separately in `verticalFt` (3D magnitude =
 * Math.hypot(feet, verticalFt)); `turn` is present on rows from 0.18.2 onward;
 * timed-out turns emit exactly one row with `timedOut: true` and zero actions/feet.
 */
import {MODULE_ID, SETTINGS} from "./settings.js";

// The GM-facing traceBuffer setting (50-2000, default 200) decides how many turns
// the buffer holds; it was registered-but-never-read until 0.18.2, which silently
// truncated long fights' exported evidence.
function ringMax() {
  const v = Number(game.settings.get(MODULE_ID, SETTINGS.TRACE_BUFFER));
  return (Number.isFinite(v) && v >= 50) ? v : 200;
}

let rows = [];

/**
 * Record one automated turn. Called by the engine when a turn completes (or by the
 * timeout handler when a turn is abandoned — such rows carry timedOut: true and the
 * zombie runTurn emits nothing). The row is built by the caller from the COMBAT
 * ARGUMENT's captured round/turn, never from the game.combat global at row-build
 * time (round transitions null the global — live capture had round:null rows).
 * @param {object} row  {combatId, round, turn, actorId, actor, disposition, target,
 *                      actions, feet, verticalFt, errors, timedOut?}
 */
export function recordTurn(row) {
  rows.push({timestamp: new Date().toISOString(), ...row});
  const max = ringMax();
  while ( rows.length > max ) rows.shift();
}

/** The most recent n turn rows. */
export function last(n = 1) {
  return rows.slice(-n);
}

/** Pretty-printed summary of the last turns (for the console). */
export function summary(n = 10) {
  const slice = rows.slice(-n);
  const lines = slice.map(r =>
    `[${r.timestamp}] ${r.actor} (r${r.round}${r.disposition ? `, ${r.disposition}` : ""})` +
    ` → ${r.target ?? "—"} | ${r.actions} action(s), ${r.feet} ft` +
    `${r.verticalFt ? ` (+${r.verticalFt} ft vertical)` : ""}` +
    `${r.errors ? " | ⚠ " + r.errors : ""}${r.timedOut ? " | ⏱ TIMED OUT" : ""}`);
  console.log(`%c[melting-pot] AI trace — last ${slice.length} turn(s)`, "color: #b5651d; font-weight: bold;");
  console.log(lines.join("\n"));
  return lines;
}

/** Download the whole buffer as a .jsonl file. */
export function download() {
  const text = rows.map(r => JSON.stringify(r)).join("\n");
  const blob = new Blob([text], {type: "application/jsonl"});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `melting-pot-trace-${Date.now()}.jsonl`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return rows.length;
}

export function clear() {
  rows = [];
}
