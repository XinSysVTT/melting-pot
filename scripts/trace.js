/**
 * Melting Pot — AI trace.
 *
 * A ring buffer of automated-turn decision rows for observability. Exposed through
 * the module API: api.trace.summary() / api.trace.last() / api.trace.download().
 */

const RING_MAX = 200;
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
  if ( rows.length > RING_MAX ) rows.shift();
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
    ` → ${r.target ?? "—"} | ${r.actions} action(s), ${r.feet} ft${r.errors ? " | ⚠ " + r.errors : ""}${r.timedOut ? " | ⏱ TIMED OUT" : ""}`);
  console.log(`%c[melting-pot] AI trace — last ${slice.length} turn(s)`, "color: #b5651d; font-weight: bold;\n" + lines.join("\n"));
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
  URL.revokeObjectURL(url);
  return rows.length;
}

export function clear() {
  rows = [];
}
